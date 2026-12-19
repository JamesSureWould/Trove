import { previewAuthStore } from '@/src/lib/previewAuthStore';
import { previewDownloaderStore } from '@/src/lib/previewDownloaderStore';
import { previewStore } from '@/src/lib/previewStore';
import type {
  AuthPinUpdatePayload,
  AuthStatus,
  BabepediaImportPayload,
  BabepediaPreviewResponse,
  BulkMediaMoveSourceResponse,
  CookieFileInfo,
  CookieScope,
  HealthResponse,
  JobLogEvent,
  JobProgressEvent,
  MediaItem,
  MediaListResponse,
  MediaQueryParams,
  MediaUpdatePayload,
  NearDuplicateListResponse,
  NearDuplicateQueryParams,
  Performer,
  PerformerCreatePayload,
  PerformerListResponse,
  PerformerTimeline,
  PerformerUpdatePayload,
  RuntimeSettings,
  RuntimeSettingsUpdatePayload,
  ScanStatusResponse,
  ScrapeJob,
  ScrapeJobListResponse,
  ScrapeJobStatus,
  SyncRunOptions,
  SyncTriggerResponse,
  TagSummary,
  TrackedSource,
  TrackedSourceCreatePayload,
  TrackedSourceUpdatePayload,
} from '@/src/types/api';

let backendReachable: boolean | null = null;
let probePromise: Promise<boolean> | null = null;

async function ensureBackendProbe(): Promise<boolean> {
  if (backendReachable !== null) {
    return backendReachable;
  }
  if (!probePromise) {
    probePromise = (async () => {
      try {
        const res = await fetch('/api/health', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          backendReachable = false;
          return false;
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json')) {
          backendReachable = false;
          return false;
        }
        const data = (await res.json()) as Partial<HealthResponse> | null;
        const isTrove =
          data?.status === 'ok' &&
          (data?.app === 'Trove' || res.headers.get('x-trove-backend') === '1');
        backendReachable = Boolean(isTrove);
        return backendReachable;
      } catch {
        backendReachable = false;
        return false;
      } finally {
        probePromise = null;
      }
    })();
  }
  return probePromise;
}

