"""Local /media library scanner computing SHA-256, pHash, video keyframes, and WebP thumbnails."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import imagehash
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.database import AsyncSessionLocal
from app.models import (
    MediaItem,
    MediaProvenance,
    MediaTypeEnum,
    Performer,
    PlatformEnum,
    Tag,
)
from app.services.verified_dates import (
    resolve_verified_posted_date,
    should_upgrade_posted_date,
)

IMAGE_EXTENSIONS: frozenset[str] = frozenset(
    {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"}
)
VIDEO_EXTENSIONS: frozenset[str] = frozenset({".mp4", ".webm", ".mov", ".m4v", ".mkv"})
ALL_MEDIA_EXTENSIONS: frozenset[str] = IMAGE_EXTENSIONS | VIDEO_EXTENSIONS

IGNORED_DIR_NAMES: frozenset[str] = frozenset(
    {"@eaDir", ".Trash", ".Trash-1000", "#recycle", ".git", "__pycache__"}
)

PLATFORM_FOLDER_MAP: Dict[str, str] = {
    "instagram": PlatformEnum.INSTAGRAM.value,
    "ig": PlatformEnum.INSTAGRAM.value,
    "tiktok": PlatformEnum.TIKTOK.value,
    "tt": PlatformEnum.TIKTOK.value,
    "twitter": PlatformEnum.TWITTER.value,
    "x": PlatformEnum.TWITTER.value,
    "reddit": PlatformEnum.REDDIT.value,
}


@dataclass
class ScanProgress:
    is_running: bool = False
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    target_performer: Optional[str] = None
    files_scanned: int = 0
    files_added: int = 0
    files_skipped: int = 0
    performers_created: int = 0
    thumbs_generated: int = 0
    current_file: Optional[str] = None
    errors: List[str] = field(default_factory=list)


_scan_state = ScanProgress()
_scan_lock = asyncio.Lock()


def get_scan_progress() -> ScanProgress:
    return _scan_state


def _slugify(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.lower().strip()).strip("-") or "performer"


def _normalize_platform(folder_name: Optional[str]) -> str:
    if not folder_name:
        return PlatformEnum.OTHER.value
    cleaned = folder_name.strip().lower()
    return PLATFORM_FOLDER_MAP.get(cleaned, PlatformEnum.OTHER.value)


def _compute_sha256_sync(file_path: Path) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _process_image_sync(
    file_path: Path, thumb_dest: Path
) -> Tuple[Optional[int], Optional[int], Optional[str], bool]:
    """Extract dimensions, compute perceptual hash, and save a 640px WebP thumbnail."""
    thumb_dest.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(file_path) as img:
        normalized = ImageOps.exif_transpose(img)
        width, height = normalized.size
        rgb_img = normalized.convert("RGB")
        phash_str = str(imagehash.phash(rgb_img))

        thumb_created = False
        if not thumb_dest.exists():
            thumb_copy = rgb_img.copy()
            thumb_copy.thumbnail((640, 1280), Image.Resampling.LANCZOS)
            thumb_copy.save(thumb_dest, format="WEBP", quality=82, method=4)
            thumb_created = True

        return width, height, phash_str, thumb_created


async def _run_subprocess(args: List[str], timeout: float = 30.0) -> Tuple[int, bytes, bytes]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        return proc.returncode or 0, stdout, stderr
    except asyncio.TimeoutError:
        proc.kill()
        await proc.communicate()
        raise TimeoutError(f"Subprocess timed out: {args[0]}")


async def _probe_video(file_path: Path) -> Tuple[Optional[int], Optional[int], Optional[float]]:
    """Run ffprobe safely without shell to inspect video dimensions and duration."""
    rc, stdout, _ = await _run_subprocess(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(file_path),
        ],
        timeout=20.0,
    )
    if rc != 0 or not stdout:
        return None, None, None

    try:
        data = json.loads(stdout.decode("utf-8", errors="replace"))
    except json.JSONDecodeError:
        return None, None, None

    width: Optional[int] = None
    height: Optional[int] = None
    duration: Optional[float] = None

    for stream in data.get("streams", []):
        if stream.get("codec_type") == "video":
            w = stream.get("width")
            h = stream.get("height")
            if isinstance(w, int) and isinstance(h, int):
                width, height = w, h
            raw_dur = stream.get("duration")
            if raw_dur is not None:
                try:
                    duration = float(raw_dur)
                except (TypeError, ValueError):
                    pass
            break

    if duration is None:
        raw_fmt_dur = (data.get("format") or {}).get("duration")
        if raw_fmt_dur is not None:
            try:
                duration = float(raw_fmt_dur)
            except (TypeError, ValueError):
                pass

    return width, height, duration


async def _process_video(
    file_path: Path, thumb_dest: Path
) -> Tuple[Optional[int], Optional[int], Optional[float], Optional[str], bool]:
    """Probe video metadata, extract 3 keyframes (15%/50%/85%) for pHash, and save WebP poster."""
    width, height, duration = await _probe_video(file_path)
    thumb_dest.parent.mkdir(parents=True, exist_ok=True)
    thumb_created = False
    frame_hashes: List[str] = []

    fractions = (0.15, 0.50, 0.85)
    timestamps = [
        round(max(0.0, (duration or 0.0) * frac), 2) if duration and duration > 0.5 else 0.0
        for frac in fractions
    ]

    with tempfile.TemporaryDirectory(prefix="trove_kf_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        for idx, ts in enumerate(timestamps):
            frame_file = tmp_path / f"kf_{idx}.jpg"
            rc, _, _ = await _run_subprocess(
                [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{ts:.2f}",
                    "-i",
                    str(file_path),
                    "-frames:v",
                    "1",
                    "-q:v",
                    "3",
                    str(frame_file),
                ],
                timeout=25.0,
            )
            if rc == 0 and frame_file.is_file():
                def _hash_frame(p: Path, save_poster: bool) -> Tuple[str, bool]:
                    with Image.open(p) as frame_img:
                        rgb = frame_img.convert("RGB")
                        h_val = str(imagehash.phash(rgb))
                        wrote = False
                        if save_poster and not thumb_dest.exists():
                            rgb.thumbnail((640, 1280), Image.Resampling.LANCZOS)
                            rgb.save(thumb_dest, format="WEBP", quality=82, method=4)
                            wrote = True
                        return h_val, wrote

                h_val, wrote_poster = await asyncio.to_thread(
                    _hash_frame, frame_file, idx == 0
                )
                frame_hashes.append(h_val)
                if wrote_poster:
                    thumb_created = True

    composite_phash = ":".join(frame_hashes) if frame_hashes else None
    return width, height, duration, composite_phash, thumb_created


def _read_sidecar_metadata(media_file: Path) -> Dict[str, Any]:
    """Read optional gallery-dl .json sidecar if present next to the media file."""
    candidates = [
        media_file.with_name(f"{media_file.name}.json"),
        media_file.with_suffix(".json"),
    ]
    for sidecar in candidates:
        if sidecar.is_file() and sidecar.stat().st_size <= 2 * 1024 * 1024:
            try:
                data = json.loads(sidecar.read_text(encoding="utf-8", errors="replace"))
                if isinstance(data, dict):
                    return data
            except (OSError, json.JSONDecodeError):
                continue
    return {}


def _parse_sidecar_datetime(raw: Any) -> Optional[datetime]:
    if not raw:
        return None
    if isinstance(raw, (int, float)):
        try:
            return datetime.fromtimestamp(float(raw), tz=timezone.utc)
        except (OSError, ValueError, OverflowError):
            return None
    if isinstance(raw, str):
        cleaned = raw.strip().replace("Z", "+00:00")
        try:
            parsed = datetime.fromisoformat(cleaned)
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


async def _get_or_create_performer(
    db: AsyncSession, folder_name: str
) -> Tuple[Performer, bool]:
    slug = _slugify(folder_name)
    existing = await db.scalar(
        select(Performer).where(
            (Performer.slug == slug) | (Performer.name == folder_name)
        )
    )
    if existing is not None:
        return existing, False

    performer = Performer(
        name=folder_name,
        slug=slug,
        aliases=[],
        metadata_json={},
    )
    db.add(performer)
    await db.flush()
    return performer, True


async def _get_or_create_tag(db: AsyncSession, tag_name: str) -> Tag:
    normalized = tag_name.strip().lower()
    existing = await db.scalar(select(Tag).where(Tag.name == normalized))
    if existing is not None:
        return existing
    namespace = normalized.split(":", 1)[0] if ":" in normalized else None
    tag = Tag(name=normalized, namespace=namespace)
    db.add(tag)
    await db.flush()
    return tag


def _discover_media_files(
    media_root: Path, performer_folder: Optional[str] = None
) -> List[Tuple[str, str, Path]]:
    """Walk /media/<Performer>/<Platform>/ and return (performer_name, platform, abs_path)."""
    resolved_root = media_root.resolve()
    if not resolved_root.exists():
        return []

    discovered: List[Tuple[str, str, Path]] = []

    if performer_folder:
        candidate_dir = (resolved_root / performer_folder).resolve()
        if not candidate_dir.is_relative_to(resolved_root) or not candidate_dir.is_dir():
            return []
        performer_dirs = [candidate_dir]
    else:
        performer_dirs = sorted(
            [
                entry
                for entry in resolved_root.iterdir()
                if entry.is_dir()
                and not entry.name.startswith(".")
                and entry.name not in IGNORED_DIR_NAMES
            ],
            key=lambda p: p.name.lower(),
        )

    for perf_dir in performer_dirs:
        performer_name = perf_dir.name
        for path in sorted(perf_dir.rglob("*")):
            if not path.is_file():
                continue
            if any(
                part.startswith(".") or part in IGNORED_DIR_NAMES
                for part in path.relative_to(resolved_root).parts
            ):
                continue

            resolved_file = path.resolve()
            if not resolved_file.is_relative_to(resolved_root):
                continue

            if resolved_file.suffix.lower() not in ALL_MEDIA_EXTENSIONS:
                continue

            rel_under_perf = path.relative_to(perf_dir)
            platform_folder = (
                rel_under_perf.parts[0] if len(rel_under_perf.parts) > 1 else None
            )
            discovered.append(
                (performer_name, _normalize_platform(platform_folder), resolved_file)
            )

    return discovered


async def run_local_scan(performer_folder: Optional[str] = None) -> ScanProgress:
    """Scan /media/<Performer>/<Platform>/ and register new files + thumbnails into SQLite."""
    async with _scan_lock:
        settings = get_settings()
        settings.ensure_directories()

        _scan_state.is_running = True
        _scan_state.started_at = datetime.now(timezone.utc)
        _scan_state.finished_at = None
        _scan_state.target_performer = performer_folder
        _scan_state.files_scanned = 0
        _scan_state.files_added = 0
        _scan_state.files_skipped = 0
        _scan_state.performers_created = 0
        _scan_state.thumbs_generated = 0
        _scan_state.current_file = None
        _scan_state.errors = []

        media_root = settings.media_dir.resolve()
        thumbs_root = settings.thumbs_dir.resolve()

        try:
            files = await asyncio.to_thread(
                _discover_media_files, media_root, performer_folder
            )

            async with AsyncSessionLocal() as db:
                performer_cache: Dict[str, Performer] = {}

                for performer_name, platform, abs_path in files:
                    rel_path = abs_path.relative_to(media_root).as_posix()
                    _scan_state.files_scanned += 1
                    _scan_state.current_file = rel_path

                    try:
                        existing_item = (
                            await db.execute(
                                select(MediaItem)
                                .options(selectinload(MediaItem.provenance))
                                .where(MediaItem.file_path == rel_path)
                            )
                        ).scalar_one_or_none()
                        if existing_item is not None:
                            # Backfill verified posting date or source on already-indexed items
                            if (
                                existing_item.original_posted_at is None
                                or existing_item.posted_date_source is None
                            ):
                                sidecar = await asyncio.to_thread(
                                    _read_sidecar_metadata, abs_path
                                )
                                prov_post_id = next(
                                    (p.post_id for p in existing_item.provenance if p.post_id),
                                    None,
                                )
                                prov_posted_at = next(
                                    (p.posted_at for p in existing_item.provenance if p.posted_at),
                                    None,
                                )
                                eff_platform = (
                                    existing_item.primary_platform
                                    if existing_item.primary_platform != PlatformEnum.OTHER.value
                                    else platform
                                )
                                verified_dt, verified_src = await resolve_verified_posted_date(
                                    abs_path,
                                    platform=eff_platform,
                                    sidecar=sidecar,
                                    post_id=prov_post_id,
                                    is_video=(
                                        existing_item.media_type == MediaTypeEnum.VIDEO.value
                                    ),
                                )
                                if verified_dt is None and prov_posted_at is not None:
                                    verified_dt = prov_posted_at
                                    verified_src = "sidecar"

                                changed = False
                                if verified_dt is not None and should_upgrade_posted_date(
                                    existing_item.original_posted_at,
                                    existing_item.posted_date_source,
                                    verified_dt,
                                    verified_src,
                                ):
                                    existing_item.original_posted_at = verified_dt
                                    existing_item.posted_date_source = verified_src
                                    changed = True
                                elif (
                                    existing_item.original_posted_at is not None
                                    and existing_item.posted_date_source is None
                                ):
                                    existing_item.posted_date_source = (
                                        verified_src or "sidecar"
                                    )
                                    changed = True

                                if changed:
                                    await db.commit()

                            _scan_state.files_skipped += 1
                            continue

                        performer = performer_cache.get(performer_name)
                        if performer is None:
                            performer, created = await _get_or_create_performer(
                                db, performer_name
                            )
                            performer_cache[performer_name] = performer
                            if created:
                                _scan_state.performers_created += 1

                        sha256 = await asyncio.to_thread(_compute_sha256_sync, abs_path)
                        file_size = abs_path.stat().st_size
                        ext = abs_path.suffix.lower()
                        is_video = ext in VIDEO_EXTENSIONS

                        thumb_rel = Path(performer.slug) / f"{sha256[:16]}.webp"
                        thumb_dest = (thumbs_root / thumb_rel).resolve()
                        if not thumb_dest.is_relative_to(thumbs_root):
                            raise ValueError("Resolved thumbnail path escaped thumbs root.")

                        width: Optional[int] = None
                        height: Optional[int] = None
                        duration_sec: Optional[float] = None
                        phash_val: Optional[str] = None
                        thumb_created = False

                        if is_video:
                            (
                                width,
                                height,
                                duration_sec,
                                phash_val,
                                thumb_created,
                            ) = await _process_video(abs_path, thumb_dest)
                        else:
                            (
                                width,
                                height,
                                phash_val,
                                thumb_created,
                            ) = await asyncio.to_thread(
                                _process_image_sync, abs_path, thumb_dest
                            )

                        if thumb_created:
                            _scan_state.thumbs_generated += 1

                        sidecar = await asyncio.to_thread(_read_sidecar_metadata, abs_path)
                        posted_at, posted_date_source = await resolve_verified_posted_date(
                            abs_path,
                            platform=platform,
                            sidecar=sidecar,
                            is_video=is_video,
                        )

                        media_item = MediaItem(
                            performer_id=performer.id,
                            file_path=rel_path,
                            thumb_path=thumb_rel.as_posix() if thumb_dest.exists() else None,
                            media_type=(
                                MediaTypeEnum.VIDEO.value
                                if is_video
                                else MediaTypeEnum.IMAGE.value
                            ),
                            primary_platform=platform,
                            width=width,
                            height=height,
                            file_size=file_size,
                            duration_sec=duration_sec,
                            sha256=sha256,
                            phash=phash_val,
                            original_posted_at=posted_at,
                            posted_date_source=posted_date_source,
                        )

                        platform_tag = await _get_or_create_tag(
                            db, f"platform:{platform}"
                        )
                        media_item.tags.append(platform_tag)

                        subreddit = sidecar.get("subreddit")
                        if isinstance(subreddit, str) and subreddit.strip():
                            sub_tag = await _get_or_create_tag(
                                db, f"sub:{subreddit.strip().lower()}"
                            )
                            media_item.tags.append(sub_tag)

                        db.add(media_item)
                        await db.flush()

                        source_url = (
                            sidecar.get("post_url")
                            or sidecar.get("url")
                            or sidecar.get("webpage_url")
                        )
                        if isinstance(source_url, str) and source_url.startswith(
                            ("http://", "https://")
                        ):
                            db.add(
                                MediaProvenance(
                                    media_item_id=media_item.id,
                                    platform=platform,
                                    source_url=source_url[:2048],
                                    post_id=(
                                        str(sidecar.get("post_id") or sidecar.get("id"))[:256]
                                        if (sidecar.get("post_id") or sidecar.get("id"))
                                        else None
                                    ),
                                    post_title=(
                                        str(sidecar.get("title"))[:512]
                                        if sidecar.get("title")
                                        else None
                                    ),
                                    post_caption=(
                                        str(sidecar.get("description") or sidecar.get("content"))
                                        if (
                                            sidecar.get("description")
                                            or sidecar.get("content")
                                        )
                                        else None
                                    ),
                                    posted_at=posted_at,
                                    subreddit=(
                                        subreddit.strip()[:128]
                                        if isinstance(subreddit, str) and subreddit.strip()
                                        else None
                                    ),
                                )
                            )

                        await db.commit()
                        _scan_state.files_added += 1
                    except Exception as item_exc:
                        await db.rollback()
                        if len(_scan_state.errors) < 50:
                            _scan_state.errors.append(f"{rel_path}: {item_exc}")
        finally:
            _scan_state.is_running = False
            _scan_state.current_file = None
            _scan_state.finished_at = datetime.now(timezone.utc)

        return _scan_state
