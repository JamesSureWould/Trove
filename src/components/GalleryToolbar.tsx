import { KeyboardEvent, useMemo, useRef, useState } from 'react';
import {
  ChevronsDown,
  Heart,
  HelpCircle,
  Menu,
  PanelRight,
  Pause,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  SEARCH_SYNTAX_EXAMPLES,
  parseSearchTokens,
} from '@/src/lib/searchParser';
import type { MediaType, Performer, SortOrder, TagSummary } from '@/src/types/api';

interface GalleryToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  mediaType: MediaType | null;
  onMediaTypeChange: (value: MediaType | null) => void;
  favoritesOnly: boolean;
  onToggleFavorites: () => void;
  sort: SortOrder;
  onSortChange: (sort: SortOrder) => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenMobileNav: () => void;
  tags: TagSummary[];
  performers: Performer[];
  activePerformerName: string | null;
  onClearPerformer: () => void;
  totalCount: number;
  autoScrollOpen: boolean;
  autoScrollPlaying: boolean;
  onToggleAutoScroll: () => void;
}

const STATIC_OPERATORS = [
  'platform:instagram',
  'platform:tiktok',
  'platform:twitter',
  'platform:reddit',
  '-platform:reddit',
  '-sub:spam',
  'year:2026',
  'year:>=2024',
  'age:23',
  'age:20-24',
  'has:date',
  '-has:date',
  'rating:>=4',
  'rating:5',
  'is:favorite',
  'merged:true',
  'type:video',
  'type:image',
  'width:>=1080',
];

