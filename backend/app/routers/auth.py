"""Optional PIN/password lock screen endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas import AuthPinUpdateRequest, AuthStatusRead, AuthUnlockRequest
from app.services.auth_service import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    PinLockConfig,
    build_new_lock_config,
    check_unlock_cooldown,
    clear_failed_unlocks,
    create_session_token,
    get_pin_lock_config,
    record_failed_unlock,
    save_pin_lock_config,
    verify_secret,
    verify_session_token,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _client_key(request: Request) -> str:
    return request.client.host if request.client else "local"


def _set_session_cookie(response: Response, token: str, request: Request) -> None:
    is_https = request.url.scheme == "https" or (
        request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/", samesite="lax")


@router.get("/status", response_model=AuthStatusRead)
async def get_auth_status(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> AuthStatusRead:
    cfg = await get_pin_lock_config(db)
    if not cfg.enabled:
        return AuthStatusRead(enabled=False, locked=False)
    token = request.cookies.get(SESSION_COOKIE_NAME)
    unlocked = verify_session_token(cfg, token)
    return AuthStatusRead(enabled=True, locked=not unlocked)


@router.post("/unlock", response_model=AuthStatusRead)
async def unlock_session(
    payload: AuthUnlockRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> AuthStatusRead:
    cfg = await get_pin_lock_config(db)
    if not cfg.enabled:
        return AuthStatusRead(enabled=False, locked=False)

    key = _client_key(request)
    cooldown = check_unlock_cooldown(key)
    if cooldown > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many failed attempts. Try again in {cooldown}s.",
        )

    if not verify_secret(cfg, payload.secret):
        wait_sec = record_failed_unlock(key)
        if wait_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Incorrect PIN/password. Locked out for {wait_sec}s.",
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect PIN or password.",
        )

    clear_failed_unlocks(key)
    token = create_session_token(cfg)
    _set_session_cookie(response, token, request)
    return AuthStatusRead(enabled=True, locked=False)


@router.post("/lock", response_model=AuthStatusRead)
async def lock_session(
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> AuthStatusRead:
    cfg = await get_pin_lock_config(db)
    _clear_session_cookie(response)
    return AuthStatusRead(enabled=cfg.enabled, locked=cfg.enabled)


@router.put("/pin", response_model=AuthStatusRead)
async def update_pin_lock(
    payload: AuthPinUpdateRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> AuthStatusRead:
    cfg = await get_pin_lock_config(db)
    token = request.cookies.get(SESSION_COOKIE_NAME)
    is_unlocked = verify_session_token(cfg, token)

    # Require current PIN/password whenever lock is enabled and user is changing or disabling it
    if cfg.enabled:
        if payload.current_secret is not None:
            if not verify_secret(cfg, payload.current_secret):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Current PIN or password is incorrect.",
                )
        elif not is_unlocked:
            raise HTTPException(
                status_code=status.HTTP_423_LOCKED,
                detail="Unlock the app or provide the current PIN/password first.",
            )

    if not payload.enabled:
        disabled = PinLockConfig(enabled=False, session_version=cfg.session_version + 1)
        await save_pin_lock_config(db, disabled)
        _clear_session_cookie(response)
        return AuthStatusRead(enabled=False, locked=False)

    if not payload.new_secret or len(payload.new_secret) < 4:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="PIN or password must be at least 4 characters.",
        )

    updated = build_new_lock_config(payload.new_secret, previous_version=cfg.session_version)
    await save_pin_lock_config(db, updated)
    new_token = create_session_token(updated)
    _set_session_cookie(response, new_token, request)
    return AuthStatusRead(enabled=True, locked=False)
