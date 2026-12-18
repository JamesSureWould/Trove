"""REST endpoints to trigger and monitor local /media library scans."""

from __future__ import annotations

import asyncio
from typing import Set

from fastapi import APIRouter, HTTPException, status

from app.schemas import ScanRequest, ScanStatusResponse
from app.services.scanner import get_scan_progress, run_local_scan

router = APIRouter(prefix="/api/scanner", tags=["scanner"])

_background_tasks: Set[asyncio.Task] = set()


def _serialize_progress() -> ScanStatusResponse:
    state = get_scan_progress()
    return ScanStatusResponse(
        is_running=state.is_running,
        started_at=state.started_at,
        finished_at=state.finished_at,
        target_performer=state.target_performer,
        files_scanned=state.files_scanned,
        files_added=state.files_added,
        files_skipped=state.files_skipped,
        performers_created=state.performers_created,
        thumbs_generated=state.thumbs_generated,
        current_file=state.current_file,
        errors=list(state.errors),
    )


@router.get("/status", response_model=ScanStatusResponse)
async def get_scanner_status() -> ScanStatusResponse:
    """Return current or most recent local library scan progress."""
    return _serialize_progress()


@router.post(
    "/scan",
    response_model=ScanStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def trigger_local_scan(payload: ScanRequest = ScanRequest()) -> ScanStatusResponse:
    """Start an asynchronous scan of /media/<Performer>/<Platform>/."""
    state = get_scan_progress()
    if state.is_running:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A local library scan is already running.",
        )

    task = asyncio.create_task(
        run_local_scan(performer_folder=payload.performer_folder)
    )
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)

    # Yield once so the scan lock sets is_running=True before responding
    await asyncio.sleep(0)
    return _serialize_progress()
