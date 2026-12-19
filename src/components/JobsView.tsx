import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  ExternalLink,
  FolderKanban,
  Loader2,
  Menu,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  SyncModeSelector,
  type SyncModeChoice,
  formatSyncModeLabel,
  resolveSyncRunOptions,
} from '@/src/components/SyncModeSelector';
import { formatBytes, formatDate, formatEta, isSafeHttpUrl } from '@/src/lib/format';
import { getSourceDisplayLabel } from '@/src/lib/performerStats';
import { getPerformerHref, getSectionHref, isPlainLeftClick } from '@/src/lib/routes';
import type {
  JobDiagnosticCode,
  JobPhase,
  JobTotalSource,
  Performer,
  ScrapeJob,
  ScrapeJobListResponse,
  ScrapeJobStatus,
  SyncMode,
  SyncRunOptions,
} from '@/src/types/api';

interface JobsViewProps {
  jobsData: ScrapeJobListResponse | undefined;
  performers: Performer[];
  isLoading: boolean;
  isSyncing: boolean;
  defaultSyncMode?: SyncMode;
  defaultMaxItemsPerSync?: number;
  onOpenMobileNav: () => void;
  onSyncPerformer: (performerId: number, options?: SyncRunOptions) => Promise<void>;
  onSyncSource: (sourceId: number, options?: SyncRunOptions) => Promise<void>;
  onTriggerScheduledSync: () => Promise<void>;
  onCancelJob: (jobId: number) => void;
  onRetryJob: (jobId: number, options?: SyncRunOptions) => void;
  onDeleteJob: (jobId: number) => void;
  onOpenSettings: () => void;
  onOpenPerformerProfile: (performerId: number) => void;
}

const DIAGNOSTIC_LABELS: Record<JobDiagnosticCode, string> = {
  expired_cookies: 'Expired / Invalid Cookies',
  rate_limited: 'HTTP 429 Rate Limit',
  auth_required: 'Login Required',
  not_found: '404 Not Found',
  binary_missing: 'gallery-dl Missing',
  cancelled: 'Cancelled',
  unknown_error: 'Execution Error',
};

const STATUS_TABS: { id: 'all' | ScrapeJobStatus; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'running', label: 'Running' },
  { id: 'queued', label: 'Queued' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
];

const PHASE_LABELS: Record<JobPhase, string> = {
  queued: 'Waiting in queue',
  starting: 'Starting worker…',
  downloading: 'Downloading media',
  ingesting: 'Ingesting & deduplicating',
  completed: 'Completed',
  failed: 'Stopped / Failed',
};

const TOTAL_SOURCE_LABELS: Record<JobTotalSource, string> = {
  exact: 'exact count',
  profile_estimate: 'est. from profile',
  sync_limit: 'latest window',
  backfill_target: 'backfill target',
  ingest: 'staged files',
};

function getJobModeDisplay(job: ScrapeJob): {
  mode: SyncMode | null;
  label: string | null;
  textClass: string;
  badgeClass: string;
} {
  const effectiveMode: SyncMode | null =
    job.sync_mode ?? (job.max_items != null && job.max_items > 0 ? 'latest' : null);
  if (!effectiveMode) {
    return {
      mode: null,
      label: null,
      textClass: 'text-zinc-500',
      badgeClass: 'border-zinc-800 bg-zinc-900 text-zinc-400',
    };
  }
  const label = formatSyncModeLabel(effectiveMode, job.max_items);
  if (effectiveMode === 'backfill') {
    return {
      mode: 'backfill',
      label,
      textClass: 'text-sky-300',
      badgeClass: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
    };
  }
  if (effectiveMode === 'latest') {
    return {
      mode: 'latest',
      label,
      textClass: 'text-amber-300',
      badgeClass: 'border-amber-500/35 bg-amber-500/10 text-amber-300',
    };
  }
  return {
    mode: 'unlimited',
    label,
    textClass: 'text-zinc-500',
    badgeClass: 'border-zinc-800 bg-zinc-900 text-zinc-400',
  };
}

