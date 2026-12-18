import { useState } from 'react';
import {
  CheckCircle2,
  CopyCheck,
  ExternalLink,
  GitMerge,
  Loader2,
  Menu,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatDate,
  formatPlatformLabel,
  isSafeHttpUrl,
} from '@/src/lib/format';
import type {
  MediaItem,
  NearDuplicateListResponse,
  NearDuplicatePair,
} from '@/src/types/api';

interface NearDuplicatesViewProps {
  data: NearDuplicateListResponse | undefined;
  isLoading: boolean;
  isMerging: boolean;
  isDismissing: boolean;
  isBlurred: boolean;
  minDistance: number;
  maxDistance: number;
  globalScope: boolean;
  onChangeRange: (min: number, max: number) => void;
  onToggleGlobalScope: () => void;
  onRefresh: () => void;
  onMerge: (keepId: number, discardId: number) => Promise<void>;
  onDismiss: (itemAId: number, itemBId: number) => Promise<void>;
  onOpenMobileNav: () => void;
}

const PRIMARY_PLATFORMS = new Set(['instagram', 'tiktok', 'twitter']);

function DuplicateCard({
  item,
  sideLabel,
  isRecommended,
  isBlurred,
}: {
  item: MediaItem;
  sideLabel: 'Left' | 'Right';
  isRecommended: boolean;
  isBlurred: boolean;
}) {
  const isPrimary = PRIMARY_PLATFORMS.has(item.primary_platform);
  const megapixels =
    item.width && item.height ? ((item.width * item.height) / 1_000_000).toFixed(2) : null;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border transition-colors ${
        isRecommended
          ? 'border-emerald-500/40 bg-zinc-900/70'
          : 'border-zinc-800/80 bg-zinc-900/40'
      }`}
    >
      {/* Header Strip */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800/70 px-4 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
            {sideLabel}
          </span>
          <span aria-hidden="true" className="text-zinc-700">
            ·
          </span>
          <span className="truncate font-semibold text-zinc-100">
            {formatPlatformLabel(item.primary_platform)}
          </span>
          <span
            className={`font-mono text-[11px] ${
              isPrimary ? 'text-emerald-400' : 'text-zinc-400'
            }`}
          >
            ({isPrimary ? 'Primary' : 'Aggregator'})
          </span>
        </div>

        {isRecommended && (
          <span className="inline-flex items-center gap-1 font-medium text-emerald-300 shrink-0">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Recommended</span>
          </span>
        )}
      </div>

      {/* Preview Image */}
      <div className="relative flex h-72 items-center justify-center overflow-hidden bg-zinc-950 p-3">
        <img
          src={item.thumb_url ?? item.media_url}
          alt={item.file_path}
          referrerPolicy="no-referrer"
          className={`max-h-full max-w-full rounded object-contain transition-all duration-200 ${
            isBlurred ? 'blur-2xl scale-105 brightness-75' : ''
          }`}
        />
        <span className="absolute bottom-2.5 right-2.5 rounded bg-zinc-950/85 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-200">
          {item.width && item.height ? `${item.width}×${item.height}` : 'Unknown res'}
        </span>
      </div>

      {/* Technical Comparison Metrics */}
      <dl className="divide-y divide-zinc-800/60 px-4 py-2 text-xs">
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-zinc-500">Performer</dt>
          <dd className="truncate font-medium text-zinc-200">
            {item.performer_name ?? 'Unassigned'}
          </dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-zinc-500">Resolution &amp; Size</dt>
          <dd className="font-mono tabular-nums text-zinc-200">
            {megapixels ? `${megapixels} MP · ` : ''}
            {formatBytes(item.file_size)}
          </dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-zinc-500">Posted</dt>
          <dd className="text-zinc-300">{formatDate(item.original_posted_at)}</dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-zinc-500">pHash</dt>
          <dd className="font-mono text-[11px] text-zinc-400">
            {item.phash ?? '—'}
          </dd>
        </div>
        <div className="py-2 space-y-1">
          <dt className="text-zinc-500">Archive Path</dt>
          <dd className="truncate font-mono text-[11px] text-zinc-300" title={item.file_path}>
            /media/{item.file_path}
          </dd>
        </div>
        <div className="py-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <dt className="text-zinc-500">Sources ({item.provenance.length})</dt>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
              {item.tags.length} tags
            </span>
          </div>
          {item.provenance.length === 0 ? (
            <p className="text-[11px] text-zinc-600">Local file (no provenance URL)</p>
          ) : (
            <ul className="space-y-1">
              {item.provenance.map((prov) => {
                const safeHref = isSafeHttpUrl(prov.source_url) ? prov.source_url : null;
                return (
                  <li
                    key={prov.id}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="truncate text-zinc-300">
                      {formatPlatformLabel(prov.platform)}
                      {prov.subreddit ? ` · r/${prov.subreddit}` : ''}
                      {prov.post_title ? ` — ${prov.post_title}` : ''}
                    </span>
                    {safeHref && (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 text-zinc-500 hover:text-rose-400 transition-colors"
                        title="Open original source"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </dl>
    </div>
  );
}

export function NearDuplicatesView({
  data,
  isLoading,
  isMerging,
  isDismissing,
  isBlurred,
  minDistance,
  maxDistance,
  globalScope,
  onChangeRange,
  onToggleGlobalScope,
  onRefresh,
  onMerge,
  onDismiss,
  onOpenMobileNav,
}: NearDuplicatesViewProps) {
  const [busyPairKey, setBusyPairKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const pairs = data?.pairs ?? [];

  const handleMergePair = async (
    pair: NearDuplicatePair,
    keepId: number,
    discardId: number
  ) => {
    setBusyPairKey(pair.pair_key);
    setBanner(null);
    try {
      await onMerge(keepId, discardId);
      setBanner({
        type: 'success',
        text: `Merged duplicate pair into item #${keepId}. All source provenance and tags were preserved.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to merge pair.',
      });
    } finally {
      setBusyPairKey(null);
    }
  };

  const handleDismissPair = async (pair: NearDuplicatePair) => {
    setBusyPairKey(pair.pair_key);
    setBanner(null);
    try {
      await onDismiss(pair.left_item.id, pair.right_item.id);
      setBanner({
        type: 'success',
        text: 'Marked pair as distinct. It will not be flagged again.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to dismiss pair.',
      });
    } finally {
      setBusyPairKey(null);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-5 backdrop-blur-sm">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation"
            className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Menu className="h-4 w-4" />
          </button>
          <h1 className="truncate text-base font-semibold tracking-tight text-zinc-100">
            Near-Duplicates Review
          </h1>
          <span className="hidden sm:inline font-mono text-xs tabular-nums text-zinc-500">
            {data?.total ?? 0} borderline {data?.total === 1 ? 'pair' : 'pairs'}
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {/* Distance Range Preset */}
          <select
            aria-label="Hamming distance range"
            value={`${minDistance}-${maxDistance}`}
            onChange={(e) => {
              const [lo, hi] = e.target.value.split('-').map(Number);
              onChangeRange(lo, hi);
            }}
            className="h-8 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 font-mono text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none cursor-pointer"
          >
            <option value="7-10">Hamming 7–10 (Default)</option>
            <option value="4-10">Hamming 4–10 (Broader)</option>
            <option value="7-14">Hamming 7–14 (Aggressive)</option>
          </select>

          <button
            type="button"
            onClick={onToggleGlobalScope}
            aria-pressed={globalScope}
            className={`hidden md:inline-flex h-8 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              globalScope
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Cross-Performer: {globalScope ? 'On' : 'Off'}
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Rescan</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
            <p>
              Borderline perceptual hash matches (Hamming distance{' '}
              <span className="font-mono text-zinc-200">
                {minDistance}–{maxDistance}
              </span>
              ) that were not auto-merged during ingest. Merging keeps the winning file on
              disk and transfers all source URLs, timestamps, ratings, and tags.
            </p>
          </div>

          {banner && (
            <div
              className={`rounded-lg border px-4 py-2.5 text-xs ${
                banner.type === 'error'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              }`}
            >
              {banner.text}
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center py-24 text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              <span className="text-sm">Comparing perceptual hashes…</span>
            </div>
          ) : pairs.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-zinc-800/80 bg-zinc-900/30 px-6 py-20 text-center">
              <CheckCircle2 className="h-8 w-8 text-emerald-400/80" />
              <h2 className="mt-3 text-sm font-semibold text-zinc-100">
                No borderline near-duplicates found
              </h2>
              <p className="mt-1 max-w-md text-xs text-zinc-500">
                All non-trashed media items with perceptual hashes in distance range{' '}
                <span className="font-mono text-zinc-300">
                  {minDistance}–{maxDistance}
                </span>{' '}
                are already clean or resolved.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {pairs.map((pair) => {
                const isBusy = busyPairKey === pair.pair_key || isMerging || isDismissing;
                const recommendedLeft = pair.recommended_keep_id === pair.left_item.id;
                const bestKeepId = recommendedLeft ? pair.left_item.id : pair.right_item.id;
                const bestDiscardId = recommendedLeft
                  ? pair.right_item.id
                  : pair.left_item.id;

                return (
                  <article
                    key={pair.pair_key}
                    className="rounded-2xl border border-zinc-800/90 bg-zinc-900/30 p-5 space-y-4"
                  >
                    {/* Pair Header & Recommendation */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <CopyCheck className="h-4 w-4 text-rose-400 shrink-0" />
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          Hamming Distance {pair.distance}
                        </span>
                        <span aria-hidden="true" className="text-zinc-600">
                          ·
                        </span>
                        <span className="text-zinc-400">
                          Recommendation: {pair.recommendation_reason}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleMergePair(pair, bestKeepId, bestDiscardId)
                          }
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
                        >
                          {busyPairKey === pair.pair_key ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <GitMerge className="h-3.5 w-3.5" />
                          )}
                          <span>Merge &amp; Keep Best</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleMergePair(pair, pair.left_item.id, pair.right_item.id)
                          }
                          className="inline-flex h-8 items-center rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                        >
                          Keep Left
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleMergePair(pair, pair.right_item.id, pair.left_item.id)
                          }
                          className="inline-flex h-8 items-center rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                        >
                          Keep Right
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDismissPair(pair)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 disabled:opacity-50 transition-colors"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Not a Duplicate</span>
                        </button>
                      </div>
                    </div>

                    {/* Side-by-Side Comparison Grid */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <DuplicateCard
                        item={pair.left_item}
                        sideLabel="Left"
                        isRecommended={recommendedLeft}
                        isBlurred={isBlurred}
                      />
                      <DuplicateCard
                        item={pair.right_item}
                        sideLabel="Right"
                        isRecommended={!recommendedLeft}
                        isBlurred={isBlurred}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
