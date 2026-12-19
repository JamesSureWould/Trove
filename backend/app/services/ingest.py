"""Staging ingest pipeline, two-tier deduplication, provenance merging, and auto-tagging."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import imagehash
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
from app.services.scanner import (
    ALL_MEDIA_EXTENSIONS,
    VIDEO_EXTENSIONS,
    _compute_sha256_sync,
    _get_or_create_tag,
    _process_image_sync,
    _process_video,
)
from app.services.settings_service import get_runtime_settings
from app.services.verified_dates import (
    decode_platform_id_timestamp,
    extract_date_from_sidecar,
    resolve_verified_posted_date,
    should_upgrade_posted_date,
)

# Priority 1 = Primary sources, Priority 2 = Aggregators
PRIMARY_PLATFORMS: frozenset[str] = frozenset(
    {
        PlatformEnum.INSTAGRAM.value,
        PlatformEnum.TIKTOK.value,
        PlatformEnum.TWITTER.value,
    }
)

PLATFORM_FOLDER_LABELS: Dict[str, str] = {
    PlatformEnum.INSTAGRAM.value: "Instagram",
    PlatformEnum.TIKTOK.value: "TikTok",
    PlatformEnum.TWITTER.value: "X",
    "onlyfans": "OnlyFans",
    "fansly": "Fansly",
    PlatformEnum.REDDIT.value: "Gallery",
    PlatformEnum.OTHER.value: "Gallery",
}

EXTRACTOR_TO_PLATFORM: Dict[str, str] = {
    "instagram": PlatformEnum.INSTAGRAM.value,
    "ig": PlatformEnum.INSTAGRAM.value,
    "tiktok": PlatformEnum.TIKTOK.value,
    "twitter": PlatformEnum.TWITTER.value,
    "x": PlatformEnum.TWITTER.value,
    "reddit": PlatformEnum.REDDIT.value,
    "imgur": PlatformEnum.OTHER.value,
    "redgifs": PlatformEnum.OTHER.value,
    "gfycat": PlatformEnum.OTHER.value,
}

VIDEO_DURATION_TOLERANCE_SEC = 1.5
_HASHTAG_RE = re.compile(r"(?<![\w&/])#([A-Za-z0-9_]{2,48})")
_UNSAFE_FS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


@dataclass
class SidecarMetadata:
    platform: str
    raw_extractor: Optional[str] = None
    source_url: Optional[str] = None
    post_id: Optional[str] = None
    post_title: Optional[str] = None
    post_caption: Optional[str] = None
    posted_at: Optional[datetime] = None
    posted_date_source: Optional[str] = None
    subreddit: Optional[str] = None
    hashtags: List[str] = field(default_factory=list)


@dataclass
class IngestSummary:
    files_found: int = 0
    items_created: int = 0
    items_deduped_exact: int = 0
    items_deduped_phash: int = 0
    items_upgraded: int = 0
    provenance_merged: int = 0
    errors: List[str] = field(default_factory=list)

    @property
    def total_deduped(self) -> int:
        return self.items_deduped_exact + self.items_deduped_phash


def platform_priority(platform: str) -> int:
    """Return 1 for Primary platforms (IG/TikTok/Twitter) and 2 for Aggregators (Reddit/Other)."""
    return 1 if platform in PRIMARY_PLATFORMS else 2


def sanitize_fs_name(value: str, fallback: str = "Unknown") -> str:
    """Create a clean, human-readable filesystem directory or file stem safe on Unraid/SMB."""
    cleaned = _UNSAFE_FS_RE.sub(" ", (value or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:160]


def extract_source_folder_from_path(file_path: str) -> Optional[str]:
    """Extract <Source> from a relative media path '<Performer>/<Source>/<filename>'."""
    parts = [p for p in file_path.replace("\\", "/").lstrip("/").split("/") if p]
    if len(parts) >= 3:
        return parts[1]
    return None


def folder_to_primary_platform(folder_name: str) -> str:
    """Map a human-readable destination folder name to a normalized PlatformEnum value."""
    lower = (folder_name or "").strip().lower()
    if lower in ("instagram", "ig"):
        return PlatformEnum.INSTAGRAM.value
    if lower == "tiktok":
        return PlatformEnum.TIKTOK.value
    if lower in ("x", "twitter"):
        return PlatformEnum.TWITTER.value
    if lower == "reddit":
        return PlatformEnum.REDDIT.value
    return PlatformEnum.OTHER.value


def resolve_destination_folder(
    platform: str,
    *,
    source_override: Optional[str] = None,
    existing_primary_folder: Optional[str] = None,
    raw_extractor: Optional[str] = None,
) -> str:
    """Resolve destination folder inside /media/<Performer>/<Source>/ by priority:
    1. Manual source_override (if set on the tracked source)
    2. Matched existing primary file's folder (for reposts from Reddit/Imgur/Redgifs)
    3. Detected native platform (Instagram, TikTok, X, OnlyFans, Fansly)
    4. Default fallback: Gallery
    """
    if source_override and source_override.strip():
        return sanitize_fs_name(source_override, fallback="Gallery")

    if existing_primary_folder and existing_primary_folder.strip():
        return sanitize_fs_name(existing_primary_folder, fallback="Gallery")

    raw_lower = (raw_extractor or "").strip().lower()
    if raw_lower.startswith("onlyfans"):
        return "OnlyFans"
    if raw_lower.startswith("fansly"):
        return "Fansly"

    if platform == PlatformEnum.INSTAGRAM.value:
        return "Instagram"
    if platform == PlatformEnum.TIKTOK.value:
        return "TikTok"
    if platform == PlatformEnum.TWITTER.value:
        return "X"

    return "Gallery"


def normalize_platform_name(raw: Optional[str], fallback: str = PlatformEnum.OTHER.value) -> str:
    if not raw:
        return fallback
    cleaned = raw.strip().lower()
    if cleaned in EXTRACTOR_TO_PLATFORM:
        return EXTRACTOR_TO_PLATFORM[cleaned]
    for key, mapped in EXTRACTOR_TO_PLATFORM.items():
        if cleaned.startswith(key):
            return mapped
    return fallback


def parse_timestamp(raw: Any) -> Optional[datetime]:
    """Parse ISO strings, gallery-dl timestamps, or Unix timestamps (sec/ms) into UTC."""
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        ts = float(raw)
        if ts > 1e12:  # Milliseconds
            ts /= 1000.0
        try:
            return datetime.fromtimestamp(ts, tz=timezone.utc)
        except (OSError, ValueError, OverflowError):
            return None
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        if text.isdigit():
            return parse_timestamp(int(text))
        iso = text.replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(iso)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M:%S", "%a %b %d %H:%M:%S %z %Y"):
            try:
                dt = datetime.strptime(text, fmt)
                return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
            except ValueError:
                continue
    return None


def _clean_text(raw: Any, max_len: int) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    cleaned = re.sub(r"\r\n?", "\n", raw).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def _extract_hashtags(sidecar: Dict[str, Any], *text_fields: Optional[str]) -> List[str]:
    found: List[str] = []
    seen: set[str] = set()

    def _add(raw_tag: str) -> None:
        token = raw_tag.strip().lstrip("#").lower()
        token = re.sub(r"[^a-z0-9_-]+", "-", token).strip("-_")
        if not token or len(token) < 2 or len(token) > 48 or token.isdigit():
            return
        if token not in seen:
            seen.add(token)
            found.append(token)

    for key in ("hashtags", "tags", "challenges", "labels"):
        val = sidecar.get(key)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, str):
                    _add(entry)
                elif isinstance(entry, dict):
                    name = entry.get("name") or entry.get("title") or entry.get("tag")
                    if isinstance(name, str):
                        _add(name)
        elif isinstance(val, str):
            for part in re.split(r"[\s,;]+", val):
                if part:
                    _add(part)

    for text in text_fields:
        if not text:
            continue
        for match in _HASHTAG_RE.findall(text):
            _add(match)

    return found[:25]


def _extract_source_url(
    sidecar: Dict[str, Any],
    platform: str,
    post_id: Optional[str],
    fallback_url: Optional[str],
) -> Optional[str]:
    permalink = sidecar.get("permalink")
    if isinstance(permalink, str) and permalink.strip():
        p = permalink.strip()
        if p.startswith("/"):
            return f"https://www.reddit.com{p}"[:2048]
        if p.startswith(("http://", "https://")):
            return p[:2048]

    for key in ("post_url", "tweet_url", "webpage_url", "source_url"):
        val = sidecar.get(key)
        if isinstance(val, str) and val.strip().startswith(("http://", "https://")):
            return val.strip()[:2048]

    # Reconstruct canonical post URLs when gallery-dl only includes shortcode/tweet_id
    if platform == PlatformEnum.INSTAGRAM.value:
        shortcode = sidecar.get("post_shortcode") or sidecar.get("shortcode") or post_id
        if isinstance(shortcode, str) and shortcode.strip():
            return f"https://www.instagram.com/p/{shortcode.strip()}/"

    if platform == PlatformEnum.TWITTER.value and post_id:
        author = sidecar.get("author")
        username = (
            author.get("name")
            if isinstance(author, dict)
            else sidecar.get("username") or sidecar.get("user")
        )
        if isinstance(username, str) and username.strip():
            return f"https://x.com/{username.strip().lstrip('@')}/status/{post_id}"
        return f"https://x.com/i/web/status/{post_id}"

    if platform == PlatformEnum.TIKTOK.value and post_id:
        author = sidecar.get("author")
        username = (
            author.get("uniqueId") or author.get("name")
            if isinstance(author, dict)
            else sidecar.get("username")
        )
        if isinstance(username, str) and username.strip():
            return f"https://www.tiktok.com/@{username.strip().lstrip('@')}/video/{post_id}"

    raw_url = sidecar.get("url")
    if isinstance(raw_url, str) and raw_url.strip().startswith(("http://", "https://")):
        return raw_url.strip()[:2048]

    if fallback_url and fallback_url.startswith(("http://", "https://")):
        return fallback_url[:2048]

    return None


def parse_gallery_dl_sidecar(
    media_file: Path,
    fallback_platform: str = PlatformEnum.OTHER.value,
    fallback_url: Optional[str] = None,
) -> Tuple[SidecarMetadata, Optional[Path]]:
    """Locate and parse a gallery-dl .json metadata sidecar adjacent to media_file."""
    sidecar_path: Optional[Path] = None
    raw_data: Dict[str, Any] = {}

    for candidate in (
        media_file.with_name(f"{media_file.name}.json"),
        media_file.with_suffix(".json"),
    ):
        if candidate.is_file() and candidate.stat().st_size <= 4 * 1024 * 1024:
            try:
                loaded = json.loads(candidate.read_text(encoding="utf-8", errors="replace"))
                if isinstance(loaded, dict):
                    raw_data = loaded
                    sidecar_path = candidate
                    break
            except (OSError, json.JSONDecodeError):
                continue

    raw_extractor_val = raw_data.get("category") or raw_data.get("extractor")
    raw_extractor = str(raw_extractor_val).strip().lower() if raw_extractor_val else None
    platform = normalize_platform_name(
        raw_extractor,
        fallback=fallback_platform,
    )

    raw_post_id = (
        raw_data.get("post_id")
        or raw_data.get("shortcode")
        or raw_data.get("tweet_id")
        or raw_data.get("submission_id")
        or raw_data.get("aweme_id")
        or raw_data.get("id")
    )
    post_id = str(raw_post_id).strip()[:256] if raw_post_id is not None and str(raw_post_id).strip() else None

    posted_at: Optional[datetime] = extract_date_from_sidecar(raw_data)
    posted_date_source: Optional[str] = "sidecar" if posted_at is not None else None
    if posted_at is None:
        id_dt = decode_platform_id_timestamp(
            platform,
            post_id=post_id,
            sidecar=raw_data,
            filename=media_file.name,
        )
        if id_dt is not None:
            posted_at = id_dt
            posted_date_source = "platform_id"

    raw_sub = raw_data.get("subreddit") or raw_data.get("subreddit_name_prefixed")
    subreddit: Optional[str] = None
    if isinstance(raw_sub, str) and raw_sub.strip():
        subreddit = raw_sub.strip().removeprefix("r/").removeprefix("/r/").strip()[:128] or None

    post_title = _clean_text(
        raw_data.get("title") or raw_data.get("post_title") or raw_data.get("headline"),
        max_len=512,
    )
    post_caption = _clean_text(
        raw_data.get("description")
        or raw_data.get("caption")
        or raw_data.get("content")
        or raw_data.get("selftext")
        or raw_data.get("text")
        or raw_data.get("desc"),
        max_len=4000,
    )
    if post_caption and post_title and post_caption == post_title:
        post_caption = None

    source_url = _extract_source_url(raw_data, platform, post_id, fallback_url)
    hashtags = _extract_hashtags(raw_data, post_title, post_caption)

    return (
        SidecarMetadata(
            platform=platform,
            raw_extractor=raw_extractor,
            source_url=source_url,
            post_id=post_id,
            post_title=post_title,
            post_caption=post_caption,
            posted_at=posted_at,
            posted_date_source=posted_date_source,
            subreddit=subreddit,
            hashtags=hashtags,
        ),
        sidecar_path,
    )


def build_auto_tags(meta: SidecarMetadata) -> List[str]:
    """Convert platform, subreddit, and scraped hashtags into namespaced tags."""
    tags: List[str] = [f"platform:{meta.platform}"]
    if meta.subreddit:
        sub_slug = re.sub(r"[^a-z0-9_-]+", "", meta.subreddit.lower())
        if sub_slug:
            tags.append(f"sub:{sub_slug}")
    for h in meta.hashtags:
        tags.append(f"tag:{h}")
    # Preserve order while deduplicating
    seen: set[str] = set()
    unique: List[str] = []
    for t in tags:
        if t not in seen:
            seen.add(t)
            unique.append(t)
    return unique


def phash_hamming_distance(hash_a: Optional[str], hash_b: Optional[str]) -> Optional[int]:
    """Compute Hamming distance between two 64-bit hex imagehash strings."""
    if not hash_a or not hash_b:
        return None
    try:
        return int(imagehash.hex_to_hash(hash_a) - imagehash.hex_to_hash(hash_b))
    except Exception:
        return None


def video_phash_matches(
    composite_a: Optional[str],
    composite_b: Optional[str],
    duration_a: Optional[float],
    duration_b: Optional[float],
    threshold: int,
) -> Optional[float]:
    """
    Compare 3-keyframe video pHashes ("h1:h2:h3") when durations are within +/-1.5s.
    Returns mean Hamming distance if matched, else None.
    """
    if not composite_a or not composite_b:
        return None
    if duration_a is not None and duration_b is not None:
        if abs(duration_a - duration_b) > VIDEO_DURATION_TOLERANCE_SEC:
            return None

    parts_a = [p for p in composite_a.split(":") if p]
    parts_b = [p for p in composite_b.split(":") if p]
    pairs = min(len(parts_a), len(parts_b))
    if pairs == 0:
        return None

    distances: List[int] = []
    for idx in range(pairs):
        dist = phash_hamming_distance(parts_a[idx], parts_b[idx])
        if dist is not None:
            distances.append(dist)

    if not distances:
        return None

    within = sum(1 for d in distances if d <= threshold)
    required = 2 if len(distances) >= 3 else len(distances)
    avg_dist = sum(distances) / len(distances)
    if within >= required and avg_dist <= threshold:
        return avg_dist
    return None


def should_replace_existing(
    existing: MediaItem,
    incoming_platform: str,
    incoming_width: Optional[int],
    incoming_height: Optional[int],
    incoming_size: int,
) -> Tuple[bool, str]:
    """
    Decide whether an incoming duplicate should replace the existing file on disk.
    Primary sources (IG/TikTok/Twitter) beat Aggregators (Reddit/Other).
    Within the same priority tier, higher pixel resolution (or larger file size on tie) wins.
    """
    existing_prio = platform_priority(existing.primary_platform)
    incoming_prio = platform_priority(incoming_platform)

    if incoming_prio < existing_prio:
        return True, f"promoted primary source ({incoming_platform} > {existing.primary_platform})"
    if incoming_prio > existing_prio:
        return False, f"kept primary source ({existing.primary_platform} > {incoming_platform})"

    existing_pixels = (existing.width or 0) * (existing.height or 0)
    incoming_pixels = (incoming_width or 0) * (incoming_height or 0)

    if incoming_pixels > existing_pixels:
        return (
            True,
            f"replaced with higher resolution ({incoming_width}x{incoming_height} > {existing.width}x{existing.height})",
        )
    if incoming_pixels == existing_pixels and incoming_size > existing.file_size:
        return True, "replaced with higher-bitrate file of equal resolution"

    return False, "kept existing higher-or-equal quality file"


def choose_final_destination(
    media_root: Path,
    performer_name: str,
    source_folder: str,
    original_filename: str,
    sha256: str,
) -> Tuple[Path, str]:
    """Compute confined /media/<Sanitized Performer>/<SourceFolder>/<filename> path."""
    resolved_root = media_root.resolve()
    perf_folder = sanitize_fs_name(performer_name, fallback="Performer")
    plat_folder = sanitize_fs_name(source_folder, fallback="Gallery")
    dest_dir = (resolved_root / perf_folder / plat_folder).resolve()
    if not dest_dir.is_relative_to(resolved_root):
        raise ValueError("Resolved destination directory escaped /media root.")
    dest_dir.mkdir(parents=True, exist_ok=True)

    raw_path = Path(original_filename)
    ext = raw_path.suffix.lower()
    stem = sanitize_fs_name(raw_path.stem, fallback=sha256[:12])
    candidate = (dest_dir / f"{stem}{ext}").resolve()
    if not candidate.is_relative_to(resolved_root):
        raise ValueError("Resolved destination file escaped /media root.")

    if candidate.exists():
        candidate = (dest_dir / f"{stem}_{sha256[:6]}{ext}").resolve()
        counter = 2
        while candidate.exists():
            candidate = (dest_dir / f"{stem}_{sha256[:6]}_{counter}{ext}").resolve()
            counter += 1
        if not candidate.is_relative_to(resolved_root):
            raise ValueError("Resolved collision destination escaped /media root.")

    rel_path = candidate.relative_to(resolved_root).as_posix()
    return candidate, rel_path


async def _merge_provenance_and_tags(
    db: AsyncSession,
    item: MediaItem,
    meta: SidecarMetadata,
) -> bool:
    """Attach new provenance row (if not already recorded) and merge namespaced auto-tags."""
    merged_prov = False

    if meta.source_url:
        norm_incoming = meta.source_url.rstrip("/").lower()
        already_present = any(
            (p.platform == meta.platform and p.source_url.rstrip("/").lower() == norm_incoming)
            or (meta.post_id and p.platform == meta.platform and p.post_id == meta.post_id)
            for p in item.provenance
        )
        if not already_present:
            prov = MediaProvenance(
                media_item_id=item.id,
                platform=meta.platform,
                source_url=meta.source_url,
                post_id=meta.post_id,
                post_title=meta.post_title,
                post_caption=meta.post_caption,
                posted_at=meta.posted_at,
                subreddit=meta.subreddit,
            )
            db.add(prov)
            item.provenance.append(prov)
            merged_prov = True

    if meta.posted_at is not None:
        incoming_src = meta.posted_date_source or "sidecar"
        if should_upgrade_posted_date(
            item.original_posted_at,
            item.posted_date_source,
            meta.posted_at,
            incoming_src,
        ):
            item.original_posted_at = meta.posted_at
            item.posted_date_source = incoming_src
        elif item.posted_date_source is None and item.original_posted_at is not None:
            item.posted_date_source = incoming_src

    existing_tag_names = {t.name for t in item.tags}
    for tag_name in build_auto_tags(meta):
        if tag_name not in existing_tag_names:
            tag_obj = await _get_or_create_tag(db, tag_name)
            item.tags.append(tag_obj)
            existing_tag_names.add(tag_name)

    return merged_prov


async def _find_tier1_exact_match(
    db: AsyncSession,
    sha256: str,
    performer_id: int,
    global_dedup: bool,
) -> Optional[MediaItem]:
    stmt = (
        select(MediaItem)
        .options(selectinload(MediaItem.provenance), selectinload(MediaItem.tags))
        .where(MediaItem.sha256 == sha256, MediaItem.is_trashed.is_(False))
    )
    if not global_dedup:
        stmt = stmt.where(MediaItem.performer_id == performer_id)
    return (await db.execute(stmt)).scalars().first()


async def _find_tier2_perceptual_match(
    db: AsyncSession,
    *,
    media_type: str,
    phash_val: Optional[str],
    duration_sec: Optional[float],
    performer_id: int,
    global_dedup: bool,
    threshold: int,
) -> Tuple[Optional[MediaItem], Optional[float]]:
    if not phash_val:
        return None, None

    stmt = (
        select(MediaItem)
        .options(selectinload(MediaItem.provenance), selectinload(MediaItem.tags))
        .where(
            MediaItem.media_type == media_type,
            MediaItem.phash.is_not(None),
            MediaItem.is_trashed.is_(False),
        )
    )
    if not global_dedup:
        stmt = stmt.where(MediaItem.performer_id == performer_id)

    candidates = (await db.execute(stmt)).scalars().all()
    best_match: Optional[MediaItem] = None
    best_distance: Optional[float] = None

    for cand in candidates:
        if media_type == MediaTypeEnum.VIDEO.value:
            dist = video_phash_matches(
                phash_val, cand.phash, duration_sec, cand.duration_sec, threshold
            )
            if dist is not None and (best_distance is None or dist < best_distance):
                best_distance = dist
                best_match = cand
        else:
            dist_int = phash_hamming_distance(phash_val, cand.phash)
            if dist_int is not None and dist_int <= threshold:
                dist_f = float(dist_int)
                if best_distance is None or dist_f < best_distance:
                    best_distance = dist_f
                    best_match = cand

    return best_match, best_distance


def _safe_unlink(path: Optional[Path], confined_root: Path) -> None:
    if path is None:
        return
    try:
        resolved = path.resolve()
        if resolved.is_relative_to(confined_root.resolve()) and resolved.is_file():
            resolved.unlink()
    except OSError:
        pass


async def ingest_staging_job(
    *,
    job_id: int,
    performer_id: int,
    fallback_platform: str = PlatformEnum.OTHER.value,
    fallback_url: Optional[str] = None,
    source_override: Optional[str] = None,
    on_log: Optional[Callable[[str], None]] = None,
    on_progress: Optional[Callable[[int, int, str], None]] = None,
) -> IngestSummary:
    """
    Ingest all staged media files in /downloads/<job_id>:
    - Parse gallery-dl .json sidecars
    - Deduplicate via Tier 1 (SHA-256) and Tier 2 (image pHash / 3-keyframe video pHash)
    - Enforce Primary vs. Aggregator winner rules & higher-resolution upgrades
    - Move winners cleanly to /media/<Sanitized Performer>/<Platform>/<filename>
    - Generate WebP thumbnails, merge media_provenance, and apply namespaced auto-tags
    """
    cfg = get_settings()
    cfg.ensure_directories()

    staging_root = cfg.staging_dir.resolve()
    job_staging_dir = (staging_root / str(job_id)).resolve()
    media_root = cfg.media_dir.resolve()
    thumbs_root = cfg.thumbs_dir.resolve()

    summary = IngestSummary()
    log = on_log or (lambda _msg: None)

    if not job_staging_dir.is_relative_to(staging_root) or not job_staging_dir.is_dir():
        return summary

    staged_files = sorted(
        [
            p
            for p in job_staging_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in ALL_MEDIA_EXTENSIONS
        ],
        key=lambda p: p.name.lower(),
    )
    summary.files_found = len(staged_files)
    if not staged_files:
        shutil.rmtree(job_staging_dir, ignore_errors=True)
        return summary

    total_staged = len(staged_files)
    log(f"Starting ingest & two-tier deduplication for {total_staged} staged file(s)…")
    if on_progress is not None:
        on_progress(0, total_staged, staged_files[0].name)

    async with AsyncSessionLocal() as db:
        performer = await db.get(Performer, performer_id)
        if performer is None:
            summary.errors.append(f"Performer #{performer_id} not found.")
            return summary

        runtime = await get_runtime_settings(db)
        global_dedup = runtime.global_phash_dedup
        phash_threshold = runtime.phash_threshold

        for idx, staged_file in enumerate(staged_files, start=1):
            if on_progress is not None:
                on_progress(idx - 1, total_staged, staged_file.name)
            try:
                meta, sidecar_path = await asyncio.to_thread(
                    parse_gallery_dl_sidecar,
                    staged_file,
                    fallback_platform,
                    fallback_url,
                )
                sha256 = await asyncio.to_thread(_compute_sha256_sync, staged_file)
                file_size = staged_file.stat().st_size
                is_video = staged_file.suffix.lower() in VIDEO_EXTENSIONS
                media_type = (
                    MediaTypeEnum.VIDEO.value if is_video else MediaTypeEnum.IMAGE.value
                )

                thumb_rel = Path(performer.slug) / f"{sha256[:16]}.webp"
                thumb_dest = (thumbs_root / thumb_rel).resolve()
                if not thumb_dest.is_relative_to(thumbs_root):
                    raise ValueError("Thumbnail destination escaped /config/thumbs.")

                if is_video:
                    width, height, duration_sec, phash_val, _ = await _process_video(
                        staged_file, thumb_dest
                    )
                else:
                    width, height, phash_val, _ = await asyncio.to_thread(
                        _process_image_sync, staged_file, thumb_dest
                    )
                    duration_sec = None

                # Fallback to embedded camera EXIF / video container creation_time if sidecar/ID had no date
                if meta.posted_at is None:
                    exif_dt, exif_src = await resolve_verified_posted_date(
                        staged_file,
                        platform=meta.platform,
                        post_id=meta.post_id,
                        is_video=is_video,
                    )
                    if exif_dt is not None:
                        meta.posted_at = exif_dt
                        meta.posted_date_source = exif_src

                # Tier 1: Exact SHA-256 match
                matched_item = await _find_tier1_exact_match(
                    db, sha256, performer.id, global_dedup
                )
                match_tier: Optional[str] = "Tier 1 exact SHA-256" if matched_item else None

                # Tier 2: Perceptual hash match (images & 3-keyframe video clips)
                if matched_item is None and phash_val:
                    matched_item, dist = await _find_tier2_perceptual_match(
                        db,
                        media_type=media_type,
                        phash_val=phash_val,
                        duration_sec=duration_sec,
                        performer_id=performer.id,
                        global_dedup=global_dedup,
                        threshold=phash_threshold,
                    )
                    if matched_item is not None:
                        match_tier = f"Tier 2 pHash (dist={dist:.1f})"

                if matched_item is not None:
                    if match_tier and match_tier.startswith("Tier 1"):
                        summary.items_deduped_exact += 1
                    else:
                        summary.items_deduped_phash += 1

                    replace_winner, reason = should_replace_existing(
                        matched_item,
                        meta.platform,
                        width,
                        height,
                        file_size,
                    )

                    if replace_winner:
                        old_abs = (media_root / matched_item.file_path).resolve()
                        existing_folder = extract_source_folder_from_path(
                            matched_item.file_path
                        )
                        is_aggregator_repost = platform_priority(meta.platform) > 1
                        dest_folder = resolve_destination_folder(
                            meta.platform,
                            source_override=source_override,
                            existing_primary_folder=(
                                existing_folder if is_aggregator_repost else None
                            ),
                            raw_extractor=meta.raw_extractor,
                        )
                        dest_abs, rel_path = choose_final_destination(
                            media_root,
                            performer.name,
                            dest_folder,
                            staged_file.name,
                            sha256,
                        )
                        await asyncio.to_thread(shutil.move, str(staged_file), str(dest_abs))

                        if old_abs != dest_abs:
                            _safe_unlink(old_abs, media_root)

                        matched_item.file_path = rel_path
                        matched_item.thumb_path = (
                            thumb_rel.as_posix() if thumb_dest.exists() else matched_item.thumb_path
                        )
                        matched_item.primary_platform = (
                            folder_to_primary_platform(dest_folder)
                            if source_override
                            else meta.platform
                        )
                        matched_item.width = width
                        matched_item.height = height
                        matched_item.file_size = file_size
                        matched_item.duration_sec = duration_sec
                        matched_item.sha256 = sha256
                        matched_item.phash = phash_val
                        summary.items_upgraded += 1
                    else:
                        # Discard staged duplicate (existing primary file & folder remain intact)
                        _safe_unlink(staged_file, staging_root)

                    if await _merge_provenance_and_tags(db, matched_item, meta):
                        summary.provenance_merged += 1

                    await db.commit()
                    _safe_unlink(sidecar_path, staging_root)
                    log(
                        f"Deduped {staged_file.name} via {match_tier} -> "
                        f"item #{matched_item.id} ({reason}); merged provenance & tags."
                    )
                    continue

                # Unique media item: resolve /media/<Performer>/<Source>/<filename>
                dest_folder = resolve_destination_folder(
                    meta.platform,
                    source_override=source_override,
                    raw_extractor=meta.raw_extractor,
                )
                dest_abs, rel_path = choose_final_destination(
                    media_root,
                    performer.name,
                    dest_folder,
                    staged_file.name,
                    sha256,
                )
                await asyncio.to_thread(shutil.move, str(staged_file), str(dest_abs))

                resolved_primary_platform = (
                    folder_to_primary_platform(dest_folder)
                    if source_override
                    else meta.platform
                )
                new_item = MediaItem(
                    performer_id=performer.id,
                    file_path=rel_path,
                    thumb_path=thumb_rel.as_posix() if thumb_dest.exists() else None,
                    media_type=media_type,
                    primary_platform=resolved_primary_platform,
                    width=width,
                    height=height,
                    file_size=file_size,
                    duration_sec=duration_sec,
                    sha256=sha256,
                    phash=phash_val,
                    original_posted_at=meta.posted_at,
                    posted_date_source=meta.posted_date_source,
                )
                db.add(new_item)
                await db.flush()

                # Hydrate relationships for unified provenance + auto-tag attachment
                loaded_new = (
                    await db.execute(
                        select(MediaItem)
                        .options(
                            selectinload(MediaItem.provenance),
                            selectinload(MediaItem.tags),
                        )
                        .where(MediaItem.id == new_item.id)
                    )
                ).scalar_one()

                if await _merge_provenance_and_tags(db, loaded_new, meta):
                    summary.provenance_merged += 1

                await db.commit()
                _safe_unlink(sidecar_path, staging_root)
                summary.items_created += 1
                log(f"Ingested -> /media/{rel_path} ({len(loaded_new.tags)} tag(s))")

            except Exception as exc:
                await db.rollback()
                err_msg = f"Failed to ingest {staged_file.name}: {exc}"
                summary.errors.append(err_msg)
                log(f"Error: {err_msg}")
            finally:
                if on_progress is not None:
                    on_progress(idx, total_staged, staged_file.name)

    # Clean up staging directory after ingest when no unhandled errors remain
    if not summary.errors:
        shutil.rmtree(job_staging_dir, ignore_errors=True)

    log(
        f"Ingest summary: {summary.items_created} added, "
        f"{summary.items_deduped_exact} exact deduped, "
        f"{summary.items_deduped_phash} pHash deduped, "
        f"{summary.items_upgraded} upgraded, "
        f"{summary.provenance_merged} provenance link(s) merged."
    )
    return summary
