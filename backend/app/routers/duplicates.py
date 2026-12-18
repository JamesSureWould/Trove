"""Near-duplicates review endpoints for borderline perceptual hash matches (Hamming distance 7-10)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import List, Optional, Set, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.database import get_db
from app.models import AppSetting, MediaItem, MediaProvenance, MediaTypeEnum
from app.routers.media import _serialize_media
from app.schemas import (
    DuplicateDismissRequest,
    DuplicateMergeRequest,
    MediaItemRead,
    NearDuplicateListResponse,
    NearDuplicatePairRead,
)
from app.services.ingest import (
    VIDEO_DURATION_TOLERANCE_SEC,
    phash_hamming_distance,
    should_replace_existing,
)

router = APIRouter(prefix="/api/duplicates", tags=["duplicates"])

DISMISSED_PAIRS_KEY = "dismissed_duplicate_pairs"


async def _load_dismissed_pairs(db: AsyncSession) -> Set[Tuple[int, int]]:
    row = await db.get(AppSetting, DISMISSED_PAIRS_KEY)
    if row is None or not row.value_json:
        return set()
    try:
        parsed = json.loads(row.value_json)
        if not isinstance(parsed, list):
            return set()
        result: Set[Tuple[int, int]] = set()
        for entry in parsed:
            if isinstance(entry, list) and len(entry) == 2:
                a, b = int(entry[0]), int(entry[1])
                result.add((min(a, b), max(a, b)))
        return result
    except (ValueError, TypeError):
        return set()


async def _save_dismissed_pairs(
    db: AsyncSession, pairs: Set[Tuple[int, int]]
) -> None:
    serialized = json.dumps([[a, b] for a, b in sorted(pairs)])
    row = await db.get(AppSetting, DISMISSED_PAIRS_KEY)
    if row is None:
        db.add(AppSetting(key=DISMISSED_PAIRS_KEY, value_json=serialized))
    else:
        row.value_json = serialized
    await db.commit()


def _compute_pair_distance(
    item_a: MediaItem, item_b: MediaItem, max_distance: int
) -> Optional[float]:
    if not item_a.phash or not item_b.phash:
        return None
    if item_a.media_type != item_b.media_type:
        return None

    if item_a.media_type == MediaTypeEnum.VIDEO.value:
        if item_a.duration_sec is not None and item_b.duration_sec is not None:
            if abs(item_a.duration_sec - item_b.duration_sec) > VIDEO_DURATION_TOLERANCE_SEC:
                return None
        parts_a = [p for p in item_a.phash.split(":") if p]
        parts_b = [p for p in item_b.phash.split(":") if p]
        count = min(len(parts_a), len(parts_b))
        if count == 0:
            return None
        dists: List[int] = []
        for idx in range(count):
            d = phash_hamming_distance(parts_a[idx], parts_b[idx])
            if d is not None:
                dists.append(d)
        if not dists:
            return None
        avg = sum(dists) / len(dists)
        return round(avg, 1) if avg <= max_distance else None

    dist = phash_hamming_distance(item_a.phash, item_b.phash)
    if dist is None or dist > max_distance:
        return None
    return float(dist)


def _recommend_winner(item_a: MediaItem, item_b: MediaItem) -> Tuple[int, str]:
    replace_a_with_b, reason = should_replace_existing(
        item_a,
        item_b.primary_platform,
        item_b.width,
        item_b.height,
        item_b.file_size,
    )
    if replace_a_with_b:
        return item_b.id, reason
    return item_a.id, reason


def _safe_unlink_confined(rel_path: Optional[str], root: Path) -> None:
    if not rel_path:
        return
    try:
        resolved_root = root.resolve()
        candidate = (resolved_root / rel_path.lstrip("/")).resolve()
        if candidate.is_relative_to(resolved_root) and candidate.is_file():
            candidate.unlink()
    except OSError:
        pass


@router.get("", response_model=NearDuplicateListResponse)
async def list_near_duplicates(
    min_distance: int = Query(default=7, ge=1, le=20),
    max_distance: int = Query(default=10, ge=1, le=24),
    global_scope: bool = Query(default=False),
    performer_id: Optional[int] = Query(default=None, ge=1),
    limit: int = Query(default=60, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> NearDuplicateListResponse:
    if min_distance > max_distance:
        min_distance, max_distance = max_distance, min_distance

    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(
            MediaItem.is_trashed.is_(False),
            MediaItem.phash.is_not(None),
        )
        .order_by(MediaItem.id.asc())
    )
    if performer_id is not None:
        stmt = stmt.where(MediaItem.performer_id == performer_id)

    items = (await db.execute(stmt)).scalars().all()
    dismissed = await _load_dismissed_pairs(db)

    # Group by (performer_id, media_type) unless cross-performer global_scope is enabled
    buckets: dict[Tuple[Optional[int], str], List[MediaItem]] = {}
    for item in items:
        key = (None if global_scope else item.performer_id, item.media_type)
        buckets.setdefault(key, []).append(item)

    raw_pairs: List[Tuple[float, MediaItem, MediaItem]] = []
    for bucket_items in buckets.values():
        n = len(bucket_items)
        for i in range(n):
            a = bucket_items[i]
            for j in range(i + 1, n):
                b = bucket_items[j]
                pair_key = (min(a.id, b.id), max(a.id, b.id))
                if pair_key in dismissed:
                    continue
                dist = _compute_pair_distance(a, b, max_distance)
                if dist is not None and min_distance <= dist <= max_distance:
                    raw_pairs.append((dist, a, b))

    raw_pairs.sort(key=lambda entry: (entry[0], entry[1].id, entry[2].id))
    total = len(raw_pairs)

    results: List[NearDuplicatePairRead] = []
    for dist, left_item, right_item in raw_pairs[:limit]:
        recommended_id, reason = _recommend_winner(left_item, right_item)
        results.append(
            NearDuplicatePairRead(
                pair_key=f"{min(left_item.id, right_item.id)}:{max(left_item.id, right_item.id)}",
                distance=dist,
                left_item=_serialize_media(left_item),
                right_item=_serialize_media(right_item),
                recommended_keep_id=recommended_id,
                recommendation_reason=reason,
            )
        )

    return NearDuplicateListResponse(
        pairs=results,
        total=total,
        min_distance=min_distance,
        max_distance=max_distance,
    )


@router.post("/merge", response_model=MediaItemRead)
async def merge_near_duplicate(
    payload: DuplicateMergeRequest,
    db: AsyncSession = Depends(get_db),
) -> MediaItemRead:
    if payload.keep_id == payload.discard_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="keep_id and discard_id must be different items.",
        )

    stmt = (
        select(MediaItem)
        .options(
            selectinload(MediaItem.performer),
            selectinload(MediaItem.tags),
            selectinload(MediaItem.provenance),
        )
        .where(MediaItem.id.in_([payload.keep_id, payload.discard_id]))
    )
    loaded = {item.id: item for item in (await db.execute(stmt)).scalars().all()}
    keep_item = loaded.get(payload.keep_id)
    discard_item = loaded.get(payload.discard_id)

    if keep_item is None or discard_item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="One or both media items were not found.",
        )

    # Merge provenance entries without creating duplicates
    existing_urls = {
        (p.platform, p.source_url.rstrip("/").lower()) for p in keep_item.provenance
    }
    existing_posts = {
        (p.platform, p.post_id) for p in keep_item.provenance if p.post_id
    }

    for prov in list(discard_item.provenance):
        url_key = (prov.platform, prov.source_url.rstrip("/").lower())
        post_key = (prov.platform, prov.post_id) if prov.post_id else None
        if url_key not in existing_urls and (
            post_key is None or post_key not in existing_posts
        ):
            db.add(
                MediaProvenance(
                    media_item_id=keep_item.id,
                    platform=prov.platform,
                    source_url=prov.source_url,
                    post_id=prov.post_id,
                    post_title=prov.post_title,
                    post_caption=prov.post_caption,
                    posted_at=prov.posted_at,
                    subreddit=prov.subreddit,
                    discovered_at=prov.discovered_at,
                )
            )
            existing_urls.add(url_key)
            if post_key:
                existing_posts.add(post_key)

    # Preserve earliest original_posted_at, highest rating, and favorite status
    if discard_item.original_posted_at is not None:
        if (
            keep_item.original_posted_at is None
            or discard_item.original_posted_at < keep_item.original_posted_at
        ):
            keep_item.original_posted_at = discard_item.original_posted_at
    if discard_item.rating > keep_item.rating:
        keep_item.rating = discard_item.rating
    if discard_item.is_favorite:
        keep_item.is_favorite = True

    # Merge tags
    keep_tag_ids = {t.id for t in keep_item.tags}
    for tag in discard_item.tags:
        if tag.id not in keep_tag_ids:
            keep_item.tags.append(tag)
            keep_tag_ids.add(tag.id)

    discard_file_path = discard_item.file_path
    discard_thumb_path = discard_item.thumb_path

    # Remove discarded DB row (cascades its own provenance/tags)
    await db.delete(discard_item)
    await db.commit()

    # Delete discarded physical file & thumbnail if not referenced by another row
    cfg = get_settings()
    if discard_file_path and discard_file_path != keep_item.file_path:
        _safe_unlink_confined(discard_file_path, cfg.media_dir)
    if discard_thumb_path and discard_thumb_path != keep_item.thumb_path:
        _safe_unlink_confined(discard_thumb_path, cfg.thumbs_dir)

    refreshed = (
        await db.execute(
            select(MediaItem)
            .options(
                selectinload(MediaItem.performer),
                selectinload(MediaItem.tags),
                selectinload(MediaItem.provenance),
            )
            .where(MediaItem.id == keep_item.id)
        )
    ).scalar_one()

    return _serialize_media(refreshed)


@router.post("/dismiss", status_code=status.HTTP_200_OK)
async def dismiss_near_duplicate(
    payload: DuplicateDismissRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    if payload.item_a_id == payload.item_b_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Item IDs must be distinct.",
        )
    pair = (min(payload.item_a_id, payload.item_b_id), max(payload.item_a_id, payload.item_b_id))
    dismissed = await _load_dismissed_pairs(db)
    dismissed.add(pair)
    await _save_dismissed_pairs(db, dismissed)
    return {"dismissed": True, "pair_key": f"{pair[0]}:{pair[1]}"}
