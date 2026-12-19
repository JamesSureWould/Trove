import { previewStore } from '@/src/lib/previewStore';
import type {
  CookieFileInfo,
  CookieScope,
  JobDiagnosticCode,
  JobLogEvent,
  JobProgress,
  JobProgressEvent,
  RuntimeSettings,
  RuntimeSettingsUpdatePayload,
  ScrapeJob,
  ScrapeJobListResponse,
  ScrapeJobStatus,
  SyncMode,
  SyncRunOptions,
  SyncTriggerResponse,
  TrackedSource,
} from '@/src/types/api';

const DOWNLOADER_STORAGE_KEY = 'trove_downloader_v1';

const ALL_SCOPES: CookieScope[] = [
  'global',
  'instagram',
  'tiktok',
  'twitter',
  'reddit',
  'other',
];

interface StoredDownloaderState {
  settings: RuntimeSettings;
  cookies: Record<CookieScope, CookieFileInfo>;
  jobs: ScrapeJob[];
  nextJobId: number;
}

type StreamCallbacks = {
  onJobUpdated: (job: ScrapeJob) => void;
  onJobLog: (event: JobLogEvent) => void;
  onJobProgress?: (event: JobProgressEvent) => void;
  onJobDeleted: (id: number) => void;
};

const listeners = new Set<StreamCallbacks>();
const activeTimers = new Map<number, number[]>();

function utcTimeTag(): string {
  return new Date().toISOString().slice(11, 19);
}

function emptyCookieInfo(scope: CookieScope): CookieFileInfo {
  return {
    scope,
    filename: `${scope}.txt`,
    exists: false,
    file_size: 0,
    cookie_count: 0,
    domains: [],
    has_expired_entries: false,
    expired_count: 0,
    earliest_expiry: null,
    updated_at: null,
  };
}

