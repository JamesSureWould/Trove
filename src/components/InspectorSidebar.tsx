import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  CalendarCheck2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderOutput,
  GitMerge,
  Heart,
  Loader2,
  Maximize2,
  Plus,
  Sparkles,
  Star,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatDate,
  formatDuration,
  formatPlatformLabel,
  isSafeHttpUrl,
} from '@/src/lib/format';
import {
  computeAgeAtPosting,
  formatPostedDateShort,
  formatPostedDateSource,
  getPostedYear,
} from '@/src/lib/postedDate';
import {
  MOVE_SOURCE_PRESETS,
  extractSourceFolder,
  sanitizeSourceFolderClient,
} from '@/src/lib/sourceFolders';
import { getPerformerHref, isPlainLeftClick } from '@/src/lib/routes';
import type { MediaItem, MediaProvenance, PlatformType, TagSummary } from '@/src/types/api';

interface InspectorSidebarProps {
  item: MediaItem | null;
  availableTags?: TagSummary[];
  isBlurred: boolean;
  isMovingSource?: boolean;
  onClose: () => void;
  onOpenLightbox: (item: MediaItem) => void;
  onRate: (id: number, rating: number) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onTrash: (item: MediaItem) => void;
  onAddTag: (mediaId: number, tag: string) => void;
  onRemoveTag: (mediaId: number, tag: string) => void;
  onFilterByTag: (tag: string) => void;
  onFilterByQuery?: (query: string, performerId?: number | null) => void;
  onSelectPerformer: (performerId: number) => void;
  onMoveSourceFolder?: (mediaId: number, sourceFolder: string) => Promise<void>;
}

const PRIMARY_PLATFORMS = new Set<PlatformType>(['instagram', 'tiktok', 'twitter']);

function isPrimaryPlatform(platform: PlatformType): boolean {
  return PRIMARY_PLATFORMS.has(platform);
}

function getTagToneClass(tag: string): string {
  if (tag.startsWith('platform:')) {
    return 'border-zinc-700/90 bg-zinc-900 text-zinc-200';
  }
  if (tag.startsWith('sub:')) {
    return 'border-amber-500/30 bg-amber-500/10 text-amber-200';
  }
  if (tag.startsWith('tag:')) {
    return 'border-sky-500/30 bg-sky-500/10 text-sky-200';
  }
  return 'border-zinc-800 bg-zinc-900 text-zinc-300';
}

