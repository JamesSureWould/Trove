"""Normalized SQLAlchemy 2.0 ORM models for Trove."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Optional

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class PlatformEnum(str, Enum):
    INSTAGRAM = "instagram"
    TIKTOK = "tiktok"
    TWITTER = "twitter"
    REDDIT = "reddit"
    OTHER = "other"


class MediaTypeEnum(str, Enum):
    IMAGE = "image"
    VIDEO = "video"


class ScrapeJobStatusEnum(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"


class Performer(Base):
    __tablename__ = "performers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    slug: Mapped[str] = mapped_column(String(220), nullable=False, unique=True, index=True)
    bio: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    avatar_path: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    babepedia_url: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    aliases: Mapped[List[str]] = mapped_column(JSON, nullable=False, default=list)
    metadata_json: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    stash_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    tracked_sources: Mapped[List["TrackedSource"]] = relationship(
        back_populates="performer",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    media_items: Mapped[List["MediaItem"]] = relationship(
        back_populates="performer",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    scrape_jobs: Mapped[List["ScrapeJob"]] = relationship(
        back_populates="performer",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class TrackedSource(Base):
    __tablename__ = "tracked_sources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    performer_id: Mapped[int] = mapped_column(
        ForeignKey("performers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    platform: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    url: Mapped[str] = mapped_column(String(1024), nullable=False)
    handle: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    auto_sync_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sync_interval_minutes: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, default=None)
    source_override: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, default=None)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    performer: Mapped["Performer"] = relationship(back_populates="tracked_sources")
    scrape_jobs: Mapped[List["ScrapeJob"]] = relationship(
        back_populates="source",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    __table_args__ = (
        UniqueConstraint("performer_id", "url", name="uq_tracked_sources_performer_url"),
    )


class MediaTag(Base):
    __tablename__ = "media_tags"

    media_item_id: Mapped[int] = mapped_column(
        ForeignKey("media_items.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[int] = mapped_column(
        ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True
    )


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False, unique=True, index=True)
    namespace: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    media_items: Mapped[List["MediaItem"]] = relationship(
        secondary="media_tags",
        back_populates="tags",
    )


class MediaItem(Base):
    __tablename__ = "media_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    performer_id: Mapped[int] = mapped_column(
        ForeignKey("performers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    file_path: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True)
    thumb_path: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    media_type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    primary_platform: Mapped[str] = mapped_column(
        String(32), nullable=False, default=PlatformEnum.OTHER.value, index=True
    )
    width: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    height: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    file_size: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duration_sec: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    phash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    original_posted_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    posted_date_source: Mapped[Optional[str]] = mapped_column(
        String(24), nullable=True, default=None, index=True
    )
    rating: Mapped[int] = mapped_column(Integer, nullable=False, default=0, index=True)
    is_favorite: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    is_trashed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )

    performer: Mapped["Performer"] = relationship(back_populates="media_items")
    provenance: Mapped[List["MediaProvenance"]] = relationship(
        back_populates="media_item",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="MediaProvenance.discovered_at.desc()",
    )
    tags: Mapped[List["Tag"]] = relationship(
        secondary="media_tags",
        back_populates="media_items",
    )

    __table_args__ = (
        CheckConstraint("rating >= 0 AND rating <= 5", name="ck_media_items_rating_range"),
        Index("ix_media_items_performer_phash", "performer_id", "phash"),
        Index("ix_media_items_trashed_created", "is_trashed", "created_at"),
    )


class MediaProvenance(Base):
    __tablename__ = "media_provenance"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    media_item_id: Mapped[int] = mapped_column(
        ForeignKey("media_items.id", ondelete="CASCADE"), nullable=False, index=True
    )
    platform: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    source_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    post_id: Mapped[Optional[str]] = mapped_column(String(256), nullable=True, index=True)
    post_title: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    post_caption: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    posted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    subreddit: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    discovered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    media_item: Mapped["MediaItem"] = relationship(back_populates="provenance")


class ScrapeJob(Base):
    __tablename__ = "scrape_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    performer_id: Mapped[int] = mapped_column(
        ForeignKey("performers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("tracked_sources.id", ondelete="SET NULL"), nullable=True, index=True
    )
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default=ScrapeJobStatusEnum.QUEUED.value, index=True
    )
    items_downloaded: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    items_deduped: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sync_mode: Mapped[Optional[str]] = mapped_column(String(16), nullable=True, default=None)
    max_items: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, default=None)
    log_output: Mapped[str] = mapped_column(Text, nullable=False, default="")
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )

    performer: Mapped["Performer"] = relationship(back_populates="scrape_jobs")
    source: Mapped[Optional["TrackedSource"]] = relationship(back_populates="scrape_jobs")


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    value_json: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

