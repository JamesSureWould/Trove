"""REST endpoints for Babepedia profile preview scraping and performer import."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models import Performer, TrackedSource
from app.routers.performers import _ensure_unique_slug, _serialize_performer
from app.schemas import (
    BabepediaImportRequest,
    BabepediaPreviewRequest,
    BabepediaPreviewResponse,
    BabepediaSocialLinkSchema,
    PerformerRead,
)
from app.services.babepedia import (
    BabepediaScraperError,
    download_babepedia_avatar,
    fetch_babepedia_preview,
    import_babepedia_gallery_images,
    parse_babepedia_html,
)

router = APIRouter(prefix="/api/babepedia", tags=["babepedia"])


@router.post("/preview", response_model=BabepediaPreviewResponse)
async def preview_babepedia_profile(
    payload: BabepediaPreviewRequest,
) -> BabepediaPreviewResponse:
    """Scrape a Babepedia profile URL (or parse pasted HTML) and return an editable preview."""
    try:
        if payload.html and payload.html.strip():
            data = parse_babepedia_html(payload.html, payload.url)
        else:
            data = await fetch_babepedia_preview(payload.url)
    except BabepediaScraperError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to fetch Babepedia profile: {exc}",
        ) from exc

    return BabepediaPreviewResponse(
        babepedia_url=data.babepedia_url,
        name=data.name,
        bio=data.bio,
        avatar_url=data.avatar_url,
        aliases=data.aliases,
        metadata_json=data.metadata_json,
        social_links=[
            BabepediaSocialLinkSchema(
                platform=link.platform,  # type: ignore[arg-type]
                url=link.url,
                handle=link.handle,
                label=link.label,
            )
            for link in data.social_links
        ],
        gallery_images=data.gallery_images,
    )


@router.post(
    "/import", response_model=PerformerRead, status_code=status.HTTP_201_CREATED
)
async def import_babepedia_performer(
    payload: BabepediaImportRequest,
    db: AsyncSession = Depends(get_db),
) -> PerformerRead:
    """Create a performer from reviewed Babepedia preview data, caching avatar and sources."""
    slug = await _ensure_unique_slug(db, payload.name)

    avatar_rel_path = payload.avatar_path
    if payload.avatar_url:
        try:
            avatar_rel_path = await download_babepedia_avatar(
                payload.avatar_url,
                performer_slug=slug,
                referer_url=payload.babepedia_url,
            )
        except BabepediaScraperError:
            # Allow import to succeed cleanly even if upstream avatar image is blocked/missing
            avatar_rel_path = payload.avatar_path

    performer = Performer(
        name=payload.name,
        slug=slug,
        bio=payload.bio,
        avatar_path=avatar_rel_path,
        babepedia_url=payload.babepedia_url,
        aliases=payload.aliases,
        metadata_json=payload.metadata_json,
        stash_id=payload.stash_id,
    )
    db.add(performer)
    await db.flush()

    seen_urls: set[str] = set()
    for link in payload.social_links:
        norm = link.url.rstrip("/").lower()
        if norm in seen_urls:
            continue
        seen_urls.add(norm)
        db.add(
            TrackedSource(
                performer_id=performer.id,
                platform=link.platform,
                url=link.url,
                handle=link.handle,
                is_active=True,
                auto_sync_enabled=link.auto_sync_enabled,
                sync_interval_minutes=link.sync_interval_minutes,
                source_override=link.source_override,
            )
        )

    if payload.gallery_images:
        await import_babepedia_gallery_images(
            db=db,
            performer=performer,
            image_urls=payload.gallery_images,
            referer_url=payload.babepedia_url,
        )

    await db.commit()

    refreshed = await db.scalar(
        select(Performer)
        .options(selectinload(Performer.tracked_sources))
        .where(Performer.id == performer.id)
    )
    if refreshed is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to reload imported performer.",
        )

    return await _serialize_performer(db, refreshed)