export function InspectorSidebar({
  item,
  availableTags = [],
  isBlurred,
  isMovingSource = false,
  onClose,
  onOpenLightbox,
  onRate,
  onToggleFavorite,
  onTrash,
  onAddTag,
  onRemoveTag,
  onFilterByTag,
  onFilterByQuery,
  onSelectPerformer,
  onMoveSourceFolder,
}: InspectorSidebarProps) {
  const [tagInput, setTagInput] = useState('');
  const [expandedCaptions, setExpandedCaptions] = useState<Record<number, boolean>>({});
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState('OnlyFans');
  const [useCustomFolder, setUseCustomFolder] = useState(false);
  const [customFolderInput, setCustomFolderInput] = useState('');
  const [moveError, setMoveError] = useState<string | null>(null);

  const currentSourceFolder = item ? extractSourceFolder(item.file_path) : 'Gallery';
  const verifiedPostedDate = item ? formatPostedDateShort(item.original_posted_at) : null;
  const postedYear = item ? getPostedYear(item.original_posted_at) : null;
  const ageAtPosting = useMemo(
    () =>
      item
        ? computeAgeAtPosting(item.performer_birthdate, item.original_posted_at)
        : null,
    [item]
  );

  useEffect(() => {
    setFolderPickerOpen(false);
    setMoveError(null);
    setUseCustomFolder(false);
    setCustomFolderInput('');
    if (item) {
      const current = extractSourceFolder(item.file_path);
      if ((MOVE_SOURCE_PRESETS as readonly string[]).includes(current)) {
        setSelectedFolder(current);
      } else {
        setSelectedFolder('OnlyFans');
      }
    }
  }, [item?.id, item?.file_path]);

  const sortedProvenance = useMemo<MediaProvenance[]>(() => {
    if (!item?.provenance) return [];
    return [...item.provenance].sort((a, b) => {
      const prioA = isPrimaryPlatform(a.platform) ? 0 : 1;
      const prioB = isPrimaryPlatform(b.platform) ? 0 : 1;
      if (prioA !== prioB) return prioA - prioB;
      const timeA = new Date(a.posted_at ?? a.discovered_at).getTime();
      const timeB = new Date(b.posted_at ?? b.discovered_at).getTime();
      return timeA - timeB;
    });
  }, [item?.provenance]);

  const tagSuggestions = useMemo(() => {
    if (!item) return [];
    const needle = tagInput.trim().toLowerCase();
    if (!needle) return [];
    const existing = new Set(item.tags.map((t) => t.toLowerCase()));
    return availableTags
      .filter((t) => !existing.has(t.name.toLowerCase()) && t.name.toLowerCase().includes(needle))
      .slice(0, 6);
  }, [availableTags, item, tagInput]);

  const commitTags = (rawValue: string) => {
    if (!item) return;
    const parts = rawValue
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    const existing = new Set(item.tags.map((t) => t.toLowerCase()));
    for (const part of parts) {
      if (!existing.has(part)) {
        onAddTag(item.id, part);
        existing.add(part);
      }
    }
    setTagInput('');
  };

  const handleTagSubmit = (e: FormEvent) => {
    e.preventDefault();
    commitTags(tagInput);
  };

  const toggleCaption = (provId: number) => {
    setExpandedCaptions((prev) => ({ ...prev, [provId]: !prev[provId] }));
  };

  const resolvedMoveTarget = useCustomFolder
    ? sanitizeSourceFolderClient(customFolderInput)
    : selectedFolder;

  const handleMoveFolderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !onMoveSourceFolder) return;
    if (!resolvedMoveTarget) {
      setMoveError('Enter a valid destination folder name.');
      return;
    }
    setMoveError(null);
    try {
      await onMoveSourceFolder(item.id, resolvedMoveTarget);
      setFolderPickerOpen(false);
      setCustomFolderInput('');
      setUseCustomFolder(false);
    } catch (err) {
      setMoveError(
        err instanceof Error ? err.message : 'Failed to move file on disk.'
      );
    }
  };

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-950 overflow-y-auto">
      <div className="flex h-14 items-center justify-between border-b border-zinc-800/80 px-4 shrink-0">
        <h2 className="text-sm font-semibold text-zinc-100">Inspector</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {!item ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <p className="text-sm font-medium text-zinc-400">No item selected</p>
          <p className="mt-1 text-xs text-zinc-600">
            Select any tile in the gallery to inspect metadata, tags, and cross-post provenance.
          </p>
        </div>
      ) : (
        <div className="flex-1 divide-y divide-zinc-800/70">
          {/* Preview & Quick Actions */}
          <div className="p-4">
            <div className="group relative overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900">
              <img
                src={item.thumb_url || item.media_url}
                alt={item.performer_name ?? 'Selected media'}
                referrerPolicy="no-referrer"
                className={`max-h-56 w-full object-cover transition-all duration-200 ${
                  isBlurred ? 'blur-2xl scale-110 brightness-75' : ''
                }`}
              />
              <button
                type="button"
                onClick={() => onOpenLightbox(item)}
                className="absolute right-2 bottom-2 flex items-center gap-1.5 rounded-md bg-black/75 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-black transition-colors"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Lightbox</span>
              </button>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2">
              <a
                href={getPerformerHref(item.performer_id)}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onSelectPerformer(item.performer_id);
                }}
                className="truncate text-sm font-semibold text-zinc-100 hover:text-rose-400 transition-colors"
              >
                {item.performer_name ?? 'Unassigned'}
              </a>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onToggleFavorite(item)}
                  aria-label="Toggle favorite"
                  className={`rounded-md p-1.5 transition-colors ${
                    item.is_favorite
                      ? 'bg-rose-500/15 text-rose-400'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  <Heart
                    className={`h-4 w-4 ${item.is_favorite ? 'fill-rose-500 text-rose-500' : ''}`}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => onTrash(item)}
                  aria-label="Move to trash"
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-rose-400 transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Interactive 1-5 Star Rating */}
            <div className="mt-3 flex items-center justify-between">
              <span className="text-xs text-zinc-500">Rating</span>
              <div className="flex items-center gap-0.5">
                {[1, 2, 3, 4, 5].map((star) => {
                  const filled = star <= item.rating;
                  return (
                    <button
                      key={star}
                      type="button"
                      onClick={() => onRate(item.id, item.rating === star ? 0 : star)}
                      aria-label={`Rate ${star} stars`}
                      className="rounded p-1 text-zinc-600 hover:text-amber-300 transition-colors"
                    >
                      <Star
                        className={`h-4 w-4 ${
                          filled ? 'fill-amber-400 text-amber-400' : ''
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Verified Posting Date & Performer Age-at-Posting (Inspector only) */}
            {verifiedPostedDate && (
              <div className="mt-3 rounded-lg border border-zinc-800/90 bg-zinc-900/70 px-3 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                    <CalendarCheck2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    {onFilterByQuery && postedYear ? (
                      <button
                        type="button"
                        onClick={() =>
                          onFilterByQuery(`year:${postedYear}`, item.performer_id)
                        }
                        title={`Filter ${item.performer_name ?? 'performer'} posts from ${postedYear}`}
                        className="hover:text-rose-300 transition-colors text-left"
                      >
                        Posted {verifiedPostedDate}
                      </button>
                    ) : (
                      <span>Posted {verifiedPostedDate}</span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-emerald-400/90 shrink-0">
                    {formatPostedDateSource(
                      item.posted_date_source,
                      item.primary_platform
                    )}
                  </span>
                </div>

                {ageAtPosting && (
                  <div className="flex items-start gap-1.5 text-[11px] leading-snug text-zinc-300">
                    <Sparkles className="mt-0.5 h-3 w-3 text-rose-400 shrink-0" />
                    {onFilterByQuery ? (
                      <button
                        type="button"
                        onClick={() =>
                          onFilterByQuery(
                            `age:${ageAtPosting.filterValue}`,
                            item.performer_id
                          )
                        }
                        title={`Filter gallery for posts when ${item.performer_name ?? 'performer'} was ${ageAtPosting.shortLabel}`}
                        className="text-left hover:text-rose-300 transition-colors"
                      >
                        {ageAtPosting.sentence(item.performer_name)}
                      </button>
                    ) : (
                      <span>{ageAtPosting.sentence(item.performer_name)}</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Technical Metadata */}
          <div className="p-4 space-y-2.5">
            <h3 className="text-xs font-medium text-zinc-500">File &amp; Dedup Details</h3>
            <dl className="grid grid-cols-2 gap-y-2 text-xs">
              <dt className="text-zinc-500">Dimensions</dt>
              <dd className="text-right font-mono tabular-nums text-zinc-200">
                {item.width && item.height ? `${item.width} × ${item.height}` : '—'}
              </dd>

              <dt className="text-zinc-500">File Size</dt>
              <dd className="text-right font-mono tabular-nums text-zinc-200">
                {formatBytes(item.file_size)}
              </dd>

              <dt className="text-zinc-500">Source Folder</dt>
              <dd className="text-right font-mono text-zinc-100">
                {currentSourceFolder}
              </dd>

              <dt className="text-zinc-500">Primary Source</dt>
              <dd className="text-right text-zinc-200">
                {formatPlatformLabel(item.primary_platform)}
              </dd>

              {item.media_type === 'video' && (
                <>
                  <dt className="text-zinc-500">Duration</dt>
                  <dd className="text-right font-mono tabular-nums text-zinc-200">
                    {formatDuration(item.duration_sec) || '—'}
                  </dd>
                </>
              )}

              <dt className="text-zinc-500">Posted Date</dt>
              <dd className="text-right text-zinc-200">
                {verifiedPostedDate ?? (
                  <span className="text-zinc-500">Not verified</span>
                )}
              </dd>

              <dt className="text-zinc-500">SHA-256</dt>
              <dd className="text-right font-mono tabular-nums text-zinc-400">
                {item.sha256.slice(0, 12)}
              </dd>

              {item.phash && (
                <>
                  <dt className="text-zinc-500">
                    {item.phash.includes(':') ? 'Keyframe pHash' : 'pHash'}
                  </dt>
                  <dd className="text-right font-mono tabular-nums text-zinc-400 truncate">
                    {item.phash.includes(':')
                      ? `${item.phash.split(':').length}-frame · ${item.phash.slice(0, 8)}`
                      : item.phash.slice(0, 12)}
                  </dd>
                </>
              )}
            </dl>

            <div className="pt-1 space-y-2">
              <p className="text-[11px] text-zinc-500">Archive Path</p>
              <p className="break-all rounded-md bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300">
                /media/{item.file_path}
              </p>

              {onMoveSourceFolder && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFolderPickerOpen((prev) => !prev);
                      setMoveError(null);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800 transition-colors"
                  >
                    <FolderOutput className="h-3.5 w-3.5 text-rose-400" />
                    <span>Change Source Folder</span>
                  </button>

                  {folderPickerOpen && (
                    <form
                      onSubmit={handleMoveFolderSubmit}
                      className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 space-y-2.5"
                    >
                      {moveError && (
                        <p className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">
                          {moveError}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-1.5">
                        {MOVE_SOURCE_PRESETS.map((preset) => {
                          const active = !useCustomFolder && selectedFolder === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setUseCustomFolder(false);
                                setSelectedFolder(preset);
                              }}
                              aria-pressed={active}
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                active
                                  ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => setUseCustomFolder(true)}
                          aria-pressed={useCustomFolder}
                          className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            useCustomFolder
                              ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                              : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                          }`}
                        >
                          Custom
                        </button>
                      </div>

                      {useCustomFolder && (
                        <input
                          type="text"
                          value={customFolderInput}
                          onChange={(e) => setCustomFolderInput(e.target.value)}
                          placeholder="Custom folder (e.g., VIP)..."
                          maxLength={128}
                          autoFocus
                          className="h-7 w-full rounded border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-500/60 focus:outline-none"
                        />
                      )}

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setFolderPickerOpen(false)}
                          className="text-[11px] text-zinc-500 hover:text-zinc-200 transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={
                            isMovingSource ||
                            !resolvedMoveTarget ||
                            resolvedMoveTarget === currentSourceFolder
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-45 transition-colors"
                        >
                          {isMovingSource && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>Move to {resolvedMoveTarget || '…'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Namespaced Tags & Manual Tag Editor */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
                <TagIcon className="h-3.5 w-3.5" />
                <span>Tags</span>
              </h3>
              <span className="font-mono text-xs tabular-nums text-zinc-600">
                {item.tags.length}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {item.tags.length === 0 ? (
                <p className="text-xs text-zinc-600">No tags assigned.</p>
              ) : (
                item.tags.map((tag) => (
                  <div
                    key={tag}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] ${getTagToneClass(
                      tag
                    )}`}
                  >
                    <button
                      type="button"
                      onClick={() => onFilterByTag(tag)}
                      title={`Filter gallery by ${tag}`}
                      className="hover:underline transition-colors"
                    >
                      {tag}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveTag(item.id, tag)}
                      aria-label={`Remove tag ${tag}`}
                      className="opacity-60 hover:opacity-100 hover:text-rose-400 transition-colors"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-1.5">
              <form onSubmit={handleTagSubmit} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  placeholder="Add tag(s): outfit:bikini, studio"
                  className="h-8 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Add tag"
                  disabled={!tagInput.trim()}
                  className="flex h-8 w-8 items-center justify-center rounded-md bg-zinc-800 text-zinc-200 hover:bg-zinc-700 disabled:opacity-40 transition-colors shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </form>

              {tagSuggestions.length > 0 && (
                <div className="rounded-md border border-zinc-800 bg-zinc-900/95 divide-y divide-zinc-800/70">
                  {tagSuggestions.map((suggestion) => (
                    <button
                      key={suggestion.id}
                      type="button"
                      onClick={() => commitTags(suggestion.name)}
                      className="flex w-full items-center justify-between px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
                    >
                      <span className="truncate">{suggestion.name}</span>
                      <span className="text-zinc-500 tabular-nums shrink-0">
                        {suggestion.usage_count}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                <span>Prefixes:</span>
                {['tag:', 'outfit:', 'set:'].map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    onClick={() => setTagInput(prefix)}
                    className="font-mono text-zinc-400 hover:text-zinc-200 transition-colors"
                  >
                    {prefix}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Merged Source Provenance */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
                <GitMerge className="h-3.5 w-3.5" />
                <span>Source Provenance</span>
              </h3>
              <span className="font-mono text-xs tabular-nums text-zinc-500">
                {sortedProvenance.length}{' '}
                {sortedProvenance.length === 1 ? 'source' : 'sources'}
              </span>
            </div>

            {sortedProvenance.length > 1 && (
              <p className="rounded-md border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-400">
                Cross-posted duplicate merged from {sortedProvenance.length} sources.
                Primary file preserved on disk.
              </p>
            )}

            {sortedProvenance.length === 0 ? (
              <p className="text-xs text-zinc-600">No source links recorded.</p>
            ) : (
              <ul className="space-y-3.5">
                {sortedProvenance.map((prov) => {
                  const primary = isPrimaryPlatform(prov.platform);
                  const isExpanded = Boolean(expandedCaptions[prov.id]);
                  const hasLongCaption = (prov.post_caption?.length ?? 0) > 130;

                  return (
                    <li
                      key={prov.id}
                      className="space-y-1.5 border-b border-zinc-800/60 pb-3.5 last:border-b-0 last:pb-0"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-semibold text-zinc-100 truncate">
                            {formatPlatformLabel(prov.platform)}
                          </span>
                          {prov.subreddit && (
                            <span className="font-mono text-[11px] text-amber-300/90 truncate">
                              r/{prov.subreddit}
                            </span>
                          )}
                        </div>
                        <span
                          className={`text-[10px] font-mono uppercase tracking-wide shrink-0 ${
                            primary ? 'text-emerald-400' : 'text-zinc-500'
                          }`}
                        >
                          {primary ? 'Primary' : 'Aggregator'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                        <span>
                          {prov.posted_at
                            ? `Posted ${formatPostedDateShort(prov.posted_at) ?? formatDate(prov.posted_at)}`
                            : `Archived ${formatDate(prov.discovered_at)}`}
                        </span>
                        {prov.post_id && (
                          <>
                            <span aria-hidden="true" className="text-zinc-700">
                              ·
                            </span>
                            <span className="font-mono text-zinc-500 truncate max-w-[120px]">
                              #{prov.post_id}
                            </span>
                          </>
                        )}
                      </div>

                      {prov.post_title && (
                        <p className="text-xs font-medium text-zinc-200 leading-relaxed">
                          {prov.post_title}
                        </p>
                      )}

                      {prov.post_caption && (
                        <div className="space-y-1">
                          <p
                            className={`text-xs text-zinc-400 leading-relaxed whitespace-pre-line ${
                              isExpanded ? '' : 'line-clamp-3'
                            }`}
                          >
                            {prov.post_caption}
                          </p>
                          {hasLongCaption && (
                            <button
                              type="button"
                              onClick={() => toggleCaption(prov.id)}
                              className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-200 transition-colors"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="h-3 w-3" />
                                  <span>Show less</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="h-3 w-3" />
                                  <span>Full caption</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      )}

                      {isSafeHttpUrl(prov.source_url) && (
                        <a
                          href={prov.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-rose-400 hover:text-rose-300 transition-colors max-w-full"
                        >
                          <span className="truncate max-w-[235px]">
                            {prov.source_url.replace(/^https?:\/\/(www\.)?/, '')}
                          </span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
