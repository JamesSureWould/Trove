"""Media listing, filtering, rating/favorite updates, and tag endpoints."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from typing import List, Literal, Optional, Tuple
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.database import get_db
from app.models import MediaItem, MediaTag, Performer, Tag
from app.schemas import (
    BulkMediaMoveSourceRequest,
    BulkMediaMoveSourceResponse,
    MediaItemRead,
    MediaItemUpdate,
    MediaListResponse,
    MediaMoveSourceRequest,
    MediaProvenanceRead,
    TagAddRequest,
    TagRead,
)
from app.services.ingest import (
    choose_final_destination,
    extract_source_folder_from_path,
    folder_to_primary_platform,
    sanitize_fs_name,
)
from app.services.search_parser import apply_search_query, query_uses_age_filter
from app.services.verified_dates import BirthdateParts, parse_birthdate_parts

router = APIRouter(prefix="/api", tags=["media"])

SortOrder = Literal["newest", "oldest", "rating", "posted"]


def _encode_rel_path(rel_path: str) -> str:
    clean = rel_path.lstrip("/").replace("\\", "/")
    return "/".join(quote(segment, safe="") for segment in clean.split("/") if segment)


def _serialize_media(item: MediaItem) -> MediaItemRead:
    media_url = f"/media/{_encode_rel_path(item.file_path)}"
    thumb_url = (
        f"/thumbs/{_encode_rel_path(item.thumb_path)}" if item.thumb_path else media_url
    )

    raw_birth = (
        (item.performer.metadata_json or {}).get("birthdate")
        if item.performer
        else None
    )
    performer_birthdate = (
        str(raw_birth).strip()
        if raw_birth is not None and str(raw_birth).strip()
        else None
    )

    return MediaItemRead(
        id=item.id,
        performer_id=item.performer_id,
        performer_name=item.performer.name if item.performer else None,
        performer_slug=item.performer.slug if item.performer else None,
        performer_birthdate=performer_birthdate,
        file_path=item.file_path,
        thumb_path=item.thumb_path,
        media_url=media_url,
        thumb_url=thumb_url,
        media_type=item.media_type,  # type: ignore[arg-type]
        primary_platform=item.primary_platform,  # type: ignore[arg-type]
        width=item.width,
        height=item.height,
        file_size=item.file_size,
        duration_sec=item.duration_sec,
        sha256=item.sha256,
        phash=item.phash,
        original_posted_at=item.original_posted_at,
        posted_date_source=item.posted_date_source,  # type: ignore[arg-type]
        rating=item.rating,
        is_favorite=item.is_favorite,
        is_trashed=item.is_trashed,
        created_at=item.created_at,
        tags=sorted(tag.name for tag in item.tags),
        provenance=[
            MediaProvenanceRead.model_validate(prov) for prov in item.provenance
        ],
    )


@router.get("/media", response_model=MediaListResponse)
async def list_media(
    performer_id: Optional[int] = Query(default=None, ge=1),
    media_type: Optional[Literal["image", "video"]] = Query(default=None),
    platform: Optional[str] = Query(default=None, max_length=32),
    is_favorite: Optional[bool] = Query(default=None),
    min_rating: Optional[int] = Query(default=None, ge=0, le=5),
    include_trashed: bool = Query(default=False),
    q: Optional[str] = Query(default=None, max_length=300),
    sort: SortOrder = Query(default="newest"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=48, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> MediaListResponse:
    base_stmt = select(MediaItem)
    count_stmt = select(func.count(MediaItem.id))

    performer_birthdates = None
    if q and q.strip() and query_uses_age_filter(q):
        perf_rows = (
            await db.execute(select(Performer.id, Performer.metadata_json))
        ).all()
        performer_birthdates = {}
        for pid, meta_json in perf_rows:
            if isinstance(meta_json, dict) and meta_json.get("birthdate"):
                parts = parse_birthdate_parts(meta_json.get("birthdate"))
                if parts is not None:
                    performer_birthdates[pid] = parts

    def apply_filters(stmt):
        if not include_trashed:
            stmt = stmt.where(MediaItem.is_trashed.is_(False))
        if performer_id is not None:
            stmt = stmt.where(MediaItem.performer_id == performer_id)
        if media_type is not None:
            stmt = stmt.where(MediaItem.media_type == media_type)
        if platform:
            stmt = stmt.where(
                func.lower(MediaItem.primary_platform) == platform.strip().lower()
            )
        if is_favorite is not None:
            stmt = stmt.where(MediaItem.is_favorite.is_(is_favorite))
        if min_rating is not None:
            stmt = stmt.where(MediaItem.rating >= min_rating)
        if q and q.strip():
            stmt = apply_search_query(
                stmt, q.strip(), performer_birthdates=performer_birthdates
            )
        return stmt

    base_stmt = apply_filters(base_stmt)
    count_stmt = apply_filters(count_stmt)

    total = await db.scalar(count_stmt) or 0

    if sort == "oldest":
        order_clauses = (MediaItem.created_at.asc(), MediaItem.id.asc())
    elif sort == "rating":
        order_clauses = (MediaItem.rating.desc(), MediaItem.created_at.desc())
    elif sort == "posted":
        order_clauses = (
            MediaItem.original_posted_at.desc().nullslast(),
            MediaItem.created_at.desc(),
        )
    else:
        order_clauses = (MediaItem.created_at.desc(), MediaItem.id.desc())

    offset = (page - 1) * page_size
    result = await db.execute(
        base_stmt.options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .order_by(*order_clauses)
        .offset(offset)
        .limit(page_size)
    )
    items = [_serialize_media(item) for item in result.scalars().all()]

    return MediaListResponse(
        items=items,
        total=total,
        page=page,
        page_size=page_size,
        has_more=(offset + len(items)) < total,
    )


async def _move_media_items_source_folder(
    db: AsyncSession,
    items: List[MediaItem],
    raw_source_folder: str,
) -> Tuple[List[MediaItemRead], str, int]:
    """Move physical media file(s) into /media/<Performer>/<NewSource>/ and update SQLite atomically."""
    settings = get_settings()
    media_root = settings.media_dir.resolve()
    target_folder = sanitize_fs_name(raw_source_folder, fallback="Gallery")
    new_platform = folder_to_primary_platform(target_folder)

    moved_on_disk: List[Tuple[Path, Path]] = []
    old_dirs_to_prune: List[Path] = []
    moved_count = 0

    try:
        for item in items:
            performer_name = item.performer.name if item.performer else f"Performer {item.performer_id}"
            perf_folder = sanitize_fs_name(performer_name, fallback="Performer")
            old_abs = (media_root / item.file_path).resolve()
            if not old_abs.is_relative_to(media_root):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Existing media file path is outside the /media root.",
                )

            current_folder = extract_source_folder_from_path(item.file_path)
            target_dir = (media_root / perf_folder / target_folder).resolve()
            if not target_dir.is_relative_to(media_root):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Target source folder path escaped the /media root.",
                )

            already_in_target = (
                current_folder == target_folder and old_abs.parent == target_dir
            )
            if already_in_target:
                if item.primary_platform != new_platform:
                    item.primary_platform = new_platform
                    moved_count += 1
                continue

            dest_abs, new_rel_path = choose_final_destination(
                media_root=media_root,
                performer_name=performer_name,
                source_folder=target_folder,
                original_filename=Path(item.file_path).name,
                sha256=item.sha256,
            )

            if old_abs != dest_abs and old_abs.is_file():
                await asyncio.to_thread(shutil.move, str(old_abs), str(dest_abs))
                moved_on_disk.append((old_abs, dest_abs))
                old_dirs_to_prune.append(old_abs.parent)

            item.file_path = new_rel_path
            item.primary_platform = new_platform
            moved_count += 1

        await db.commit()
    except Exception:
        await db.rollback()
        for old_abs, dest_abs in reversed(moved_on_disk):
            try:
                if dest_abs.exists():
                    old_abs.parent.mkdir(parents=True, exist_ok=True)
                    await asyncio.to_thread(shutil.move, str(dest_abs), str(old_abs))
            except OSError:
                pass
        raise

    # Opportunistically remove emptied legacy source directories strictly inside /media
    seen_dirs: set[Path] = set()
    for old_dir in old_dirs_to_prune:
        if old_dir in seen_dirs:
            continue
        seen_dirs.add(old_dir)
        try:
            resolved_dir = old_dir.resolve()
            if resolved_dir != media_root and resolved_dir.is_relative_to(media_root):
                resolved_dir.rmdir()
        except OSError:
            pass

    for item in items:
        await db.refresh(item)

    return [_serialize_media(item) for item in items], target_folder, moved_count


@router.post("/media/bulk/move-source", response_model=BulkMediaMoveSourceResponse)
async def bulk_move_media_source_folder(
    payload: BulkMediaMoveSourceRequest,
    db: AsyncSession = Depends(get_db),
) -> BulkMediaMoveSourceResponse:
    unique_ids = list(dict.fromkeys(payload.media_ids))
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id.in_(unique_ids))
    )
    items = list((await db.execute(stmt)).scalars().all())
    if not items:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No matching media items found.",
        )

    serialized, target_folder, moved_count = await _move_media_items_source_folder(
        db=db,
        items=items,
        raw_source_folder=payload.source_folder,
    )
    return BulkMediaMoveSourceResponse(
        items=serialized,
        moved_count=moved_count,
        target_folder=target_folder,
    )


@router.post("/media/{media_id}/move-source", response_model=MediaItemRead)
async def move_media_source_folder(
    media_id: int,
    payload: MediaMoveSourceRequest,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id == media_id)
    )
    item = await db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media item not found.",
        )

    serialized, _, _ = await _move_media_items_source_folder(
        db=db,
        items=[item],
        raw_source_folder=payload.source_folder,
    )
    return serialized[0]


@router.get("/media/{media_id}", response_model=MediaItemRead)
async def get_media_item(
    media_id: int,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id == media_id)
    )
    item = await db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Media item not found."
        )
    return _serialize_media(item)


@router.patch("/media/{media_id}", response_model=MediaItemRead)
async def update_media_item(
    media_id: int,
    payload: MediaItemUpdate,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id == media_id)
    )
    item = await db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Media item not found."
        )

    updates = payload.model_dump(exclude_unset=True)
    for field_name, value in updates.items():
        setattr(item, field_name, value)

    await db.commit()
    await db.refresh(item)
    return _serialize_media(item)


@router.post("/media/{media_id}/tags", response_model=MediaItemRead)
async def add_tag_to_media(
    media_id: int,
    payload: TagAddRequest,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id == media_id)
    )
    item = await db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Media item not found."
        )

    tag_name = payload.name
    namespace = tag_name.split(":", 1)[0] if ":" in tag_name else None

    tag = await db.scalar(select(Tag).where(Tag.name == tag_name))
    if tag is None:
        tag = Tag(name=tag_name, namespace=namespace)
        db.add(tag)
        await db.flush()

    if all(existing.id != tag.id for existing in item.tags):
        item.tags.append(tag)
        await db.commit()

    await db.refresh(item)
    return _serialize_media(item)


@router.delete("/media/{media_id}/tags/{tag_name:path}", response_model=MediaItemRead)
async def remove_tag_from_media(
    media_id: int,
    tag_name: str,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id == media_id)
    )
    item = await db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Media item not found."
        )

    normalized = tag_name.strip().lower()
    item.tags = [t for t in item.tags if t.name.lower() != normalized]
    await db.commit()
    await db.refresh(item)
    return _serialize_media(item)


@router.get("/tags", response_model=list[TagRead])
async def list_tags(
    q: Optional[str] = Query(default=None, max_length=120),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> list[TagRead]:
    stmt = (
        select(
            Tag.id,
            Tag.name,
            Tag.namespace,
            func.count(MediaTag.media_item_id).label("usage_count"),
        )
        .outerjoin(MediaTag, Tag.id == MediaTag.tag_id)
        .group_by(Tag.id)
    )

    if q and q.strip():
        stmt = stmt.where(func.lower(Tag.name).like(f"%{q.strip().lower()}%"))

    stmt = stmt.order_by(func.count(MediaTag.media_item_id).desc(), Tag.name.asc()).limit(
        limit
    )
    rows = (await db.execute(stmt)).all()
    return [
        TagRead(
            id=row.id,
            name=row.name,
            namespace=row.namespace,
            usage_count=row.usage_count,
        )
        for row in rows
    ]
