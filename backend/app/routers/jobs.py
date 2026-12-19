"""Scrape jobs queue, sync trigger, and Server-Sent Events (SSE) log streaming router."""

from __future__ import annotations

import asyncio
import json
from typing import AsyncGenerator, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models import ScrapeJob, ScrapeJobStatusEnum
from app.schemas import (
    ScrapeJobListResponse,
    ScrapeJobRead,
    ScrapeJobStatus,
    SyncMode,
    SyncTriggerResponse,
)
from app.services.downloader import (
    download_manager,
    format_sync_mode_label,
    serialize_scrape_job,
)
from app.services.settings_service import get_runtime_settings

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("", response_model=ScrapeJobListResponse)
async def list_jobs(
    job_status: Optional[ScrapeJobStatus] = Query(default=None, alias="status"),
    performer_id: Optional[int] = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> ScrapeJobListResponse:
    stmt = (
        select(ScrapeJob)
        .options(selectinload(ScrapeJob.performer), selectinload(ScrapeJob.source))
        .order_by(ScrapeJob.created_at.desc())
        .limit(limit)
    )
    if job_status is not None:
        stmt = stmt.where(ScrapeJob.status == job_status)
    if performer_id is not None:
        stmt = stmt.where(ScrapeJob.performer_id == performer_id)

    jobs = (await db.execute(stmt)).scalars().all()

    counts_rows = (
        await db.execute(select(ScrapeJob.status, func.count(ScrapeJob.id)).group_by(ScrapeJob.status))
    ).all()
    counts = {row[0]: int(row[1]) for row in counts_rows}
    total = sum(counts.values())

    runtime = await get_runtime_settings(
        db, next_auto_sync_at=download_manager.next_auto_sync_at
    )

    return ScrapeJobListResponse(
        items=[serialize_scrape_job(j) for j in jobs],
        total=total,
        queued_count=counts.get(ScrapeJobStatusEnum.QUEUED.value, 0),
        running_count=counts.get(ScrapeJobStatusEnum.RUNNING.value, 0),
        completed_count=counts.get(ScrapeJobStatusEnum.COMPLETED.value, 0),
        failed_count=counts.get(ScrapeJobStatusEnum.FAILED.value, 0),
        scheduler_enabled=runtime.auto_sync_enabled,
        next_auto_sync_at=download_manager.next_auto_sync_at,
    )


@router.get("/stream")
async def stream_jobs(request: Request) -> StreamingResponse:
    """Real-time SSE stream pushing job status updates and live gallery-dl log lines."""

    async def event_generator() -> AsyncGenerator[str, None]:
        queue = download_manager.subscribe()
        try:
            yield f"event: connected\ndata: {json.dumps({'status': 'connected'})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15.0)
                    event_type = event.get("type", "message")
                    payload = json.dumps(event.get("data", {}))
                    yield f"event: {event_type}\ndata: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            download_manager.unsubscribe(queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _describe_sync_override(
    sync_mode: Optional[SyncMode], max_items: Optional[int]
) -> Optional[str]:
    if sync_mode is None and max_items is None:
        return None
    if sync_mode == "unlimited" or (sync_mode is None and max_items == 0):
        return "Unlimited"
    return format_sync_mode_label(sync_mode, max_items)


@router.post(
    "/sync/source/{source_id}",
    response_model=SyncTriggerResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def sync_source(
    source_id: int,
    sync_mode: Optional[SyncMode] = Query(default=None),
    max_items: Optional[int] = Query(default=None, ge=0, le=50000),
    db: AsyncSession = Depends(get_db),
) -> SyncTriggerResponse:
    override_label = _describe_sync_override(sync_mode, max_items)
    reason = f"Manual source sync ({override_label})" if override_label else "Manual source sync"
    try:
        job = await download_manager.enqueue_source_sync(
            db, source_id, reason=reason, sync_mode=sync_mode, max_items=max_items
        )
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err

    mode_note = f" ({override_label})" if override_label else ""
    return SyncTriggerResponse(
        jobs=[job],
        skipped_sources=0,
        message=f"Queued sync job #{job.id} for {job.source_handle or job.source_url or 'source'}{mode_note}.",
    )


@router.post(
    "/sync/performer/{performer_id}",
    response_model=SyncTriggerResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def sync_performer(
    performer_id: int,
    sync_mode: Optional[SyncMode] = Query(default=None),
    max_items: Optional[int] = Query(default=None, ge=0, le=50000),
    db: AsyncSession = Depends(get_db),
) -> SyncTriggerResponse:
    override_label = _describe_sync_override(sync_mode, max_items)
    reason = (
        f"Manual performer sync ({override_label})" if override_label else "Manual performer sync"
    )
    try:
        jobs, skipped = await download_manager.enqueue_performer_sync(
            db, performer_id, reason=reason, sync_mode=sync_mode, max_items=max_items
        )
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err

    if not jobs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This performer has no active tracked social sources to sync.",
        )

    mode_note = f" ({override_label} per source)" if override_label else ""
    return SyncTriggerResponse(
        jobs=jobs,
        skipped_sources=skipped,
        message=f"Queued {len(jobs)} sync job(s){mode_note}.",
    )


@router.post(
    "/sync/scheduled",
    response_model=SyncTriggerResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def trigger_scheduled_sync(
    db: AsyncSession = Depends(get_db),
) -> SyncTriggerResponse:
    jobs, skipped = await download_manager.enqueue_scheduled_sources(db, force=True)
    return SyncTriggerResponse(
        jobs=jobs,
        skipped_sources=skipped,
        message=(
            f"Queued {len(jobs)} auto-sync source(s)."
            if jobs
            else "No active sources currently have Auto-Sync enabled."
        ),
    )


@router.get("/{job_id}", response_model=ScrapeJobRead)
async def get_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
) -> ScrapeJobRead:
    job = (
        await db.execute(
            select(ScrapeJob)
            .options(selectinload(ScrapeJob.performer), selectinload(ScrapeJob.source))
            .where(ScrapeJob.id == job_id)
        )
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found.")
    return serialize_scrape_job(job)


@router.post("/{job_id}/cancel", response_model=ScrapeJobRead)
async def cancel_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
) -> ScrapeJobRead:
    try:
        return await download_manager.cancel_job(db, job_id)
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err


@router.post(
    "/{job_id}/retry",
    response_model=ScrapeJobRead,
    status_code=status.HTTP_202_ACCEPTED,
)
async def retry_job(
    job_id: int,
    sync_mode: Optional[SyncMode] = Query(default=None),
    max_items: Optional[int] = Query(default=None, ge=0, le=50000),
    db: AsyncSession = Depends(get_db),
) -> ScrapeJobRead:
    try:
        return await download_manager.retry_job(
            db, job_id, sync_mode=sync_mode, max_items=max_items
        )
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err
    except ValueError as err:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(err)) from err


@router.post("/{job_id}/ingest", response_model=ScrapeJobRead)
async def ingest_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
) -> ScrapeJobRead:
    try:
        return await download_manager.ingest_job_now(db, job_id)
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err
    except ValueError as err:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(err)) from err


@router.delete("/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
) -> Response:
    try:
        await download_manager.delete_job(db, job_id)
    except LookupError as err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(err)) from err
    except ValueError as err:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(err)) from err
    return Response(status_code=status.HTTP_204_NO_CONTENT)
