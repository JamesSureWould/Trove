import { useEffect, useMemo, useState } from 'react';
import { Check, Film, Heart, ImageOff, Maximize2, Star } from 'lucide-react';
import { formatDuration, formatPlatformLabel } from '@/src/lib/format';
import { formatPostedDateShort } from '@/src/lib/postedDate';
import { extractSourceFolder } from '@/src/lib/sourceFolders';
import type { MediaItem } from '@/src/types/api';

interface MasonryGalleryProps {
  items: MediaItem[];
  isLoading: boolean;
  selectedId: number | null;
  bulkSelectedIds?: Set<number>;
  isBlurred: boolean;
  inspectorOpen: boolean;
  onSelect: (item: MediaItem) => void;
  onToggleBulkSelect?: (item: MediaItem, shiftKey: boolean) => void;
  onOpenLightbox: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onClearFilters: () => void;
  hasActiveFilters: boolean;
}

function useColumnCount(inspectorOpen: boolean): number {
  const [width, setWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveWidth = inspectorOpen && width >= 1280 ? width - 560 : width - 240;
  if (effectiveWidth >= 1280) return 5;
  if (effectiveWidth >= 960) return 4;
  if (effectiveWidth >= 660) return 3;
  if (effectiveWidth >= 420) return 2;
  return 1;
}

interface MediaTileProps {
  item: MediaItem;
  isSelected: boolean;
  isBulkSelected: boolean;
  hasBulkSelection: boolean;
  isBlurred: boolean;
  onSelect: () => void;
  onToggleBulkSelect?: (shiftKey: boolean) => void;
  onOpenLightbox: () => void;
  onToggleFavorite: () => void;
}

function MediaTile({
  item,
  isSelected,
  isBulkSelected,
  hasBulkSelection,
  isBlurred,
  onSelect,
  onToggleBulkSelect,
  onOpenLightbox,
  onToggleFavorite,
}: MediaTileProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const aspectRatio =
    item.width && item.height && item.width > 0 && item.height > 0
      ? `${item.width} / ${item.height}`
      : '3 / 4';

  const thumbSrc = item.thumb_url || item.media_url;
  const sourceFolder = extractSourceFolder(item.file_path);
  const postedDateLabel = formatPostedDateShort(item.original_posted_at);

  return (
    <article
      className={`group relative overflow-hidden rounded-xl border bg-zinc-900 transition-colors duration-150 ${
        isBulkSelected
          ? 'border-rose-500 ring-2 ring-rose-500/70'
          : isSelected
            ? 'border-rose-500 ring-1 ring-rose-500/60'
            : 'border-zinc-800/80 hover:border-zinc-700'
      }`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          if (onToggleBulkSelect && (e.shiftKey || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onToggleBulkSelect(e.shiftKey);
            return;
          }
          onSelect();
        }}
        onDoubleClick={onOpenLightbox}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenLightbox();
          }
        }}
        style={{ aspectRatio }}
        className="relative w-full overflow-hidden bg-zinc-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
      >
        {!imgFailed ? (
          <img
            src={thumbSrc}
            alt={`${item.performer_name ?? 'Media'} — ${formatPlatformLabel(
              item.primary_platform
            )}`}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`h-full w-full object-cover transition-[transform,filter] duration-200 ease-out ${
              isBlurred
                ? 'blur-2xl scale-110 brightness-75'
                : 'group-hover:scale-[1.02]'
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-zinc-900 via-zinc-900 to-zinc-800/80 p-4 text-center">
            <ImageOff className="h-5 w-5 text-zinc-600" />
            <span className="text-xs text-zinc-500 truncate max-w-full">
              {item.file_path.split('/').pop()}
            </span>
          </div>
        )}

        {isBlurred && (
          <div className="pointer-events-none absolute inset-0 bg-zinc-950/35" />
        )}

        {/* Top-Right Video Clip Indicator (subtle dark scrim, no garish pill) */}
        {item.media_type === 'video' && (
          <div className="pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zinc-100 backdrop-blur-xs">
            <Film className="h-3 w-3 text-zinc-300" />
            <span>{formatDuration(item.duration_sec) || 'CLIP'}</span>
          </div>
        )}

        {/* Hover Action Scrim */}
        <div className="absolute inset-x-0 bottom-0 flex flex-col justify-end bg-gradient-to-t from-black/85 via-black/40 to-transparent p-3 pt-10 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
          <div className="flex items-end justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-zinc-100">
                {item.performer_name ?? 'Unassigned'}
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-300 font-mono tabular-nums">
                <span className="truncate">{sourceFolder}</span>
                {postedDateLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0 text-zinc-200">
                      {postedDateLabel}
                    </span>
                  </>
                ) : (
                  item.width &&
                  item.height && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">
                        {item.width}×{item.height}
                      </span>
                    </>
                  )
                )}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite();
                }}
                aria-label={item.is_favorite ? 'Remove favorite' : 'Mark favorite'}
                className="flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-black/80 transition-colors"
              >
                <Heart
                  className={`h-3.5 w-3.5 ${
                    item.is_favorite ? 'fill-rose-500 text-rose-500' : ''
                  }`}
                />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLightbox();
                }}
                aria-label="Open in lightbox"
                className="flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-black/80 transition-colors"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Top-Left Bulk Selection Checkbox */}
        {onToggleBulkSelect && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleBulkSelect(e.shiftKey);
            }}
            aria-label={isBulkSelected ? 'Deselect item' : 'Select item for bulk actions'}
            aria-pressed={isBulkSelected}
            className={`absolute left-2.5 top-2.5 z-10 flex h-5 w-5 items-center justify-center rounded border transition-all ${
              isBulkSelected
                ? 'border-rose-500 bg-rose-600 text-white opacity-100'
                : hasBulkSelection
                  ? 'border-zinc-400/80 bg-black/65 text-transparent opacity-100 hover:border-white'
                  : 'border-zinc-400/70 bg-black/60 text-transparent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-white'
            }`}
          >
            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
          </button>
        )}

        {/* Quiet Persistent Favorite / Rating Corner Markers */}
        {(item.is_favorite || item.rating > 0) && (
          <div
            className={`pointer-events-none absolute top-2.5 flex items-center gap-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-zinc-100 backdrop-blur-xs group-hover:opacity-0 transition-opacity ${
              hasBulkSelection && onToggleBulkSelect ? 'left-9' : 'left-2.5'
            }`}
          >
            {item.is_favorite && (
              <Heart className="h-3 w-3 fill-rose-500 text-rose-500" />
            )}
            {item.rating > 0 && (
              <span className="flex items-center gap-0.5 font-mono tabular-nums text-amber-300">
                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                {item.rating}
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

export function MasonryGallery({
  items,
  isLoading,
  selectedId,
  bulkSelectedIds,
  isBlurred,
  inspectorOpen,
  onSelect,
  onToggleBulkSelect,
  onOpenLightbox,
  onToggleFavorite,
  onClearFilters,
  hasActiveFilters,
}: MasonryGalleryProps) {
  const columnCount = useColumnCount(inspectorOpen);
  const hasBulkSelection = Boolean(bulkSelectedIds && bulkSelectedIds.size > 0);

  // Distribute items across columns balancing cumulative aspect height
  const columns = useMemo(() => {
    const cols: MediaItem[][] = Array.from({ length: columnCount }, () => []);
    const heights = new Array<number>(columnCount).fill(0);

    for (const item of items) {
      let shortestIdx = 0;
      for (let i = 1; i < columnCount; i++) {
        if (heights[i] < heights[shortestIdx]) {
          shortestIdx = i;
        }
      }
      cols[shortestIdx].push(item);
      const ratio =
        item.width && item.height && item.width > 0
          ? item.height / item.width
          : 1.33;
      heights[shortestIdx] += ratio;
    }
    return cols;
  }, [columnCount, items]);

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="animate-pulse rounded-xl border border-zinc-800/70 bg-zinc-900"
            style={{ aspectRatio: idx % 3 === 0 ? '4 / 3' : '3 / 4' }}
          />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex h-[calc(100vh-8rem)] flex-col items-center justify-center px-6 text-center">
        <p className="text-base font-semibold text-zinc-200">
          {hasActiveFilters ? 'No media matches your current filters' : 'Your gallery is empty'}
        </p>
        <p className="mt-1.5 max-w-md text-sm text-zinc-500">
          {hasActiveFilters
            ? 'Try removing a search token or switching back to all media types.'
            : 'Add a performer and attach social sources to start archiving media into /media.'}
        </p>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-4 rounded-lg bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 transition-colors"
          >
            Reset Filters
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="p-5">
      <div
        className="grid gap-4 items-start"
        style={{
          gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
        }}
      >
        {columns.map((colItems, colIdx) => (
          <div key={colIdx} className="flex flex-col gap-4">
            {colItems.map((item) => (
              <MediaTile
                key={item.id}
                item={item}
                isSelected={selectedId === item.id}
                isBulkSelected={Boolean(bulkSelectedIds?.has(item.id))}
                hasBulkSelection={hasBulkSelection}
                isBlurred={isBlurred}
                onSelect={() => onSelect(item)}
                onToggleBulkSelect={
                  onToggleBulkSelect
                    ? (shiftKey) => onToggleBulkSelect(item, shiftKey)
                    : undefined
                }
                onOpenLightbox={() => onOpenLightbox(item)}
                onToggleFavorite={() => onToggleFavorite(item)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