function createInitialDownloaderState(): StoredDownloaderState {
  const cookies = Object.fromEntries(
    ALL_SCOPES.map((scope) => [scope, emptyCookieInfo(scope)])
  ) as Record<CookieScope, CookieFileInfo>;

  cookies.instagram = {
    scope: 'instagram',
    filename: 'instagram.txt',
    exists: true,
    file_size: 2840,
    cookie_count: 14,
    domains: ['instagram.com', 'i.instagram.com'],
    has_expired_entries: false,
    expired_count: 0,
    earliest_expiry: '2027-06-12T00:00:00Z',
    updated_at: '2026-12-16T17:45:00Z',
  };

  cookies.reddit = {
    scope: 'reddit',
    filename: 'reddit.txt',
    exists: true,
    file_size: 1620,
    cookie_count: 8,
    domains: ['reddit.com', 'old.reddit.com'],
    has_expired_entries: true,
    expired_count: 1,
    earliest_expiry: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-18T11:20:00Z',
  };

  const jobs: ScrapeJob[] = [
    {
      id: 402,
      performer_id: 1,
      performer_name: 'Clara Vance',
      source_id: 101,
      source_platform: 'instagram',
      source_handle: '@claravance',
      source_url: 'https://www.instagram.com/claravance',
      status: 'completed',
      items_downloaded: 6,
      items_deduped: 19,
      sync_mode: 'latest',
      max_items: 100,
      staging_path: '/downloads/402',
      diagnostic_code: null,
      diagnostic_hint: null,
      progress_message:
        '[22:10:42] Completed cleanly — 6 staged media file(s), 19 archive-skipped. Ready for ingest in /downloads/402.',
      progress: {
        phase: 'completed',
        sync_mode: 'latest',
        items_processed: 25,
        items_total: 25,
        items_remaining: 0,
        total_source: 'exact',
        progress_percent: 100,
        rate_per_min: 16.3,
        eta_seconds: 0,
        elapsed_seconds: 92,
        bytes_downloaded: 18_420_000,
        archive_existing_count: 19,
        current_item: null,
        queue_position: null,
        queue_total: null,
      },
      started_at: '2026-12-15T22:09:10Z',
      finished_at: '2026-12-15T22:10:42Z',
      created_at: '2026-12-15T22:09:05Z',
      log_output: [
        '[22:09:05] Queued (Scheduled incremental sync) — Clara Vance [instagram] https://www.instagram.com/claravance',
        '[22:09:10] Starting gallery-dl worker for Clara Vance',
        '[22:09:10] Staging directory: /downloads/402',
        '[22:09:10] Download archive: /config/archives/101.sqlite3',
        '[22:09:10] Request sleep window: 1.5-4.5s',
        '[22:09:10] Using cookies: /config/cookies/instagram.txt',
        '[22:09:18] /downloads/402/2026-12-14_limestone_golden_hour.jpg',
        '[22:09:24] /downloads/402/2026-12-14_limestone_golden_hour.jpg.json',
        '[22:10:02] # /downloads/402/2026-12-09_milan_editorial_04.jpg',
        '[22:10:42] Completed cleanly — 6 staged media file(s), 19 archive-skipped. Ready for ingest in /downloads/402.',
      ].join('\n'),
    },
    {
      id: 401,
      performer_id: 2,
      performer_name: 'Nadia Laurent',
      source_id: 103,
      source_platform: 'twitter',
      source_handle: '@nadialaurent',
      source_url: 'https://x.com/nadialaurent',
      status: 'failed',
      items_downloaded: 0,
      items_deduped: 0,
      staging_path: '/downloads/401',
      diagnostic_code: 'expired_cookies',
      diagnostic_hint:
        'Authentication failed or session cookies expired. Upload a fresh Netscape cookies.txt for this platform in Settings.',
      progress_message:
        '[19:41:12] gallery-dl exited with status code 1.',
      progress: {
        phase: 'failed',
        items_processed: 0,
        items_total: null,
        items_remaining: null,
        total_source: null,
        progress_percent: null,
        rate_per_min: null,
        eta_seconds: null,
        elapsed_seconds: 22,
        bytes_downloaded: 0,
        archive_existing_count: 0,
        current_item: null,
        queue_position: null,
        queue_total: null,
      },
      started_at: '2026-12-14T19:40:50Z',
      finished_at: '2026-12-14T19:41:12Z',
      created_at: '2026-12-14T19:40:48Z',
      log_output: [
        '[19:40:48] Queued (Manual source sync) — Nadia Laurent [twitter] https://x.com/nadialaurent',
        '[19:40:50] Starting gallery-dl worker for Nadia Laurent',
        '[19:40:50] Staging directory: /downloads/401',
        '[19:40:50] Download archive: /config/archives/103.sqlite3',
        '[19:40:50] No cookies.txt configured for this platform (running unauthenticated)',
        '[19:41:09] [twitter][error] HttpError: 401 Unauthorized — login_required for timeline endpoint',
        '[19:41:12] gallery-dl exited with status code 1.',
      ].join('\n'),
    },
  ];

  return {
    settings: {
      sleep_request_min: 1.5,
      sleep_request_max: 4.5,
      sleep_between_jobs_sec: 3.0,
      max_concurrent_jobs: 1,
      default_sync_mode: 'latest',
      max_items_per_sync: 100,
      auto_sync_enabled: true,
      auto_sync_interval_minutes: 360,
      global_phash_dedup: false,
      phash_threshold: 6,
      next_auto_sync_at: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
      gallery_dl_available: true,
    },
    cookies,
    jobs,
    nextJobId: 403,
  };
}

function loadState(): StoredDownloaderState {
  try {
    const raw = localStorage.getItem(DOWNLOADER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredDownloaderState;
      if (parsed && parsed.settings && parsed.cookies && Array.isArray(parsed.jobs)) {
        if (!parsed.settings.default_sync_mode) {
          parsed.settings.default_sync_mode =
            parsed.settings.max_items_per_sync > 0 ? 'latest' : 'unlimited';
        }
        return parsed;
      }
    }
  } catch {
    // Ignore storage errors
  }
  const initial = createInitialDownloaderState();
  saveState(initial);
  return initial;
}

