"""Async gallery-dl background job queue, SSE event broker, and incremental scheduler."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import ipaddress
import json
import re
import shutil
import signal
import socket
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.database import AsyncSessionLocal
from app.models import Performer, ScrapeJob, ScrapeJobStatusEnum, TrackedSource, utcnow
from app.schemas import (
    JobDiagnosticCode,
    JobPhase,
    JobProgressRead,
    JobTotalSource,
    ScrapeJobRead,
    SyncMode,
)
from app.services.ingest import ingest_staging_job, sanitize_fs_name
from app.services.settings_service import (
    get_runtime_settings,
    resolve_cookie_path_for_platform,
)

MAX_STORED_LOG_CHARS = 120_000
MEDIA_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".gif",
    ".bmp",
    ".avif",
    ".mp4",
    ".m4v",
    ".mov",
    ".webm",
    ".mkv",
    ".avi",
}

_SENSITIVE_LOG_PATTERNS = [
    re.compile(r"(cookie\s*:\s*)([^\r\n]+)", re.IGNORECASE),
    re.compile(r"(authorization\s*:\s*)([^\r\n]+)", re.IGNORECASE),
    re.compile(r"(sessionid=)([^;\s]+)", re.IGNORECASE),
    re.compile(r"(auth_token=)([^;\s]+)", re.IGNORECASE),
    re.compile(r"(ct0=)([^;\s]+)", re.IGNORECASE),
]


def _sanitize_log_line(line: str) -> str:
    cleaned = line.rstrip("\r\n")
    for pattern in _SENSITIVE_LOG_PATTERNS:
        cleaned = pattern.sub(r"\1[REDACTED]", cleaned)
    return cleaned


def _format_log_entry(message: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%H:%M:%S")
    return f"[{stamp}] {message}"


def _validate_download_url(raw_url: str) -> str:
    """Validate source URL to ensure http(s) and block private/loopback SSRF targets."""
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Source URL must use http:// or https:// with a valid hostname.")

    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or host.endswith(".local"):
        raise ValueError("Refusing to run gallery-dl against a local or internal address.")

    try:
        ip = ipaddress.ip_address(host)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
        ):
            raise ValueError("Refusing to run gallery-dl against a private IP address.")
    except ValueError as err:
        if "Refusing" in str(err):
            raise
        # Hostname is a domain; verify resolved IPs when DNS is available
        try:
            infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
            for info in infos:
                resolved_ip = ipaddress.ip_address(info[4][0])
                if (
                    resolved_ip.is_private
                    or resolved_ip.is_loopback
                    or resolved_ip.is_link_local
                    or resolved_ip.is_reserved
                ):
                    raise ValueError(
                        "Refusing to run gallery-dl against a host resolving to a private IP."
                    )
        except socket.gaierror:
            # Let gallery-dl report normal DNS resolution failures cleanly in the job log
            pass

    return raw_url.strip()


def analyze_job_diagnostics(
    status: str, log_output: str
) -> Tuple[Optional[JobDiagnosticCode], Optional[str]]:
    """Inspect gallery-dl logs for actionable diagnostics like 429s or expired cookies."""
    lower = (log_output or "").lower()

    if "cancelled by user" in lower or "job cancelled" in lower:
        return (
            "cancelled",
            "Job was cancelled before completion. Retry anytime to resume incrementally.",
        )

    if "gallery-dl executable not found" in lower or "binary not found" in lower:
        return (
            "binary_missing",
            "gallery-dl is not installed in the container PATH. Rebuild the Docker image or install gallery-dl.",
        )

    if (
        "429" in lower
        or "too many requests" in lower
        or "rate limit" in lower
        or "ratelimit" in lower
        or "please wait a few minutes" in lower
    ):
        return (
            "rate_limited",
            "Platform rate limit detected (HTTP 429). Increase request sleep intervals in Settings and wait before retrying.",
        )

    if (
        "cookies" in lower
        and any(tok in lower for tok in ("expired", "invalid", "login", "401", "403"))
    ) or any(
        tok in lower
        for tok in (
            "checkpoint_required",
            "login_required",
            "authenticationerror",
            "http 401",
            "401 unauthorized",
            "http 403",
            "403 forbidden",
            "redirect to login",
            "not logged in",
        )
    ):
        return (
            "expired_cookies",
            "Authentication failed or session cookies expired. Upload a fresh Netscape cookies.txt for this platform in Settings.",
        )

    if "requires login" in lower or "authentication required" in lower:
        return (
            "auth_required",
            "This platform requires authenticated cookies. Upload a cookies.txt file in Settings.",
        )

    if "404 not found" in lower or "http 404" in lower or "usernotfound" in lower:
        return (
            "not_found",
            "Source URL returned 404 Not Found. Verify the performer's handle or URL on the Sources tab.",
        )

    if status == ScrapeJobStatusEnum.FAILED.value:
        return (
            "unknown_error",
            "gallery-dl exited with an error. Inspect the full log output below for details.",
        )

    return None, None


_SLEEP_LOG_RE = re.compile(r"sleeping\s+([0-9]+(?:\.[0-9]+)?)\s*s", re.IGNORECASE)
_COUNT_OF_RE = re.compile(r"\[(\d+)\s*/\s*(\d+)\]")
_PROFILE_CATEGORIES = frozenset({"instagram", "twitter", "tiktok", "reddit"})
_SINGLE_POST_SUBCATEGORIES = frozenset(
    {"post", "reel", "story", "tweet", "submission", "gallery", "album", "folder", "thread"}
)


def _positive_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value > 0:
        return value
    if isinstance(value, str) and value.isdigit():
        parsed = int(value)
        return parsed if parsed > 0 else None
    return None


def _count_archive_entries(archive_path: Path) -> Optional[int]:
    """Read how many items are already recorded in a source's gallery-dl archive DB."""
    if not archive_path.is_file():
        return 0
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = sqlite3.connect(f"file:{archive_path}?mode=ro", uri=True, timeout=1.5)
        cur = conn.execute("SELECT COUNT(*) FROM archive")
        row = cur.fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _measure_staging_bytes(staging_dir: Path, tmp_dir: Optional[Path] = None) -> int:
    total = 0
    if staging_dir.is_dir():
        try:
            for path in staging_dir.rglob("*"):
                if path.is_file():
                    try:
                        total += path.stat().st_size
                    except OSError:
                        pass
        except OSError:
            pass
    if tmp_dir is not None and tmp_dir.is_dir():
        try:
            for path in tmp_dir.iterdir():
                if path.is_file() and path.suffix.lower() == ".part":
                    try:
                        total += path.stat().st_size
                    except OSError:
                        pass
        except OSError:
            pass
    return total


