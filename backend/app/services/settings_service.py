"""Persistent runtime settings and Netscape cookies.txt management for Trove."""

from __future__ import annotations

import os
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import AppSetting
from app.schemas import (
    CookieFileRead,
    CookieScope,
    RuntimeSettingsRead,
    RuntimeSettingsUpdate,
)

RUNTIME_SETTINGS_KEY = "downloader_runtime_settings"
ALLOWED_COOKIE_SCOPES: Tuple[CookieScope, ...] = (
    "global",
    "instagram",
    "tiktok",
    "twitter",
    "reddit",
    "other",
)
MAX_COOKIE_FILE_BYTES = 2 * 1024 * 1024  # 2 MB


def _default_runtime_dict() -> Dict[str, Any]:
    cfg = get_settings()
    base_sleep = float(cfg.default_rate_limit_seconds)
    return {
        "sleep_request_min": round(max(0.0, base_sleep), 2),
        "sleep_request_max": round(max(base_sleep + 2.5, 4.5), 2),
        "sleep_between_jobs_sec": 3.0,
        "max_concurrent_jobs": 1,
        "default_sync_mode": "unlimited",
        "max_items_per_sync": 0,
        "auto_sync_enabled": False,
        "auto_sync_interval_minutes": 360,
        "global_phash_dedup": bool(cfg.global_phash_dedup),
        "phash_threshold": int(cfg.phash_threshold),
    }


def is_gallery_dl_installed() -> bool:
    return shutil.which("gallery-dl") is not None


async def get_runtime_settings(
    db: AsyncSession,
    next_auto_sync_at: Optional[datetime] = None,
) -> RuntimeSettingsRead:
    defaults = _default_runtime_dict()
    row = await db.get(AppSetting, RUNTIME_SETTINGS_KEY)
    raw_saved = row.value_json if row and isinstance(row.value_json, dict) else {}
    merged = {**defaults, **raw_saved}

    # Backward compatibility: legacy databases with max_items_per_sync > 0 and no saved mode
    if "default_sync_mode" not in raw_saved and int(merged.get("max_items_per_sync") or 0) > 0:
        merged["default_sync_mode"] = "latest"
    if merged.get("default_sync_mode") not in ("latest", "backfill", "unlimited"):
        merged["default_sync_mode"] = "unlimited"

    if merged["sleep_request_max"] < merged["sleep_request_min"]:
        merged["sleep_request_max"] = merged["sleep_request_min"]
    return RuntimeSettingsRead(
        **merged,
        next_auto_sync_at=next_auto_sync_at,
        gallery_dl_available=is_gallery_dl_installed(),
    )


async def update_runtime_settings(
    db: AsyncSession,
    payload: RuntimeSettingsUpdate,
    next_auto_sync_at: Optional[datetime] = None,
) -> RuntimeSettingsRead:
    current = await get_runtime_settings(db, next_auto_sync_at=next_auto_sync_at)
    data = current.model_dump(exclude={"next_auto_sync_at", "gallery_dl_available"})
    updates = payload.model_dump(exclude_unset=True)
    data.update(updates)

    if data["sleep_request_max"] < data["sleep_request_min"]:
        raise ValueError(
            "Maximum request sleep interval must be greater than or equal to minimum sleep interval."
        )

    if data["default_sync_mode"] in ("latest", "backfill"):
        limit_val = int(data.get("max_items_per_sync") or 0)
        if limit_val <= 0:
            if "max_items_per_sync" in updates:
                raise ValueError(
                    "Default item limit must be at least 1 when using Latest X or Backfill X mode."
                )
            data["max_items_per_sync"] = 30

    row = await db.get(AppSetting, RUNTIME_SETTINGS_KEY)
    if row is None:
        row = AppSetting(key=RUNTIME_SETTINGS_KEY, value_json=data)
        db.add(row)
    else:
        row.value_json = data
        row.updated_at = datetime.now(timezone.utc)

    await db.commit()
    return RuntimeSettingsRead(
        **data,
        next_auto_sync_at=next_auto_sync_at,
        gallery_dl_available=is_gallery_dl_installed(),
    )


def _resolve_cookie_file_path(scope: str) -> Path:
    if scope not in ALLOWED_COOKIE_SCOPES:
        raise ValueError(f"Unsupported cookie scope '{scope}'.")
    cfg = get_settings()
    cookies_root = cfg.cookies_dir.resolve()
    cookies_root.mkdir(parents=True, exist_ok=True)
    target = (cookies_root / f"{scope}.txt").resolve()
    if not target.is_relative_to(cookies_root):
        raise ValueError("Invalid cookie path.")
    return target


