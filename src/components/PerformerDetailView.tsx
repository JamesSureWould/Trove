import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarCheck2,
  ChevronsDown,
  ExternalLink,
  FolderOutput,
  FolderSearch,
  Loader2,
  Menu,
  PanelRight,
  Pause,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  User,
} from 'lucide-react';
import { AutoScrollDock } from '@/src/components/AutoScrollDock';
import { BulkActionToolbar } from '@/src/components/BulkActionToolbar';
import { InspectorSidebar } from '@/src/components/InspectorSidebar';
import { MasonryGallery } from '@/src/components/MasonryGallery';
import {
  SyncModeSelector,
  type SyncModeChoice,
  formatSyncModeLabel,
  resolveSyncRunOptions,
} from '@/src/components/SyncModeSelector';
import { TrackedSourceModal } from '@/src/components/TrackedSourceModal';
import { useAutoScroll } from '@/src/hooks/useAutoScroll';
import { formatDate, isSafeHttpUrl } from '@/src/lib/format';
import { formatPostedDateShort } from '@/src/lib/postedDate';
import {
  HIDDEN_STAT_KEYS,
  KNOWN_STAT_KEYS,
  PHYSICAL_STATS_FIELDS,
  PROFILE_CAREER_FIELDS,
  type UnitSystem,
  formatPerformerStatValue,
  getSourceDisplayLabel,
  getStatDisplayLabel,
} from '@/src/lib/performerStats';
import {
  type PerformerTab,
  getPerformerHref,
  isPlainLeftClick,
} from '@/src/lib/routes';
import {
  SYNC_INTERVAL_OPTIONS,
  formatSyncIntervalShort,
} from '@/src/lib/syncIntervals';
import type {
  MediaItem,
  Performer,
  PerformerTimeline,
  SyncMode,
  SyncRunOptions,
  TagSummary,
  TrackedSource,
  TrackedSourceCreatePayload,
  TrackedSourceUpdatePayload,
} from '@/src/types/api';

interface PerformerDetailViewProps {
  performer: Performer;
  timeline?: PerformerTimeline;
  activeTab: PerformerTab;
  onChangeTab: (tab: PerformerTab) => void;
  mediaItems: MediaItem[];
  totalMediaCount?: number;
  hasMoreMedia?: boolean;
  isFetchingMoreMedia?: boolean;
  onLoadMoreMedia?: () => void;
  isLightboxOpen?: boolean;
  availableTags?: TagSummary[];
  isLoadingMedia: boolean;
  isBlurred: boolean;
  unitSystem: UnitSystem;
  isScanning: boolean;
  isSyncing: boolean;
  isMovingSource: boolean;
  isBulkMovingSource: boolean;
  defaultSyncIntervalMinutes: number;
  defaultSyncMode?: SyncMode;
  defaultMaxItemsPerSync?: number;
  inspectorOpen: boolean;
  selectedMediaId: number | null;
  bulkSelectedIds: Set<number>;
  onToggleInspector: () => void;
  onOpenMobileNav: () => void;
  onBack: () => void;
  onEditPerformer: (performer: Performer) => void;
  onScanFolder: (performerName: string) => void;
  onSyncPerformer: (performerId: number, options?: SyncRunOptions) => Promise<void>;
  onSyncSource: (sourceId: number, options?: SyncRunOptions) => Promise<void>;
  onOpenJobs: () => void;
  onSelectMedia: (item: MediaItem) => void;
  onToggleBulkSelect: (item: MediaItem, shiftKey: boolean, visibleList: MediaItem[]) => void;
  onSelectAllBulk: (visibleList: MediaItem[]) => void;
  onClearBulkSelection: () => void;
  onOpenLightbox: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onRate: (id: number, rating: number) => void;
  onTrash: (item: MediaItem) => void;
  onAddTag: (mediaId: number, tag: string) => void;
  onRemoveTag: (mediaId: number, tag: string) => void;
  onMoveSourceFolder: (mediaId: number, sourceFolder: string) => Promise<void>;
  onBulkMoveSourceFolder: (sourceFolder: string) => Promise<void>;
  onFilterByTagInGallery: (tag: string) => void;
  onFilterInGallery?: (query: string, performerId?: number | null) => void;
  onAddSource: (
    performerId: number,
    payload: TrackedSourceCreatePayload
  ) => Promise<void>;
  onUpdateSource: (
    performerId: number,
    sourceId: number,
    payload: TrackedSourceUpdatePayload
  ) => Promise<void>;
  onDeleteSource: (performerId: number, sourceId: number) => void;
}