def _extract_total_from_sidecar(
    sidecar_path: Path, source_platform: str
) -> Tuple[Optional[int], Optional[JobTotalSource]]:
    """Inspect a gallery-dl .json sidecar to detect exact gallery size or profile media count."""
    try:
        if not sidecar_path.is_file() or sidecar_path.stat().st_size > 2_000_000:
            return None, None
        raw = json.loads(sidecar_path.read_text(encoding="utf-8", errors="replace"))
    except Exception:
        return None, None

    if not isinstance(raw, dict):
        return None, None

    category = str(raw.get("category") or source_platform or "").strip().lower()
    subcategory = str(raw.get("subcategory") or "").strip().lower()
    user_obj = raw.get("user") if isinstance(raw.get("user"), dict) else {}
    author_obj = raw.get("author") if isinstance(raw.get("author"), dict) else {}
    owner_obj = raw.get("owner") if isinstance(raw.get("owner"), dict) else {}
    author_stats = raw.get("authorStats") if isinstance(raw.get("authorStats"), dict) else {}

    # Single-post / single-album subcategories have an exact item count
    if category not in _PROFILE_CATEGORIES or subcategory in _SINGLE_POST_SUBCATEGORIES:
        for key in ("count", "total", "file_count", "num_files", "image_count"):
            val = _positive_int(raw.get(key))
            if val is not None:
                return val, "exact"

    # Profile feeds expose total account posts/media as an estimate
    if category == "instagram":
        for candidate in (
            user_obj.get("media_count"),
            owner_obj.get("media_count"),
            (raw.get("edge_owner_to_timeline_media") or {}).get("count")
            if isinstance(raw.get("edge_owner_to_timeline_media"), dict)
            else None,
            raw.get("media_count"),
        ):
            val = _positive_int(candidate)
            if val is not None:
                return val, "profile_estimate"

    if category in ("twitter", "x"):
        for candidate in (
            user_obj.get("media_count"),
            author_obj.get("media_count"),
            user_obj.get("statuses_count"),
            author_obj.get("statuses_count"),
        ):
            val = _positive_int(candidate)
            if val is not None:
                return val, "profile_estimate"

    if category == "tiktok":
        for candidate in (
            author_stats.get("videoCount"),
            user_obj.get("videoCount"),
            (raw.get("stats") or {}).get("videoCount")
            if isinstance(raw.get("stats"), dict)
            else None,
        ):
            val = _positive_int(candidate)
            if val is not None:
                return val, "profile_estimate"

    return None, None


def _normalize_sync_mode(value: Optional[str]) -> Optional[SyncMode]:
    if value in ("latest", "backfill", "unlimited"):
        return value  # type: ignore[return-value]
    return None


def _resolve_effective_sync(
    job_mode: Optional[str],
    job_max_items: Optional[int],
    runtime_mode: SyncMode,
    runtime_max_items: int,
) -> Tuple[SyncMode, int, bool]:
    """
    Resolve effective (sync_mode, limit, is_override) for a job execution.
    Limit is 0 when effective mode is 'unlimited', and >0 for 'latest' or 'backfill'.
    """
    normalized_job_mode = _normalize_sync_mode(job_mode)
    if normalized_job_mode is not None:
        if normalized_job_mode == "unlimited":
            return "unlimited", 0, True
        limit = (
            job_max_items
            if job_max_items is not None and job_max_items > 0
            else (runtime_max_items if runtime_max_items > 0 else 30)
        )
        return normalized_job_mode, limit, True

    if job_max_items is not None:
        if job_max_items <= 0:
            return "unlimited", 0, True
        fallback_mode: SyncMode = "backfill" if runtime_mode == "backfill" else "latest"
        return fallback_mode, job_max_items, True

    if runtime_mode == "unlimited" or runtime_max_items <= 0:
        return "unlimited", 0, False
    return runtime_mode, runtime_max_items, False


def format_sync_mode_label(mode: Optional[str], max_items: Optional[int]) -> str:
    normalized = _normalize_sync_mode(mode)
    if normalized == "backfill" and max_items and max_items > 0:
        return f"Backfill {max_items}"
    if normalized == "latest" and max_items and max_items > 0:
        return f"Latest {max_items}"
    if normalized == "unlimited":
        return "Unlimited"
    if max_items and max_items > 0:
        return f"Latest {max_items}"
    return "Unlimited"


@dataclass
class _JobProgressTracker:
    phase: JobPhase = "starting"
    sync_mode: SyncMode = "unlimited"
    job_started_monotonic: float = field(default_factory=time.monotonic)
    phase_started_monotonic: float = field(default_factory=time.monotonic)
    items_processed: int = 0
    sync_limit: Optional[int] = None
    detected_total: Optional[int] = None
    detected_total_source: Optional[JobTotalSource] = None
    ingest_total: Optional[int] = None
    bytes_downloaded: int = 0
    archive_existing_count: Optional[int] = None
    current_item: Optional[str] = "Starting gallery-dl…"
    sidecar_checks: int = 0
    recent_timestamps: List[float] = field(default_factory=list)

    def record_item(self, current_label: Optional[str] = None) -> None:
        now = time.monotonic()
        self.items_processed += 1
        self.recent_timestamps.append(now)
        if len(self.recent_timestamps) > 25:
            self.recent_timestamps = self.recent_timestamps[-25:]
        if current_label:
            self.current_item = current_label

    def start_ingest(self, total_files: int, first_filename: Optional[str] = None) -> None:
        self.phase = "ingesting"
        self.phase_started_monotonic = time.monotonic()
        self.items_processed = 0
        self.ingest_total = total_files
        self.recent_timestamps = []
        self.current_item = (
            f"Ingesting {first_filename}" if first_filename else "Ingesting staged files…"
        )

    def update_ingest(self, processed: int, total_files: int, filename: str) -> None:
        now = time.monotonic()
        if processed > self.items_processed:
            self.recent_timestamps.append(now)
            if len(self.recent_timestamps) > 25:
                self.recent_timestamps = self.recent_timestamps[-25:]
        self.phase = "ingesting"
        self.items_processed = processed
        self.ingest_total = total_files
        self.current_item = filename

    def apply_detected_total(self, total: int, source: JobTotalSource) -> None:
        if total <= 0:
            return
        # Prefer exact totals over estimates; don't downgrade an exact total to an estimate
        if self.detected_total_source == "exact" and source != "exact":
            return
        self.detected_total = total
        self.detected_total_source = source

    def to_schema(self) -> JobProgressRead:
        now = time.monotonic()
        elapsed_seconds = max(0, int(now - self.job_started_monotonic))
        phase_elapsed = max(0.25, now - self.phase_started_monotonic)

        items_total: Optional[int] = None
        total_source: Optional[JobTotalSource] = None

        if self.phase == "ingesting" and self.ingest_total is not None and self.ingest_total > 0:
            items_total = self.ingest_total
            total_source = "ingest"
        elif self.sync_mode == "backfill" and self.sync_limit is not None and self.sync_limit > 0:
            # In Backfill X mode, progress tracks strictly newly downloaded items toward X
            items_total = max(self.sync_limit, self.items_processed)
            total_source = "backfill_target"
        else:
            if self.detected_total is not None and self.sync_limit is not None:
                if self.detected_total <= self.sync_limit:
                    items_total = self.detected_total
                    total_source = self.detected_total_source
                else:
                    items_total = self.sync_limit
                    total_source = "sync_limit"
            elif self.detected_total is not None:
                items_total = self.detected_total
                total_source = self.detected_total_source
            elif self.sync_limit is not None:
                items_total = self.sync_limit
                total_source = "sync_limit"

            # Never show negative remaining or >100% if a profile estimate is surpassed
            if items_total is not None and self.items_processed > items_total:
                if total_source == "profile_estimate":
                    items_total = None
                    total_source = None
                else:
                    items_total = self.items_processed

        items_remaining: Optional[int] = (
            max(0, items_total - self.items_processed) if items_total is not None else None
        )
        progress_percent: Optional[float] = (
            round(min(100.0, (self.items_processed / items_total) * 100.0), 1)
            if items_total is not None and items_total > 0
            else None
        )

        rate_per_min: Optional[float] = None
        eta_seconds: Optional[int] = None
        min_samples = 1 if self.phase == "ingesting" else 2

        if self.items_processed >= min_samples and phase_elapsed >= 1.0:
            avg_rate = self.items_processed / phase_elapsed
            effective_rate = avg_rate
            if len(self.recent_timestamps) >= 4:
                win_dt = self.recent_timestamps[-1] - self.recent_timestamps[0]
                if win_dt >= 1.5:
                    win_rate = (len(self.recent_timestamps) - 1) / win_dt
                    effective_rate = (0.65 * win_rate) + (0.35 * avg_rate)

            if effective_rate > 0:
                rate_per_min = round(effective_rate * 60.0, 1)
                if items_remaining is not None:
                    eta_seconds = max(0, int(round(items_remaining / effective_rate)))

        return JobProgressRead(
            phase=self.phase,
            sync_mode=self.sync_mode,
            items_processed=self.items_processed,
            items_total=items_total,
            items_remaining=items_remaining,
            total_source=total_source,
            progress_percent=progress_percent,
            rate_per_min=rate_per_min,
            eta_seconds=eta_seconds,
            elapsed_seconds=elapsed_seconds,
            bytes_downloaded=self.bytes_downloaded,
            archive_existing_count=self.archive_existing_count,
            current_item=self.current_item,
        )


