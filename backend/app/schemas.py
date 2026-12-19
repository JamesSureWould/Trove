"""Pydantic v2 request and response schemas for Trove."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

PlatformType = Literal["instagram", "tiktok", "twitter", "reddit", "other"]
CookieScope = Literal["global", "instagram", "tiktok", "twitter", "reddit", "other"]
MediaType = Literal["image", "video"]
ScrapeJobStatus = Literal["queued", "running", "completed", "failed"]
SyncMode = Literal["latest", "backfill", "unlimited"]
JobDiagnosticCode = Literal[
    "expired_cookies",
    "rate_limited",
    "auth_required",
    "not_found",
    "binary_missing",
    "cancelled",
    "unknown_error",
]


def _validate_http_url(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("URL must use http:// or https:// with a valid hostname.")
    return cleaned


def _validate_source_folder(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned or "\x00" in cleaned:
        raise ValueError("Source folder must be a single valid folder name without slashes or '..'.")
    if cleaned in (".", ".."):
        raise ValueError("Source folder cannot be '.' or '..'.")
    return cleaned


# ==============================================================================
# Performers
# ==============================================================================


class PerformerBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    bio: Optional[str] = Field(default=None, max_length=5000)
    avatar_path: Optional[str] = Field(default=None, max_length=512)
    babepedia_url: Optional[str] = Field(default=None, max_length=1024)
    aliases: List[str] = Field(default_factory=list)
    metadata_json: Dict[str, Any] = Field(default_factory=dict)
    stash_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Performer name cannot be blank.")
        return cleaned

    @field_validator("babepedia_url")
    @classmethod
    def validate_babepedia_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_http_url(v)

    @field_validator("aliases")
    @classmethod
    def clean_aliases(cls, v: List[str]) -> List[str]:
        seen: set[str] = set()
        result: List[str] = []
        for alias in v:
            item = alias.strip()
            if item and item.lower() not in seen:
                seen.add(item.lower())
                result.append(item)
        return result


class PerformerCreate(PerformerBase):
    slug: Optional[str] = Field(default=None, max_length=220)


class PerformerUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    bio: Optional[str] = Field(default=None, max_length=5000)
    avatar_path: Optional[str] = Field(default=None, max_length=512)
    babepedia_url: Optional[str] = Field(default=None, max_length=1024)
    aliases: Optional[List[str]] = None
    metadata_json: Optional[Dict[str, Any]] = None
    stash_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("babepedia_url")
    @classmethod
    def validate_babepedia_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_http_url(v)


class TrackedSourceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    performer_id: int
    platform: PlatformType
    url: str
    handle: Optional[str] = None
    is_active: bool
    last_synced_at: Optional[datetime] = None
    auto_sync_enabled: bool
    sync_interval_minutes: Optional[int] = None
    source_override: Optional[str] = None
    created_at: datetime


class PerformerRead(PerformerBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    slug: str
    created_at: datetime
    media_count: int = 0
    source_count: int = 0
    tracked_sources: List[TrackedSourceRead] = Field(default_factory=list)


class PerformerListResponse(BaseModel):
    items: List[PerformerRead]
    total: int
    page: int
    page_size: int


class PerformerTimelineYearCount(BaseModel):
    year: int
    count: int


class PerformerTimelineRead(BaseModel):
    performer_id: int
    total_items: int
    verified_count: int
    earliest_posted_at: Optional[datetime] = None
    latest_posted_at: Optional[datetime] = None
    min_age_at_posting: Optional[int] = None
    max_age_at_posting: Optional[int] = None
    birthdate_precision: Optional[Literal["day", "month", "year"]] = None
    years: List[PerformerTimelineYearCount] = Field(default_factory=list)


# ==============================================================================
# Tags & Provenance
# ==============================================================================


class TagRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    namespace: Optional[str] = None
    usage_count: int = 0


class TagAddRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)

    @field_validator("name")
    @classmethod
    def normalize_tag(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if not cleaned:
            raise ValueError("Tag cannot be blank.")
        return cleaned


class MediaProvenanceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    media_item_id: int
    platform: PlatformType
    source_url: str
    post_id: Optional[str] = None
    post_title: Optional[str] = None
    post_caption: Optional[str] = None
    posted_at: Optional[datetime] = None
    subreddit: Optional[str] = None
    discovered_at: datetime


# ==============================================================================
# Media Items
# ==============================================================================


PostedDateSource = Literal["sidecar", "platform_id", "exif"]


class MediaItemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    performer_id: int
    performer_name: Optional[str] = None
    performer_slug: Optional[str] = None
    performer_birthdate: Optional[str] = None
    file_path: str
    thumb_path: Optional[str] = None
    media_url: str
    thumb_url: Optional[str] = None
    media_type: MediaType
    primary_platform: PlatformType
    width: Optional[int] = None
    height: Optional[int] = None
    file_size: int
    duration_sec: Optional[float] = None
    sha256: str
    phash: Optional[str] = None
    original_posted_at: Optional[datetime] = None
    posted_date_source: Optional[PostedDateSource] = None
    rating: int
    is_favorite: bool
    is_trashed: bool
    created_at: datetime
    tags: List[str] = Field(default_factory=list)
    provenance: List[MediaProvenanceRead] = Field(default_factory=list)


class MediaItemUpdate(BaseModel):
    rating: Optional[int] = Field(default=None, ge=0, le=5)
    is_favorite: Optional[bool] = None
    is_trashed: Optional[bool] = None


class MediaListResponse(BaseModel):
    items: List[MediaItemRead]
    total: int
    page: int
    page_size: int
    has_more: bool


# ==============================================================================
# Scrape Jobs & System Info
# ==============================================================================


JobPhase = Literal[
    "queued",
    "starting",
    "downloading",
    "ingesting",
    "completed",
    "failed",
]
JobTotalSource = Literal["exact", "profile_estimate", "sync_limit", "backfill_target", "ingest"]


class JobProgressRead(BaseModel):
    phase: JobPhase = "queued"
    sync_mode: Optional[SyncMode] = None
    items_processed: int = 0
    items_total: Optional[int] = None
    items_remaining: Optional[int] = None
    total_source: Optional[JobTotalSource] = None
    progress_percent: Optional[float] = None
    rate_per_min: Optional[float] = None
    eta_seconds: Optional[int] = None
    elapsed_seconds: Optional[int] = None
    bytes_downloaded: int = 0
    archive_existing_count: Optional[int] = None
    current_item: Optional[str] = None
    queue_position: Optional[int] = None
    queue_total: Optional[int] = None


class ScrapeJobRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    performer_id: int
    performer_name: Optional[str] = None
    source_id: Optional[int] = None
    source_platform: Optional[PlatformType] = None
    source_handle: Optional[str] = None
    source_url: Optional[str] = None
    status: ScrapeJobStatus
    items_downloaded: int
    items_deduped: int
    sync_mode: Optional[SyncMode] = None
    max_items: Optional[int] = None
    log_output: str
    staging_path: Optional[str] = None
    diagnostic_code: Optional[JobDiagnosticCode] = None
    diagnostic_hint: Optional[str] = None
    progress_message: Optional[str] = None
    progress: Optional[JobProgressRead] = None
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    created_at: datetime


class ScrapeJobListResponse(BaseModel):
    items: List[ScrapeJobRead]
    total: int
    queued_count: int
    running_count: int
    completed_count: int
    failed_count: int
    scheduler_enabled: bool
    next_auto_sync_at: Optional[datetime] = None


class SyncTriggerResponse(BaseModel):
    jobs: List[ScrapeJobRead]
    skipped_sources: int = 0
    message: str


class HealthResponse(BaseModel):
    status: Literal["ok"]
    app: str
    version: str
    config_dir: str
    media_dir: str
    downloads_dir: str = "/downloads"
    database_wal: bool
    global_phash_dedup: bool
    phash_threshold: int


# ==============================================================================
# Tracked Sources CRUD
# ==============================================================================


class TrackedSourceCreate(BaseModel):
    platform: PlatformType
    url: str = Field(..., min_length=4, max_length=1024)
    handle: Optional[str] = Field(default=None, max_length=200)
    is_active: bool = True
    auto_sync_enabled: bool = False
    sync_interval_minutes: Optional[int] = Field(default=None, ge=15, le=43200)
    source_override: Optional[str] = Field(default=None, max_length=128)

    @field_validator("url")
    @classmethod
    def validate_source_url(cls, v: str) -> str:
        validated = _validate_http_url(v)
        if not validated:
            raise ValueError("A valid http:// or https:// URL is required.")
        return validated

    @field_validator("source_override")
    @classmethod
    def validate_source_override(cls, v: Optional[str]) -> Optional[str]:
        return _validate_source_folder(v)


class TrackedSourceUpdate(BaseModel):
    platform: Optional[PlatformType] = None
    url: Optional[str] = Field(default=None, min_length=4, max_length=1024)
    handle: Optional[str] = Field(default=None, max_length=200)
    is_active: Optional[bool] = None
    auto_sync_enabled: Optional[bool] = None
    sync_interval_minutes: Optional[int] = Field(default=None, ge=15, le=43200)
    source_override: Optional[str] = Field(default=None, max_length=128)

    @field_validator("url")
    @classmethod
    def validate_source_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_http_url(v)

    @field_validator("source_override")
    @classmethod
    def validate_source_override(cls, v: Optional[str]) -> Optional[str]:
        return _validate_source_folder(v)


# ==============================================================================
# Babepedia Scraper Preview & Import
# ==============================================================================


class BabepediaPreviewRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=1024)
    html: Optional[str] = Field(default=None, max_length=5_000_000)

    @field_validator("url")
    @classmethod
    def validate_url(cls, v: str) -> str:
        validated = _validate_http_url(v)
        if not validated:
            raise ValueError("A valid Babepedia http:// or https:// URL is required.")
        return validated


class BabepediaSocialLinkSchema(BaseModel):
    platform: PlatformType
    url: str = Field(..., min_length=4, max_length=1024)
    handle: Optional[str] = Field(default=None, max_length=200)
    label: Optional[str] = Field(default=None, max_length=120)
    auto_sync_enabled: bool = False
    sync_interval_minutes: Optional[int] = Field(default=None, ge=15, le=43200)
    source_override: Optional[str] = Field(default=None, max_length=128)

    @field_validator("url")
    @classmethod
    def validate_social_url(cls, v: str) -> str:
        validated = _validate_http_url(v)
        if not validated:
            raise ValueError("Social link must use http:// or https://.")
        return validated

    @field_validator("source_override")
    @classmethod
    def validate_social_override(cls, v: Optional[str]) -> Optional[str]:
        return _validate_source_folder(v)


class BabepediaPreviewResponse(BaseModel):
    babepedia_url: str
    name: str
    bio: Optional[str] = None
    avatar_url: Optional[str] = None
    aliases: List[str] = Field(default_factory=list)
    metadata_json: Dict[str, str] = Field(default_factory=dict)
    social_links: List[BabepediaSocialLinkSchema] = Field(default_factory=list)
    gallery_images: List[str] = Field(default_factory=list)


class BabepediaImportRequest(PerformerBase):
    avatar_url: Optional[str] = Field(default=None, max_length=1024)
    social_links: List[BabepediaSocialLinkSchema] = Field(default_factory=list)
    gallery_images: List[str] = Field(default_factory=list)

    @field_validator("avatar_url")
    @classmethod
    def validate_avatar_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_http_url(v)

    @field_validator("gallery_images")
    @classmethod
    def validate_gallery_images(cls, urls: List[str]) -> List[str]:
        cleaned: List[str] = []
        seen: set[str] = set()
        for raw in urls[:100]:
            validated = _validate_http_url(raw)
            if validated and validated not in seen:
                seen.add(validated)
                cleaned.append(validated)
        return cleaned


# ==============================================================================
# Local Library Scanner
# ==============================================================================


class ScanRequest(BaseModel):
    performer_folder: Optional[str] = Field(default=None, max_length=200)

    @field_validator("performer_folder")
    @classmethod
    def validate_folder(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            return None
        if "/" in cleaned or "\\" in cleaned or ".." in cleaned or "\x00" in cleaned:
            raise ValueError("Performer folder must be a single directory name.")
        return cleaned


class ScanStatusResponse(BaseModel):
    is_running: bool
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    target_performer: Optional[str] = None
    files_scanned: int
    files_added: int
    files_skipped: int
    performers_created: int
    thumbs_generated: int
    current_file: Optional[str] = None
    errors: List[str] = Field(default_factory=list)


# ==============================================================================
# Downloader Settings & Cookie Manager
# ==============================================================================


class RuntimeSettingsRead(BaseModel):
    sleep_request_min: float = Field(default=1.5, ge=0.0, le=60.0)
    sleep_request_max: float = Field(default=4.5, ge=0.0, le=120.0)
    sleep_between_jobs_sec: float = Field(default=3.0, ge=0.0, le=300.0)
    max_concurrent_jobs: int = Field(default=1, ge=1, le=4)
    default_sync_mode: SyncMode = "unlimited"
    max_items_per_sync: int = Field(default=0, ge=0, le=50000)
    auto_sync_enabled: bool = False
    auto_sync_interval_minutes: int = Field(default=360, ge=15, le=43200)
    global_phash_dedup: bool = False
    phash_threshold: int = Field(default=6, ge=0, le=32)
    next_auto_sync_at: Optional[datetime] = None
    gallery_dl_available: bool = True


class RuntimeSettingsUpdate(BaseModel):
    sleep_request_min: Optional[float] = Field(default=None, ge=0.0, le=60.0)
    sleep_request_max: Optional[float] = Field(default=None, ge=0.0, le=120.0)
    sleep_between_jobs_sec: Optional[float] = Field(default=None, ge=0.0, le=300.0)
    max_concurrent_jobs: Optional[int] = Field(default=None, ge=1, le=4)
    default_sync_mode: Optional[SyncMode] = None
    max_items_per_sync: Optional[int] = Field(default=None, ge=0, le=50000)
    auto_sync_enabled: Optional[bool] = None
    auto_sync_interval_minutes: Optional[int] = Field(default=None, ge=15, le=43200)
    global_phash_dedup: Optional[bool] = None
    phash_threshold: Optional[int] = Field(default=None, ge=0, le=32)


class CookieFileRead(BaseModel):
    scope: CookieScope
    filename: str
    exists: bool
    file_size: int = 0
    cookie_count: int = 0
    domains: List[str] = Field(default_factory=list)
    has_expired_entries: bool = False
    expired_count: int = 0
    earliest_expiry: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class CookieTextUploadRequest(BaseModel):
    content: str = Field(..., min_length=10, max_length=2_000_000)


# ==============================================================================
# Near-Duplicates Review
# ==============================================================================


class NearDuplicatePairRead(BaseModel):
    pair_key: str
    distance: float
    left_item: MediaItemRead
    right_item: MediaItemRead
    recommended_keep_id: int
    recommendation_reason: str


class NearDuplicateListResponse(BaseModel):
    pairs: List[NearDuplicatePairRead]
    total: int
    min_distance: int
    max_distance: int


class DuplicateMergeRequest(BaseModel):
    keep_id: int = Field(..., ge=1)
    discard_id: int = Field(..., ge=1)


class DuplicateDismissRequest(BaseModel):
    item_a_id: int = Field(..., ge=1)
    item_b_id: int = Field(..., ge=1)


# ==============================================================================
# Optional PIN / Password Lock Screen
# ==============================================================================


class AuthStatusRead(BaseModel):
    enabled: bool
    locked: bool


class AuthUnlockRequest(BaseModel):
    secret: str = Field(..., min_length=1, max_length=128)


class AuthPinUpdateRequest(BaseModel):
    enabled: bool
    current_secret: Optional[str] = Field(default=None, min_length=1, max_length=128)
    new_secret: Optional[str] = Field(default=None, min_length=4, max_length=128)


# ==============================================================================
# Source Folder Re-Routing (Single & Bulk Atomic Disk + DB Move)
# ==============================================================================


class MediaMoveSourceRequest(BaseModel):
    source_folder: str = Field(..., min_length=1, max_length=128)

    @field_validator("source_folder")
    @classmethod
    def validate_folder(cls, v: str) -> str:
        cleaned = _validate_source_folder(v)
        if not cleaned:
            raise ValueError("Destination source folder cannot be blank.")
        return cleaned


class BulkMediaMoveSourceRequest(BaseModel):
    media_ids: List[int] = Field(..., min_length=1, max_length=500)
    source_folder: str = Field(..., min_length=1, max_length=128)

    @field_validator("source_folder")
    @classmethod
    def validate_folder(cls, v: str) -> str:
        cleaned = _validate_source_folder(v)
        if not cleaned:
            raise ValueError("Destination source folder cannot be blank.")
        return cleaned


class BulkMediaMoveSourceResponse(BaseModel):
    items: List[MediaItemRead]
    moved_count: int
    target_folder: str




