"""Verified posting-date extraction (social sidecar, platform Snowflake IDs, EXIF) and birthdate math."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Literal, Optional, Tuple

from PIL import Image

PostedDateSource = Literal["sidecar", "platform_id", "exif"]

# Priority rank for deciding whether a newly discovered verified source supersedes an older one
DATE_SOURCE_PRIORITY: Dict[str, int] = {
    "sidecar": 1,
    "platform_id": 2,
    "exif": 3,
}

# Reasonable bounds for authentic media timestamps (rejects 1904/1970/future garbage)
MIN_VERIFIED_DT = datetime(1995, 1, 1, tzinfo=timezone.utc)

# Platform Snowflake epochs (milliseconds) & minimum authentic launch timestamps
TWITTER_EPOCH_MS = 1288834974657
TWITTER_MIN_DT = datetime(2010, 11, 4, tzinfo=timezone.utc)

INSTAGRAM_EPOCH_MS = 1314220021721
INSTAGRAM_MIN_DT = datetime(2011, 8, 25, tzinfo=timezone.utc)

TIKTOK_MIN_DT = datetime(2016, 1, 1, tzinfo=timezone.utc)

_SIDECAR_TIMESTAMP_KEYS: Tuple[str, ...] = (
    "post_date",
    "taken_at_timestamp",
    "taken_at",
    "date",
    "created_at",
    "created_utc",
    "create_time",
    "createTime",
    "published_at",
    "media_date",
    "post_timestamp",
    "timestamp",
    "device_timestamp",
)

_NESTED_SIDECAR_CONTAINERS: Tuple[str, ...] = (
    "post",
    "tweet",
    "item",
    "media",
    "node",
    "status",
    "video",
)

# Match 17-20 digit numeric IDs (optionally followed by _ownerid as Instagram often formats)
_SNOWFLAKE_CANDIDATE_RE = re.compile(r"(?<!\d)(\d{17,20})(?:_\d+)?(?!\d)")

_MONTH_MAP: Dict[str, int] = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}


def _is_plausible_datetime(
    dt: Optional[datetime], min_dt: datetime = MIN_VERIFIED_DT
) -> bool:
    if dt is None:
        return False
    aware = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    max_dt = datetime.now(timezone.utc) + timedelta(days=1)
    return min_dt <= aware <= max_dt


def parse_verified_timestamp(
    raw: Any, *, min_dt: datetime = MIN_VERIFIED_DT
) -> Optional[datetime]:
    """Parse ISO strings, EXIF timestamps, RFC2822 strings, or Unix sec/ms/us into UTC."""
    if raw is None or raw == "" or isinstance(raw, bool):
        return None

    if isinstance(raw, datetime):
        dt = raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
        return dt if _is_plausible_datetime(dt, min_dt=min_dt) else None

    if isinstance(raw, (int, float)):
        ts = float(raw)
        if ts <= 0:
            return None
        # Microseconds (e.g. Instagram device_timestamp ~1e15)
        if ts > 1e14:
            ts /= 1_000_000.0
        # Milliseconds (e.g. JS/JSON timestamps ~1e12)
        elif ts > 1e11:
            ts /= 1_000.0
        try:
            dt = datetime.fromtimestamp(ts, tz=timezone.utc)
        except (OSError, ValueError, OverflowError):
            return None
        return dt if _is_plausible_datetime(dt, min_dt=min_dt) else None

    if isinstance(raw, str):
        text = raw.strip()
        if not text or text.startswith("0000:00:00") or text.startswith("0000-00-00"):
            return None

        if text.isdigit():
            # Reject 4-digit years or short numbers; accept 9-16 digit epoch timestamps
            if 9 <= len(text) <= 16:
                return parse_verified_timestamp(int(text), min_dt=min_dt)
            return None

        iso = text.replace("Z", "+00:00")
        # Normalize EXIF date prefix "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"
        if re.match(r"^\d{4}:\d{2}:\d{2}[\sT]", iso):
            iso = f"{iso[:4]}-{iso[5:7]}-{iso[8:]}"
        try:
            dt = datetime.fromisoformat(iso)
            dt = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
            if _is_plausible_datetime(dt, min_dt=min_dt):
                return dt
        except ValueError:
            pass

        for fmt in (
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M:%S%z",
            "%Y:%m:%d %H:%M:%S",
            "%Y:%m:%d %H:%M:%S%z",
            "%a %b %d %H:%M:%S %z %Y",
            "%Y-%m-%d",
        ):
            try:
                dt = datetime.strptime(text, fmt)
                dt = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
                if _is_plausible_datetime(dt, min_dt=min_dt):
                    return dt
            except ValueError:
                continue

    return None


def extract_date_from_sidecar(raw_data: Optional[Dict[str, Any]]) -> Optional[datetime]:
    """Extract a verified posting timestamp from gallery-dl or social JSON sidecar data."""
    if not isinstance(raw_data, dict) or not raw_data:
        return None

    for key in _SIDECAR_TIMESTAMP_KEYS:
        dt = parse_verified_timestamp(raw_data.get(key))
        if dt is not None:
            return dt

    for container_key in _NESTED_SIDECAR_CONTAINERS:
        nested = raw_data.get(container_key)
        if isinstance(nested, dict):
            for key in _SIDECAR_TIMESTAMP_KEYS:
                dt = parse_verified_timestamp(nested.get(key))
                if dt is not None:
                    return dt

    return None


def _decode_single_snowflake(platform: str, raw_id: str) -> Optional[datetime]:
    cleaned = raw_id.strip()
    if "_" in cleaned:
        cleaned = cleaned.split("_", 1)[0]
    if not cleaned.isdigit():
        return None

    try:
        numeric_id = int(cleaned)
    except ValueError:
        return None

    if numeric_id <= 0 or numeric_id > (1 << 64):
        return None

    norm_platform = (platform or "").strip().lower()

    if norm_platform in ("twitter", "x"):
        # Twitter Snowflakes are 64-bit ints created after Nov 2010
        if numeric_id < (1 << 40):
            return None
        ts_sec = ((numeric_id >> 22) + TWITTER_EPOCH_MS) / 1000.0
        return parse_verified_timestamp(ts_sec, min_dt=TWITTER_MIN_DT)

    if norm_platform == "tiktok":
        # TikTok aweme_id encodes Unix seconds in the upper 32 bits
        if numeric_id < (1 << 50):
            return None
        ts_sec = numeric_id >> 32
        return parse_verified_timestamp(ts_sec, min_dt=TIKTOK_MIN_DT)

    if norm_platform in ("instagram", "ig"):
        # Instagram media_id Snowflake: top 41 bits = ms since 2011-08-25 epoch
        if numeric_id < (1 << 45):
            return None
        ts_sec = ((numeric_id >> 23) + INSTAGRAM_EPOCH_MS) / 1000.0
        return parse_verified_timestamp(ts_sec, min_dt=INSTAGRAM_MIN_DT)

    return None


def decode_platform_id_timestamp(
    platform: str,
    *,
    post_id: Optional[str] = None,
    sidecar: Optional[Dict[str, Any]] = None,
    filename: Optional[str] = None,
) -> Optional[datetime]:
    """Decode an exact posting timestamp from verified Twitter/X, TikTok, or Instagram Snowflake IDs."""
    norm_platform = (platform or "").strip().lower()
    if norm_platform not in ("twitter", "x", "tiktok", "instagram", "ig"):
        return None

    candidates: List[str] = []
    if post_id:
        candidates.append(str(post_id))

    if isinstance(sidecar, dict):
        for key in (
            "tweet_id",
            "aweme_id",
            "video_id",
            "media_id",
            "post_id",
            "id",
            "pk",
        ):
            val = sidecar.get(key)
            if val is not None and str(val).strip():
                candidates.append(str(val).strip())

    if filename:
        for match in _SNOWFLAKE_CANDIDATE_RE.findall(filename):
            candidates.append(match)

    seen: set[str] = set()
    for cand in candidates:
        if cand in seen:
            continue
        seen.add(cand)
        dt = _decode_single_snowflake(norm_platform, cand)
        if dt is not None:
            return dt

    return None


def extract_exif_image_date_sync(file_path: Path) -> Optional[datetime]:
    """Read authentic camera EXIF capture date (DateTimeOriginal / Digitized / DateTime)."""
    try:
        with Image.open(file_path) as img:
            exif = img.getexif()
            if not exif:
                return None

            # EXIF SubIFD (0x8769) holds DateTimeOriginal (36867) and DateTimeDigitized (36868)
            sub_ifd: Dict[int, Any] = {}
            try:
                sub_ifd = exif.get_ifd(0x8769) or {}
            except Exception:
                sub_ifd = {}

            for raw_val in (
                sub_ifd.get(36867),  # DateTimeOriginal
                sub_ifd.get(36868),  # DateTimeDigitized
                exif.get(36867),
                exif.get(36868),
                exif.get(306),  # DateTime
            ):
                if isinstance(raw_val, bytes):
                    raw_val = raw_val.decode("utf-8", errors="ignore")
                dt = parse_verified_timestamp(raw_val)
                if dt is not None:
                    return dt
    except Exception:
        return None
    return None


def extract_video_date_from_ffprobe(probe_data: Optional[Dict[str, Any]]) -> Optional[datetime]:
    """Extract verified container creation_time from parsed ffprobe JSON output."""
    if not isinstance(probe_data, dict):
        return None

    candidates: List[Any] = []
    fmt_tags = (probe_data.get("format") or {}).get("tags") or {}
    if isinstance(fmt_tags, dict):
        for k, v in fmt_tags.items():
            if str(k).lower() in ("creation_time", "date", "com.apple.quicktime.creationdate"):
                candidates.append(v)

    for stream in probe_data.get("streams") or []:
        if not isinstance(stream, dict):
            continue
        s_tags = stream.get("tags") or {}
        if isinstance(s_tags, dict):
            for k, v in s_tags.items():
                if str(k).lower() in ("creation_time", "date"):
                    candidates.append(v)

    for raw in candidates:
        dt = parse_verified_timestamp(raw)
        if dt is not None:
            return dt
    return None


async def extract_video_creation_time(file_path: Path) -> Optional[datetime]:
    """Run ffprobe to read embedded video container creation_time metadata."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(file_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=15.0)
        if (proc.returncode or 0) != 0 or not stdout:
            return None
        data = json.loads(stdout.decode("utf-8", errors="replace"))
        return extract_video_date_from_ffprobe(data)
    except Exception:
        return None