class BackendUnavailableError extends Error {}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const contentType = response.headers.get('content-type') ?? '';
  const isTroveHeader = response.headers.get('x-trove-backend') === '1';

  if (!response.ok) {
    if (
      response.status >= 500 ||
      !contentType.includes('application/json') ||
      (response.status === 401 && !isTroveHeader)
    ) {
      throw new BackendUnavailableError(`HTTP ${response.status}`);
    }
    const errBody = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(errBody?.detail || `Request failed (${response.status})`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  if (!contentType.includes('application/json')) {
    throw new BackendUnavailableError('Non-JSON response from API endpoint');
  }

  return (await response.json()) as T;
}

async function withBackendFallback<T>(
  apiCall: () => Promise<T>,
  fallbackCall: () => T | Promise<T>
): Promise<T> {
  const reachable = await ensureBackendProbe();
  if (!reachable) {
    return fallbackCall();
  }
  try {
    return await apiCall();
  } catch (err) {
    if (err instanceof BackendUnavailableError || err instanceof TypeError) {
      backendReachable = false;
      return fallbackCall();
    }
    throw err;
  }
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return withBackendFallback(
      () => requestJson<HealthResponse>('/api/health'),
      () => previewStore.getHealth()
    );
  },

  listPerformers(q?: string): Promise<PerformerListResponse> {
    const qs = new URLSearchParams();
    if (q && q.trim()) qs.set('q', q.trim());
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () => requestJson<PerformerListResponse>(`/api/performers${query}`),
      () => previewStore.listPerformers(q)
    );
  },

  createPerformer(payload: PerformerCreatePayload): Promise<Performer> {
    return withBackendFallback(
      () =>
        requestJson<Performer>('/api/performers', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => previewStore.createPerformer(payload)
    );
  },

  updatePerformer(id: number, payload: PerformerUpdatePayload): Promise<Performer> {
    return withBackendFallback(
      () =>
        requestJson<Performer>(`/api/performers/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }),
      () => previewStore.updatePerformer(id, payload)
    );
  },

  deletePerformer(id: number): Promise<void> {
    return withBackendFallback(
      () =>
        requestJson<void>(`/api/performers/${id}`, {
          method: 'DELETE',
        }),
      () => previewStore.deletePerformer(id)
    );
  },

  getPerformerTimeline(performerId: number): Promise<PerformerTimeline> {
    return withBackendFallback(
      () => requestJson<PerformerTimeline>(`/api/performers/${performerId}/timeline`),
      () => previewStore.getPerformerTimeline(performerId)
    );
  },

  listMedia(params: MediaQueryParams): Promise<MediaListResponse> {
    const qs = new URLSearchParams();
    if (params.performer_id != null) qs.set('performer_id', String(params.performer_id));
    if (params.media_type) qs.set('media_type', params.media_type);
    if (params.platform) qs.set('platform', params.platform);
    if (params.is_favorite != null) qs.set('is_favorite', String(params.is_favorite));
    if (params.min_rating != null) qs.set('min_rating', String(params.min_rating));
    if (params.include_trashed) qs.set('include_trashed', 'true');
    if (params.q && params.q.trim()) qs.set('q', params.q.trim());
    if (params.sort) qs.set('sort', params.sort);
    if (params.page) qs.set('page', String(params.page));
    if (params.page_size) qs.set('page_size', String(params.page_size));

    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () => requestJson<MediaListResponse>(`/api/media${query}`),
      () => previewStore.listMedia(params)
    );
  },

  updateMedia(id: number, payload: MediaUpdatePayload): Promise<MediaItem> {
    return withBackendFallback(
      () =>
        requestJson<MediaItem>(`/api/media/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }),
      () => previewStore.updateMedia(id, payload)
    );
  },

  moveMediaSource(mediaId: number, sourceFolder: string): Promise<MediaItem> {
    return withBackendFallback(
      () =>
        requestJson<MediaItem>(`/api/media/${mediaId}/move-source`, {
          method: 'POST',
          body: JSON.stringify({ source_folder: sourceFolder }),
        }),
      () => previewStore.moveMediaSource(mediaId, sourceFolder)
    );
  },

  bulkMoveMediaSource(
    mediaIds: number[],
    sourceFolder: string
  ): Promise<BulkMediaMoveSourceResponse> {
    return withBackendFallback(
      () =>
        requestJson<BulkMediaMoveSourceResponse>('/api/media/bulk/move-source', {
          method: 'POST',
          body: JSON.stringify({
            media_ids: mediaIds,
            source_folder: sourceFolder,
          }),
        }),
      () => previewStore.bulkMoveMediaSource(mediaIds, sourceFolder)
    );
  },

  addMediaTag(mediaId: number, name: string): Promise<MediaItem> {
    return withBackendFallback(
      () =>
        requestJson<MediaItem>(`/api/media/${mediaId}/tags`, {
          method: 'POST',
          body: JSON.stringify({ name }),
        }),
      () => previewStore.addTag(mediaId, name)
    );
  },

  removeMediaTag(mediaId: number, tagName: string): Promise<MediaItem> {
    return withBackendFallback(
      () =>
        requestJson<MediaItem>(
          `/api/media/${mediaId}/tags/${encodeURIComponent(tagName)}`,
          {
            method: 'DELETE',
          }
        ),
      () => previewStore.removeTag(mediaId, tagName)
    );
  },

  listTags(q?: string): Promise<TagSummary[]> {
    const qs = new URLSearchParams();
    if (q && q.trim()) qs.set('q', q.trim());
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () => requestJson<TagSummary[]>(`/api/tags${query}`),
      () => previewStore.listTags(q)
    );
  },

  getPerformer(id: number): Promise<Performer> {
    return withBackendFallback(
      () => requestJson<Performer>(`/api/performers/${id}`),
      () => previewStore.getPerformer(id)
    );
  },

  addTrackedSource(
    performerId: number,
    payload: TrackedSourceCreatePayload
  ): Promise<TrackedSource> {
    return withBackendFallback(
      () =>
        requestJson<TrackedSource>(`/api/performers/${performerId}/sources`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => previewStore.addTrackedSource(performerId, payload)
    );
  },

  updateTrackedSource(
    performerId: number,
    sourceId: number,
    payload: TrackedSourceUpdatePayload
  ): Promise<TrackedSource> {
    return withBackendFallback(
      () =>
        requestJson<TrackedSource>(
          `/api/performers/${performerId}/sources/${sourceId}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          }
        ),
      () => previewStore.updateTrackedSource(performerId, sourceId, payload)
    );
  },

  deleteTrackedSource(performerId: number, sourceId: number): Promise<void> {
    return withBackendFallback(
      () =>
        requestJson<void>(
          `/api/performers/${performerId}/sources/${sourceId}`,
          {
            method: 'DELETE',
          }
        ),
      () => previewStore.deleteTrackedSource(performerId, sourceId)
    );
  },

  previewBabepedia(url: string, html?: string): Promise<BabepediaPreviewResponse> {
    return withBackendFallback(
      () =>
        requestJson<BabepediaPreviewResponse>('/api/babepedia/preview', {
          method: 'POST',
          body: JSON.stringify({ url, html: html?.trim() || null }),
        }),
      () => previewStore.previewBabepedia(url, html)
    );
  },

  importBabepedia(payload: BabepediaImportPayload): Promise<Performer> {
    return withBackendFallback(
      () =>
        requestJson<Performer>('/api/babepedia/import', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => previewStore.importBabepedia(payload)
    );
  },

  getScannerStatus(): Promise<ScanStatusResponse> {
    return withBackendFallback(
      () => requestJson<ScanStatusResponse>('/api/scanner/status'),
      () => previewStore.getScannerStatus()
    );
  },

  triggerLocalScan(performerFolder?: string): Promise<ScanStatusResponse> {
    return withBackendFallback(
      () =>
        requestJson<ScanStatusResponse>('/api/scanner/scan', {
          method: 'POST',
          body: JSON.stringify({
            performer_folder: performerFolder ?? null,
          }),
        }),
      () => previewStore.triggerLocalScan(performerFolder)
    );
  },

  // ============================================================================
  // Phase 3: Settings, Cookie Manager & gallery-dl Job Queue
  // ============================================================================

  getRuntimeSettings(): Promise<RuntimeSettings> {
    return withBackendFallback(
      () => requestJson<RuntimeSettings>('/api/settings'),
      () => previewDownloaderStore.getSettings()
    );
  },

  updateRuntimeSettings(
    payload: RuntimeSettingsUpdatePayload
  ): Promise<RuntimeSettings> {
    return withBackendFallback(
      () =>
        requestJson<RuntimeSettings>('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }),
      () => previewDownloaderStore.updateSettings(payload)
    );
  },

  listCookies(): Promise<CookieFileInfo[]> {
    return withBackendFallback(
      () => requestJson<CookieFileInfo[]>('/api/settings/cookies'),
      () => previewDownloaderStore.listCookies()
    );
  },

  saveCookieText(scope: CookieScope, content: string): Promise<CookieFileInfo> {
    return withBackendFallback(
      () =>
        requestJson<CookieFileInfo>(`/api/settings/cookies/${scope}`, {
          method: 'PUT',
          body: JSON.stringify({ content }),
        }),
      () => previewDownloaderStore.saveCookieText(scope, content)
    );
  },

  async uploadCookieFile(scope: CookieScope, file: File): Promise<CookieFileInfo> {
    const reachable = await ensureBackendProbe();
    if (!reachable) {
      const text = await file.text();
      return previewDownloaderStore.saveCookieText(scope, text);
    }

    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`/api/settings/cookies/${scope}/upload`, {
      method: 'POST',
      body: formData,
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok) {
      if (response.status >= 500 || !contentType.includes('application/json')) {
        backendReachable = false;
        const text = await file.text();
        return previewDownloaderStore.saveCookieText(scope, text);
      }
      const errBody = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new Error(errBody?.detail || `Upload failed (${response.status})`);
    }
    return (await response.json()) as CookieFileInfo;
  },

  deleteCookie(scope: CookieScope): Promise<CookieFileInfo> {
    return withBackendFallback(
      () =>
        requestJson<CookieFileInfo>(`/api/settings/cookies/${scope}`, {
          method: 'DELETE',
        }),
      () => previewDownloaderStore.deleteCookie(scope)
    );
  },

  listJobs(status?: ScrapeJobStatus | null): Promise<ScrapeJobListResponse> {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () => requestJson<ScrapeJobListResponse>(`/api/jobs${query}`),
      () => previewDownloaderStore.listJobs(status)
    );
  },

  syncSource(sourceId: number, options?: SyncRunOptions): Promise<SyncTriggerResponse> {
    const qs = new URLSearchParams();
    if (options?.syncMode) qs.set('sync_mode', options.syncMode);
    if (options?.maxItems != null) qs.set('max_items', String(options.maxItems));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () =>
        requestJson<SyncTriggerResponse>(`/api/jobs/sync/source/${sourceId}${query}`, {
          method: 'POST',
        }),
      () => previewDownloaderStore.syncSource(sourceId, undefined, options)
    );
  },

  syncPerformer(performerId: number, options?: SyncRunOptions): Promise<SyncTriggerResponse> {
    const qs = new URLSearchParams();
    if (options?.syncMode) qs.set('sync_mode', options.syncMode);
    if (options?.maxItems != null) qs.set('max_items', String(options.maxItems));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () =>
        requestJson<SyncTriggerResponse>(`/api/jobs/sync/performer/${performerId}${query}`, {
          method: 'POST',
        }),
      () => previewDownloaderStore.syncPerformer(performerId, options)
    );
  },

  triggerScheduledSync(): Promise<SyncTriggerResponse> {
    return withBackendFallback(
      () =>
        requestJson<SyncTriggerResponse>('/api/jobs/sync/scheduled', {
          method: 'POST',
        }),
      () => previewDownloaderStore.triggerScheduledSync()
    );
  },

  cancelJob(jobId: number): Promise<ScrapeJob> {
    return withBackendFallback(
      () =>
        requestJson<ScrapeJob>(`/api/jobs/${jobId}/cancel`, {
          method: 'POST',
        }),
      () => previewDownloaderStore.cancelJob(jobId)
    );
  },

  retryJob(jobId: number, options?: SyncRunOptions): Promise<ScrapeJob> {
    const qs = new URLSearchParams();
    if (options?.syncMode) qs.set('sync_mode', options.syncMode);
    if (options?.maxItems != null) qs.set('max_items', String(options.maxItems));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return withBackendFallback(
      () =>
        requestJson<ScrapeJob>(`/api/jobs/${jobId}/retry${query}`, {
          method: 'POST',
        }),
      () => previewDownloaderStore.retryJob(jobId, options)
    );
  },

  deleteJob(jobId: number): Promise<void> {
    return withBackendFallback(
      () =>
        requestJson<void>(`/api/jobs/${jobId}`, {
          method: 'DELETE',
        }),
      () => previewDownloaderStore.deleteJob(jobId)
    );
  },

  subscribeJobsStream(callbacks: {
    onConnected?: (mode: 'sse' | 'preview') => void;
    onJobUpdated: (job: ScrapeJob) => void;
    onJobLog: (event: JobLogEvent) => void;
    onJobProgress?: (event: JobProgressEvent) => void;
    onJobDeleted: (id: number) => void;
  }): () => void {
    let closed = false;
    let eventSource: EventSource | null = null;
    let unsubPreview: (() => void) | null = null;

    void ensureBackendProbe().then((reachable) => {
      if (closed) return;
      if (reachable && typeof EventSource !== 'undefined') {
        eventSource = new EventSource('/api/jobs/stream');
        eventSource.addEventListener('connected', () => {
          callbacks.onConnected?.('sse');
        });
        eventSource.addEventListener('job_updated', (ev) => {
          try {
            callbacks.onJobUpdated(JSON.parse((ev as MessageEvent).data) as ScrapeJob);
          } catch {
            // Ignore malformed SSE payload
          }
        });
        eventSource.addEventListener('job_log', (ev) => {
          try {
            callbacks.onJobLog(JSON.parse((ev as MessageEvent).data) as JobLogEvent);
          } catch {
            // Ignore malformed SSE payload
          }
        });
        eventSource.addEventListener('job_progress', (ev) => {
          try {
            callbacks.onJobProgress?.(JSON.parse((ev as MessageEvent).data) as JobProgressEvent);
          } catch {
            // Ignore malformed SSE payload
          }
        });
        eventSource.addEventListener('job_deleted', (ev) => {
          try {
            const data = JSON.parse((ev as MessageEvent).data) as { id?: number };
            if (typeof data.id === 'number') callbacks.onJobDeleted(data.id);
          } catch {
            // Ignore malformed SSE payload
          }
        });
      } else {
        callbacks.onConnected?.('preview');
        unsubPreview = previewDownloaderStore.subscribe({
          onJobUpdated: callbacks.onJobUpdated,
          onJobLog: callbacks.onJobLog,
          onJobProgress: callbacks.onJobProgress,
          onJobDeleted: callbacks.onJobDeleted,
        });
      }
    });

    return () => {
      closed = true;
      eventSource?.close();
      unsubPreview?.();
    };
  },

  // ============================================================================
  // Phase 5: Near-Duplicates Review & Optional PIN Lock Screen
  // ============================================================================

  listNearDuplicates(
    params: NearDuplicateQueryParams = {}
  ): Promise<NearDuplicateListResponse> {
    const qs = new URLSearchParams();
    if (params.min_distance != null) qs.set('min_distance', String(params.min_distance));
    if (params.max_distance != null) qs.set('max_distance', String(params.max_distance));
    if (params.global_scope) qs.set('global_scope', 'true');
    if (params.performer_id != null) qs.set('performer_id', String(params.performer_id));
    const query = qs.toString() ? `?${qs.toString()}` : '';

    return withBackendFallback(
      () => requestJson<NearDuplicateListResponse>(`/api/duplicates${query}`),
      () => previewStore.listNearDuplicates(params)
    );
  },

  mergeNearDuplicate(keepId: number, discardId: number): Promise<MediaItem> {
    return withBackendFallback(
      () =>
        requestJson<MediaItem>('/api/duplicates/merge', {
          method: 'POST',
          body: JSON.stringify({ keep_id: keepId, discard_id: discardId }),
        }),
      () => previewStore.mergeNearDuplicate(keepId, discardId)
    );
  },

  dismissNearDuplicate(
    itemAId: number,
    itemBId: number
  ): Promise<{ dismissed: boolean; pair_key: string }> {
    return withBackendFallback(
      () =>
        requestJson<{ dismissed: boolean; pair_key: string }>('/api/duplicates/dismiss', {
          method: 'POST',
          body: JSON.stringify({ item_a_id: itemAId, item_b_id: itemBId }),
        }),
      () => previewStore.dismissNearDuplicate(itemAId, itemBId)
    );
  },

  getAuthStatus(): Promise<AuthStatus> {
    return withBackendFallback(
      () => requestJson<AuthStatus>('/api/auth/status'),
      () => previewAuthStore.getStatus()
    );
  },

  unlockApp(secret: string): Promise<AuthStatus> {
    return withBackendFallback(
      () =>
        requestJson<AuthStatus>('/api/auth/unlock', {
          method: 'POST',
          body: JSON.stringify({ secret }),
        }),
      () => previewAuthStore.unlock(secret)
    );
  },

  lockApp(): Promise<AuthStatus> {
    return withBackendFallback(
      () => requestJson<AuthStatus>('/api/auth/lock', { method: 'POST' }),
      () => previewAuthStore.lock()
    );
  },

  updateAuthPin(payload: AuthPinUpdatePayload): Promise<AuthStatus> {
    return withBackendFallback(
      () =>
        requestJson<AuthStatus>('/api/auth/pin', {
          method: 'PUT',
          body: JSON.stringify(payload),
        }),
      () => previewAuthStore.updatePin(payload)
    );
  },
};


