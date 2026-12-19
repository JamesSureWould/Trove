"""FastAPI application entrypoint for Trove."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import AsyncSessionLocal, engine, get_db, init_db
from app.routers import (
    auth,
    babepedia,
    duplicates,
    files,
    jobs,
    media,
    performers,
    scanner,
    settings as settings_router,
)
from app.schemas import HealthResponse
from app.services.auth_service import (
    SESSION_COOKIE_NAME,
    get_pin_lock_config,
    verify_session_token,
)
from app.services.downloader import download_manager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    settings.ensure_directories()
    await init_db()
    await download_manager.start()
    yield
    await download_manager.stop()
    await engine.dispose()


settings = get_settings()

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

_PROTECTED_PATH_PREFIXES = ("/api/", "/media/", "/thumbs/", "/config/thumbs/")
_PUBLIC_API_PATHS = ("/api/health", "/api/auth/")


@app.middleware("http")
async def enforce_pin_lock_and_headers(request, call_next):
    path = request.url.path
    if (
        request.method != "OPTIONS"
        and any(path.startswith(prefix) for prefix in _PROTECTED_PATH_PREFIXES)
        and not any(path == p or path.startswith(p) for p in _PUBLIC_API_PATHS)
    ):
        async with AsyncSessionLocal() as db:
            lock_cfg = await get_pin_lock_config(db)
        if lock_cfg.enabled:
            token = request.cookies.get(SESSION_COOKIE_NAME)
            if not verify_session_token(lock_cfg, token):
                locked_resp = JSONResponse(
                    status_code=status.HTTP_423_LOCKED,
                    content={"detail": "Trove is locked. Enter PIN or password to unlock."},
                )
                locked_resp.headers["X-Trove-Backend"] = "1"
                return locked_resp

    response = await call_next(request)
    response.headers["X-Trove-Backend"] = "1"
    return response


app.include_router(auth.router)
app.include_router(performers.router)
app.include_router(babepedia.router)
app.include_router(scanner.router)
app.include_router(settings_router.router)
app.include_router(jobs.router)
app.include_router(duplicates.router)
app.include_router(media.router)
app.include_router(files.router)


@app.get("/api/health", response_model=HealthResponse, tags=["system"])
async def health_check(db: AsyncSession = Depends(get_db)) -> HealthResponse:
    journal_mode = await db.scalar(text("PRAGMA journal_mode;"))
    return HealthResponse(
        status="ok",
        app=settings.app_name,
        version=settings.app_version,
        config_dir=str(settings.config_dir),
        media_dir=str(settings.media_dir),
        downloads_dir=str(settings.downloads_dir),
        database_wal=str(journal_mode or "").lower() == "wal",
        global_phash_dedup=settings.global_phash_dedup,
        phash_threshold=settings.phash_threshold,
    )


# Serve compiled React SPA in single-container production mode
_RESERVED_PREFIXES = ("api/", "media/", "thumbs/", "config/thumbs/")


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str) -> FileResponse:
    if any(full_path.startswith(prefix) for prefix in _RESERVED_PREFIXES):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Endpoint not found."
        )

    dist_dir = settings.frontend_dist_dir.resolve()
    index_file = dist_dir / "index.html"
    if not index_file.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Frontend bundle not built. Run npm run build or use the Vite dev server.",
        )

    if full_path and "\x00" not in full_path and "\\" not in full_path:
        candidate = (dist_dir / full_path.lstrip("/")).resolve()
        if candidate.is_relative_to(dist_dir) and candidate.is_file():
            return FileResponse(path=candidate)

    return FileResponse(path=index_file)