export function GalleryToolbar({
  query,
  onQueryChange,
  mediaType,
  onMediaTypeChange,
  favoritesOnly,
  onToggleFavorites,
  sort,
  onSortChange,
  inspectorOpen,
  onToggleInspector,
  onOpenMobileNav,
  tags,
  performers,
  activePerformerName,
  onClearPerformer,
  totalCount,
  autoScrollOpen,
  autoScrollPlaying,
  onToggleAutoScroll,
}: GalleryToolbarProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const currentToken = useMemo(() => {
    if (!query || query.endsWith(' ')) return '';
    const parts = query.split(/\s+/);
    return parts[parts.length - 1] ?? '';
  }, [query]);

  const activeTokens = useMemo(() => parseSearchTokens(query), [query]);

  const suggestions = useMemo(() => {
    const token = currentToken.replace(/^-/, '').toLowerCase();
    const isNegated = currentToken.startsWith('-');
    const performerTokens = performers.map((p) => `performer:${p.slug}`);
    const pool = Array.from(
      new Set([...performerTokens, ...tags.map((t) => t.name), ...STATIC_OPERATORS])
    );

    const filtered = token
      ? pool.filter((item) => item.toLowerCase().includes(token))
      : pool.slice(0, 10);

    return filtered.slice(0, 8).map((item) => {
      if (isNegated && !item.startsWith('-')) return `-${item}`;
      return item;
    });
  }, [currentToken, performers, tags]);

  const applySuggestion = (suggestion: string) => {
    const trimmed = query.trimEnd();
    if (!trimmed) {
      onQueryChange(`${suggestion} `);
    } else if (query.endsWith(' ')) {
      onQueryChange(`${query}${suggestion} `);
    } else {
      const parts = trimmed.split(/\s+/);
      parts[parts.length - 1] = suggestion;
      onQueryChange(`${parts.join(' ')} `);
    }
    setHighlightedIdx(0);
    setDropdownOpen(false);
    inputRef.current?.focus();
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    } else if ((e.key === 'Tab' || e.key === 'Enter') && currentToken.length > 0) {
      const selected = suggestions[highlightedIdx];
      if (selected && selected.toLowerCase() !== currentToken.toLowerCase()) {
        e.preventDefault();
        applySuggestion(selected);
      }
    } else if (e.key === 'Escape') {
      setDropdownOpen(false);
      setHelpOpen(false);
      inputRef.current?.blur();
    }
  };

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-4 backdrop-blur-sm">
      <button
        type="button"
        onClick={onOpenMobileNav}
        aria-label="Open navigation"
        className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
      >
        <Menu className="h-4 w-4" />
      </button>

      {/* Active Performer Breadcrumb Chip */}
      {activePerformerName && (
        <button
          type="button"
          onClick={onClearPerformer}
          className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Clear performer filter"
        >
          <span className="max-w-[140px] truncate">{activePerformerName}</span>
          <X className="h-3 w-3 text-zinc-400" />
        </button>
      )}

      {/* Namespaced Search & Boolean Filter Input */}
      <div className="relative flex-1 max-w-2xl">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
            setHighlightedIdx(0);
            setDropdownOpen(true);
            setHelpOpen(false);
          }}
          onKeyDown={handleInputKeyDown}
          onFocus={() => {
            setDropdownOpen(true);
            setHelpOpen(false);
          }}
          onBlur={() => {
            window.setTimeout(() => setDropdownOpen(false), 150);
          }}
          placeholder="performer:name platform:instagram -sub:spam rating:>=4"
          aria-label="Search gallery media"
          className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900/90 pl-9 pr-16 font-mono text-xs text-zinc-100 placeholder:font-sans placeholder:text-zinc-500 focus:border-zinc-600 focus:bg-zinc-900 focus:outline-none transition-colors"
        />

        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {query && (
            <button
              type="button"
              onClick={() => {
                onQueryChange('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="rounded p-1 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHelpOpen((prev) => !prev);
              setDropdownOpen(false);
            }}
            aria-label="Search query syntax reference"
            title="Search syntax reference"
            className={`rounded p-1 transition-colors ${
              helpOpen
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-200'
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Live Token Autocomplete Dropdown */}
        {dropdownOpen && !helpOpen && suggestions.length > 0 && (
          <div className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-1.5 text-[11px] text-zinc-500">
              <span>
                Filter tokens · prefix with <span className="font-mono text-zinc-300">-</span> to exclude
              </span>
              {activeTokens.length > 0 && (
                <span className="font-mono tabular-nums text-zinc-400">
                  {activeTokens.length} active
                </span>
              )}
            </div>
            <ul className="max-h-60 overflow-y-auto py-1">
              {suggestions.map((item, idx) => {
                const isHighlighted = idx === highlightedIdx;
                return (
                  <li key={item}>
                    <button
                      type="button"
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applySuggestion(item);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-1.5 text-left font-mono text-xs transition-colors ${
                        isHighlighted
                          ? 'bg-zinc-800 text-white'
                          : 'text-zinc-200 hover:bg-zinc-800/80'
                      }`}
                    >
                      <span>{item}</span>
                      <span className="text-[11px] text-zinc-500">Tab</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Search Syntax Quick-Reference Popover */}
        {helpOpen && (
          <div className="absolute left-0 right-0 top-full z-30 mt-1.5 rounded-xl border border-zinc-800 bg-zinc-900 p-4 shadow-2xl">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">
                Power-User Search Syntax
              </span>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                aria-label="Close syntax help"
                className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
              <div className="font-mono text-zinc-300">
                performer:name <span className="font-sans text-zinc-500">or &quot;Full Name&quot;</span>
              </div>
              <div className="font-mono text-zinc-300">
                platform:instagram <span className="font-sans text-zinc-500">primary or merged</span>
              </div>
              <div className="font-mono text-zinc-300">
                year:2022 / 2020-2023 <span className="font-sans text-zinc-500">verified post year</span>
              </div>
              <div className="font-mono text-zinc-300">
                age:23 / age:20-24 <span className="font-sans text-zinc-500">age at posting</span>
              </div>
              <div className="font-mono text-zinc-300">
                has:date / -has:date <span className="font-sans text-zinc-500">verified date filter</span>
              </div>
              <div className="font-mono text-zinc-300">
                sub:name / -sub:spam <span className="font-sans text-zinc-500">include/exclude sub</span>
              </div>
              <div className="font-mono text-zinc-300">
                rating:&gt;=4 <span className="font-sans text-zinc-500">supports &gt;, &lt;, &lt;=, =</span>
              </div>
              <div className="font-mono text-zinc-300">
                -token <span className="font-sans text-zinc-500">negates any operator or tag</span>
              </div>
            </div>

            <div className="mt-3 border-t border-zinc-800/80 pt-2.5">
              <p className="mb-1.5 text-[11px] font-medium text-zinc-500">
                Click an example to try
              </p>
              <div className="space-y-1">
                {SEARCH_SYNTAX_EXAMPLES.map((example) => (
                  <button
                    key={example.query}
                    type="button"
                    onClick={() => {
                      onQueryChange(example.query);
                      setHelpOpen(false);
                      inputRef.current?.focus();
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-zinc-800/80 transition-colors"
                  >
                    <code className="truncate font-mono text-[11px] text-rose-300">
                      {example.query}
                    </code>
                    <span className="hidden sm:inline shrink-0 text-[11px] text-zinc-500">
                      {example.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Media Type Segmented Filter */}
      <div
        role="group"
        aria-label="Filter media type"
        className="hidden md:flex items-center rounded-lg border border-zinc-800/90 bg-zinc-900 p-0.5 shrink-0"
      >
        {(
          [
            { value: null, label: 'All' },
            { value: 'image', label: 'Images' },
            { value: 'video', label: 'Clips' },
          ] as const
        ).map((tab) => {
          const active = mediaType === tab.value;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => onMediaTypeChange(tab.value)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Favorites Toggle */}
      <button
        type="button"
        onClick={onToggleFavorites}
        aria-pressed={favoritesOnly}
        title="Show favorites only"
        className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
          favoritesOnly
            ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
            : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
        }`}
      >
        <Heart className={`h-3.5 w-3.5 ${favoritesOnly ? 'fill-rose-500 text-rose-500' : ''}`} />
        <span className="hidden xl:inline">Favorites</span>
      </button>

      {/* Sort Selector */}
      <div className="hidden sm:flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 h-9 shrink-0">
        <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-500" />
        <select
          value={sort}
          onChange={(e) => onSortChange(e.target.value as SortOrder)}
          aria-label="Sort media"
          className="bg-transparent text-xs font-medium text-zinc-200 focus:outline-none cursor-pointer"
        >
          <option value="newest" className="bg-zinc-900">
            Newest Added
          </option>
          <option value="posted" className="bg-zinc-900">
            Posted Date
          </option>
          <option value="rating" className="bg-zinc-900">
            Highest Rated
          </option>
          <option value="oldest" className="bg-zinc-900">
            Oldest First
          </option>
        </select>
      </div>

      {/* Auto Scroll, Count & Inspector Toggle */}
      <div className="ml-auto flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onToggleAutoScroll}
          aria-pressed={autoScrollOpen}
          disabled={totalCount === 0}
          title={
            autoScrollOpen
              ? 'Stop auto-scroll'
              : 'Auto-scroll through gallery media'
          }
          className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
            autoScrollPlaying
              ? 'border-rose-500/60 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
              : autoScrollOpen
                ? 'border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white'
          }`}
        >
          {autoScrollPlaying ? (
            <Pause className="h-3.5 w-3.5 text-rose-400" />
          ) : (
            <ChevronsDown className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">
            {autoScrollPlaying ? 'Scrolling' : 'Auto Scroll'}
          </span>
        </button>

        <span className="hidden xl:inline font-mono text-xs tabular-nums text-zinc-500 whitespace-nowrap">
          {totalCount} {totalCount === 1 ? 'item' : 'items'}
        </span>
        <button
          type="button"
          onClick={onToggleInspector}
          aria-pressed={inspectorOpen}
          title="Toggle inspector sidebar"
          className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-colors shrink-0 ${
            inspectorOpen
              ? 'border-zinc-700 bg-zinc-800 text-zinc-100'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