def extract_progress_message(status: str, log_output: str) -> Optional[str]:
    if not log_output:
        if status == ScrapeJobStatusEnum.QUEUED.value:
            return "Waiting in download queue…"
        return None
    lines = [line.strip() for line in log_output.splitlines() if line.strip()]
    if not lines:
        return None
    return lines[-1][:240]


def _build_static_progress(job: ScrapeJob) -> JobProgressRead:
    elapsed: Optional[int] = None
    if job.started_at is not None:
        end_dt = job.finished_at or utcnow()
        start_dt = (
            job.started_at
            if job.started_at.tzinfo is not None
            else job.started_at.replace(tzinfo=timezone.utc)
        )
        end_utc = (
            end_dt if end_dt.tzinfo is not None else end_dt.replace(tzinfo=timezone.utc)
        )
        elapsed = max(0, int((end_utc - start_dt).total_seconds()))

    mode = _normalize_sync_mode(job.sync_mode)
    processed = (
        max(0, int(job.items_downloaded or 0))
        if mode == "backfill"
        else max(0, int(job.items_downloaded or 0) + int(job.items_deduped or 0))
    )
    if job.status == ScrapeJobStatusEnum.COMPLETED.value:
        return JobProgressRead(
            phase="completed",
            sync_mode=mode,
            items_processed=processed,
            items_total=processed,
            items_remaining=0,
            total_source="backfill_target" if mode == "backfill" else "exact",
            progress_percent=100.0,
            eta_seconds=0,
            elapsed_seconds=elapsed,
        )
    if job.status == ScrapeJobStatusEnum.FAILED.value:
        return JobProgressRead(
            phase="failed",
            sync_mode=mode,
            items_processed=processed,
            elapsed_seconds=elapsed,
        )
    if job.status == ScrapeJobStatusEnum.RUNNING.value:
        return JobProgressRead(
            phase="downloading",
            sync_mode=mode,
            items_processed=processed,
            elapsed_seconds=elapsed,
        )
    return JobProgressRead(phase="queued", sync_mode=mode)


def serialize_scrape_job(job: ScrapeJob) -> ScrapeJobRead:
    cfg = get_settings()
    diag_code, diag_hint = analyze_job_diagnostics(job.status, job.log_output)
    staging_path = str((cfg.staging_dir / str(job.id)).as_posix())
    progress = download_manager.get_job_progress(job)
    return ScrapeJobRead(
        id=job.id,
        performer_id=job.performer_id,
        performer_name=job.performer.name if job.performer else None,
        source_id=job.source_id,
        source_platform=job.source.platform if job.source else None,
        source_handle=job.source.handle if job.source else None,
        source_url=job.source.url if job.source else None,
        status=job.status,  # type: ignore[arg-type]
        items_downloaded=job.items_downloaded,
        items_deduped=job.items_deduped,
        sync_mode=_normalize_sync_mode(job.sync_mode),
        max_items=job.max_items,
        log_output=job.log_output,
        staging_path=staging_path,
        diagnostic_code=diag_code,
        diagnostic_hint=diag_hint,
        progress_message=extract_progress_message(job.status, job.log_output),
        progress=progress,
        started_at=job.started_at,
        finished_at=job.finished_at,
        created_at=job.created_at,
    )


def _count_staged_media_files(staging_dir: Path) -> int:
    if not staging_dir.is_dir():
        return 0
    count = 0
    for path in staging_dir.rglob("*"):
        if path.is_file() and path.suffix.lower() in MEDIA_EXTENSIONS:
            count += 1
    return count