function saveState(state: StoredDownloaderState): void {
  try {
    localStorage.setItem(DOWNLOADER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

function emitJobUpdated(job: ScrapeJob): void {
  listeners.forEach((cb) => cb.onJobUpdated(job));
}

function emitJobLog(ev: JobLogEvent): void {
  listeners.forEach((cb) => cb.onJobLog(ev));
}

function emitJobProgress(ev: JobProgressEvent): void {
  listeners.forEach((cb) => cb.onJobProgress?.(ev));
}

function emitJobDeleted(id: number): void {
  listeners.forEach((cb) => cb.onJobDeleted(id));
}

function parseNetscapeCookiePreview(rawText: string): {
  domains: string[];
  cookieCount: number;
  expiredCount: number;
  earliestExpiry: string | null;
} {
  const nowSec = Date.now() / 1000;
  const domains: string[] = [];
  const seen = new Set<string>();
  let cookieCount = 0;
  let expiredCount = 0;
  let earliestSec: number | null = null;

  for (const rawLine of rawText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) {
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const domain = parts[0].trim().replace(/^\./, '').toLowerCase();
    const expiry = Number(parts[4].trim());
    const name = parts[5].trim();
    if (!domain || !name) continue;

    cookieCount += 1;
    if (!seen.has(domain)) {
      seen.add(domain);
      domains.push(domain);
    }
    if (Number.isFinite(expiry) && expiry > 0) {
      if (expiry < nowSec) expiredCount += 1;
      if (earliestSec === null || expiry < earliestSec) earliestSec = expiry;
    }
  }

  return {
    domains: domains.slice(0, 20),
    cookieCount,
    expiredCount,
    earliestExpiry: earliestSec ? new Date(earliestSec * 1000).toISOString() : null,
  };
}

function analyzeDiagnostics(
  status: ScrapeJobStatus,
  logOutput: string
): { code: JobDiagnosticCode | null; hint: string | null } {
  const lower = logOutput.toLowerCase();
  if (lower.includes('cancelled by user')) {
    return {
      code: 'cancelled',
      hint: 'Job was cancelled before completion. Retry anytime to resume incrementally.',
    };
  }
  if (lower.includes('429') || lower.includes('too many requests') || lower.includes('rate limit')) {
    return {
      code: 'rate_limited',
      hint: 'Platform rate limit detected (HTTP 429). Increase request sleep intervals in Settings and wait before retrying.',
    };
  }
  if (lower.includes('401') || lower.includes('login_required') || lower.includes('expired')) {
    return {
      code: 'expired_cookies',
      hint: 'Authentication failed or session cookies expired. Upload a fresh Netscape cookies.txt for this platform in Settings.',
    };
  }
  if (status === 'failed') {
    return {
      code: 'unknown_error',
      hint: 'gallery-dl exited with an error. Inspect the full log output below for details.',
    };
  }
  return { code: null, hint: null };
}

function resolvePreviewEffectiveSync(
  jobMode: SyncMode | null | undefined,
  jobMaxItems: number | null | undefined,
  settings: RuntimeSettings
): { mode: SyncMode; limit: number; isOverride: boolean } {
  if (jobMode) {
    if (jobMode === 'unlimited') return { mode: 'unlimited', limit: 0, isOverride: true };
    const limit =
      jobMaxItems && jobMaxItems > 0
        ? jobMaxItems
        : settings.max_items_per_sync > 0
          ? settings.max_items_per_sync
          : 30;
    return { mode: jobMode, limit, isOverride: true };
  }
  if (jobMaxItems != null) {
    if (jobMaxItems <= 0) return { mode: 'unlimited', limit: 0, isOverride: true };
    return {
      mode: settings.default_sync_mode === 'backfill' ? 'backfill' : 'latest',
      limit: jobMaxItems,
      isOverride: true,
    };
  }
  if (settings.default_sync_mode === 'unlimited' || settings.max_items_per_sync <= 0) {
    return { mode: 'unlimited', limit: 0, isOverride: false };
  }
  return {
    mode: settings.default_sync_mode,
    limit: settings.max_items_per_sync,
    isOverride: false,
  };
}

function describeSyncModeLabel(mode?: SyncMode | null, maxItems?: number | null): string {
  if (mode === 'backfill' && maxItems && maxItems > 0) return `Backfill ${maxItems}`;
  if (mode === 'latest' && maxItems && maxItems > 0) return `Latest ${maxItems}`;
  if (mode === 'unlimited') return 'Unlimited';
  if (maxItems && maxItems > 0) return `Latest ${maxItems}`;
  return 'Unlimited';
}

function simulatePreviewJobRun(jobId: number): void {
  const timers: number[] = [];
  activeTimers.set(jobId, timers);

  const schedule = (delayMs: number, fn: () => void) => {
    const id = window.setTimeout(fn, delayMs);
    timers.push(id);
  };

  const today = new Date().toISOString().slice(0, 10);

  schedule(700, () => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'queued') return;

    const cookieScope = (job.source_platform ?? 'other') as CookieScope;
    const cookieInfo = state.cookies[cookieScope]?.exists
      ? state.cookies[cookieScope]
      : state.cookies.global?.exists
        ? state.cookies.global
        : null;
    const sleepRange = `${state.settings.sleep_request_min}-${state.settings.sleep_request_max}`;

    const { mode, limit, isOverride } = resolvePreviewEffectiveSync(
      job.sync_mode,
      job.max_items,
      state.settings
    );
    job.sync_mode = mode;
    job.max_items = mode === 'unlimited' ? null : limit;

    const originTag = isOverride ? '[per-run override]' : '[global setting]';
    const limitLine =
      mode === 'latest' && limit > 0
        ? `Sync mode: Latest ${limit} (--range 1-${limit}, inspects newest feed window) ${originTag}`
        : mode === 'backfill' && limit > 0
          ? `Sync mode: Backfill ${limit} (skips archived items, stops cleanly after ${limit} new download(s)) ${originTag}`
          : `Sync mode: Unlimited ${originTag}`;

    const simulatedTotal = mode === 'backfill' ? limit : limit > 0 ? limit : 8;

    job.status = 'running';
    job.started_at = new Date().toISOString();
    const startLines = [
      `[${utcTimeTag()}] Starting gallery-dl worker for ${job.performer_name ?? 'Performer'}`,
      `[${utcTimeTag()}] Download / staging folder: /downloads/${job.id}`,
      `[${utcTimeTag()}] Download archive: /config/archives/${job.source_id ?? 0}.sqlite3 (14 previously archived)`,
      `[${utcTimeTag()}] ${limitLine}`,
      `[${utcTimeTag()}] Request sleep window: ${sleepRange}s`,
      `[${utcTimeTag()}] ${
        cookieInfo
          ? `Using cookies: /config/cookies/${cookieInfo.filename}`
          : 'No cookies.txt configured for this platform (running unauthenticated)'
      }`,
    ];
    job.log_output = `${job.log_output}\n${startLines.join('\n')}`;
    job.progress_message = startLines[startLines.length - 1];
    job.progress = {
      phase: 'downloading',
      sync_mode: mode,
      items_processed: 0,
      items_total: simulatedTotal,
      items_remaining: simulatedTotal,
      total_source:
        mode === 'backfill' ? 'backfill_target' : limit > 0 ? 'sync_limit' : 'exact',
      progress_percent: 0,
      rate_per_min: null,
      eta_seconds: null,
      elapsed_seconds: 1,
      bytes_downloaded: 0,
      archive_existing_count: 14,
      current_item:
        mode === 'backfill'
          ? `Scanning feed for up to ${limit} unseen item(s)…`
          : 'Connecting to source…',
      queue_position: null,
      queue_total: null,
    };
    saveState(state);
    emitJobUpdated(job);
  });

  schedule(1900, () => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'running') return;
    const mode = job.sync_mode ?? 'unlimited';
    const isBackfill = mode === 'backfill' && (job.max_items ?? 0) > 0;
    const totalTarget = isBackfill
      ? (job.max_items ?? 30)
      : job.max_items && job.max_items > 0
        ? job.max_items
        : 8;
    const filename = `${today}_post_01.jpg`;
    const line = `[${utcTimeTag()}] /downloads/${job.id}/${filename}`;
    job.items_downloaded += 1;
    if (isBackfill) {
      job.items_deduped += 6;
      job.log_output += `\n[${utcTimeTag()}] # Skipped 6 previously archived items via /config/archives/${job.source_id ?? 0}.sqlite3\n${line}`;
    } else {
      job.log_output += `\n${line}`;
    }
    job.progress_message = line;
    const processed = isBackfill ? job.items_downloaded : Math.min(2, totalTarget);
    const remaining = Math.max(0, totalTarget - processed);
    const progress: JobProgress = {
      phase: 'downloading',
      sync_mode: mode,
      items_processed: processed,
      items_total: totalTarget,
      items_remaining: remaining,
      total_source: isBackfill ? 'backfill_target' : job.max_items ? 'sync_limit' : 'exact',
      progress_percent: Math.round((processed / totalTarget) * 1000) / 10,
      rate_per_min: 48.0,
      eta_seconds: Math.max(1, Math.round((remaining / 48) * 60)),
      elapsed_seconds: 2,
      bytes_downloaded: 2_650_000,
      archive_existing_count: 14,
      current_item: filename,
      queue_position: null,
      queue_total: null,
    };
    job.progress = progress;
    saveState(state);
    emitJobLog({
      id: job.id,
      line,
      items_downloaded: job.items_downloaded,
      items_deduped: job.items_deduped,
      progress,
    });
  });

  schedule(3200, () => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'running') return;
    const mode = job.sync_mode ?? 'unlimited';
    const isBackfill = mode === 'backfill' && (job.max_items ?? 0) > 0;
    const totalTarget = isBackfill
      ? (job.max_items ?? 30)
      : job.max_items && job.max_items > 0
        ? job.max_items
        : 8;
    const filename = `${today}_post_02.jpg`;
    const line = `[${utcTimeTag()}] /downloads/${job.id}/${filename}`;
    job.items_downloaded += 1;
    job.items_deduped += 3;
    job.log_output += `\n${line}\n[${utcTimeTag()}] # Skipped 3 previously archived items via /config/archives/${job.source_id ?? 0}.sqlite3`;
    if (isBackfill) {
      const stopLine = `[${utcTimeTag()}] Reached backfill target of ${totalTarget} new file(s) — stopping download cleanly and starting ingest…`;
      job.log_output += `\n${stopLine}`;
    }
    job.progress_message = line;
    const processed = isBackfill ? totalTarget : Math.min(5, totalTarget);
    const remaining = Math.max(0, totalTarget - processed);
    const progress: JobProgress = {
      phase: 'downloading',
      sync_mode: mode,
      items_processed: processed,
      items_total: totalTarget,
      items_remaining: remaining,
      total_source: isBackfill ? 'backfill_target' : job.max_items ? 'sync_limit' : 'exact',
      progress_percent: Math.round((processed / totalTarget) * 1000) / 10,
      rate_per_min: 52.0,
      eta_seconds: Math.max(0, Math.round((remaining / 52) * 60)),
      elapsed_seconds: 3,
      bytes_downloaded: 5_480_000,
      archive_existing_count: 14,
      current_item: filename,
      queue_position: null,
      queue_total: null,
    };
    job.progress = progress;
    saveState(state);
    emitJobLog({
      id: job.id,
      line,
      items_downloaded: job.items_downloaded,
      items_deduped: job.items_deduped,
      progress,
    });
  });

  schedule(4300, () => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'running') return;
    const filename = `${today}_post_01.jpg`;
    const progress: JobProgress = {
      phase: 'ingesting',
      sync_mode: job.sync_mode ?? 'unlimited',
      items_processed: 1,
      items_total: 2,
      items_remaining: 1,
      total_source: 'ingest',
      progress_percent: 50,
      rate_per_min: 60.0,
      eta_seconds: 1,
      elapsed_seconds: 4,
      bytes_downloaded: 5_480_000,
      archive_existing_count: 14,
      current_item: filename,
      queue_position: null,
      queue_total: null,
    };
    job.progress = progress;
    saveState(state);
    emitJobProgress({
      id: job.id,
      items_downloaded: job.items_downloaded,
      items_deduped: job.items_deduped,
      progress,
    });
  });

  schedule(5400, () => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'running') return;
    const mode = job.sync_mode ?? 'unlimited';
    const ingestLines = [
      `[${utcTimeTag()}] Starting ingest & two-tier deduplication for ${job.items_downloaded} staged file(s)…`,
      `[${utcTimeTag()}] Deduped ${today}_post_02.jpg via Tier 2 pHash (dist=2.0) -> kept primary file; merged provenance & tags.`,
      `[${utcTimeTag()}] Ingested -> /media/${job.performer_name ?? 'Performer'}/${job.source_platform ?? 'Other'}/${today}_post_01.jpg (3 tag(s))`,
      `[${utcTimeTag()}] Completed cleanly — 1 new item(s) archived to /media, ${job.items_deduped + 1} skipped/deduped, 0 upgraded.`,
    ];
    job.items_downloaded = 1;
    job.items_deduped += 1;
    job.status = 'completed';
    job.finished_at = new Date().toISOString();
    job.log_output += `\n${ingestLines.join('\n')}`;
    job.progress_message = ingestLines[ingestLines.length - 1];
    const finalProcessed =
      mode === 'backfill' ? job.items_downloaded : job.items_downloaded + job.items_deduped;
    job.progress = {
      phase: 'completed',
      sync_mode: mode,
      items_processed: finalProcessed,
      items_total: finalProcessed,
      items_remaining: 0,
      total_source: mode === 'backfill' ? 'backfill_target' : 'exact',
      progress_percent: 100,
      rate_per_min: 54.0,
      eta_seconds: 0,
      elapsed_seconds: 5,
      bytes_downloaded: 5_480_000,
      archive_existing_count: 14,
      current_item: null,
      queue_position: null,
      queue_total: null,
    };
    saveState(state);
    activeTimers.delete(jobId);
    emitJobUpdated(job);
  });
}