async def resolve_verified_posted_date(
    file_path: Path,
    *,
    platform: str,
    sidecar: Optional[Dict[str, Any]] = None,
    post_id: Optional[str] = None,
    is_video: bool = False,
    ffprobe_data: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[datetime], Optional[PostedDateSource]]:
    """Resolve a verified posting date in strict priority: sidecar > platform_id > exif.

    Never falls back to filesystem mtime/ctime.
    """
    sidecar_dt = extract_date_from_sidecar(sidecar)
    if sidecar_dt is not None:
        return sidecar_dt, "sidecar"

    id_dt = decode_platform_id_timestamp(
        platform,
        post_id=post_id,
        sidecar=sidecar,
        filename=file_path.name,
    )
    if id_dt is not None:
        return id_dt, "platform_id"

    if is_video:
        vid_dt = (
            extract_video_date_from_ffprobe(ffprobe_data)
            if ffprobe_data is not None
            else await extract_video_creation_time(file_path)
        )
        if vid_dt is not None:
            return vid_dt, "exif"
    else:
        exif_dt = await asyncio.to_thread(extract_exif_image_date_sync, file_path)
        if exif_dt is not None:
            return exif_dt, "exif"

    return None, None


def should_upgrade_posted_date(
    existing_dt: Optional[datetime],
    existing_source: Optional[str],
    incoming_dt: Optional[datetime],
    incoming_source: Optional[str],
) -> bool:
    """Return True if incoming verified date should replace existing stored date."""
    if incoming_dt is None:
        return False
    if existing_dt is None:
        return True

    cur_prio = DATE_SOURCE_PRIORITY.get(existing_source or "", 99)
    new_prio = DATE_SOURCE_PRIORITY.get(incoming_source or "", 99)
    if new_prio < cur_prio:
        return True
    if new_prio == cur_prio and incoming_dt < existing_dt:
        return True
    return False


