"""Async SQLAlchemy 2.0 database engine configured for SQLite in WAL mode."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    """Declarative base class for all Trove SQLAlchemy models."""


def _configure_sqlite_pragmas(dbapi_connection: Any, _connection_record: Any) -> None:
    """Enforce WAL mode, foreign keys, and busy timeout on every SQLite connection."""
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.execute("PRAGMA busy_timeout=15000;")
        cursor.execute("PRAGMA temp_store=MEMORY;")
        cursor.execute("PRAGMA cache_size=-32000;")
    finally:
        cursor.close()


def build_engine() -> AsyncEngine:
    settings = get_settings()
    settings.ensure_directories()

    engine = create_async_engine(
        settings.database_url,
        echo=False,
        future=True,
        connect_args={"timeout": 30},
    )
    event.listen(engine.sync_engine, "connect", _configure_sqlite_pragmas)
    return engine


engine: AsyncEngine = build_engine()

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
    autocommit=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding an async database session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


async def init_db() -> None:
    """Initialize all database tables and apply lightweight additive SQLite migrations."""
    # Import models so Base.metadata is fully populated before create_all
    from sqlalchemy import text
    from app import models  # noqa: F401

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        columns_result = await conn.execute(text("PRAGMA table_info(tracked_sources);"))
        existing_cols = {row[1] for row in columns_result.fetchall()}
        if "sync_interval_minutes" not in existing_cols:
            await conn.execute(
                text("ALTER TABLE tracked_sources ADD COLUMN sync_interval_minutes INTEGER;")
            )
        if "source_override" not in existing_cols:
            await conn.execute(
                text("ALTER TABLE tracked_sources ADD COLUMN source_override VARCHAR(128);")
            )

        jobs_cols_res = await conn.execute(text("PRAGMA table_info(scrape_jobs);"))
        existing_job_cols = {row[1] for row in jobs_cols_res.fetchall()}
        if "max_items" not in existing_job_cols:
            await conn.execute(
                text("ALTER TABLE scrape_jobs ADD COLUMN max_items INTEGER;")
            )
        if "sync_mode" not in existing_job_cols:
            await conn.execute(
                text("ALTER TABLE scrape_jobs ADD COLUMN sync_mode VARCHAR(16);")
            )

        media_cols_res = await conn.execute(text("PRAGMA table_info(media_items);"))
        existing_media_cols = {row[1] for row in media_cols_res.fetchall()}
        if "posted_date_source" not in existing_media_cols:
            await conn.execute(
                text(
                    "ALTER TABLE media_items ADD COLUMN posted_date_source VARCHAR(24);"
                )
            )