function findSourceContext(sourceId: number): {
  performerId: number;
  performerName: string;
  source: TrackedSource;
} | null {
  const { items: performers } = previewStore.listPerformers();
  for (const performer of performers) {
    const found = performer.tracked_sources.find((s) => s.id === sourceId);
    if (found) {
      return {
        performerId: performer.id,
        performerName: performer.name,
        source: found,
      };
    }
  }
  return null;
}

export const previewDownloaderStore = {
  getSettings(): RuntimeSettings {
    return loadState().settings;
  },

  updateSettings(payload: RuntimeSettingsUpdatePayload): RuntimeSettings {
    const state = loadState();
    const next: RuntimeSettings = {
      ...state.settings,
      ...payload,
    };
    if (next.sleep_request_max < next.sleep_request_min) {
      throw new Error(
        'Maximum request sleep interval must be greater than or equal to minimum sleep interval.'
      );
    }
    next.next_auto_sync_at = next.auto_sync_enabled
      ? new Date(Date.now() + next.auto_sync_interval_minutes * 60_000).toISOString()
      : null;
    state.settings = next;
    saveState(state);
    return next;
  },

  listCookies(): CookieFileInfo[] {
    const state = loadState();
    return ALL_SCOPES.map((scope) => state.cookies[scope] ?? emptyCookieInfo(scope));
  },

  saveCookieText(scope: CookieScope, content: string): CookieFileInfo {
    const parsed = parseNetscapeCookiePreview(content);
    if (parsed.cookieCount === 0) {
      throw new Error(
        'No valid Netscape cookie entries found. Paste a standard tab-separated Netscape cookies.txt export.'
      );
    }
    const state = loadState();
    const info: CookieFileInfo = {
      scope,
      filename: `${scope}.txt`,
      exists: true,
      file_size: new Blob([content]).size,
      cookie_count: parsed.cookieCount,
      domains: parsed.domains,
      has_expired_entries: parsed.expiredCount > 0,
      expired_count: parsed.expiredCount,
      earliest_expiry: parsed.earliestExpiry,
      updated_at: new Date().toISOString(),
    };
    state.cookies[scope] = info;
    saveState(state);
    return info;
  },

  deleteCookie(scope: CookieScope): CookieFileInfo {
    const state = loadState();
    const cleared = emptyCookieInfo(scope);
    state.cookies[scope] = cleared;
    saveState(state);
    return cleared;
  },

  listJobs(statusFilter?: ScrapeJobStatus | null): ScrapeJobListResponse {
    const state = loadState();
    const all = state.jobs;
    const filtered = statusFilter ? all.filter((j) => j.status === statusFilter) : all;
    return {
      items: filtered,
      total: all.length,
      queued_count: all.filter((j) => j.status === 'queued').length,
      running_count: all.filter((j) => j.status === 'running').length,
      completed_count: all.filter((j) => j.status === 'completed').length,
      failed_count: all.filter((j) => j.status === 'failed').length,
      scheduler_enabled: state.settings.auto_sync_enabled,
      next_auto_sync_at: state.settings.next_auto_sync_at,
    };
  },

  syncSource(
    sourceId: number,
    reason?: string,
    options?: SyncRunOptions
  ): SyncTriggerResponse {
    const ctx = findSourceContext(sourceId);
    if (!ctx) throw new Error('Tracked source not found.');
    const state = loadState();
    const existing = state.jobs.find(
      (j) =>
        j.source_id === sourceId && (j.status === 'queued' || j.status === 'running')
    );
    if (existing) {
      return {
        jobs: [existing],
        skipped_sources: 0,
        message: `Sync job #${existing.id} is already active for ${ctx.source.handle || ctx.source.url}.`,
      };
    }

    const syncMode = options?.syncMode ?? null;
    const maxItems = syncMode === 'unlimited' ? null : (options?.maxItems ?? null);
    const hasOverride = syncMode != null || maxItems != null;
    const overrideLabel = hasOverride ? describeSyncModeLabel(syncMode, maxItems) : null;

    const effectiveReason =
      reason ??
      (overrideLabel ? `Manual source sync (${overrideLabel})` : 'Manual source sync');
    const jobId = state.nextJobId++;
    const createdAt = new Date().toISOString();
    const firstLine = `[${utcTimeTag()}] Queued (${effectiveReason}) — ${ctx.performerName} [${ctx.source.platform}] ${ctx.source.url}`;
    const job: ScrapeJob = {
      id: jobId,
      performer_id: ctx.performerId,
      performer_name: ctx.performerName,
      source_id: ctx.source.id,
      source_platform: ctx.source.platform,
      source_handle: ctx.source.handle,
      source_url: ctx.source.url,
      status: 'queued',
      items_downloaded: 0,
      items_deduped: 0,
      sync_mode: syncMode,
      max_items: maxItems,
      log_output: firstLine,
      staging_path: `/downloads/${jobId}`,
      diagnostic_code: null,
      diagnostic_hint: null,
      progress_message: firstLine,
      progress: {
        phase: 'queued',
        sync_mode: syncMode,
        items_processed: 0,
        items_total: maxItems && maxItems > 0 ? maxItems : null,
        items_remaining: maxItems && maxItems > 0 ? maxItems : null,
        total_source:
          syncMode === 'backfill' && maxItems && maxItems > 0
            ? 'backfill_target'
            : maxItems && maxItems > 0
              ? 'sync_limit'
              : null,
        progress_percent: null,
        rate_per_min: null,
        eta_seconds: null,
        elapsed_seconds: 0,
        bytes_downloaded: 0,
        archive_existing_count: null,
        current_item: 'Queued #1 of 1',
        queue_position: 1,
        queue_total: 1,
      },
      started_at: null,
      finished_at: null,
      created_at: createdAt,
    };

    state.jobs.unshift(job);
    saveState(state);
    emitJobUpdated(job);
    simulatePreviewJobRun(jobId);

    const modeNote = overrideLabel ? ` (${overrideLabel})` : '';
    return {
      jobs: [job],
      skipped_sources: 0,
      message: `Queued sync job #${job.id} for ${ctx.source.handle || ctx.source.url}${modeNote}.`,
    };
  },

  syncPerformer(performerId: number, options?: SyncRunOptions): SyncTriggerResponse {
    const performer = previewStore.getPerformer(performerId);
    const activeSources = performer.tracked_sources.filter((s) => s.is_active);
    if (activeSources.length === 0) {
      throw new Error('This performer has no active tracked social sources to sync.');
    }
    const hasOverride = options?.syncMode != null || options?.maxItems != null;
    const overrideLabel = hasOverride
      ? describeSyncModeLabel(options?.syncMode, options?.maxItems)
      : null;
    const reason = overrideLabel
      ? `Manual performer sync (${overrideLabel})`
      : 'Manual performer sync';
    const jobs: ScrapeJob[] = [];
    for (const src of activeSources) {
      const res = this.syncSource(src.id, reason, options);
      jobs.push(...res.jobs);
    }
    return {
      jobs,
      skipped_sources: performer.tracked_sources.length - activeSources.length,
      message: `Queued ${jobs.length} sync job(s) for ${performer.name}.`,
    };
  },

  triggerScheduledSync(): SyncTriggerResponse {
    const state = loadState();
    const { mode, limit } = resolvePreviewEffectiveSync(null, null, state.settings);
    const modeLabel = describeSyncModeLabel(mode, limit > 0 ? limit : null);
    const { items: performers } = previewStore.listPerformers();
    const autoSources = performers.flatMap((p) =>
      p.tracked_sources.filter((s) => s.is_active && s.auto_sync_enabled)
    );
    const jobs: ScrapeJob[] = [];
    for (const src of autoSources) {
      const res = this.syncSource(src.id, `Manual auto-sync batch (${modeLabel})`, {
        syncMode: mode,
        maxItems: limit > 0 ? limit : null,
      });
      jobs.push(...res.jobs);
    }
    return {
      jobs,
      skipped_sources: 0,
      message: jobs.length
        ? `Queued ${jobs.length} auto-sync source(s).`
        : 'No active sources currently have Auto-Sync enabled.',
    };
  },

  cancelJob(jobId: number): ScrapeJob {
    const timers = activeTimers.get(jobId);
    if (timers) {
      timers.forEach((id) => window.clearTimeout(id));
      activeTimers.delete(jobId);
    }
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error('Job not found.');
    if (job.status === 'queued' || job.status === 'running') {
      const line = `[${utcTimeTag()}] Job cancelled by user.`;
      job.status = 'failed';
      job.finished_at = new Date().toISOString();
      job.log_output = `${job.log_output}\n${line}`;
      job.progress_message = line;
      const diag = analyzeDiagnostics(job.status, job.log_output);
      job.diagnostic_code = diag.code;
      job.diagnostic_hint = diag.hint;
      saveState(state);
      emitJobUpdated(job);
    }
    return job;
  },

  retryJob(jobId: number, options?: SyncRunOptions): ScrapeJob {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || !job.source_id) {
      throw new Error('Cannot retry this job because its tracked source is unavailable.');
    }
    const effectiveMode =
      options?.syncMode !== undefined ? options.syncMode : (job.sync_mode ?? null);
    const effectiveLimit =
      effectiveMode === 'unlimited'
        ? null
        : options?.maxItems !== undefined
          ? options.maxItems
          : (job.max_items ?? null);
    const label = describeSyncModeLabel(effectiveMode, effectiveLimit);
    const res = this.syncSource(job.source_id, `Retry of job #${job.id} (${label})`, {
      syncMode: effectiveMode,
      maxItems: effectiveLimit,
    });
    return res.jobs[0];
  },

  deleteJob(jobId: number): void {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) return;
    if (job.status === 'running') {
      throw new Error('Cancel a running job before deleting it.');
    }
    state.jobs = state.jobs.filter((j) => j.id !== jobId);
    saveState(state);
    emitJobDeleted(jobId);
  },

  subscribe(callbacks: StreamCallbacks): () => void {
    listeners.add(callbacks);
    return () => {
      listeners.delete(callbacks);
    };
  },
};