function computeLiveElapsedSec(job: ScrapeJob, nowMs: number): number | null {
  if (job.status === 'running' && job.started_at) {
    const started = Date.parse(job.started_at);
    if (Number.isFinite(started)) {
      return Math.max(0, Math.floor((nowMs - started) / 1000));
    }
  }
  if (job.progress?.elapsed_seconds != null) {
    return job.progress.elapsed_seconds;
  }
  if (job.started_at && job.finished_at) {
    const start = Date.parse(job.started_at);
    const end = Date.parse(job.finished_at);
    if (Number.isFinite(start) && Number.isFinite(end)) {
      return Math.max(0, Math.floor((end - start) / 1000));
    }
  }
  return null;
}

export function JobsView({
  jobsData,
  performers,
  isLoading,
  isSyncing,
  defaultSyncMode = 'unlimited',
  defaultMaxItemsPerSync = 0,
  onOpenMobileNav,
  onSyncPerformer,
  onSyncSource,
  onTriggerScheduledSync,
  onCancelJob,
  onRetryJob,
  onDeleteJob,
  onOpenSettings,
  onOpenPerformerProfile,
}: JobsViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | ScrapeJobStatus>('all');
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [quickPerformerId, setQuickPerformerId] = useState<string>('');
  const [quickSourceId, setQuickSourceId] = useState<string>('');
  const [syncModeChoice, setSyncModeChoice] = useState<SyncModeChoice>('default');
  const [countPreset, setCountPreset] = useState<string>('30');
  const [customCount, setCustomCount] = useState<string>('30');
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const allJobs = jobsData?.items ?? [];
  const hasRunningJobs = (jobsData?.running_count ?? 0) > 0;
  const totalRemainingJobs = (jobsData?.running_count ?? 0) + (jobsData?.queued_count ?? 0);

  // Tick elapsed timer once per second while any job is running
  useEffect(() => {
    if (!hasRunningJobs) return;
    setNowMs(Date.now());
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [hasRunningJobs]);

  const filteredJobs = useMemo(() => {
    if (statusFilter === 'all') return allJobs;
    return allJobs.filter((j) => j.status === statusFilter);
  }, [allJobs, statusFilter]);

  const selectedJob: ScrapeJob | null = useMemo(() => {
    if (selectedJobId != null) {
      const found = allJobs.find((j) => j.id === selectedJobId);
      if (found) return found;
    }
    return filteredJobs[0] ?? allJobs[0] ?? null;
  }, [allJobs, filteredJobs, selectedJobId]);

  const selectedQuickPerformer = useMemo(() => {
    const idNum = Number(quickPerformerId);
    if (!Number.isFinite(idNum)) return null;
    return performers.find((p) => p.id === idNum) ?? null;
  }, [performers, quickPerformerId]);

  // Initialize quick-sync performer selection once performers load
  useEffect(() => {
    if (!quickPerformerId && performers.length > 0) {
      const withSources = performers.find((p) => p.tracked_sources.length > 0) ?? performers[0];
      setQuickPerformerId(String(withSources.id));
    }
  }, [performers, quickPerformerId]);

  // Auto-scroll live terminal log when active job streams new lines
  useEffect(() => {
    if (autoScroll && selectedJob?.log_output) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [autoScroll, selectedJob?.id, selectedJob?.log_output]);

  const handleQuickSyncPerformer = async () => {
    if (!selectedQuickPerformer) return;
    setActionFeedback(null);
    const options = resolveSyncRunOptions(syncModeChoice, countPreset, customCount);
    try {
      await onSyncPerformer(selectedQuickPerformer.id, options);
      const modeNote = options
        ? ` (${formatSyncModeLabel(options.syncMode, options.maxItems)} per source)`
        : '';
      setActionFeedback({
        type: 'info',
        text: `Queued active sources for ${selectedQuickPerformer.name}${modeNote}.`,
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not start performer sync.',
      });
    }
  };

  const handleQuickSyncSource = async () => {
    const sourceNum = Number(quickSourceId);
    if (!Number.isFinite(sourceNum) || sourceNum <= 0) return;
    setActionFeedback(null);
    const options = resolveSyncRunOptions(syncModeChoice, countPreset, customCount);
    try {
      await onSyncSource(sourceNum, options);
      const modeNote = options
        ? ` (${formatSyncModeLabel(options.syncMode, options.maxItems)})`
        : '';
      setActionFeedback({
        type: 'info',
        text: `Queued single-source gallery-dl sync${modeNote}.`,
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not start source sync.',
      });
    }
  };

  const handleCopyLog = async () => {
    if (!selectedJob?.log_output) return;
    try {
      await navigator.clipboard.writeText(selectedJob.log_output);
      setCopiedLog(true);
      window.setTimeout(() => setCopiedLog(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted frames
    }
  };

  const logLines = useMemo(() => {
    if (!selectedJob?.log_output) return [];
    return selectedJob.log_output.split('\n');
  }, [selectedJob?.log_output]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-5 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation"
            className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Menu className="h-4 w-4" />
          </button>
          <h1 className="text-base font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
            Jobs &amp; Logs
          </h1>
          <div className="hidden md:flex items-center gap-2 text-xs font-mono tabular-nums text-zinc-500">
            <span className={hasRunningJobs ? 'text-sky-400' : ''}>
              {jobsData?.running_count ?? 0} running
            </span>
            <span aria-hidden="true" className="text-zinc-700">
              ·
            </span>
            <span>{jobsData?.queued_count ?? 0} queued</span>
            {totalRemainingJobs > 1 && (
              <>
                <span aria-hidden="true" className="text-zinc-700">
                  ·
                </span>
                <span className="text-zinc-300">{totalRemainingJobs} jobs left</span>
              </>
            )}
            <span aria-hidden="true" className="text-zinc-700">
              ·
            </span>
            <span>{jobsData?.failed_count ?? 0} failed</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onTriggerScheduledSync()}
            disabled={isSyncing}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            {isSyncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 text-rose-400" />
            )}
            <span>Run Auto-Sync</span>
          </button>

          <a
            href="/settings"
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              onOpenSettings();
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors whitespace-nowrap"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Cookies &amp; Limits</span>
          </a>
        </div>
      </header>

      {/* Quick Sync Launcher Bar */}
      <div className="border-b border-zinc-800/70 bg-zinc-950/70 px-5 py-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select performer to sync"
            value={quickPerformerId}
            onChange={(e) => {
              setQuickPerformerId(e.target.value);
              setQuickSourceId('');
            }}
            className="h-8 min-w-[180px] rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
          >
            <option value="">Select performer…</option>
            {performers.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name} ({p.tracked_sources.filter((s) => s.is_active).length} active)
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={!selectedQuickPerformer || isSyncing}
            onClick={() => void handleQuickSyncPerformer()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Sync Performer</span>
          </button>

          {selectedQuickPerformer && selectedQuickPerformer.tracked_sources.length > 0 && (
            <>
              <span aria-hidden="true" className="hidden sm:inline text-zinc-700">
                |
              </span>
              <select
                aria-label="Select single source to sync"
                value={quickSourceId}
                onChange={(e) => setQuickSourceId(e.target.value)}
                className="h-8 min-w-[200px] rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
              >
                <option value="">Or pick a single source…</option>
                {selectedQuickPerformer.tracked_sources.map((src) => (
                  <option key={src.id} value={String(src.id)}>
                    {getSourceDisplayLabel(src.platform, src.url)}
                    {src.handle ? ` — ${src.handle}` : ''}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={!quickSourceId || isSyncing}
                onClick={() => void handleQuickSyncSource()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Play className="h-3 w-3" />
                <span>Sync Source</span>
              </button>
            </>
          )}

          {/* Per-Run Sync Mode & Count Selector */}
          <SyncModeSelector
            modeChoice={syncModeChoice}
            countPreset={countPreset}
            customCount={customCount}
            defaultSyncMode={defaultSyncMode}
            defaultMaxItemsPerSync={defaultMaxItemsPerSync}
            onModeChange={setSyncModeChoice}
            onCountPresetChange={setCountPreset}
            onCustomCountChange={setCustomCount}
            ariaLabel="Sync mode for this run"
          />

          {jobsData?.scheduler_enabled && jobsData.next_auto_sync_at && (
            <span className="ml-auto hidden xl:inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-500">
              <Clock className="h-3 w-3" />
              <span>Next auto-sync: {formatDate(jobsData.next_auto_sync_at)}</span>
            </span>
          )}
        </div>

        {actionFeedback && (
          <div
            className={`mt-2.5 rounded-lg border px-3 py-2 text-xs ${
              actionFeedback.type === 'error'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300'
            }`}
          >
            {actionFeedback.text}
          </div>
        )}
      </div>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row overflow-hidden">
        {/* Left: Queue & Job History */}
        <div className="flex w-full lg:w-[400px] xl:w-[440px] shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-zinc-800/80 min-h-[260px] lg:min-h-0">
          {/* Status Filter Tabs */}
          <div
            role="tablist"
            aria-label="Filter jobs by status"
            className="flex items-center gap-1 border-b border-zinc-800/70 px-3 shrink-0 overflow-x-auto"
          >
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              const count =
                tab.id === 'all'
                  ? jobsData?.total ?? allJobs.length
                  : tab.id === 'running'
                    ? jobsData?.running_count ?? 0
                    : tab.id === 'queued'
                      ? jobsData?.queued_count ?? 0
                      : tab.id === 'completed'
                        ? jobsData?.completed_count ?? 0
                        : jobsData?.failed_count ?? 0;

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`relative flex items-center gap-1.5 px-2.5 py-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                    {count}
                  </span>
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-rose-500" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Jobs List */}
          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
            {isLoading ? (
              <div className="p-5 space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-20 animate-pulse rounded-lg border border-zinc-800/70 bg-zinc-900"
                  />
                ))}
              </div>
            ) : filteredJobs.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center p-6 text-center">
                <FolderKanban className="h-7 w-7 text-zinc-600 mb-2.5" />
                <p className="text-sm font-medium text-zinc-300">No jobs in this view</p>
                <p className="mt-1 max-w-xs text-xs text-zinc-500">
                  Use Sync Performer or Sync Source above to start an incremental gallery-dl run.
                </p>
              </div>
            ) : (
              filteredJobs.map((job) => {
                const isSelected = selectedJob?.id === job.id;
                const statusColor =
                  job.status === 'running'
                    ? 'text-sky-400'
                    : job.status === 'queued'
                      ? 'text-amber-300'
                      : job.status === 'completed'
                        ? 'text-emerald-400'
                        : 'text-rose-400';

                return (
                  <div
                    key={job.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedJobId(job.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedJobId(job.id);
                      }
                    }}
                    className={`w-full cursor-pointer px-4 py-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-rose-500 ${
                      isSelected
                        ? 'bg-zinc-900/90 border-l-2 border-l-rose-500'
                        : 'hover:bg-zinc-900/40 border-l-2 border-l-transparent'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                            #{job.id}
                          </span>
                          <span className="truncate font-semibold text-zinc-100">
                            {job.performer_name ?? `Performer #${job.performer_id}`}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                          <span>
                            {job.source_platform
                              ? getSourceDisplayLabel(
                                  job.source_platform,
                                  job.source_url ?? ''
                                )
                              : 'Source'}
                          </span>
                          {job.source_handle && (
                            <>
                              <span aria-hidden="true" className="text-zinc-600">
                                ·
                              </span>
                              <span className="font-mono truncate max-w-[160px]">
                                {job.source_handle}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className={`flex items-center gap-1.5 text-xs font-medium shrink-0 ${statusColor}`}>
                        {job.status === 'running' && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        <span className="capitalize">{job.status}</span>
                      </div>
                    </div>

                    {(() => {
                      const modeDisplay = getJobModeDisplay(job);
                      const isBackfillDownloading =
                        job.progress?.phase !== 'ingesting' &&
                        (job.progress?.total_source === 'backfill_target' ||
                          job.sync_mode === 'backfill');
                      return (
                        <>
                          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-zinc-500">
                              <span>{job.items_downloaded} staged</span>
                              <span aria-hidden="true" className="text-zinc-700">
                                ·
                              </span>
                              <span>{job.items_deduped} skipped</span>
                              {modeDisplay.label && (
                                <>
                                  <span aria-hidden="true" className="text-zinc-700">
                                    ·
                                  </span>
                                  <span className={modeDisplay.textClass}>
                                    {modeDisplay.label}
                                  </span>
                                </>
                              )}
                            </div>
                            <span className="text-zinc-500 shrink-0">
                              {formatDate(job.finished_at ?? job.started_at ?? job.created_at)}
                            </span>
                          </div>

                          {job.status === 'running' && (
                            <div className="mt-2.5 space-y-1.5">
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                                {job.progress?.progress_percent != null ? (
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${
                                      job.progress.phase === 'ingesting'
                                        ? 'bg-emerald-500'
                                        : 'bg-sky-500'
                                    }`}
                                    style={{
                                      width: `${Math.max(2, Math.min(100, job.progress.progress_percent))}%`,
                                    }}
                                  />
                                ) : (
                                  <div className="h-full w-1/3 animate-pulse rounded-full bg-sky-500/80" />
                                )}
                              </div>
                              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-zinc-400">
                                <span className="truncate">
                                  {job.progress?.phase === 'ingesting'
                                    ? 'Ingesting'
                                    : isBackfillDownloading
                                      ? 'Backfilling'
                                      : 'Downloading'}
                                  {job.progress?.items_total != null
                                    ? ` · ${job.progress.items_processed}/${job.progress.items_total}${isBackfillDownloading ? ' new' : ''} (${Math.round(job.progress.progress_percent ?? 0)}%)`
                                    : ` · ${job.progress?.items_processed ?? job.items_downloaded + job.items_deduped} processed`}
                                </span>
                                <span className="shrink-0 text-sky-300">
                                  {job.progress?.items_remaining != null
                                    ? `${job.progress.items_remaining}${isBackfillDownloading ? ' new' : ''} left${
                                        job.progress.eta_seconds != null
                                          ? ` · ~${formatEta(job.progress.eta_seconds)}`
                                          : ''
                                      }`
                                    : job.progress?.bytes_downloaded
                                      ? formatBytes(job.progress.bytes_downloaded)
                                      : formatEta(computeLiveElapsedSec(job, nowMs))}
                                </span>
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {job.status === 'queued' && job.progress?.queue_position != null && (
                      <div className="mt-2 font-mono text-[10px] tabular-nums text-amber-300/90">
                        Queued #{job.progress.queue_position}
                        {job.progress.queue_total != null ? ` of ${job.progress.queue_total}` : ''}
                      </div>
                    )}

                    {job.diagnostic_code && (
                      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-rose-300">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {DIAGNOSTIC_LABELS[job.diagnostic_code]}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Job Details, Diagnostics & Live Log Console */}
        <div className="flex min-h-0 flex-1 flex-col bg-zinc-950 overflow-hidden">
          {!selectedJob ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <Terminal className="h-8 w-8 text-zinc-700 mb-3" />
              <p className="text-sm font-medium text-zinc-300">
                Select a job to inspect live gallery-dl logs
              </p>
              <p className="mt-1 max-w-sm text-xs text-zinc-500">
                Real-time stdout/stderr output, staging paths, and error diagnostics appear here.
              </p>
            </div>
          ) : (
            <>
              {/* Selected Job Header */}
              <div className="border-b border-zinc-800/80 bg-zinc-900/30 px-5 py-4 space-y-3 shrink-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs tabular-nums text-zinc-500">
                        Job #{selectedJob.id}
                      </span>
                      <a
                        href={getPerformerHref(selectedJob.performer_id)}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onOpenPerformerProfile(selectedJob.performer_id);
                        }}
                        className="text-sm font-semibold text-zinc-100 hover:text-rose-400 transition-colors"
                      >
                        {selectedJob.performer_name ?? `Performer #${selectedJob.performer_id}`}
                      </a>
                      {selectedJob.source_platform && (
                        <>
                          <span aria-hidden="true" className="text-zinc-700">
                            ·
                          </span>
                          <span className="text-xs text-zinc-400">
                            {getSourceDisplayLabel(
                              selectedJob.source_platform,
                              selectedJob.source_url ?? ''
                            )}
                          </span>
                        </>
                      )}
                      {(() => {
                        const modeInfo = getJobModeDisplay(selectedJob);
                        if (!modeInfo.label) return null;
                        return (
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${modeInfo.badgeClass}`}
                          >
                            {modeInfo.label}
                          </span>
                        );
                      })()}
                    </div>

                    {selectedJob.source_url && isSafeHttpUrl(selectedJob.source_url) && (
                      <a
                        href={selectedJob.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-rose-400 transition-colors max-w-full"
                      >
                        <span className="truncate">{selectedJob.source_url}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    )}
                  </div>

                  {/* Job Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {(selectedJob.status === 'queued' ||
                      selectedJob.status === 'running') && (
                      <button
                        type="button"
                        onClick={() => onCancelJob(selectedJob.id)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/20 transition-colors"
                      >
                        <Square className="h-3 w-3" />
                        <span>Cancel</span>
                      </button>
                    )}

                    {(selectedJob.status === 'failed' ||
                      selectedJob.status === 'completed') &&
                      selectedJob.source_id != null && (
                        <>
                          {selectedJob.max_items != null &&
                            selectedJob.max_items > 0 &&
                            selectedJob.sync_mode !== 'unlimited' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onRetryJob(selectedJob.id, {
                                      syncMode: 'backfill',
                                      maxItems: selectedJob.max_items,
                                    })
                                  }
                                  title={`Skip already-archived posts and download the next ${selectedJob.max_items} unseen items`}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20 transition-colors whitespace-nowrap"
                                >
                                  <Play className="h-3 w-3" />
                                  <span>Backfill Next {selectedJob.max_items}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onRetryJob(selectedJob.id, {
                                      syncMode: 'unlimited',
                                      maxItems: 0,
                                    })
                                  }
                                  title="Continue syncing all remaining items without any cap"
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
                                >
                                  <Play className="h-3 w-3" />
                                  <span>Run Full Sync</span>
                                </button>
                              </>
                            )}
                          <button
                            type="button"
                            onClick={() => onRetryJob(selectedJob.id)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>
                              {selectedJob.max_items != null &&
                              selectedJob.max_items > 0 &&
                              selectedJob.sync_mode !== 'unlimited'
                                ? `Retry (${formatSyncModeLabel(selectedJob.sync_mode, selectedJob.max_items)})`
                                : 'Retry'}
                            </span>
                          </button>
                        </>
                      )}

                    {selectedJob.status !== 'running' && (
                      <button
                        type="button"
                        onClick={() => onDeleteJob(selectedJob.id)}
                        aria-label="Delete job record"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-rose-500/40 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Progress & Remaining Tracker */}
                {(() => {
                  const prog = selectedJob.progress;
                  const isRunning = selectedJob.status === 'running';
                  const isQueued = selectedJob.status === 'queued';
                  const isCompleted = selectedJob.status === 'completed';
                  const elapsedSec = computeLiveElapsedSec(selectedJob, nowMs);

                  if (!isRunning && !isQueued && !isCompleted) return null;

                  const phase: JobPhase =
                    prog?.phase ??
                    (isCompleted ? 'completed' : isQueued ? 'queued' : 'downloading');
                  const isBackfillMode =
                    (prog?.sync_mode ?? selectedJob.sync_mode) === 'backfill' ||
                    prog?.total_source === 'backfill_target';
                  const isBackfillDownloading = isBackfillMode && phase !== 'ingesting';
                  const processed =
                    prog?.items_processed ??
                    (isBackfillMode
                      ? selectedJob.items_downloaded
                      : selectedJob.items_downloaded + selectedJob.items_deduped);
                  const total = prog?.items_total ?? null;
                  const remaining =
                    prog?.items_remaining ?? (total != null ? Math.max(0, total - processed) : null);
                  const pct =
                    prog?.progress_percent ??
                    (isCompleted ? 100 : total && total > 0 ? Math.min(100, (processed / total) * 100) : null);
                  const isEstimate =
                    prog?.total_source === 'profile_estimate' || prog?.total_source === 'sync_limit';

                  return (
                    <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/70 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {isRunning && (
                            <Loader2
                              className={`h-3.5 w-3.5 shrink-0 animate-spin ${
                                phase === 'ingesting' ? 'text-emerald-400' : 'text-sky-400'
                              }`}
                            />
                          )}
                          {isQueued && <Clock className="h-3.5 w-3.5 shrink-0 text-amber-300" />}
                          {isCompleted && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                          <span className="text-xs font-medium text-zinc-100">
                            {isQueued && prog?.queue_position != null
                              ? `Queued #${prog.queue_position}${
                                  prog.queue_total != null ? ` of ${prog.queue_total}` : ''
                                }`
                              : isBackfillDownloading && phase === 'downloading'
                                ? 'Backfilling unseen media'
                                : PHASE_LABELS[phase]}
                          </span>
                          {prog?.total_source && !isCompleted && (
                            <span className="font-mono text-[10px] text-zinc-500">
                              ({TOTAL_SOURCE_LABELS[prog.total_source]})
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 font-mono text-xs tabular-nums">
                          {isRunning && remaining != null && (
                            <span className="font-semibold text-zinc-100">
                              {isEstimate ? '~' : ''}
                              {remaining}
                              {isBackfillDownloading ? ' new' : ''} left
                            </span>
                          )}
                          {isRunning && prog?.eta_seconds != null && (
                            <span className="text-sky-300">
                              ~{formatEta(prog.eta_seconds)} remaining
                            </span>
                          )}
                          {pct != null && (
                            <span
                              className={`font-semibold ${
                                isCompleted || phase === 'ingesting'
                                  ? 'text-emerald-400'
                                  : 'text-sky-400'
                              }`}
                            >
                              {Math.round(pct)}%
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Progress Bar */}
                      <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800/90">
                        {pct != null ? (
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              isCompleted || phase === 'ingesting'
                                ? 'bg-emerald-500'
                                : 'bg-sky-500'
                            }`}
                            style={{ width: `${Math.max(isRunning ? 2 : 0, Math.min(100, pct))}%` }}
                          />
                        ) : isRunning ? (
                          <div className="h-full w-2/5 animate-pulse rounded-full bg-sky-500/75" />
                        ) : (
                          <div className="h-full w-0 rounded-full bg-amber-400" />
                        )}
                      </div>

                      {/* Detailed Remaining / ETA / Throughput Strip */}
                      <dl className="grid grid-cols-2 gap-3 pt-0.5 text-[11px] sm:grid-cols-4">
                        <div>
                          <dt className="text-zinc-500">
                            {isBackfillDownloading ? 'New Downloaded' : 'Progress'}
                          </dt>
                          <dd className="mt-0.5 font-mono tabular-nums text-zinc-200">
                            {total != null
                              ? `${processed} / ${isEstimate ? '~' : ''}${total}${isBackfillDownloading ? ' new' : ''}`
                              : `${processed} item${processed === 1 ? '' : 's'}`}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-zinc-500">Remaining</dt>
                          <dd className="mt-0.5 font-mono tabular-nums text-zinc-100">
                            {isCompleted
                              ? '0 left'
                              : isQueued
                                ? prog?.queue_position != null
                                  ? `#${prog.queue_position} in queue`
                                  : 'Waiting'
                                : remaining != null
                                  ? `${isEstimate ? '~' : ''}${remaining}${isBackfillDownloading ? ' new' : ''} item${remaining === 1 ? '' : 's'}`
                                  : 'Unknown total'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-zinc-500">Time Left / Speed</dt>
                          <dd className="mt-0.5 font-mono tabular-nums text-zinc-200">
                            {isCompleted
                              ? 'Done'
                              : prog?.eta_seconds != null
                                ? `~${formatEta(prog.eta_seconds)}${
                                    prog.rate_per_min != null ? ` · ${prog.rate_per_min}/m` : ''
                                  }`
                                : prog?.rate_per_min != null
                                  ? `${prog.rate_per_min} / min`
                                  : isRunning
                                    ? 'Calculating…'
                                    : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-zinc-500">Elapsed / Data</dt>
                          <dd className="mt-0.5 font-mono tabular-nums text-zinc-300">
                            {elapsedSec != null ? formatEta(elapsedSec) : '—'}
                            {prog?.bytes_downloaded ? ` · ${formatBytes(prog.bytes_downloaded)}` : ''}
                          </dd>
                        </div>
                      </dl>

                      {/* Current active file or status note */}
                      {(prog?.current_item ||
                        (isBackfillMode && selectedJob.items_deduped > 0) ||
                        (prog?.archive_existing_count != null && prog.archive_existing_count > 0 && isRunning)) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-2 text-[11px]">
                          {prog?.current_item && (
                            <p className="truncate font-mono text-zinc-400">
                              <span className="text-zinc-500">Current: </span>
                              {prog.current_item}
                            </p>
                          )}
                          <div className="flex items-center gap-3 font-mono text-[10px] tabular-nums text-zinc-500 shrink-0">
                            {isBackfillMode && selectedJob.items_deduped > 0 && (
                              <span className="text-zinc-400">
                                {selectedJob.items_deduped} archived skipped
                              </span>
                            )}
                            {prog?.archive_existing_count != null && prog.archive_existing_count > 0 && (
                              <span>{prog.archive_existing_count} already in archive</span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Key Metrics Strip */}
                <dl className="grid grid-cols-2 gap-3 pt-1 text-xs sm:grid-cols-4">
                  <div>
                    <dt className="text-[11px] text-zinc-500">Status</dt>
                    <dd className="mt-0.5 font-medium capitalize text-zinc-100">
                      {selectedJob.status}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-zinc-500">Staged / Skipped</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-zinc-100">
                      {selectedJob.items_downloaded} / {selectedJob.items_deduped}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-zinc-500">Download Folder</dt>
                    <dd className="mt-0.5 truncate font-mono text-[11px] text-zinc-300">
                      {selectedJob.staging_path ?? `/downloads/${selectedJob.id}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-zinc-500">Archive Index</dt>
                    <dd className="mt-0.5 truncate font-mono text-[11px] text-zinc-300">
                      {selectedJob.source_id
                        ? `/config/archives/${selectedJob.source_id}.sqlite3`
                        : '—'}
                    </dd>
                  </div>
                </dl>

                {/* Diagnostic Alert Banner */}
                {selectedJob.diagnostic_code && selectedJob.diagnostic_hint && (
                  <div className="flex flex-col gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-rose-200">
                          {DIAGNOSTIC_LABELS[selectedJob.diagnostic_code]}
                        </p>
                        <p className="text-rose-200/80 leading-relaxed">
                          {selectedJob.diagnostic_hint}
                        </p>
                      </div>
                    </div>

                    {(selectedJob.diagnostic_code === 'expired_cookies' ||
                      selectedJob.diagnostic_code === 'auth_required' ||
                      selectedJob.diagnostic_code === 'rate_limited') && (
                      <a
                        href={getSectionHref('settings')}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onOpenSettings();
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-950/60 px-3 text-xs font-medium text-rose-100 hover:bg-rose-900/60 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        <span>
                          {selectedJob.diagnostic_code === 'rate_limited'
                            ? 'Adjust Sleep Limits'
                            : 'Update Cookies'}
                        </span>
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* Log Console Toolbar */}
              <div className="flex items-center justify-between border-b border-zinc-800/70 bg-zinc-950 px-5 py-2 text-[11px] text-zinc-500 shrink-0">
                <div className="flex items-center gap-2 font-mono">
                  <Terminal className="h-3.5 w-3.5 text-zinc-500" />
                  <span>gallery-dl output</span>
                  <span aria-hidden="true" className="text-zinc-700">
                    ·
                  </span>
                  <span className="tabular-nums">{logLines.length} lines</span>
                </div>

                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 cursor-pointer text-zinc-400">
                    <input
                      type="checkbox"
                      checked={autoScroll}
                      onChange={(e) => setAutoScroll(e.target.checked)}
                      className="accent-rose-600"
                    />
                    <span>Follow log</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => void handleCopyLog()}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200 transition-colors"
                  >
                    {copiedLog ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span className="text-emerald-400">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Live Log Lines */}
              <div className="flex-1 overflow-y-auto bg-zinc-950 p-5 font-mono text-[11px] leading-relaxed">
                {logLines.length === 0 ? (
                  <p className="text-zinc-600">Waiting for gallery-dl output…</p>
                ) : (
                  <div className="space-y-0.5">
                    {logLines.map((line, index) => {
                      const lower = line.toLowerCase();
                      const lineClass =
                        lower.includes('error') ||
                        lower.includes('401') ||
                        lower.includes('403') ||
                        lower.includes('429') ||
                        lower.includes('failed') ||
                        lower.includes('cancelled')
                          ? 'text-rose-300'
                          : lower.includes('completed cleanly')
                            ? 'text-emerald-300'
                            : line.includes('] # ')
                              ? 'text-zinc-500'
                              : 'text-zinc-300';

                      return (
                        <div
                          key={`${selectedJob.id}-${index}`}
                          className={`break-all whitespace-pre-wrap ${lineClass}`}
                        >
                          {line}
                        </div>
                      );
                    })}
                    <div ref={logEndRef} />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