# ==============================================================================
# Birthdate Parsing & Age-at-Posting Math (Mirroring src/lib/performerStats.ts)
# ==============================================================================


@dataclass(frozen=True)
class BirthdateParts:
    year: int
    month: Optional[int] = None
    day: Optional[int] = None


def parse_birthdate_parts(raw: Any) -> Optional[BirthdateParts]:
    """Parse standardized or raw performer birthdate strings into (year, month?, day?)."""
    if raw is None:
        return None
    text = re.sub(r"\s+", " ", str(raw)).strip()
    if not text:
        return None

    # US MM/DD/YYYY
    m = re.search(r"\b(\d{1,2})/(\d{1,2})/((?:19|20)\d{2})\b", text)
    if m:
        month, day, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return BirthdateParts(year=year, month=month, day=day)

    # ISO YYYY-MM-DD
    m = re.search(r"\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b", text)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return BirthdateParts(year=year, month=month, day=day)

    # "30th of June 2002"
    m = re.search(
        r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]+),?\s+((?:19|20)\d{2})\b",
        text,
        re.IGNORECASE,
    )
    if m:
        day = int(m.group(1))
        month = _MONTH_MAP.get(m.group(2).lower())
        year = int(m.group(3))
        if month and 1 <= day <= 31:
            return BirthdateParts(year=year, month=month, day=day)

    # "June 30, 2002"
    m = re.search(
        r"\b([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b",
        text,
        re.IGNORECASE,
    )
    if m:
        month = _MONTH_MAP.get(m.group(1).lower())
        day = int(m.group(2))
        year = int(m.group(3))
        if month and 1 <= day <= 31:
            return BirthdateParts(year=year, month=month, day=day)

    # Month + Year: MM/YYYY, YYYY-MM, or "June 2002"
    m = re.search(r"\b(\d{1,2})/((?:19|20)\d{2})\b", text)
    if m:
        month, year = int(m.group(1)), int(m.group(2))
        if 1 <= month <= 12:
            return BirthdateParts(year=year, month=month)

    m = re.search(r"\b((?:19|20)\d{2})-(\d{1,2})\b", text)
    if m:
        year, month = int(m.group(1)), int(m.group(2))
        if 1 <= month <= 12:
            return BirthdateParts(year=year, month=month)

    m = re.search(r"\b([A-Za-z]+),?\s+((?:19|20)\d{2})\b", text, re.IGNORECASE)
    if m:
        month = _MONTH_MAP.get(m.group(1).lower())
        year = int(m.group(2))
        if month:
            return BirthdateParts(year=year, month=month)

    # Year only: YYYY
    m = re.search(r"\b((?:19|20)\d{2})\b", text)
    if m:
        return BirthdateParts(year=int(m.group(1)))

    return None


