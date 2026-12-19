"""Performers CRUD REST endpoints."""

from __future__ import annotations

import re
from collections import Counter
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models import MediaItem, Performer, TrackedSource
from app.schemas import (
    PerformerCreate,
    PerformerListResponse,
    PerformerRead,
    PerformerTimelineRead,
    PerformerTimelineYearCount,
    PerformerUpdate,
    TrackedSourceCreate,
    TrackedSourceRead,
    TrackedSourceUpdate,
)
from app.services.verified_dates import (
    compute_performer_age_span,
    parse_birthdate_parts,
)

router = APIRouter(prefix="/api/performers", tags=["performers"])


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower().strip()).strip("-")
    return slug or "performer"


async def _ensure_unique_slug(
    db: AsyncSession, desired_slug: str, exclude_id: Optional[int] = None
) -> str:
    base = slugify(desired_slug)
    candidate = base
    suffix = 2
    while True:
        stmt = select(Performer.id).where(Performer.slug == candidate)
        if exclude_id is not None:
            stmt = stmt.where(Performer.id != exclude_id)
        existing = await db.scalar(stmt)
        if existing is None:
            return candidate
        candidate = f"{base}-{suffix}"
        suffix += 1


async def _serialize_performer(db: AsyncSession, performer: Performer) -> PerformerRead:
    media_count = (
        await db.scalar(
            select(func.count(MediaItem.id)).where(
                MediaItem.performer_id == performer.id,
                MediaItem.is_trashed.is_(False),
            )
        )
        or 0
    )
    source_count = (
        await db.scalar(
            select(func.count(TrackedSource.id)).where(
                TrackedSource.performer_id == performer.id
            )
        )
        or 0
    )

    return PerformerRead(
        id=performer.id,
        name=performer.name,
        slug=performer.slug,
        bio=performer.bio,
        avatar_path=performer.avatar_path,
        babepedia_url=performer.babepedia_url,
        aliases=performer.aliases or [],
        metadata_json=performer.metadata_json or {},
        stash_id=performer.stash_id,
        created_at=performer.created_at,
        media_count=media_count,
        source_count=source_count,
        tracked_sources=[
            TrackedSourceRead.model_validate(src) for src in performer.tracked_sources
        ],
    )


@router.get("", response_model=PerformerListResponse)
async def list_performers(
    q: Optional[str] = Query(default=None, max_length=200),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=48, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> PerformerListResponse:
    base_query = select(Performer)
    count_query = select(func.count(Performer.id))

    if q and q.strip():
        pattern = f"%{q.strip().lower()}%"
        filter_expr = (
            func.lower(Performer.name).like(pattern)
            | func.lower(Performer.slug).like(pattern)
            | func.lower(func.coalesce(Performer.bio, "")).like(pattern)
        )
        base_query = base_query.where(filter_expr)
        count_query = count_query.where(filter_expr)

    total = await db.scalar(count_query) or 0
    offset = (page - 1) * page_size

    result = await db.execute(
        base_query.options(selectinload(Performer.tracked_sources))
        .order_by(Performer.name.asc())
        .offset(offset)
        .limit(page_size)
    )
    performers = list(result.scalars().all())
    items = [await _serialize_performer(db, p) for p in performers]

    return PerformerListResponse(
        items=items,
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("", response_model=PerformerRead, status_code=status.HTTP_201_CREATED)
async def create_performer(
    payload: PerformerCreate,
    db: AsyncSession = Depends(get_db),
) -> PerformerRead:
    slug = await _ensure_unique_slug(db, payload.slug or payload.name)
    performer = Performer(
        name=payload.name,
        slug=slug,
        bio=payload.bio,
        avatar_path=payload.avatar_path,
        babepedia_url=payload.babepedia_url,
        aliases=payload.aliases,
        metadata_json=payload.metadata_json,
        stash_id=payload.stash_id,
    )
    db.add(performer)
    await db.commit()

    stmt = (
        select(Performer)
        .options(selectinload(Performer.tracked_sources))
        .where(Performer.id == performer.id)
    )
    refreshed = await db.scalar(stmt)
    if refreshed is None:
        raise HTTPException(status_code=500, detail="Failed to reload created performer.")
    return await _serialize_performer(db, refreshed)


@router.get("/{performer_id}", response_model=PerformerRead)
async def get_performer(
    performer_id: int,
    db: AsyncSession = Depends(get_db),
) -> PerformerRead:
    stmt = (
        select(Performer)
        .options(selectinload(Performer.tracked_sources))
        .where(Performer.id == performer_id)
    )
    performer = await db.scalar(stmt)
    if performer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Performer not found."
        )
    return await _serialize_performer(db, performer)


@router.get("/{performer_id}/timeline", response_model=PerformerTimelineRead)
async def get_performer_timeline(
    performer_id: int,
    db: AsyncSession = Depends(get_db),
) -> PerformerTimelineRead:
    performer = await db.get(Performer, performer_id)
    if performer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Performer not found."
        )

    total_items = (
        await db.scalar(
            select(func.count(MediaItem.id)).where(
                MediaItem.performer_id == performer_id,
                MediaItem.is_trashed.is_(False),
            )
        )
        or 0
    )

    date_rows = (
        await db.execute(
            select(MediaItem.original_posted_at).where(
                MediaItem.performer_id == performer_id,
                MediaItem.is_trashed.is_(False),
                MediaItem.original_posted_at.is_not(None),
            )
        )
    ).scalars().all()

    verified_dates = [dt for dt in date_rows if dt is not None]
    year_counts = Counter(dt.year for dt in verified_dates)
    years = [
        PerformerTimelineYearCount(year=yr, count=cnt)
        for yr, cnt in sorted(year_counts.items(), key=lambda pair: pair[0], reverse=True)
    ]

    earliest = min(verified_dates) if verified_dates else None
    latest = max(verified_dates) if verified_dates else None

    raw_birth = (performer.metadata_json or {}).get("birthdate")
    birth_parts = parse_birthdate_parts(raw_birth)
    birthdate_precision = None
    if birth_parts is not None:
        if birth_parts.month is not None and birth_parts.day is not None:
            birthdate_precision = "day"
        elif birth_parts.month is not None:
            birthdate_precision = "month"
        else:
            birthdate_precision = "year"

    min_age, max_age = compute_performer_age_span(birth_parts, verified_dates)

    return PerformerTimelineRead(
        performer_id=performer.id,
        total_items=total_items,
        verified_count=len(verified_dates),
        earliest_posted_at=earliest,
        latest_posted_at=latest,
        min_age_at_posting=min_age,
        max_age_at_posting=max_age,
        birthdate_precision=birthdate_precision,
        years=years,
    )


