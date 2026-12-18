"""Safe static file serving for /media and /config/thumbs with strict path confinement."""

from __future__ import annotations

import mimetypes
from pathlib import Path

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse

from app.config import get_settings

router = APIRouter(tags=["files"])

ALLOWED_MEDIA_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".jpg",
        ".jpeg",
        ".png",
        ".webp",
        ".gif",
        ".avif",
        ".bmp",
        ".mp4",
        ".webm",
        ".mov",
        ".m4v",
        ".mkv",
    }
)

ALLOWED_THUMB_EXTENSIONS: frozenset[str] = frozenset(
    {".webp", ".jpg", ".jpeg", ".png", ".gif", ".avif"}
)


def _resolve_confined_file(
    base_dir: Path, requested_path: str, allowed_extensions: frozenset[str]
) -> Path:
    """Resolve requested_path strictly within base_dir, blocking traversal and symlinks outside root."""
    if not requested_path or "\x00" in requested_path or "\\" in requested_path:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file path."
        )

    cleaned = requested_path.lstrip("/")
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file path."
        )

    resolved_base = base_dir.resolve()
    candidate = (resolved_base / cleaned).resolve()

    if not candidate.is_relative_to(resolved_base) or candidate == resolved_base:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied."
        )

    if not candidate.exists() or not candidate.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File not found."
        )

    if candidate.suffix.lower() not in allowed_extensions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Unsupported file type."
        )

    return candidate


def _build_safe_file_response(file_path: Path, cache_max_age: int) -> FileResponse:
    media_type, _ = mimetypes.guess_type(file_path.name)
    return FileResponse(
        path=file_path,
        media_type=media_type or "application/octet-stream",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline",
            "Cache-Control": f"private, max-age={cache_max_age}",
        },
    )


@router.get("/media/{file_path:path}")
async def serve_media_file(file_path: str) -> FileResponse:
    settings = get_settings()
    resolved = _resolve_confined_file(
        settings.media_dir, file_path, ALLOWED_MEDIA_EXTENSIONS
    )
    return _build_safe_file_response(resolved, cache_max_age=86400)


@router.get("/thumbs/{file_path:path}")
@router.get("/config/thumbs/{file_path:path}")
async def serve_thumb_file(file_path: str) -> FileResponse:
    settings = get_settings()
    resolved = _resolve_confined_file(
        settings.thumbs_dir, file_path, ALLOWED_THUMB_EXTENSIONS
    )
    return _build_safe_file_response(resolved, cache_max_age=604800)