class DownloadManager:
    """Async gallery-dl worker queue, live SSE broadcaster, and scheduled sync loop."""

    def __init__(self) -> None:
        self._queue: asyncio.Queue[int] = asyncio.Queue()
        self._queued_order: List[int] = []
        self._queued_or_active_ids: Set[int] = set()
        self._running_tasks: Dict[int, asyncio.Task[None]] = {}
        self._active_procs: Dict[int, asyncio.subprocess.Process] = {}
        self._progress_trackers: Dict[int, _JobProgressTracker] = {}
        self._cancelled_jobs: Set[int] = set()
        self._subscribers: Set[asyncio.Queue[Dict[str, Any]]] = set()
        self._dispatcher_task: Optional[asyncio.Task[None]] = None
        self._scheduler_task: Optional[asyncio.Task[None]] = None
        self._shutdown_event = asyncio.Event()
        self._next_auto_sync_at: Optional[datetime] = None

    def get_job_progress(self, job: ScrapeJob) -> JobProgressRead:
        tracker = self._progress_trackers.get(job.id)
        if tracker is not None and job.status == ScrapeJobStatusEnum.RUNNING.value:
            return tracker.to_schema()
        if job.status == ScrapeJobStatusEnum.QUEUED.value:
            pos: Optional[int] = None
            total_queued = len(self._queued_order)
            if job.id in self._queued_order:
                pos = self._queued_order.index(job.id) + 1
            return JobProgressRead(
                phase="queued",
                sync_mode=_normalize_sync_mode(job.sync_mode),
                queue_position=pos,
                queue_total=total_queued if total_queued > 0 else None,
                current_item=(
                    f"Queued #{pos} of {total_queued}"
                    if pos is not None and total_queued > 0
                    else "Waiting in download queue…"
                ),
            )
        return _build_static_progress(job)

    @property
    def next_auto_sync_at(self) -> Optional[datetime]:
        return self._next_auto_sync_at

    def subscribe(self) -> asyncio.Queue[Dict[str, Any]]:
        queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue(maxsize=200)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[Dict[str, Any]]) -> None:
        self._subscribers.discard(queue)

    def _broadcast(self, event_type: str, payload: Dict[str, Any]) -> None:
        message = {"type": event_type, "data": payload}
        stale: List[asyncio.Queue[Dict[str, Any]]] = []
        for sub in list(self._subscribers):
            try:
                sub.put_nowait(message)
            except asyncio.QueueFull:
                stale.append(sub)
        for sub in stale:
            self._subscribers.discard(sub)

    async def start(self) -> None:
        """Recover persisted queue state and boot dispatcher + scheduler loops."""
        self._shutdown_event.clear()
        await self._recover_jobs_on_startup()
        self._dispatcher_task = asyncio.create_task(
            self._dispatcher_loop(), name="trove-download-dispatcher"
        )
        self._scheduler_task = asyncio.create_task(
            self._scheduler_loop(), name="trove-auto-sync-scheduler"
        )

    async def stop(self) -> None:
        """Gracefully shut down background loops and terminate active gallery-dl processes."""
        self._shutdown_event.set()
        for job_id, proc in list(self._active_procs.items()):
            self._cancelled_jobs.add(job_id)
            if proc.returncode is None:
                try:
                    proc.terminate()
                except ProcessLookupError:
                    pass

        for task in [self._dispatcher_task, self._scheduler_task, *self._running_tasks.values()]:
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

        self._running_tasks.clear()
        self._active_procs.clear()
        self._progress_trackers.clear()
        self._queued_order.clear()
        self._queued_or_active_ids.clear()

    async def _recover_jobs_on_startup(self) -> None:
        async with AsyncSessionLocal() as db:
            # Mark any orphaned running jobs from an interrupted container restart as failed
            running_res = await db.execute(
                select(ScrapeJob).where(ScrapeJob.status == ScrapeJobStatusEnum.RUNNING.value)
            )
            for job in running_res.scalars().all():
                job.status = ScrapeJobStatusEnum.FAILED.value
                job.finished_at = utcnow()
                suffix = _format_log_entry("Container restarted while job was running.")
                job.log_output = f"{job.log_output}\n{suffix}".strip()

            # Re-queue pending queued jobs in FIFO order
            queued_res = await db.execute(
                select(ScrapeJob)
                .where(ScrapeJob.status == ScrapeJobStatusEnum.QUEUED.value)
                .order_by(ScrapeJob.created_at.asc())
            )
            queued_ids = [j.id for j in queued_res.scalars().all()]
            await db.commit()

        for job_id in queued_ids:
            self._enqueue_existing_id(job_id)

    def _remove_from_queued_order(self, job_id: int) -> None:
        if job_id in self._queued_order:
            self._queued_order = [jid for jid in self._queued_order if jid != job_id]

    def _enqueue_existing_id(self, job_id: int) -> None:
        if job_id not in self._queued_or_active_ids:
            self._queued_or_active_ids.add(job_id)
            self._queued_order.append(job_id)
            self._queue.put_nowait(job_id)

    async def enqueue_source_sync(
        self,
        db: AsyncSession,
        source_id: int,
        reason: str = "Manual sync",
        sync_mode: Optional[SyncMode] = None,
        max_items: Optional[int] = None,
    ) -> ScrapeJobRead:
        source = (
            await db.execute(
                select(TrackedSource)
                .options(selectinload(TrackedSource.performer))
                .where(TrackedSource.id == source_id)
            )
        ).scalar_one_or_none()
        if source is None:
            raise LookupError("Tracked source not found.")

        # Avoid duplicate active/queued jobs for the exact same source
        existing = (
            await db.execute(
                select(ScrapeJob)
                .options(
                    selectinload(ScrapeJob.performer),
                    selectinload(ScrapeJob.source),
                )
                .where(
                    ScrapeJob.source_id == source.id,
                    ScrapeJob.status.in_(
                        [ScrapeJobStatusEnum.QUEUED.value, ScrapeJobStatusEnum.RUNNING.value]
                    ),
                )
                .order_by(ScrapeJob.created_at.desc())
            )
        ).scalar_one_or_none()
        if existing is not None:
            return serialize_scrape_job(existing)

        normalized_mode = _normalize_sync_mode(sync_mode)
        stored_max_items = None if normalized_mode == "unlimited" else max_items

        initial_log = _format_log_entry(
            f"Queued ({reason}) — {source.performer.name} [{source.platform}] {source.url}"
        )
        job = ScrapeJob(
            performer_id=source.performer_id,
            source_id=source.id,
            status=ScrapeJobStatusEnum.QUEUED.value,
            items_downloaded=0,
            items_deduped=0,
            sync_mode=normalized_mode,
            max_items=stored_max_items,
            log_output=initial_log,
        )
        db.add(job)
        await db.commit()

        loaded = await self._load_job_with_relations(db, job.id)
        self._enqueue_existing_id(job.id)
        serialized = serialize_scrape_job(loaded)
        self._broadcast("job_updated", serialized.model_dump(mode="json"))
        return serialized

    async def enqueue_performer_sync(
        self,
        db: AsyncSession,
        performer_id: int,
        reason: str = "Performer sync",
        sync_mode: Optional[SyncMode] = None,
        max_items: Optional[int] = None,
    ) -> Tuple[List[ScrapeJobRead], int]:
        performer = (
            await db.execute(
                select(Performer)
                .options(selectinload(Performer.tracked_sources))
                .where(Performer.id == performer_id)
            )
        ).scalar_one_or_none()
        if performer is None:
            raise LookupError("Performer not found.")

        active_sources = [s for s in performer.tracked_sources if s.is_active]
        if not active_sources:
            return [], len(performer.tracked_sources)

        created_jobs: List[ScrapeJobRead] = []
        skipped = len(performer.tracked_sources) - len(active_sources)
        for src in active_sources:
            job_read = await self.enqueue_source_sync(
                db,
                src.id,
                reason=reason,
                sync_mode=sync_mode,
                max_items=max_items,
            )
            created_jobs.append(job_read)
        return created_jobs, skipped

    async def enqueue_scheduled_sources(
        self, db: AsyncSession, force: bool = False
    ) -> Tuple[List[ScrapeJobRead], int]:
        runtime = await get_runtime_settings(db, next_auto_sync_at=self._next_auto_sync_at)
        now = utcnow()
        sched_mode, sched_limit, _ = _resolve_effective_sync(
            None, None, runtime.default_sync_mode, runtime.max_items_per_sync
        )
        sched_mode_label = format_sync_mode_label(sched_mode, sched_limit if sched_limit > 0 else None)

        sources = (
            await db.execute(
                select(TrackedSource)
                .options(selectinload(TrackedSource.performer))
                .where(
                    TrackedSource.is_active.is_(True),
                    TrackedSource.auto_sync_enabled.is_(True),
                )
            )
        ).scalars().all()

        jobs: List[ScrapeJobRead] = []
        skipped = 0
        earliest_next_due: Optional[datetime] = None

        for src in sources:
            effective_minutes = src.sync_interval_minutes or runtime.auto_sync_interval_minutes
            cutoff = now - timedelta(minutes=effective_minutes)

            if not force and src.last_synced_at is not None and src.last_synced_at > cutoff:
                skipped += 1
                next_due = src.last_synced_at + timedelta(minutes=effective_minutes)
                if earliest_next_due is None or next_due < earliest_next_due:
                    earliest_next_due = next_due
                continue

            job_read = await self.enqueue_source_sync(
                db,
                src.id,
                reason=(
                    f"Scheduled sync ({effective_minutes}m · {sched_mode_label})"
                    if not force
                    else f"Manual auto-sync batch ({sched_mode_label})"
                ),
                sync_mode=sched_mode,
                max_items=sched_limit if sched_limit > 0 else None,
            )
            jobs.append(job_read)
            next_due = now + timedelta(minutes=effective_minutes)
            if earliest_next_due is None or next_due < earliest_next_due:
                earliest_next_due = next_due

        if runtime.auto_sync_enabled:
            self._next_auto_sync_at = earliest_next_due or (
                now + timedelta(minutes=runtime.auto_sync_interval_minutes)
            )
        else:
            self._next_auto_sync_at = None

        return jobs, skipped

    async def cancel_job(self, db: AsyncSession, job_id: int) -> ScrapeJobRead:
        job = await self._load_job_with_relations(db, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")

        if job.status in (ScrapeJobStatusEnum.COMPLETED.value, ScrapeJobStatusEnum.FAILED.value):
            return serialize_scrape_job(job)

        self._cancelled_jobs.add(job_id)

        proc = self._active_procs.get(job_id)
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
            except ProcessLookupError:
                pass
            return serialize_scrape_job(job)

        # Queued job not yet started: mark cancelled immediately
        job.status = ScrapeJobStatusEnum.FAILED.value
        job.finished_at = utcnow()
        job.log_output = (
            f"{job.log_output}\n{_format_log_entry('Job cancelled by user before start.')}"
        ).strip()
        await db.commit()
        self._queued_or_active_ids.discard(job_id)
        self._remove_from_queued_order(job_id)

        serialized = serialize_scrape_job(job)
        self._broadcast("job_updated", serialized.model_dump(mode="json"))
        return serialized

    async def retry_job(
        self,
        db: AsyncSession,
        job_id: int,
        sync_mode: Optional[SyncMode] = None,
        max_items: Optional[int] = None,
    ) -> ScrapeJobRead:
        job = await self._load_job_with_relations(db, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")
        if job.source_id is None:
            raise ValueError("Cannot retry this job because its tracked source was deleted.")

        if sync_mode is not None:
            effective_mode: Optional[SyncMode] = sync_mode
            effective_max_items = (
                None
                if sync_mode == "unlimited"
                else (max_items if max_items is not None else job.max_items)
            )
        elif max_items is not None:
            if max_items == 0:
                effective_mode = "unlimited"
                effective_max_items = None
            else:
                effective_mode = _normalize_sync_mode(job.sync_mode) or "latest"
                if effective_mode == "unlimited":
                    effective_mode = "latest"
                effective_max_items = max_items
        else:
            effective_mode = _normalize_sync_mode(job.sync_mode)
            effective_max_items = job.max_items

        mode_label = format_sync_mode_label(effective_mode, effective_max_items)
        return await self.enqueue_source_sync(
            db,
            job.source_id,
            reason=f"Retry of job #{job.id} ({mode_label})",
            sync_mode=effective_mode,
            max_items=effective_max_items,
        )

    async def delete_job(self, db: AsyncSession, job_id: int) -> None:
        job = await db.get(ScrapeJob, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")
        if job.status == ScrapeJobStatusEnum.RUNNING.value:
            raise ValueError("Cancel a running job before deleting it.")

        await db.delete(job)
        await db.commit()
        self._queued_or_active_ids.discard(job_id)
        self._remove_from_queued_order(job_id)
        self._progress_trackers.pop(job_id, None)

        # Clean up staged artifacts for this job if still on disk
        cfg = get_settings()
        staging_root = cfg.staging_dir.resolve()
        staging_path = (staging_root / str(job_id)).resolve()
        if staging_path.is_relative_to(staging_root) and staging_path.is_dir():
            shutil.rmtree(staging_path, ignore_errors=True)

        self._broadcast("job_deleted", {"id": job_id})

    async def ingest_job_now(self, db: AsyncSession, job_id: int) -> ScrapeJobRead:
        """Manually run the Phase 4 ingest & deduplication pipeline on a job's staging folder."""
        job = await self._load_job_with_relations(db, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")
        if job.status == ScrapeJobStatusEnum.RUNNING.value:
            raise ValueError("Wait for this job to finish running before triggering manual ingest.")

        log_lines = job.log_output.splitlines() if job.log_output else []

        def _emit(msg: str) -> None:
            formatted = _format_log_entry(msg)
            log_lines.append(formatted)
            self._broadcast(
                "job_log",
                {
                    "id": job_id,
                    "line": formatted,
                    "items_downloaded": job.items_downloaded,
                    "items_deduped": job.items_deduped,
                },
            )

        summary = await ingest_staging_job(
            job_id=job.id,
            performer_id=job.performer_id,
            fallback_platform=job.source.platform if job.source else "other",
            fallback_url=job.source.url if job.source else None,
            source_override=job.source.source_override if job.source else None,
            on_log=_emit,
        )

        job.items_downloaded = job.items_downloaded + summary.items_created
        job.items_deduped = job.items_deduped + summary.total_deduped
        job.log_output = "\n".join(log_lines)[-MAX_STORED_LOG_CHARS:]
        await db.commit()

        loaded = await self._load_job_with_relations(db, job_id)
        assert loaded is not None
        serialized = serialize_scrape_job(loaded)
        self._broadcast("job_updated", serialized.model_dump(mode="json"))
        return serialized

    async def _load_job_with_relations(
        self, db: AsyncSession, job_id: int
    ) -> Optional[ScrapeJob]:
        res = await db.execute(
            select(ScrapeJob)
            .options(selectinload(ScrapeJob.performer), selectinload(ScrapeJob.source))
            .where(ScrapeJob.id == job_id)
        )
        return res.scalar_one_or_none()

    async def _dispatcher_loop(self) -> None:
        while not self._shutdown_event.is_set():
            try:
                job_id = await asyncio.wait_for(self._queue.get(), timeout=1.0)
            except asyncio.TimeoutError:
                continue

            if job_id in self._cancelled_jobs:
                self._cancelled_jobs.discard(job_id)
                self._queued_or_active_ids.discard(job_id)
                self._remove_from_queued_order(job_id)
                continue

            # Wait until concurrency slot opens based on persisted runtime settings
            while not self._shutdown_event.is_set():
                async with AsyncSessionLocal() as db:
                    runtime = await get_runtime_settings(db)
                if len(self._running_tasks) < runtime.max_concurrent_jobs:
                    break
                await asyncio.sleep(0.5)

            if self._shutdown_event.is_set():
                break

            self._remove_from_queued_order(job_id)
            task = asyncio.create_task(
                self._run_job_wrapper(job_id), name=f"trove-job-{job_id}"
            )
            self._running_tasks[job_id] = task

    async def _run_job_wrapper(self, job_id: int) -> None:
        try:
            await self._execute_job(job_id)
        finally:
            self._running_tasks.pop(job_id, None)
            self._active_procs.pop(job_id, None)
            self._progress_trackers.pop(job_id, None)
            self._queued_or_active_ids.discard(job_id)
            self._remove_from_queued_order(job_id)
            self._cancelled_jobs.discard(job_id)
            # Polite delay between jobs when other jobs are waiting
            if not self._queue.empty() and not self._shutdown_event.is_set():
                async with AsyncSessionLocal() as db:
                    runtime = await get_runtime_settings(db)
                if runtime.sleep_between_jobs_sec > 0:
                    await asyncio.sleep(runtime.sleep_between_jobs_sec)

    async def _execute_job(self, job_id: int) -> None:
        cfg = get_settings()
        cfg.ensure_directories()

        async with AsyncSessionLocal() as db:
            job = await self._load_job_with_relations(db, job_id)
            if job is None or job.status != ScrapeJobStatusEnum.QUEUED.value:
                return
            runtime = await get_runtime_settings(db)

            if job.source is None:
                job.status = ScrapeJobStatusEnum.FAILED.value
                job.finished_at = utcnow()
                job.log_output = (
                    f"{job.log_output}\n{_format_log_entry('Tracked source no longer exists.')}"
                ).strip()
                await db.commit()
                self._broadcast("job_updated", serialize_scrape_job(job).model_dump(mode="json"))
                return

            try:
                validated_url = _validate_download_url(job.source.url)
            except ValueError as err:
                job.status = ScrapeJobStatusEnum.FAILED.value
                job.started_at = utcnow()
                job.finished_at = utcnow()
                job.log_output = (
                    f"{job.log_output}\n{_format_log_entry(f'Validation error: {err}')}"
                ).strip()
                await db.commit()
                self._broadcast("job_updated", serialize_scrape_job(job).model_dump(mode="json"))
                return

            staging_dir = (cfg.staging_dir / str(job.id)).resolve()
            staging_dir.mkdir(parents=True, exist_ok=True)
            cfg.tmp_dir.mkdir(parents=True, exist_ok=True)
            archive_path = (cfg.archives_dir / f"{job.source.id}.sqlite3").resolve()
            cookie_path = resolve_cookie_path_for_platform(job.source.platform)
            performer_kw = sanitize_fs_name(job.performer.name, fallback="_Unsorted")
            source_override_kw = (
                sanitize_fs_name(job.source.source_override, fallback="")
                if job.source.source_override
                else None
            )

            sleep_range = f"{runtime.sleep_request_min:g}-{runtime.sleep_request_max:g}"
            args: List[str] = ["gallery-dl"]
            if cfg.gallery_dl_conf_path.is_file():
                args.extend(["--config", str(cfg.gallery_dl_conf_path.resolve())])

            args.extend(
                [
                    "--write-metadata",
                    "--download-archive",
                    str(archive_path),
                    "-D",
                    str(staging_dir),
                    "-o",
                    f"downloader.part-directory={cfg.tmp_dir.resolve()}",
                    "-o",
                    f"extractor.keywords.performer={performer_kw}",
                ]
            )
            if source_override_kw:
                args.extend(
                    ["-o", f"extractor.keywords.source_override={source_override_kw}"]
                )
            args.extend(
                [
                    "--sleep-request",
                    sleep_range,
                    "--sleep",
                    sleep_range,
                    "--verbose",
                ]
            )
            effective_mode, effective_limit, is_override = _resolve_effective_sync(
                job.sync_mode,
                job.max_items,
                runtime.default_sync_mode,
                runtime.max_items_per_sync,
            )
            # Persist resolved mode/limit so job history reflects exact execution settings
            job.sync_mode = effective_mode
            job.max_items = effective_limit if effective_mode != "unlimited" else None

            if cookie_path is not None:
                args.extend(["--cookies", str(cookie_path)])
            if effective_mode == "latest" and effective_limit > 0:
                args.extend(["--range", f"1-{effective_limit}"])
            args.extend(["--", validated_url])

            archive_existing = await asyncio.to_thread(_count_archive_entries, archive_path)
            tracker = _JobProgressTracker(
                phase="downloading",
                sync_mode=effective_mode,
                sync_limit=effective_limit if effective_limit > 0 else None,
                archive_existing_count=archive_existing,
                current_item=(
                    f"Scanning feed for up to {effective_limit} unseen item(s)…"
                    if effective_mode == "backfill" and effective_limit > 0
                    else "Connecting to source…"
                ),
            )
            self._progress_trackers[job_id] = tracker

            job.status = ScrapeJobStatusEnum.RUNNING.value
            job.started_at = utcnow()

            cookie_note = (
                f"Using cookies: /config/cookies/{cookie_path.name}"
                if cookie_path
                else "No cookies.txt configured for this platform (running unauthenticated)"
            )
            folder_note = (
                f"Source folder override: /media/{performer_kw}/{source_override_kw}/"
                if source_override_kw
                else f"Source folder routing: Auto-Detect -> /media/{performer_kw}/<Source>/"
            )
            archive_note = (
                f"Download archive: /config/archives/{job.source.id}.sqlite3 "
                f"({archive_existing} previously archived)"
                if archive_existing is not None
                else f"Download archive: /config/archives/{job.source.id}.sqlite3"
            )
            origin_tag = "[per-run override]" if is_override else "[global setting]"
            if effective_mode == "latest" and effective_limit > 0:
                limit_note = (
                    f"Sync mode: Latest {effective_limit} "
                    f"(--range 1-{effective_limit}, inspects newest feed window) {origin_tag}"
                )
            elif effective_mode == "backfill" and effective_limit > 0:
                limit_note = (
                    f"Sync mode: Backfill {effective_limit} "
                    f"(skips archived items, stops cleanly after {effective_limit} new download(s)) {origin_tag}"
                )
            else:
                limit_note = f"Sync mode: Unlimited {origin_tag}"

            start_lines = [
                _format_log_entry(f"Starting gallery-dl worker for {job.performer.name}"),
                _format_log_entry(
                    f"Config: {cfg.gallery_dl_conf_path.as_posix()}"
                    if cfg.gallery_dl_conf_path.is_file()
                    else "Config: gallery-dl built-in defaults"
                ),
                _format_log_entry(folder_note),
                _format_log_entry(f"Download / staging folder: {staging_dir.as_posix()}"),
                _format_log_entry(archive_note),
                _format_log_entry(limit_note),
                _format_log_entry(f"Request sleep window: {sleep_range}s"),
                _format_log_entry(cookie_note),
            ]
            job.log_output = (f"{job.log_output}\n" + "\n".join(start_lines)).strip()
            await db.commit()

            serialized = serialize_scrape_job(job)
            self._broadcast("job_updated", serialized.model_dump(mode="json"))
            log_buffer: List[str] = job.log_output.splitlines()
            performer_id = job.performer_id
            source_id = job.source.id
            source_platform = job.source.platform
            source_override_val = source_override_kw
            source_url = validated_url

        # Spawn gallery-dl asynchronously (strict argv list, never shell=True)
        try:
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
        except FileNotFoundError:
            await self._finalize_job(
                job_id=job_id,
                source_id=source_id,
                status=ScrapeJobStatusEnum.FAILED.value,
                items_downloaded=0,
                items_deduped=0,
                log_lines=log_buffer
                + [_format_log_entry("Error: gallery-dl executable not found in container PATH.")],
                update_last_synced=False,
            )
            return
        except Exception as err:
            await self._finalize_job(
                job_id=job_id,
                source_id=source_id,
                status=ScrapeJobStatusEnum.FAILED.value,
                items_downloaded=0,
                items_deduped=0,
                log_lines=log_buffer
                + [_format_log_entry(f"Failed to launch gallery-dl: {err}")],
                update_last_synced=False,
            )
            return

        self._active_procs[job_id] = proc
        downloaded_counter = 0
        skipped_counter = 0
        last_flush = asyncio.get_running_loop().time()

        backfill_target: Optional[int] = (
            effective_limit if effective_mode == "backfill" and effective_limit > 0 else None
        )
        backfill_target_reached = False
        backfill_stop_signalled = False
        backfill_stop_task: Optional[asyncio.Task[None]] = None

        async def _trigger_backfill_stop(delay_sec: float) -> None:
            nonlocal backfill_stop_signalled
            try:
                if delay_sec > 0:
                    await asyncio.sleep(delay_sec)
                if backfill_stop_signalled or proc.returncode is not None:
                    return
                backfill_stop_signalled = True
                stop_line = _format_log_entry(
                    f"Reached backfill target of {backfill_target} new file(s) — "
                    "stopping download cleanly and starting ingest…"
                )
                log_buffer.append(stop_line)
                tracker.current_item = (
                    f"Reached {backfill_target} new file(s) — finishing cleanly…"
                )
                self._broadcast(
                    "job_log",
                    {
                        "id": job_id,
                        "line": stop_line,
                        "items_downloaded": downloaded_counter,
                        "items_deduped": skipped_counter,
                        "progress": tracker.to_schema().model_dump(mode="json"),
                    },
                )
                try:
                    proc.send_signal(signal.SIGINT)
                except ProcessLookupError:
                    return
                try:
                    await asyncio.wait_for(proc.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    if proc.returncode is None:
                        try:
                            proc.terminate()
                        except ProcessLookupError:
                            return
                        try:
                            await asyncio.wait_for(proc.wait(), timeout=3.0)
                        except asyncio.TimeoutError:
                            if proc.returncode is None:
                                try:
                                    proc.kill()
                                except ProcessLookupError:
                                    pass
            except asyncio.CancelledError:
                pass

        async def _progress_heartbeat() -> None:
            try:
                while proc.returncode is None and not self._shutdown_event.is_set():
                    await asyncio.sleep(2.0)
                    if proc.returncode is not None:
                        break
                    tracker.bytes_downloaded = await asyncio.to_thread(
                        _measure_staging_bytes, staging_dir, cfg.tmp_dir
                    )
                    self._broadcast(
                        "job_progress",
                        {
                            "id": job_id,
                            "items_downloaded": downloaded_counter,
                            "items_deduped": skipped_counter,
                            "progress": tracker.to_schema().model_dump(mode="json"),
                        },
                    )
            except asyncio.CancelledError:
                pass

        heartbeat_task = asyncio.create_task(
            _progress_heartbeat(), name=f"trove-job-heartbeat-{job_id}"
        )

        assert proc.stdout is not None
        try:
            while True:
                raw = await proc.stdout.readline()
                if not raw:
                    break
                line = _sanitize_log_line(raw.decode("utf-8", errors="replace"))
                if not line:
                    continue

                # gallery-dl prints "# /path/to/file" for archive-skipped files and "/path/to/file" for downloaded files
                stripped = line.strip()
                if stripped.startswith("# ") and str(staging_dir) in stripped:
                    skipped_counter += 1
                    skipped_name = Path(stripped[2:].strip()).name
                    if effective_mode == "backfill":
                        # Do not count archive-skipped files against the backfill new-download target
                        tracker.current_item = (
                            f"Skipped archived ({skipped_counter}) — scanning for unseen…"
                        )
                    else:
                        tracker.record_item(f"Skipped {skipped_name}")
                elif str(staging_dir) in stripped and stripped.endswith(".json"):
                    if (
                        effective_mode != "backfill"
                        and tracker.sidecar_checks < 5
                        and tracker.detected_total_source != "exact"
                    ):
                        tracker.sidecar_checks += 1
                        sidecar_total, sidecar_src = await asyncio.to_thread(
                            _extract_total_from_sidecar, Path(stripped), source_platform
                        )
                        if sidecar_total is not None and sidecar_src is not None:
                            tracker.apply_detected_total(sidecar_total, sidecar_src)

                    # If backfill target was just hit and the trailing .json sidecar flushed, stop right away
                    if backfill_target_reached and not backfill_stop_signalled:
                        if backfill_stop_task and not backfill_stop_task.done():
                            backfill_stop_task.cancel()
                        backfill_stop_task = asyncio.create_task(
                            _trigger_backfill_stop(0.05),
                            name=f"trove-job-backfill-stop-{job_id}",
                        )
                elif str(staging_dir) in stripped:
                    suffix = Path(stripped).suffix.lower()
                    if suffix in MEDIA_EXTENSIONS:
                        downloaded_counter += 1
                        tracker.record_item(Path(stripped).name)
                        if (
                            backfill_target is not None
                            and downloaded_counter >= backfill_target
                            and not backfill_target_reached
                        ):
                            backfill_target_reached = True
                            tracker.current_item = (
                                f"Reached backfill target ({backfill_target} new) — "
                                "flushing metadata…"
                            )
                            backfill_stop_task = asyncio.create_task(
                                _trigger_backfill_stop(0.6),
                                name=f"trove-job-backfill-stop-{job_id}",
                            )
                else:
                    sleep_match = _SLEEP_LOG_RE.search(stripped)
                    if sleep_match:
                        tracker.current_item = (
                            f"Waiting {sleep_match.group(1)}s (rate-limit sleep)…"
                        )
                    elif effective_mode != "backfill":
                        count_match = _COUNT_OF_RE.search(stripped)
                        if count_match:
                            cur_n = int(count_match.group(1))
                            tot_n = int(count_match.group(2))
                            if tot_n >= cur_n > 0 and tot_n >= tracker.items_processed:
                                tracker.apply_detected_total(tot_n, "exact")

                formatted = _format_log_entry(line)
                log_buffer.append(formatted)
                self._broadcast(
                    "job_log",
                    {
                        "id": job_id,
                        "line": formatted,
                        "items_downloaded": downloaded_counter,
                        "items_deduped": skipped_counter,
                        "progress": tracker.to_schema().model_dump(mode="json"),
                    },
                )

                now_loop = asyncio.get_running_loop().time()
                if now_loop - last_flush >= 1.5:
                    last_flush = now_loop
                    tracker.bytes_downloaded = await asyncio.to_thread(
                        _measure_staging_bytes, staging_dir, cfg.tmp_dir
                    )
                    await self._flush_progress(
                        job_id, downloaded_counter, skipped_counter, log_buffer
                    )

            return_code = await proc.wait()
        finally:
            if backfill_stop_task is not None and not backfill_stop_task.done():
                backfill_stop_task.cancel()
                try:
                    await backfill_stop_task
                except asyncio.CancelledError:
                    pass
            if not heartbeat_task.done():
                heartbeat_task.cancel()
                try:
                    await heartbeat_task
                except asyncio.CancelledError:
                    pass

        # Reconcile actual media files present in staging directory
        staged_count = _count_staged_media_files(staging_dir)
        final_downloaded = max(downloaded_counter, staged_count)

        if job_id in self._cancelled_jobs:
            log_buffer.append(_format_log_entry("Job cancelled by user."))
            await self._finalize_job(
                job_id=job_id,
                source_id=source_id,
                status=ScrapeJobStatusEnum.FAILED.value,
                items_downloaded=final_downloaded,
                items_deduped=skipped_counter,
                log_lines=log_buffer,
                update_last_synced=False,
            )
            return

        if return_code == 0 or backfill_target_reached:
            if staged_count > 0:
                tracker.start_ingest(staged_count)
                self._broadcast(
                    "job_progress",
                    {
                        "id": job_id,
                        "items_downloaded": final_downloaded,
                        "items_deduped": skipped_counter,
                        "progress": tracker.to_schema().model_dump(mode="json"),
                    },
                )

            def _emit_ingest_log(msg: str) -> None:
                formatted = _format_log_entry(msg)
                log_buffer.append(formatted)
                self._broadcast(
                    "job_log",
                    {
                        "id": job_id,
                        "line": formatted,
                        "items_downloaded": final_downloaded,
                        "items_deduped": skipped_counter,
                        "progress": tracker.to_schema().model_dump(mode="json"),
                    },
                )

            def _emit_ingest_progress(processed: int, total_files: int, filename: str) -> None:
                tracker.update_ingest(processed, total_files, filename)
                self._broadcast(
                    "job_progress",
                    {
                        "id": job_id,
                        "items_downloaded": final_downloaded,
                        "items_deduped": skipped_counter,
                        "progress": tracker.to_schema().model_dump(mode="json"),
                    },
                )

            ingest_summary = await ingest_staging_job(
                job_id=job_id,
                performer_id=performer_id,
                fallback_platform=source_platform,
                fallback_url=source_url,
                source_override=source_override_val,
                on_log=_emit_ingest_log,
                on_progress=_emit_ingest_progress,
            )

            total_added = ingest_summary.items_created
            total_deduped = skipped_counter + ingest_summary.total_deduped
            log_buffer.append(
                _format_log_entry(
                    f"Completed cleanly — {total_added} new item(s) archived to /media, "
                    f"{total_deduped} skipped/deduped, {ingest_summary.items_upgraded} upgraded."
                )
            )
            await self._finalize_job(
                job_id=job_id,
                source_id=source_id,
                status=ScrapeJobStatusEnum.COMPLETED.value,
                items_downloaded=total_added,
                items_deduped=total_deduped,
                log_lines=log_buffer,
                update_last_synced=True,
            )
        else:
            log_buffer.append(
                _format_log_entry(f"gallery-dl exited with status code {return_code}.")
            )
            await self._finalize_job(
                job_id=job_id,
                source_id=source_id,
                status=ScrapeJobStatusEnum.FAILED.value,
                items_downloaded=final_downloaded,
                items_deduped=skipped_counter,
                log_lines=log_buffer,
                update_last_synced=False,
            )

    async def _flush_progress(
        self,
        job_id: int,
        items_downloaded: int,
        items_deduped: int,
        log_lines: List[str],
    ) -> None:
        text_blob = "\n".join(log_lines)[-MAX_STORED_LOG_CHARS:]
        async with AsyncSessionLocal() as db:
            job = await db.get(ScrapeJob, job_id)
            if job is None:
                return
            job.items_downloaded = items_downloaded
            job.items_deduped = items_deduped
            job.log_output = text_blob
            await db.commit()

    async def _finalize_job(
        self,
        *,
        job_id: int,
        source_id: Optional[int],
        status: str,
        items_downloaded: int,
        items_deduped: int,
        log_lines: List[str],
        update_last_synced: bool,
    ) -> None:
        text_blob = "\n".join(log_lines)[-MAX_STORED_LOG_CHARS:]
        async with AsyncSessionLocal() as db:
            job = await self._load_job_with_relations(db, job_id)
            if job is None:
                return
            job.status = status
            job.items_downloaded = items_downloaded
            job.items_deduped = items_deduped
            job.log_output = text_blob
            job.finished_at = utcnow()

            if update_last_synced and source_id is not None:
                source = await db.get(TrackedSource, source_id)
                if source is not None:
                    source.last_synced_at = utcnow()

            await db.commit()
            self._progress_trackers.pop(job_id, None)
            loaded = await self._load_job_with_relations(db, job_id)
            if loaded is not None:
                self._broadcast(
                    "job_updated", serialize_scrape_job(loaded).model_dump(mode="json")
                )

    async def _scheduler_loop(self) -> None:
        """Background incremental sync loop honoring global and per-source intervals."""
        while not self._shutdown_event.is_set():
            try:
                async with AsyncSessionLocal() as db:
                    runtime = await get_runtime_settings(db)
                    if runtime.auto_sync_enabled:
                        await self.enqueue_scheduled_sources(db, force=False)
                    else:
                        self._next_auto_sync_at = None
            except Exception:
                # Never crash scheduler background loop
                pass

            try:
                await asyncio.wait_for(self._shutdown_event.wait(), timeout=60.0)
            except asyncio.TimeoutError:
                continue


download_manager = DownloadManager()
