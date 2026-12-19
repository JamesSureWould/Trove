import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Heart,
  Pause,
  Play,
  Plus,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useLightboxShortcuts } from '@/src/hooks/useGalleryShortcuts';
import {
  formatBytes,
  formatPlatformLabel,
} from '@/src/lib/format';
import { formatPostedDateShort } from '@/src/lib/postedDate';
import type { MediaItem, TagSummary } from '@/src/types/api';

const AUTO_PLAY_INTERVALS = [3, 5, 8, 12] as const;
const AUTO_PLAY_STORAGE_KEY = 'trove_lightbox_autoplay_sec';

function readStoredAutoPlayInterval(): number {
  try {
    const raw = Number(window.localStorage.getItem(AUTO_PLAY_STORAGE_KEY));
    if (AUTO_PLAY_INTERVALS.includes(raw as (typeof AUTO_PLAY_INTERVALS)[number])) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 5;
}

interface LightboxProps {
  items: MediaItem[];
  currentIndex: number;
  hasMore?: boolean;
  onLoadMore?: () => void;
  availableTags: TagSummary[];
  isBlurred: boolean;
  onToggleBlur: () => void;
  onClose: () => void;
  onNavigate: (nextIndex: number) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onRate: (id: number, rating: number) => void;
  onAddTag: (mediaId: number, tag: string) => void;
  onRemoveTag: (mediaId: number, tag: string) => void;
  onTrash: (item: MediaItem) => void;
}

export function Lightbox({
  items,
  currentIndex,
  hasMore = false,
  onLoadMore,
  availableTags,
  isBlurred,
  onToggleBlur,
  onClose,
  onNavigate,
  onToggleFavorite,
  onRate,
  onAddTag,
  onRemoveTag,
  onTrash,
}: LightboxProps) {
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [quickTag, setQuickTag] = useState('');
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);
  const [autoPlaySeconds, setAutoPlaySeconds] = useState<number>(
    readStoredAutoPlayInterval
  );
  const [autoPlayProgress, setAutoPlayProgress] = useState(0);
  const tagInputRef = useRef<HTMLInputElement>(null);

  const item = items[currentIndex];
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < items.length - 1;

  const isVideoFile = Boolean(
    item &&
      item.media_type === 'video' &&
      /\.(mp4|webm|mov|m4v|mkv)(\?|$)/i.test(item.media_url)
  );

  // Focus input cleanly whenever quick-tag popover opens
  useEffect(() => {
    if (tagPopoverOpen) {
      window.setTimeout(() => tagInputRef.current?.focus(), 0);
    }
  }, [tagPopoverOpen]);

  // Prefetch next page when nearing the end of loaded media
  useEffect(() => {
    if (hasMore && currentIndex >= items.length - 5) {
      onLoadMore?.();
    }
  }, [currentIndex, hasMore, items.length, onLoadMore]);

  const handlePrev = useCallback(() => {
    if (hasPrev) onNavigate(currentIndex - 1);
  }, [currentIndex, hasPrev, onNavigate]);

  const handleNext = useCallback(() => {
    if (hasNext) onNavigate(currentIndex + 1);
  }, [currentIndex, hasNext, onNavigate]);

  const advanceAutoPlay = useCallback(() => {
    if (currentIndex < items.length - 1) {
      onNavigate(currentIndex + 1);
      return;
    }
    if (hasMore) {
      onLoadMore?.();
      return;
    }
    if (items.length > 1) {
      onNavigate(0);
    } else {
      setAutoPlay(false);
    }
  }, [currentIndex, hasMore, items.length, onLoadMore, onNavigate]);

  // Image slideshow timer with smooth progress indicator
  useEffect(() => {
    if (!autoPlay || !item || isVideoFile || tagPopoverOpen) {
      setAutoPlayProgress(0);
      return;
    }

    const durationMs = autoPlaySeconds * 1000;
    let rafId = 0;
    let elapsedMs = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(100, Math.max(0, now - lastTs));
      lastTs = now;
      if (!document.hidden) {
        elapsedMs += dt;
        const pct = Math.min(100, (elapsedMs / durationMs) * 100);
        setAutoPlayProgress(pct);
        if (elapsedMs >= durationMs) {
          advanceAutoPlay();
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    advanceAutoPlay,
    autoPlay,
    autoPlaySeconds,
    isVideoFile,
    item,
    tagPopoverOpen,
  ]);

  useLightboxShortcuts({
    enabled: Boolean(item),
    onPrev: handlePrev,
    onNext: handleNext,
    onClose: () => {
      if (tagPopoverOpen) {
        setTagPopoverOpen(false);
        setQuickTag('');
        return;
      }
      onClose();
    },
    onToggleFavorite: () => {
      if (item) onToggleFavorite(item);
    },
    onRate: (rating) => {
      if (item) onRate(item.id, rating);
    },
    onFocusTagInput: () => {
      setTagPopoverOpen(true);
      setActiveSuggestionIdx(0);
    },
    onTrash: () => {
      if (item) onTrash(item);
    },
    onToggleAutoPlay: () => {
      setAutoPlay((prev) => !prev);
    },
  });

  const tagSuggestions = useMemo(() => {
    if (!item) return [];
    const existingSet = new Set(item.tags.map((t) => t.toLowerCase()));
    const needle = quickTag.split(',').pop()?.trim().toLowerCase() ?? '';
    const candidates = availableTags.filter((t) => {
      const lower = t.name.toLowerCase();
      if (existingSet.has(lower)) return false;
      return !needle || lower.includes(needle);
    });
    return candidates.slice(0, 7);
  }, [availableTags, item, quickTag]);

  if (!item) return null;

  const commitTags = (rawInput: string) => {
    const parts = rawInput
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    for (const part of parts) {
      onAddTag(item.id, part);
    }
    setQuickTag('');
    setActiveSuggestionIdx(0);
  };

  const handleTagSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickTag.trim();
    if (!trimmed) return;
    commitTags(trimmed);
    tagInputRef.current?.focus();
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && tagSuggestions.length > 0) {
      e.preventDefault();
      setActiveSuggestionIdx((prev) => (prev + 1) % tagSuggestions.length);
    } else if (e.key === 'ArrowUp' && tagSuggestions.length > 0) {
      e.preventDefault();
      setActiveSuggestionIdx(
        (prev) => (prev - 1 + tagSuggestions.length) % tagSuggestions.length
      );
    } else if (e.key === 'Tab' && tagSuggestions.length > 0) {
      const pick = tagSuggestions[activeSuggestionIdx];
      if (pick) {
        e.preventDefault();
        onAddTag(item.id, pick.name);
        setQuickTag('');
        setActiveSuggestionIdx(0);
      }
    } else if (e.key === 'Enter' && !quickTag.includes(',') && tagSuggestions.length > 0) {
      const pick = tagSuggestions[activeSuggestionIdx];
      const needle = quickTag.trim().toLowerCase();
      if (pick && needle && pick.name.toLowerCase() !== needle && !needle.includes(':')) {
        e.preventDefault();
        onAddTag(item.id, pick.name);
        setQuickTag('');
        setActiveSuggestionIdx(0);
      }
    }
  };

  const handleAutoPlayIntervalChange = (seconds: number) => {
    setAutoPlaySeconds(seconds);
    try {
      window.localStorage.setItem(AUTO_PLAY_STORAGE_KEY, String(seconds));
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Media lightbox"
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/96 backdrop-blur-md"
    >
      {/* Top Bar */}
      <div className="flex h-14 items-center justify-between border-b border-zinc-800/80 px-5 shrink-0">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-semibold text-zinc-100">
            {item.performer_name ?? 'Unassigned'}
          </span>
          <span aria-hidden="true" className="text-zinc-600">
            ·
          </span>
          <span className="text-zinc-400 whitespace-nowrap">
            {formatPlatformLabel(item.primary_platform)}
          </span>
          {item.width && item.height && (
            <>
              <span aria-hidden="true" className="hidden sm:inline text-zinc-600">
                ·
              </span>
              <span className="hidden sm:inline font-mono text-xs tabular-nums text-zinc-400">
                {item.width}×{item.height}
              </span>
            </>
          )}
          <span aria-hidden="true" className="hidden md:inline text-zinc-600">
            ·
          </span>
          <span className="hidden md:inline font-mono text-xs tabular-nums text-zinc-500">
            {formatBytes(item.file_size)}
          </span>
          {formatPostedDateShort(item.original_posted_at) && (
            <>
              <span aria-hidden="true" className="hidden lg:inline text-zinc-600">
                ·
              </span>
              <span className="hidden lg:inline font-mono text-xs tabular-nums text-zinc-400">
                Posted {formatPostedDateShort(item.original_posted_at)}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <span className="font-mono text-xs tabular-nums text-zinc-500">
            {currentIndex + 1} / {items.length}
          </span>

          {/* Auto-Advance Slideshow / Video Queue Control */}
          <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 overflow-hidden">
            <button
              type="button"
              onClick={() => setAutoPlay((prev) => !prev)}
              aria-pressed={autoPlay}
              disabled={items.length <= 1 && !hasMore}
              title={
                autoPlay
                  ? 'Pause auto-advance (A)'
                  : 'Auto-advance images and play clips back-to-back (A)'
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                autoPlay
                  ? 'bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                  : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
              }`}
            >
              {autoPlay ? (
                <Pause className="h-3.5 w-3.5 text-rose-400" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {autoPlay ? 'Auto On' : 'Auto'}
              </span>
              <kbd className="hidden md:inline font-mono text-[10px] text-zinc-500">
                A
              </kbd>
            </button>
            <select
              value={autoPlaySeconds}
              onChange={(e) =>
                handleAutoPlayIntervalChange(Number(e.target.value))
              }
              aria-label="Image auto-advance interval"
              title="Seconds per image (videos play to completion)"
              className="border-l border-zinc-800 bg-zinc-900 px-1.5 py-1.5 font-mono text-[11px] text-zinc-300 focus:outline-none cursor-pointer"
            >
              {AUTO_PLAY_INTERVALS.map((sec) => (
                <option key={sec} value={sec} className="bg-zinc-900">
                  {sec}s
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={onToggleBlur}
            aria-pressed={isBlurred}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white transition-colors"
          >
            {isBlurred ? (
              <EyeOff className="h-3.5 w-3.5 text-rose-400" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{isBlurred ? 'Unblur' : 'Blur'}</span>
            <kbd className="font-mono text-[10px] text-zinc-500">B</kbd>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lightbox"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Media Viewport */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-4 sm:p-8">
        {autoPlay && !isVideoFile && !tagPopoverOpen && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-zinc-900"
          >
            <div
              className="h-full bg-rose-500 transition-[width] duration-75 ease-linear"
              style={{ width: `${autoPlayProgress}%` }}
            />
          </div>
        )}
        <button
          type="button"
          onClick={handlePrev}
          disabled={!hasPrev}
          aria-label="Previous item"
          className="absolute left-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <div className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-lg">
          {isVideoFile ? (
            <video
              key={item.id}
              src={item.media_url}
              controls
              autoPlay
              loop={!autoPlay}
              onEnded={() => {
                if (autoPlay && !tagPopoverOpen) {
                  advanceAutoPlay();
                }
              }}
              className={`max-h-[calc(100vh-11rem)] max-w-full rounded-lg transition-all duration-200 ${
                isBlurred ? 'blur-3xl scale-105 brightness-75' : ''
              }`}
            />
          ) : (
            <img
              key={item.id}
              src={item.media_url}
              alt={item.performer_name ?? 'Media preview'}
              referrerPolicy="no-referrer"
              className={`max-h-[calc(100vh-11rem)] max-w-full rounded-lg object-contain transition-all duration-200 ${
                isBlurred ? 'blur-3xl scale-105 brightness-75' : ''
              }`}
            />
          )}
        </div>

        <button
          type="button"
          onClick={handleNext}
          disabled={!hasNext}
          aria-label="Next item"
          className="absolute right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronRight className="h-5 w-5" />
        </button>

        {/* Floating Quick-Tag Popover with Autocomplete (T) */}
        {tagPopoverOpen && (
          <div
            role="dialog"
            aria-label="Quick-tag popover"
            className="absolute bottom-4 right-5 z-20 w-[22rem] max-w-[calc(100vw-2.5rem)] rounded-xl border border-zinc-700/90 bg-zinc-900/98 p-3.5 shadow-2xl backdrop-blur-md"
          >
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                <Tag className="h-3.5 w-3.5 text-rose-400" />
                <span>Quick Tag</span>
                <span className="font-mono text-[11px] font-normal text-zinc-500">
                  ({item.tags.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTagPopoverOpen(false);
                  setQuickTag('');
                }}
                aria-label="Close quick-tag popover"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <kbd className="font-mono text-[10px] text-zinc-500">Esc</kbd>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <form onSubmit={handleTagSubmit} className="flex items-center gap-1.5">
              <input
                ref={tagInputRef}
                type="text"
                value={quickTag}
                onChange={(e) => {
                  setQuickTag(e.target.value);
                  setActiveSuggestionIdx(0);
                }}
                onKeyDown={handleTagKeyDown}
                placeholder="tag:editorial, outfit:linen…"
                className="h-8 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500/70 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickTag.trim()}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40 transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </form>

            {/* Autocomplete Suggestions */}
            {tagSuggestions.length > 0 && (
              <div className="mt-2 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                <div className="border-b border-zinc-800/80 px-2.5 py-1 text-[10px] text-zinc-500">
                  Suggestions · ↑↓ navigate · Tab / Click to add
                </div>
                <ul className="max-h-36 overflow-y-auto py-1">
                  {tagSuggestions.map((tag, idx) => (
                    <li key={tag.id}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveSuggestionIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          onAddTag(item.id, tag.name);
                          setQuickTag('');
                          setActiveSuggestionIdx(0);
                          tagInputRef.current?.focus();
                        }}
                        className={`flex w-full items-center justify-between px-2.5 py-1 text-left font-mono text-[11px] transition-colors ${
                          idx === activeSuggestionIdx
                            ? 'bg-zinc-800 text-white'
                            : 'text-zinc-300 hover:bg-zinc-800/70'
                        }`}
                      >
                        <span className="truncate">{tag.name}</span>
                        <span className="ml-2 shrink-0 tabular-nums text-zinc-500">
                          {tag.usage_count}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Current Tags on Active Item */}
            <div className="mt-2.5 border-t border-zinc-800/80 pt-2">
              {item.tags.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No tags assigned yet.</p>
              ) : (
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  {item.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-300"
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveTag(item.id, tag)}
                        aria-label={`Remove tag ${tag}`}
                        className="text-zinc-500 hover:text-rose-400 transition-colors"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Keyboard-First Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 bg-zinc-950 px-5 py-3 shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onToggleFavorite(item)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              item.is_favorite
                ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-white'
            }`}
          >
            <Heart
              className={`h-3.5 w-3.5 ${item.is_favorite ? 'fill-rose-500 text-rose-500' : ''}`}
            />
            <span>Favorite</span>
            <kbd className="font-mono text-[10px] text-zinc-500">F</kbd>
          </button>

          <div className="flex items-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                onClick={() => onRate(item.id, item.rating === star ? 0 : star)}
                aria-label={`Set rating to ${star}`}
                className="p-0.5 text-zinc-600 hover:text-amber-300 transition-colors"
              >
                <Star
                  className={`h-4 w-4 ${
                    star <= item.rating ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>
            ))}
            <kbd className="ml-1.5 font-mono text-[10px] text-zinc-500">1–5</kbd>
          </div>

          <button
            type="button"
            onClick={() => onTrash(item)}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Trash</span>
            <kbd className="font-mono text-[10px] text-zinc-500">Del</kbd>
          </button>
        </div>

        {/* Quick-Tag Popover Trigger & Active Tag Preview */}
        <div className="flex items-center gap-2.5">
          {item.tags.length > 0 && (
            <span className="hidden md:inline max-w-xs truncate font-mono text-[11px] text-zinc-500">
              {item.tags.slice(0, 3).join(' · ')}
              {item.tags.length > 3 ? ` +${item.tags.length - 3}` : ''}
            </span>
          )}
          <button
            type="button"
            onClick={() => setTagPopoverOpen((prev) => !prev)}
            aria-expanded={tagPopoverOpen}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              tagPopoverOpen
                ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-white'
            }`}
          >
            <Tag className="h-3.5 w-3.5" />
            <span>Quick Tag</span>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
              ({item.tags.length})
            </span>
            <kbd className="font-mono text-[10px] text-zinc-500">T</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