def _parse_netscape_cookies(raw_text: str) -> Tuple[List[str], int, int, Optional[datetime]]:
    """
    Validate and summarize a Netscape HTTP Cookie File without returning secret values.
    Returns: (unique_domains, cookie_count, expired_count, earliest_non_session_expiry)
    """
    now_ts = datetime.now(timezone.utc).timestamp()
    domains: List[str] = []
    seen_domains: set[str] = set()
    cookie_count = 0
    expired_count = 0
    earliest_expiry_ts: Optional[float] = None

    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        # Browser extensions prefix HttpOnly cookies with "#HttpOnly_"
        if line.startswith("#HttpOnly_"):
            line = line[len("#HttpOnly_") :]
        elif line.startswith("#"):
            continue

        parts = line.split("\t")
        if len(parts) < 7:
            continue

        domain = parts[0].strip().lstrip(".")
        expiry_raw = parts[4].strip()
        name = parts[5].strip()
        if not domain or not name:
            continue

        cookie_count += 1
        dom_lower = domain.lower()
        if dom_lower not in seen_domains:
            seen_domains.add(dom_lower)
            domains.append(dom_lower)

        try:
            expiry_val = int(float(expiry_raw))
        except ValueError:
            expiry_val = 0

        if expiry_val > 0:
            if expiry_val < now_ts:
                expired_count += 1
            if earliest_expiry_ts is None or expiry_val < earliest_expiry_ts:
                earliest_expiry_ts = expiry_val

    earliest_dt = (
        datetime.fromtimestamp(earliest_expiry_ts, tz=timezone.utc)
        if earliest_expiry_ts is not None
        else None
    )
    return domains[:20], cookie_count, expired_count, earliest_dt


def inspect_cookie_file(scope: CookieScope) -> CookieFileRead:
    path = _resolve_cookie_file_path(scope)
    if not path.is_file():
        return CookieFileRead(
            scope=scope,
            filename=path.name,
            exists=False,
        )

    stat = path.stat()
    try:
        raw_text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return CookieFileRead(
            scope=scope,
            filename=path.name,
            exists=True,
            file_size=stat.st_size,
            updated_at=datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc),
        )

    domains, cookie_count, expired_count, earliest_expiry = _parse_netscape_cookies(raw_text)
    return CookieFileRead(
        scope=scope,
        filename=path.name,
        exists=True,
        file_size=stat.st_size,
        cookie_count=cookie_count,
        domains=domains,
        has_expired_entries=expired_count > 0,
        expired_count=expired_count,
        earliest_expiry=earliest_expiry,
        updated_at=datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc),
    )


def list_cookie_files() -> List[CookieFileRead]:
    return [inspect_cookie_file(scope) for scope in ALLOWED_COOKIE_SCOPES]


def save_cookie_file(scope: CookieScope, raw_text: str) -> CookieFileRead:
    if "\x00" in raw_text:
        raise ValueError("Cookie file contains invalid binary bytes.")
    encoded = raw_text.encode("utf-8")
    if len(encoded) > MAX_COOKIE_FILE_BYTES:
        raise ValueError("Cookie file exceeds the 2 MB size limit.")

    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        raise ValueError("Cookie content cannot be empty.")

    domains, cookie_count, _, _ = _parse_netscape_cookies(normalized)
    if cookie_count == 0:
        raise ValueError(
            "No valid Netscape cookie entries found. Export a standard tab-separated "
            "Netscape cookies.txt file (7 columns per cookie line)."
        )

    # Ensure standard Netscape header so gallery-dl / http.cookiejar parses it cleanly
    first_line = normalized.splitlines()[0].strip().lower()
    if not first_line.startswith("# netscape http cookie file") and not first_line.startswith(
        "# http cookie file"
    ):
        normalized = "# Netscape HTTP Cookie File\n# Managed by Trove\n\n" + normalized

    target = _resolve_cookie_file_path(scope)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{scope}_", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(normalized + "\n")
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise

    return inspect_cookie_file(scope)


def delete_cookie_file(scope: CookieScope) -> CookieFileRead:
    target = _resolve_cookie_file_path(scope)
    if target.is_file():
        target.unlink()
    return inspect_cookie_file(scope)


def resolve_cookie_path_for_platform(platform: str) -> Optional[Path]:
    """Prefer platform-specific cookies.txt, falling back to global.txt."""
    if platform in ALLOWED_COOKIE_SCOPES and platform != "global":
        platform_path = _resolve_cookie_file_path(platform)
        if platform_path.is_file():
            return platform_path

    global_path = _resolve_cookie_file_path("global")
    if global_path.is_file():
        return global_path

    return None
