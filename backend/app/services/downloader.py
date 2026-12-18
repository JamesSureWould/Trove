"""Async gallery-dl background job queue, SSE event broker, and incremental scheduler."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import shutil
import socket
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
from app.schemas import JobDiagnosticCode, ScrapeJobRead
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


def extract_progress_message(status: str, log_output: str) -> Optional[str]:
    if not log_output:
        if status == ScrapeJobStatusEnum.QUEUED.value:
            return "Waiting in download queue…"
        return None
    lines = [line.strip() for line in log_output.splitlines() if line.strip()]
    if not lines:
        return None
    return lines[-1][:240]


def serialize_scrape_job(job: ScrapeJob) -> ScrapeJobRead:
    cfg = get_settings()
    diag_code, diag_hint = analyze_job_diagnostics(job.status, job.log_output)
    staging_path = str((cfg.staging_dir / str(job.id)).as_posix())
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
        log_output=job.log_output,
        staging_path=staging_path,
        diagnostic_code=diag_code,
        diagnostic_hint=diag_hint,
        progress_message=extract_progress_message(job.status, job.log_output),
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
        self._queued_or_active_ids: Set[int] = set()
        self._running_tasks: Dict[int, asyncio.Task[None]] = {}
        self._active_procs: Dict[int, asyncio.subprocess.Process] = {}
        self._cancelled_jobs: Set[int] = set()
        self._subscribers: Set[asyncio.Queue[Dict[str, Any]]] = set()
        self._dispatcher_task: Optional[asyncio.Task[None]] = None
        self._scheduler_task: Optional[asyncio.Task[None]] = None
        self._shutdown_event = asyncio.Event()
        self._next_auto_sync_at: Optional[datetime] = None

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

    def _enqueue_existing_id(self, job_id: int) -> None:
        if job_id not in self._queued_or_active_ids:
            self._queued_or_active_ids.add(job_id)
            self._queue.put_nowait(job_id)

    async def enqueue_source_sync(
        self, db: AsyncSession, source_id: int, reason: str = "Manual sync"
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

        initial_log = _format_log_entry(
            f"Queued ({reason}) — {source.performer.name} [{source.platform}] {source.url}"
        )
        job = ScrapeJob(
            performer_id=source.performer_id,
            source_id=source.id,
            status=ScrapeJobStatusEnum.QUEUED.value,
            items_downloaded=0,
            items_deduped=0,
            log_output=initial_log,
        )
        db.add(job)
        await db.commit()

        loaded = await self._load_job_with_relations(db, job.id)
        serialized = serialize_scrape_job(loaded)
        self._enqueue_existing_id(job.id)
        self._broadcast("job_updated", serialized.model_dump(mode="json"))
        return serialized

    async def enqueue_performer_sync(
        self, db: AsyncSession, performer_id: int, reason: str = "Performer sync"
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
            job_read = await self.enqueue_source_sync(db, src.id, reason=reason)
            created_jobs.append(job_read)
        return created_jobs, skipped

    async def enqueue_scheduled_sources(
        self, db: AsyncSession, force: bool = False
    ) -> Tuple[List[ScrapeJobRead], int]:
        runtime = await get_runtime_settings(db, next_auto_sync_at=self._next_auto_sync_at)
        now = utcnow()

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
                    f"Scheduled sync ({effective_minutes}m)"
                    if not force
                    else "Manual auto-sync batch"
                ),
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

        serialized = serialize_scrape_job(job)
        self._broadcast("job_updated", serialized.model_dump(mode="json"))
        return serialized

    async def retry_job(self, db: AsyncSession, job_id: int) -> ScrapeJobRead:
        job = await self._load_job_with_relations(db, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")
        if job.source_id is None:
            raise ValueError("Cannot retry this job because its tracked source was deleted.")
        return await self.enqueue_source_sync(db, job.source_id, reason=f"Retry of job #{job.id}")

    async def delete_job(self, db: AsyncSession, job_id: int) -> None:
        job = await db.get(ScrapeJob, job_id)
        if job is None:
            raise LookupError("Scrape job not found.")
        if job.status == ScrapeJobStatusEnum.RUNNING.value:
            raise ValueError("Cancel a running job before deleting it.")

        await db.delete(job)
        await db.commit()
        self._queued_or_active_ids.discard(job_id)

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
            self._queued_or_active_ids.discard(job_id)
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
            if cookie_path is not None:
                args.extend(["--cookies", str(cookie_path)])
            if runtime.max_items_per_sync > 0:
                args.extend(["--range", f"1-{runtime.max_items_per_sync}"])
            args.extend(["--", validated_url])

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
            start_lines = [
                _format_log_entry(f"Starting gallery-dl worker for {job.performer.name}"),
                _format_log_entry(
                    f"Config: {cfg.gallery_dl_conf_path.as_posix()}"
                    if cfg.gallery_dl_conf_path.is_file()
                    else "Config: gallery-dl built-in defaults"
                ),
                _format_log_entry(folder_note),
                _format_log_entry(f"Staging directory: /config/staging/{job.id}"),
                _format_log_entry(f"Download archive: /config/archives/{job.source.id}.sqlite3"),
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

        assert proc.stdout is not None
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
            elif str(staging_dir) in stripped and not stripped.endswith(".json"):
                suffix = Path(stripped).suffix.lower()
                if suffix in MEDIA_EXTENSIONS:
                    downloaded_counter += 1

            formatted = _format_log_entry(line)
            log_buffer.append(formatted)
            self._broadcast(
                "job_log",
                {
                    "id": job_id,
                    "line": formatted,
                    "items_downloaded": downloaded_counter,
                    "items_deduped": skipped_counter,
                },
            )

            now_loop = asyncio.get_running_loop().time()
            if now_loop - last_flush >= 1.5:
                last_flush = now_loop
                await self._flush_progress(
                    job_id, downloaded_counter, skipped_counter, log_buffer
                )

        return_code = await proc.wait()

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

        if return_code == 0:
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
                    },
                )

            ingest_summary = await ingest_staging_job(
                job_id=job_id,
                performer_id=performer_id,
                fallback_platform=source_platform,
                fallback_url=source_url,
                source_override=source_override_val,
                on_log=_emit_ingest_log,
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