export function PerformerDetailView({
  performer,
  timeline,
  activeTab,
  onChangeTab,
  mediaItems,
  totalMediaCount,
  hasMoreMedia = false,
  isFetchingMoreMedia = false,
  onLoadMoreMedia,
  isLightboxOpen = false,
  availableTags = [],
  isLoadingMedia,
  isBlurred,
  unitSystem,
  isScanning,
  isSyncing,
  isMovingSource,
  isBulkMovingSource,
  defaultSyncIntervalMinutes,
  defaultSyncMode = 'unlimited',
  defaultMaxItemsPerSync = 0,
  inspectorOpen,
  selectedMediaId,
  bulkSelectedIds,
  onToggleInspector,
  onOpenMobileNav,
  onBack,
  onEditPerformer,
  onScanFolder,
  onSyncPerformer,
  onSyncSource,
  onOpenJobs,
  onSelectMedia,
  onToggleBulkSelect,
  onSelectAllBulk,
  onClearBulkSelection,
  onOpenLightbox,
  onToggleFavorite,
  onRate,
  onTrash,
  onAddTag,
  onRemoveTag,
  onMoveSourceFolder,
  onBulkMoveSourceFolder,
  onFilterByTagInGallery,
  onFilterInGallery,
  onAddSource,
  onUpdateSource,
  onDeleteSource,
}: PerformerDetailViewProps) {
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncingSourceId, setSyncingSourceId] = useState<number | null>(null);
  const [sourceModeChoice, setSourceModeChoice] = useState<SyncModeChoice>('default');
  const [sourceCountPreset, setSourceCountPreset] = useState<string>('30');
  const [customSourceCount, setCustomSourceCount] = useState<string>('30');

  // Add / Edit Tracked Source Modal state
  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<TrackedSource | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const profileAutoScroll = useAutoScroll(scrollContainerRef, {
    suspended: activeTab === 'sources' || isLightboxOpen || sourceModalOpen,
    hasMore: hasMoreMedia,
    isFetchingMore: isFetchingMoreMedia,
    onReachNearBottom: onLoadMoreMedia,
    resetKey: `${performer.id}-${activeTab}`,
  });

  useEffect(() => {
    if (activeTab === 'sources' && profileAutoScroll.isOpen) {
      profileAutoScroll.stop();
    }
  }, [activeTab, profileAutoScroll]);

  const images = useMemo(
    () => mediaItems.filter((m) => m.media_type === 'image'),
    [mediaItems]
  );
  const clips = useMemo(
    () => mediaItems.filter((m) => m.media_type === 'video'),
    [mediaItems]
  );

  const visibleMedia = useMemo(() => {
    if (activeTab === 'images') return images;
    if (activeTab === 'clips') return clips;
    return mediaItems;
  }, [activeTab, clips, images, mediaItems]);

  const selectedMedia = useMemo(() => {
    if (selectedMediaId != null) {
      const found = visibleMedia.find((m) => m.id === selectedMediaId);
      if (found) return found;
    }
    return visibleMedia[0] ?? null;
  }, [selectedMediaId, visibleMedia]);

  const avatarSrc = performer.avatar_path
    ? performer.avatar_path.startsWith('/') ||
      performer.avatar_path.startsWith('http')
      ? performer.avatar_path
      : `/thumbs/${performer.avatar_path}`
    : null;

  const rawMeta = performer.metadata_json ?? {};
  const careerStats = PROFILE_CAREER_FIELDS.map((f) => ({
    key: f.key,
    label: getStatDisplayLabel(f.key),
    value: formatPerformerStatValue(f.key, rawMeta[f.key], unitSystem),
  })).filter((entry) => entry.value !== '');

  const physicalStats = PHYSICAL_STATS_FIELDS.map((f) => ({
    key: f.key,
    label: getStatDisplayLabel(f.key),
    value: formatPerformerStatValue(f.key, rawMeta[f.key], unitSystem),
  })).filter((entry) => entry.value !== '');

  const extraStats = Object.entries(rawMeta)
    .filter(
      ([key, val]) =>
        !KNOWN_STAT_KEYS.has(key) &&
        !HIDDEN_STAT_KEYS.has(key) &&
        val !== null &&
        val !== undefined &&
        String(val).trim() !== ''
    )
    .map(([key, value]) => ({
      key,
      label: getStatDisplayLabel(key),
      value: formatPerformerStatValue(key, value, unitSystem),
    }))
    .filter((entry) => entry.value !== '');

  const selectedRunOptions = resolveSyncRunOptions(
    sourceModeChoice,
    sourceCountPreset,
    customSourceCount
  );

  const handleSyncNow = async () => {
    const activeCount = performer.tracked_sources.filter((s) => s.is_active).length;
    if (activeCount === 0) {
      setSyncNotice('Add at least one active social source under the Sources tab to sync.');
      return;
    }
    setSyncNotice(null);
    const options = selectedRunOptions;
    try {
      await onSyncPerformer(performer.id, options);
      const modeNote = options
        ? ` (${formatSyncModeLabel(options.syncMode, options.maxItems)} per source)`
        : '';
      setSyncNotice(
        `Queued ${activeCount} active ${
          activeCount === 1 ? 'source' : 'sources'
        }${modeNote} in gallery-dl worker queue.`
      );
    } catch (err) {
      setSyncNotice(
        err instanceof Error ? err.message : 'Failed to queue performer sync.'
      );
    }
  };

  const handleSyncSingleSource = async (
    src: TrackedSource,
    explicitOptions?: SyncRunOptions
  ) => {
    setSyncingSourceId(src.id);
    setSyncNotice(null);
    const options = explicitOptions !== undefined ? explicitOptions : selectedRunOptions;
    try {
      await onSyncSource(src.id, options);
      const modeNote = options
        ? ` — ${formatSyncModeLabel(options.syncMode, options.maxItems)}`
        : '';
      setSyncNotice(
        `Queued sync for ${getSourceDisplayLabel(src.platform, src.url)}${
          src.handle ? ` (${src.handle})` : ''
        }${modeNote}.`
      );
    } catch (err) {
      setSyncNotice(
        err instanceof Error ? err.message : 'Failed to queue source sync.'
      );
    } finally {
      setSyncingSourceId(null);
    }
  };

  const handleOpenAddSource = () => {
    setEditingSource(null);
    setSourceModalOpen(true);
  };

  const handleOpenEditSource = (src: TrackedSource) => {
    setEditingSource(src);
    setSourceModalOpen(true);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-4 backdrop-blur-sm shrink-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenMobileNav}
              aria-label="Open navigation"
              className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Menu className="h-4 w-4" />
            </button>

            <a
              href="/performers"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onBack();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Performers</span>
            </a>

            <span aria-hidden="true" className="text-zinc-700">
              /
            </span>
            <span className="truncate text-sm font-semibold text-zinc-100">
              {performer.name}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onScanFolder(performer.name)}
              disabled={isScanning}
              className="hidden sm:inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isScanning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderSearch className="h-3.5 w-3.5" />
              )}
              <span>Scan Folder</span>
            </button>

            <button
              type="button"
              onClick={() => onEditPerformer(performer)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSyncNow()}
              disabled={isSyncing}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>Sync Performer</span>
            </button>

            {activeTab !== 'sources' && (
              <button
                type="button"
                onClick={onToggleInspector}
                aria-pressed={inspectorOpen}
                title="Toggle inspector sidebar"
                className={`hidden xl:flex h-8 w-8 items-center justify-center rounded-lg border transition-colors shrink-0 ${
                  inspectorOpen
                    ? 'border-zinc-700 bg-zinc-800 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <PanelRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Content */}
        <div
          ref={scrollContainerRef}
          onScroll={(e) => {
            if (activeTab === 'sources') return;
            const el = e.currentTarget;
            if (
              hasMoreMedia &&
              !isFetchingMoreMedia &&
              el.scrollHeight - el.scrollTop - el.clientHeight < 800
            ) {
              onLoadMoreMedia?.();
            }
          }}
          className="flex-1 overflow-y-auto"
        >
          {/* Stash-Style Banner & Profile Header */}
          <section className="relative overflow-hidden border-b border-zinc-800/80 bg-zinc-950">
            {avatarSrc && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden"
              >
                <img
                  src={avatarSrc}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-full w-full scale-125 object-cover opacity-20 blur-3xl"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/80 to-zinc-950/40" />
              </div>
            )}

            <div className="relative px-6 py-7">
              <div className="flex flex-col gap-6 md:flex-row md:items-start">
                {/* Portrait Avatar */}
                <div className="h-32 w-32 shrink-0 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-lg sm:h-36 sm:w-36">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt={performer.name}
                      referrerPolicy="no-referrer"
                      className={`h-full w-full object-cover transition-all duration-200 ${
                        isBlurred ? 'blur-2xl scale-110 brightness-75' : ''
                      }`}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <User className="h-10 w-10" />
                    </div>
                  )}
                </div>

                {/* Bio, Aliases, Structured Stats & Social Links */}
                <div className="min-w-0 flex-1 space-y-4">
                  <div>
                    <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
                      {performer.name}
                    </h1>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                      <span className="font-mono tabular-nums">
                        {mediaItems.length}{' '}
                        {mediaItems.length === 1 ? 'item' : 'items'}
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">
                        {images.length} images
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">
                        {clips.length} clips
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">
                        {performer.tracked_sources.length} tracked{' '}
                        {performer.tracked_sources.length === 1
                          ? 'source'
                          : 'sources'}
                      </span>
                    </div>
                  </div>

                  {/* Alias Chips */}
                  {performer.aliases.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {performer.aliases.map((alias) => (
                        <span
                          key={alias}
                          className="rounded border border-zinc-800 bg-zinc-900/80 px-2 py-0.5 font-mono text-[11px] text-zinc-300"
                        >
                          {alias}
                        </span>
                      ))}
                    </div>
                  )}

                  {performer.bio && (
                    <p className="max-w-3xl whitespace-pre-line text-sm leading-relaxed text-zinc-300">
                      {performer.bio}
                    </p>
                  )}

                  {/* Structured Profile & Physical Stats Sections */}
                  {(careerStats.length > 0 ||
                    physicalStats.length > 0 ||
                    extraStats.length > 0) && (
                    <div className="grid grid-cols-1 gap-5 border-t border-zinc-800/70 pt-4 lg:grid-cols-2">
                      {careerStats.length > 0 && (
                        <div className="space-y-2">
                          <h2 className="text-[11px] font-medium text-zinc-500">
                            Profile &amp; Career
                          </h2>
                          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                            {careerStats.map((stat) => (
                              <div key={stat.key} className="space-y-0.5">
                                <dt className="text-[11px] text-zinc-500">
                                  {stat.label}
                                </dt>
                                <dd className="text-xs font-medium text-zinc-200 tabular-nums">
                                  {String(stat.value)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      )}

                      {physicalStats.length > 0 && (
                        <div className="space-y-2">
                          <h2 className="text-[11px] font-medium text-zinc-500">
                            Physical &amp; Measurements
                          </h2>
                          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                            {physicalStats.map((stat) => (
                              <div key={stat.key} className="space-y-0.5">
                                <dt className="text-[11px] text-zinc-500">
                                  {stat.label}
                                </dt>
                                <dd className="text-xs font-medium text-zinc-200 tabular-nums">
                                  {String(stat.value)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      )}

                      {extraStats.length > 0 && (
                        <div className="space-y-2 lg:col-span-2">
                          <h2 className="text-[11px] font-medium text-zinc-500">
                            Additional Details
                          </h2>
                          <dl className="flex flex-wrap gap-x-6 gap-y-2">
                            {extraStats.map((stat) => (
                              <div key={stat.key} className="space-y-0.5">
                                <dt className="text-[11px] text-zinc-500">
                                  {stat.label}
                                </dt>
                                <dd className="text-xs font-medium text-zinc-200 tabular-nums">
                                  {String(stat.value)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Clickable Social Links Row */}
                  {(performer.tracked_sources.length > 0 ||
                    isSafeHttpUrl(performer.babepedia_url)) && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {performer.tracked_sources.map((src) =>
                        isSafeHttpUrl(src.url) ? (
                          <a
                            key={src.id}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white transition-colors"
                          >
                            <span className="font-medium">
                              {getSourceDisplayLabel(src.platform, src.url)}
                            </span>
                            {src.handle && (
                              <span className="font-mono text-[11px] text-zinc-400">
                                {src.handle}
                              </span>
                            )}
                            <ExternalLink className="h-3 w-3 text-zinc-500" />
                          </a>
                        ) : null
                      )}

                      {isSafeHttpUrl(performer.babepedia_url) && (
                        <a
                          href={performer.babepedia_url!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-100 transition-colors"
                        >
                          <span>Babepedia</span>
                          <ExternalLink className="h-3 w-3 text-zinc-500" />
                        </a>
                      )}
                    </div>
                  )}

                  {/* Archive Timeline Summary (Verified Dates & Year Breakdown) */}
                  {timeline && timeline.verified_count > 0 && (
                    <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3.5 py-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
                            <CalendarCheck2 className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Archive Timeline</span>
                          </span>
                          {timeline.earliest_posted_at && timeline.latest_posted_at && (
                            <>
                              <span aria-hidden="true" className="text-zinc-700">
                                ·
                              </span>
                              <span className="font-mono text-[11px] tabular-nums text-zinc-300">
                                {formatPostedDateShort(timeline.earliest_posted_at)}
                                {formatPostedDateShort(timeline.earliest_posted_at) !==
                                  formatPostedDateShort(timeline.latest_posted_at) &&
                                  ` – ${formatPostedDateShort(timeline.latest_posted_at)}`}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-zinc-700">
                            ·
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                            {timeline.verified_count === timeline.total_items
                              ? `${timeline.verified_count} verified`
                              : `${timeline.verified_count} of ${timeline.total_items} dated`}
                          </span>
                        </div>

                        {timeline.min_age_at_posting != null &&
                          timeline.max_age_at_posting != null && (
                            <button
                              type="button"
                              onClick={() => {
                                const ageVal =
                                  timeline.min_age_at_posting ===
                                  timeline.max_age_at_posting
                                    ? String(timeline.min_age_at_posting)
                                    : `${timeline.min_age_at_posting}-${timeline.max_age_at_posting}`;
                                onFilterInGallery?.(`age:${ageVal}`, performer.id);
                              }}
                              title="Filter gallery by this performer's archived age span"
                              className="font-mono text-[11px] tabular-nums text-zinc-400 hover:text-rose-300 transition-colors"
                            >
                              {timeline.birthdate_precision === 'year' ? '~' : ''}
                              {timeline.min_age_at_posting ===
                              timeline.max_age_at_posting
                                ? `Age ${timeline.min_age_at_posting}`
                                : `Ages ${timeline.min_age_at_posting}–${timeline.max_age_at_posting}`}
                            </button>
                          )}
                      </div>

                      {timeline.years.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {timeline.years.map((entry) => (
                            <button
                              key={entry.year}
                              type="button"
                              onClick={() =>
                                onFilterInGallery?.(
                                  `year:${entry.year}`,
                                  performer.id
                                )
                              }
                              title={`View ${performer.name} posts from ${entry.year} in Gallery`}
                              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/80 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300 hover:border-rose-500/50 hover:text-white transition-colors"
                            >
                              <span>{entry.year}</span>
                              <span className="text-zinc-500">{entry.count}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {syncNotice && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/80 px-4 py-2.5 text-xs text-zinc-300">
                  <span>{syncNotice}</span>
                  <div className="flex items-center gap-3 shrink-0">
                    <a
                      href="/jobs"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        onOpenJobs();
                      }}
                      className="font-medium text-rose-400 hover:text-rose-300 whitespace-nowrap"
                    >
                      View Live Logs
                    </a>
                    <button
                      type="button"
                      onClick={() => setSyncNotice(null)}
                      className="text-zinc-500 hover:text-zinc-200 whitespace-nowrap"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Section Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 px-6">
              <div
                role="tablist"
                aria-label="Performer sections"
                className="flex items-center gap-1"
              >
                {(
                  [
                    { id: 'all', label: 'All Media', count: totalMediaCount ?? mediaItems.length },
                    { id: 'images', label: 'Images', count: images.length },
                    { id: 'clips', label: 'Clips', count: clips.length },
                    {
                      id: 'sources',
                      label: 'Sources',
                      count: performer.tracked_sources.length,
                    },
                  ] as const
                ).map((tab) => {
                  const active = activeTab === tab.id;
                  return (
                    <a
                      key={tab.id}
                      role="tab"
                      href={getPerformerHref(performer.id, tab.id)}
                      aria-selected={active}
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        onChangeTab(tab.id);
                      }}
                      className={`relative flex items-center gap-2 px-3.5 py-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'text-zinc-100'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                        {tab.count}
                      </span>
                      {active && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-rose-500" />
                      )}
                    </a>
                  );
                })}
              </div>

              {activeTab !== 'sources' && visibleMedia.length > 0 && (
                <button
                  type="button"
                  onClick={profileAutoScroll.toggleOpen}
                  aria-pressed={profileAutoScroll.isOpen}
                  title={
                    profileAutoScroll.isOpen
                      ? 'Stop auto-scroll'
                      : 'Auto-scroll through media'
                  }
                  className={`my-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    profileAutoScroll.isPlaying
                      ? 'border-rose-500/60 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                      : profileAutoScroll.isOpen
                        ? 'border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white'
                  }`}
                >
                  {profileAutoScroll.isPlaying ? (
                    <Pause className="h-3.5 w-3.5 text-rose-400" />
                  ) : (
                    <ChevronsDown className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {profileAutoScroll.isPlaying ? 'Scrolling' : 'Auto Scroll'}
                  </span>
                </button>
              )}
            </div>
          </section>

          {/* Tab Panel Content */}
          {activeTab !== 'sources' ? (
            <>
              <MasonryGallery
                items={visibleMedia}
                isLoading={isLoadingMedia}
                selectedId={selectedMedia?.id ?? null}
                bulkSelectedIds={bulkSelectedIds}
                isBlurred={isBlurred}
                inspectorOpen={inspectorOpen}
                onSelect={onSelectMedia}
                onToggleBulkSelect={(item, shiftKey) =>
                  onToggleBulkSelect(item, shiftKey, visibleMedia)
                }
                onOpenLightbox={onOpenLightbox}
                onToggleFavorite={onToggleFavorite}
                onClearFilters={() => onChangeTab('all')}
                hasActiveFilters={activeTab !== 'all'}
              />

              {(hasMoreMedia || isFetchingMoreMedia) && (
                <div className="flex justify-center pb-10 pt-2">
                  <button
                    type="button"
                    onClick={() => onLoadMoreMedia?.()}
                    disabled={isFetchingMoreMedia}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-60 transition-colors"
                  >
                    {isFetchingMoreMedia && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>
                      {isFetchingMoreMedia
                        ? 'Loading more media…'
                        : `Load more (${mediaItems.length} of ${totalMediaCount ?? mediaItems.length})`}
                    </span>
                  </button>
                </div>
              )}

              <AutoScrollDock
                controller={profileAutoScroll}
                liftForBulkToolbar={bulkSelectedIds.size > 0}
              />

              <BulkActionToolbar
                selectedCount={bulkSelectedIds.size}
                totalVisibleCount={visibleMedia.length}
                isMoving={isBulkMovingSource}
                onSelectAll={() => onSelectAllBulk(visibleMedia)}
                onClearSelection={onClearBulkSelection}
                onMoveSourceFolder={onBulkMoveSourceFolder}
              />
            </>
          ) : (
            <div className="mx-auto max-w-4xl space-y-5 p-6">
              {/* Tracked Sources Header & Add Trigger */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-5 py-4">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-zinc-100">
                    Tracked Social Sources
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Files route into{' '}
                    <span className="font-mono text-zinc-300">
                      /media/{performer.name}/&lt;Source&gt;/
                    </span>{' '}
                    using each source&apos;s folder override or automatic platform detection.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <SyncModeSelector
                    modeChoice={sourceModeChoice}
                    countPreset={sourceCountPreset}
                    customCount={customSourceCount}
                    defaultSyncMode={defaultSyncMode}
                    defaultMaxItemsPerSync={defaultMaxItemsPerSync}
                    onModeChange={setSourceModeChoice}
                    onCountPresetChange={setSourceCountPreset}
                    onCustomCountChange={setCustomSourceCount}
                    ariaLabel="Sync mode for manual source syncs"
                  />

                  <button
                    type="button"
                    onClick={handleOpenAddSource}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Source</span>
                  </button>
                </div>
              </div>

              {/* Tracked Sources List */}
              <div className="space-y-3">
                {performer.tracked_sources.length === 0 ? (
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-8 text-center">
                    <p className="text-sm font-medium text-zinc-300">
                      No social sources tracked yet
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Attach Instagram, TikTok, X, Reddit, OnlyFans, Fansly, or mirror links
                      to configure automated gallery-dl syncing and folder routing.
                    </p>
                    <button
                      type="button"
                      onClick={handleOpenAddSource}
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add First Source</span>
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-900/40">
                    {performer.tracked_sources.map((src: TrackedSource) => (
                      <div
                        key={src.id}
                        className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-zinc-100">
                              {getSourceDisplayLabel(src.platform, src.url)}
                            </span>
                            {src.handle && (
                              <>
                                <span aria-hidden="true" className="text-zinc-600">
                                  ·
                                </span>
                                <span className="font-mono text-zinc-300">
                                  {src.handle}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-300">
                              <FolderOutput className="h-3 w-3 text-rose-400" />
                              <span>
                                {src.source_override
                                  ? src.source_override
                                  : 'Auto-Detect'}
                              </span>
                            </span>
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span className="text-zinc-500">
                              Last synced:{' '}
                              {src.last_synced_at
                                ? formatDate(src.last_synced_at)
                                : 'Never'}
                            </span>
                          </div>

                          {isSafeHttpUrl(src.url) && (
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-rose-400 transition-colors max-w-full"
                            >
                              <span className="truncate">{src.url}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {!src.last_synced_at && selectedRunOptions === undefined && (
                            <button
                              type="button"
                              disabled={syncingSourceId === src.id || isSyncing}
                              onClick={() =>
                                void handleSyncSingleSource(src, {
                                  syncMode: 'latest',
                                  maxItems: 30,
                                })
                              }
                              title="Run Latest 30 as a quick first-run test"
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <span>Test 30</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={syncingSourceId === src.id || isSyncing}
                            onClick={() => void handleSyncSingleSource(src)}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap ${
                              selectedRunOptions?.syncMode === 'backfill'
                                ? 'border-sky-500/40 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                                : selectedRunOptions?.syncMode === 'latest'
                                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
                            }`}
                          >
                            {syncingSourceId === src.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            <span>
                              {selectedRunOptions
                                ? formatSyncModeLabel(
                                    selectedRunOptions.syncMode,
                                    selectedRunOptions.maxItems
                                  )
                                : 'Sync Source'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateSource(performer.id, src.id, {
                                is_active: !src.is_active,
                              })
                            }
                            aria-pressed={src.is_active}
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                              src.is_active
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                                : 'border-zinc-800 bg-zinc-900 text-zinc-500'
                            }`}
                          >
                            {src.is_active ? 'Active' : 'Paused'}
                          </button>

                          <select
                            aria-label={`Auto-sync schedule for ${src.handle || src.url}`}
                            value={
                              !src.auto_sync_enabled
                                ? 'manual'
                                : src.sync_interval_minutes != null
                                  ? String(src.sync_interval_minutes)
                                  : 'default'
                            }
                            onChange={(e) => {
                              const next = e.target.value;
                              if (next === 'manual') {
                                void onUpdateSource(performer.id, src.id, {
                                  auto_sync_enabled: false,
                                });
                              } else if (next === 'default') {
                                void onUpdateSource(performer.id, src.id, {
                                  auto_sync_enabled: true,
                                  sync_interval_minutes: null,
                                });
                              } else {
                                void onUpdateSource(performer.id, src.id, {
                                  auto_sync_enabled: true,
                                  sync_interval_minutes: Number(next),
                                });
                              }
                            }}
                            className={`h-7 rounded-md border px-2 text-xs font-medium focus:border-zinc-600 focus:outline-none transition-colors ${
                              src.auto_sync_enabled
                                ? 'border-zinc-700 bg-zinc-800 text-zinc-200'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                            }`}
                          >
                            <option value="manual">Manual only</option>
                            <option value="default">
                              Default ({formatSyncIntervalShort(defaultSyncIntervalMinutes)})
                            </option>
                            {SYNC_INTERVAL_OPTIONS.map((opt) => (
                              <option key={opt.minutes} value={String(opt.minutes)}>
                                {opt.shortLabel}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => handleOpenEditSource(src)}
                            aria-label="Edit tracked source"
                            title="Edit source & destination folder"
                            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteSource(performer.id, src.id)}
                            aria-label="Remove tracked source"
                            className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Right-Hand Inspector when viewing media tabs */}
      {activeTab !== 'sources' && inspectorOpen && (
        <div className="hidden xl:block h-full">
          <InspectorSidebar
            item={selectedMedia}
            availableTags={availableTags}
            isBlurred={isBlurred}
            isMovingSource={isMovingSource}
            onClose={onToggleInspector}
            onOpenLightbox={onOpenLightbox}
            onRate={onRate}
            onToggleFavorite={onToggleFavorite}
            onTrash={onTrash}
            onAddTag={onAddTag}
            onRemoveTag={onRemoveTag}
            onFilterByTag={onFilterByTagInGallery}
            onFilterByQuery={onFilterInGallery}
            onSelectPerformer={() => onChangeTab('all')}
            onMoveSourceFolder={onMoveSourceFolder}
          />
        </div>
      )}

      <TrackedSourceModal
        open={sourceModalOpen}
        performerName={performer.name}
        defaultSyncIntervalMinutes={defaultSyncIntervalMinutes}
        initialSource={editingSource}
        onClose={() => {
          setSourceModalOpen(false);
          setEditingSource(null);
        }}
        onSubmitCreate={(payload) => onAddSource(performer.id, payload)}
        onSubmitUpdate={(sourceId, payload) =>
          onUpdateSource(performer.id, sourceId, payload)
        }
      />
    </div>
  );
}