@router.patch("/{performer_id}", response_model=PerformerRead)
async def update_performer(
    performer_id: int,
    payload: PerformerUpdate,
    db: AsyncSession = Depends(get_db),
) -> PerformerRead:
    stmt = (
        select(Performer)
        .options(selectinload(Performer.tracked_sources))
        .where(Performer.id == performer_id)
    )
    performer = await db.scalar(stmt)
    if performer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Performer not found."
        )

    updates = payload.model_dump(exclude_unset=True)
    if "name" in updates and updates["name"]:
        cleaned_name = updates["name"].strip()
        if not cleaned_name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Performer name cannot be blank.",
            )
        performer.name = cleaned_name
        performer.slug = await _ensure_unique_slug(
            db, cleaned_name, exclude_id=performer.id
        )
        updates.pop("name")

    for field_name, value in updates.items():
        setattr(performer, field_name, value)

    await db.commit()
    await db.refresh(performer)
    return await _serialize_performer(db, performer)


@router.delete("/{performer_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_performer(
    performer_id: int,
    db: AsyncSession = Depends(get_db),
) -> Response:
    performer = await db.get(Performer, performer_id)
    if performer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Performer not found."
        )
    await db.delete(performer)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ==============================================================================
# Tracked Sources Sub-Resource
# ==============================================================================


@router.post(
    "/{performer_id}/sources",
    response_model=TrackedSourceRead,
    status_code=status.HTTP_201_CREATED,
)
async def add_tracked_source(
    performer_id: int,
    payload: TrackedSourceCreate,
    db: AsyncSession = Depends(get_db),
) -> TrackedSourceRead:
    performer = await db.get(Performer, performer_id)
    if performer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Performer not found."
        )

    existing = await db.scalar(
        select(TrackedSource).where(
            TrackedSource.performer_id == performer_id,
            TrackedSource.url == payload.url,
        )
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This source URL is already tracked for this performer.",
        )

    source = TrackedSource(
        performer_id=performer_id,
        platform=payload.platform,
        url=payload.url,
        handle=payload.handle.strip() if payload.handle else None,
        is_active=payload.is_active,
        auto_sync_enabled=payload.auto_sync_enabled,
        sync_interval_minutes=payload.sync_interval_minutes,
        source_override=payload.source_override,
    )
    db.add(source)
    await db.commit()
    await db.refresh(source)
    return TrackedSourceRead.model_validate(source)


@router.patch(
    "/{performer_id}/sources/{source_id}",
    response_model=TrackedSourceRead,
)
async def update_tracked_source(
    performer_id: int,
    source_id: int,
    payload: TrackedSourceUpdate,
    db: AsyncSession = Depends(get_db),
) -> TrackedSourceRead:
    source = await db.scalar(
        select(TrackedSource).where(
            TrackedSource.id == source_id,
            TrackedSource.performer_id == performer_id,
        )
    )
    if source is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tracked source not found."
        )

    updates = payload.model_dump(exclude_unset=True)
    for field_name, value in updates.items():
        setattr(source, field_name, value)

    await db.commit()
    await db.refresh(source)
    return TrackedSourceRead.model_validate(source)


@router.delete(
    "/{performer_id}/sources/{source_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_tracked_source(
    performer_id: int,
    source_id: int,
    db: AsyncSession = Depends(get_db),
) -> Response:
    source = await db.scalar(
        select(TrackedSource).where(
            TrackedSource.id == source_id,
            TrackedSource.performer_id == performer_id,
        )
    )
    if source is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tracked source not found."
        )
    await db.delete(source)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