def _safe_utc_date(year: int, month: int, day: int) -> datetime:
    """Build a UTC datetime clamping Feb 29 on non-leap years to Feb 28."""
    import calendar

    last_day = calendar.monthrange(year, month)[1]
    return datetime(year, month, min(day, last_day), tzinfo=timezone.utc)


def compute_age_bounds_at_date(
    birth: BirthdateParts, posted_at: datetime
) -> Optional[Tuple[int, int]]:
    """Return (min_age, max_age) at posted_at, or None if invalid/out of range."""
    dt = posted_at if posted_at.tzinfo else posted_at.replace(tzinfo=timezone.utc)
    diff = dt.year - birth.year

    if birth.month is not None and birth.day is not None:
        had_birthday = (dt.month, dt.day) >= (birth.month, birth.day)
        age = diff if had_birthday else diff - 1
        if age < 10 or age > 120:
            return None
        return (age, age)

    if birth.month is not None:
        if dt.month > birth.month:
            age = diff
            if age < 10 or age > 120:
                return None
            return (age, age)
        if dt.month < birth.month:
            age = diff - 1
            if age < 10 or age > 120:
                return None
            return (age, age)
        # Same month, unknown day -> could be diff - 1 or diff
        low, high = diff - 1, diff
        if high < 10 or low > 120:
            return None
        return (max(0, low), high)

    # Year only -> could be diff - 1 (before birthday) or diff (after birthday)
    low, high = diff - 1, diff
    if high < 10 or low > 120:
        return None
    return (max(0, low), high)


def age_filter_date_window(
    birth: BirthdateParts,
    *,
    min_age: Optional[int],
    max_age: Optional[int],
) -> Tuple[Optional[datetime], Optional[datetime]]:
    """Convert an inclusive [min_age, max_age] query for a performer into a UTC [start, end) window.

    For partial birthdates (MM/YYYY or YYYY), uses inclusive bounds so matching boundary posts are found.
    """
    start_dt: Optional[datetime] = None
    end_dt: Optional[datetime] = None

    if min_age is not None:
        if birth.month is not None and birth.day is not None:
            start_dt = _safe_utc_date(birth.year + min_age, birth.month, birth.day)
        elif birth.month is not None:
            start_dt = _safe_utc_date(birth.year + min_age, birth.month, 1)
        else:
            start_dt = _safe_utc_date(birth.year + min_age, 1, 1)

    if max_age is not None:
        if birth.month is not None and birth.day is not None:
            end_dt = _safe_utc_date(birth.year + max_age + 1, birth.month, birth.day)
        elif birth.month is not None:
            next_year = birth.year + max_age + 1
            if birth.month == 12:
                end_dt = _safe_utc_date(next_year + 1, 1, 1)
            else:
                end_dt = _safe_utc_date(next_year, birth.month + 1, 1)
        else:
            end_dt = _safe_utc_date(birth.year + max_age + 2, 1, 1)

    return start_dt, end_dt


def compute_performer_age_span(
    birth: Optional[BirthdateParts], posted_dates: Iterable[datetime]
) -> Tuple[Optional[int], Optional[int]]:
    """Return (min_age, max_age) across a performer's verified posted dates."""
    if birth is None:
        return None, None
    min_found: Optional[int] = None
    max_found: Optional[int] = None
    for dt in posted_dates:
        bounds = compute_age_bounds_at_date(birth, dt)
        if bounds is None:
            continue
        low, high = bounds
        if min_found is None or low < min_found:
            min_found = low
        if max_found is None or high > max_found:
            max_found = high
    return min_found, max_found
