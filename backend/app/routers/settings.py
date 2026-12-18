"""Settings and Netscape cookies.txt management API endpoints."""

from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas import (
    CookieFileRead,
    CookieScope,
    CookieTextUploadRequest,
    RuntimeSettingsRead,
    RuntimeSettingsUpdate,
)
from app.services.downloader import download_manager
from app.services.settings_service import (
    MAX_COOKIE_FILE_BYTES,
    delete_cookie_file,
    get_runtime_settings,
    list_cookie_files,
    save_cookie_file,
    update_runtime_settings,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("", response_model=RuntimeSettingsRead)
async def read_settings(db: AsyncSession = Depends(get_db)) -> RuntimeSettingsRead:
    return await get_runtime_settings(
        db, next_auto_sync_at=download_manager.next_auto_sync_at
    )


@router.patch("", response_model=RuntimeSettingsRead)
async def patch_settings(
    payload: RuntimeSettingsUpdate,
    db: AsyncSession = Depends(get_db),
) -> RuntimeSettingsRead:
    try:
        return await update_runtime_settings(
            db, payload, next_auto_sync_at=download_manager.next_auto_sync_at
        )
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        ) from err


@router.get("/cookies", response_model=List[CookieFileRead])
async def read_cookie_files() -> List[CookieFileRead]:
    """List metadata for all cookie scopes without exposing raw session tokens."""
    return list_cookie_files()


@router.put("/cookies/{scope}", response_model=CookieFileRead)
async def put_cookie_text(
    scope: CookieScope,
    payload: CookieTextUploadRequest,
) -> CookieFileRead:
    try:
        return save_cookie_file(scope, payload.content)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        ) from err


@router.post("/cookies/{scope}/upload", response_model=CookieFileRead)
async def upload_cookie_file(
    scope: CookieScope,
    file: UploadFile = File(...),
) -> CookieFileRead:
    raw_bytes = await file.read(MAX_COOKIE_FILE_BYTES + 1)
    if len(raw_bytes) > MAX_COOKIE_FILE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Cookie file exceeds the 2 MB limit.",
        )
    try:
        raw_text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cookie file must be UTF-8 plain text (Netscape cookies.txt format).",
        ) from err

    try:
        return save_cookie_file(scope, raw_text)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        ) from err


@router.delete("/cookies/{scope}", response_model=CookieFileRead)
async def remove_cookie_file(scope: CookieScope) -> CookieFileRead:
    try:
        return delete_cookie_file(scope)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        ) from err
