"""Optional PIN/password lock screen service using scrypt hashing and signed HttpOnly cookies."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass
from typing import Dict, Optional, Tuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting

LOCK_SETTING_KEY = "pin_lock_config"
SESSION_COOKIE_NAME = "trove_lock_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600  # 7 days
MAX_FAILED_ATTEMPTS = 5
COOLDOWN_SECONDS = 30

# In-memory brute-force throttle keyed by client IP: {ip: (failures, blocked_until_ts)}
_failed_attempts: Dict[str, Tuple[int, float]] = {}


@dataclass
class PinLockConfig:
    enabled: bool = False
    salt_hex: str = ""
    hash_hex: str = ""
    signing_secret_hex: str = ""
    session_version: int = 1


def _derive_scrypt_hash(secret: str, salt_hex: str) -> str:
    salt = bytes.fromhex(salt_hex)
    derived = hashlib.scrypt(
        secret.encode("utf-8"),
        salt=salt,
        n=16384,
        r=8,
        p=1,
        dklen=32,
    )
    return derived.hex()


async def get_pin_lock_config(db: AsyncSession) -> PinLockConfig:
    row = await db.get(AppSetting, LOCK_SETTING_KEY)
    if row is None or not row.value_json:
        return PinLockConfig()
    try:
        raw = json.loads(row.value_json)
        if not isinstance(raw, dict):
            return PinLockConfig()
        return PinLockConfig(
            enabled=bool(raw.get("enabled", False)),
            salt_hex=str(raw.get("salt_hex", "")),
            hash_hex=str(raw.get("hash_hex", "")),
            signing_secret_hex=str(raw.get("signing_secret_hex", "")),
            session_version=int(raw.get("session_version", 1)),
        )
    except (ValueError, TypeError):
        return PinLockConfig()


async def save_pin_lock_config(db: AsyncSession, cfg: PinLockConfig) -> None:
    payload = json.dumps(
        {
            "enabled": cfg.enabled,
            "salt_hex": cfg.salt_hex,
            "hash_hex": cfg.hash_hex,
            "signing_secret_hex": cfg.signing_secret_hex,
            "session_version": cfg.session_version,
        }
    )
    row = await db.get(AppSetting, LOCK_SETTING_KEY)
    if row is None:
        db.add(AppSetting(key=LOCK_SETTING_KEY, value_json=payload))
    else:
        row.value_json = payload
    await db.commit()


def verify_secret(cfg: PinLockConfig, candidate: str) -> bool:
    if not cfg.enabled or not cfg.salt_hex or not cfg.hash_hex:
        return True
    try:
        candidate_hash = _derive_scrypt_hash(candidate, cfg.salt_hex)
    except ValueError:
        return False
    return hmac.compare_digest(candidate_hash, cfg.hash_hex)


def build_new_lock_config(new_secret: str, previous_version: int = 0) -> PinLockConfig:
    salt_hex = secrets.token_hex(16)
    hash_hex = _derive_scrypt_hash(new_secret, salt_hex)
    signing_secret_hex = secrets.token_hex(32)
    return PinLockConfig(
        enabled=True,
        salt_hex=salt_hex,
        hash_hex=hash_hex,
        signing_secret_hex=signing_secret_hex,
        session_version=previous_version + 1,
    )


def create_session_token(cfg: PinLockConfig) -> str:
    """Create an HMAC-SHA256 signed token bound to session_version and expiry."""
    expires_at = int(time.time()) + SESSION_TTL_SECONDS
    body = f"v{cfg.session_version}.{expires_at}"
    sig = hmac.new(
        bytes.fromhex(cfg.signing_secret_hex),
        body.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{body}.{sig}"


def verify_session_token(cfg: PinLockConfig, token: Optional[str]) -> bool:
    if not cfg.enabled:
        return True
    if not token or not cfg.signing_secret_hex:
        return False
    parts = token.split(".")
    if len(parts) != 3:
        return False
    ver_part, exp_part, sig_part = parts
    if ver_part != f"v{cfg.session_version}":
        return False
    try:
        expires_at = int(exp_part)
    except ValueError:
        return False
    if expires_at < int(time.time()):
        return False
    body = f"{ver_part}.{exp_part}"
    expected_sig = hmac.new(
        bytes.fromhex(cfg.signing_secret_hex),
        body.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(sig_part, expected_sig)


def check_unlock_cooldown(client_key: str) -> int:
    """Return remaining cooldown seconds (>0 if throttled, 0 if allowed)."""
    record = _failed_attempts.get(client_key)
    if not record:
        return 0
    _count, blocked_until = record
    now = time.time()
    if blocked_until > now:
        return int(blocked_until - now) + 1
    return 0


def record_failed_unlock(client_key: str) -> int:
    """Increment failure count; return cooldown seconds if threshold hit."""
    count, blocked_until = _failed_attempts.get(client_key, (0, 0.0))
    now = time.time()
    if blocked_until > 0 and now >= blocked_until:
        count = 0
        blocked_until = 0.0
    count += 1
    if count >= MAX_FAILED_ATTEMPTS:
        blocked_until = now + COOLDOWN_SECONDS
        _failed_attempts[client_key] = (count, blocked_until)
        return COOLDOWN_SECONDS
    _failed_attempts[client_key] = (count, 0.0)
    return 0


def clear_failed_unlocks(client_key: str) -> None:
    _failed_attempts.pop(client_key, None)
