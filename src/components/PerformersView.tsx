import { useState } from 'react';
import {
  Download,
  ExternalLink,
  FolderSearch,
  Loader2,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  User,
} from 'lucide-react';
import { isSafeHttpUrl } from '@/src/lib/format';
import { getSourceDisplayLabel } from '@/src/lib/performerStats';
import {
  getGalleryHref,
  getPerformerHref,
  isPlainLeftClick,
} from '@/src/lib/routes';
import type { Performer, ScanStatusResponse } from '@/src/types/api';

interface PerformersViewProps {
  performers: Performer[];
  isLoading: boolean;
  isBlurred: boolean;
  scanStatus: ScanStatusResponse | undefined;
  isTriggeringScan: boolean;
  onOpenMobileNav: () => void;
  onOpenCreate: () => void;
  onOpenBabepediaImport: () => void;
  onScanLibrary: () => void;
  onEdit: (performer: Performer) => void;
  onDelete: (performer: Performer) => void;
  onOpenProfile: (performerId: number) => void;
  onOpenGallery: (performerId: number) => void;
  onSyncPerformer: (performerId: number) => void;
}

export function PerformersView({
  performers,
  isLoading,
  isBlurred,
  scanStatus,
  isTriggeringScan,
  onOpenMobileNav,
  onOpenCreate,
  onOpenBabepediaImport,
  onScanLibrary,
  onEdit,
  onDelete,
  onOpenProfile,
  onOpenGallery,
  onSyncPerformer,
}: PerformersViewProps) {
  const [search, setSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const isScanning = isTriggeringScan || Boolean(scanStatus?.is_running);

  const filtered = performers.filter((p) => {
    if (!search.trim()) return true;
    const needle = search.trim().toLowerCase();
    return (
      p.name.toLowerCase().includes(needle) ||
      p.aliases.some((a) => a.toLowerCase().includes(needle)) ||
      (p.bio?.toLowerCase().includes(needle) ?? false)
    );
  });

  return (
    <div className="flex h-full flex-col">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-5 backdrop-blur-sm">
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation"
            className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Menu className="h-4 w-4" />
          </button>
          <h1 className="text-base font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
            Performers
          </h1>
          <span className="font-mono text-xs tabular-nums text-zinc-500">
            {filtered.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative hidden sm:block w-48 lg:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter performers…"
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={onScanLibrary}
            disabled={isScanning}
            className="hidden md:flex h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {isScanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderSearch className="h-3.5 w-3.5" />
            )}
            <span>{isScanning ? 'Scanning…' : 'Scan /media'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenBabepediaImport}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-rose-400" />
            <span>Import Babepedia</span>
          </button>

          <button
            type="button"
            onClick={onOpenCreate}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Performer</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-44 animate-pulse rounded-xl border border-zinc-800/70 bg-zinc-900"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex h-72 flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-zinc-200">No performers found</p>
            <p className="mt-1 max-w-sm text-xs text-zinc-500">
              Add a performer manually, import a profile from Babepedia, or run a local /media scan.
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenBabepediaImport}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors"
              >
                Import from Babepedia
              </button>
              <button
                type="button"
                onClick={onOpenCreate}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 transition-colors"
              >
                Add Performer
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((performer) => {
              const avatarSrc = performer.avatar_path
                ? performer.avatar_path.startsWith('/') ||
                  performer.avatar_path.startsWith('http')
                  ? performer.avatar_path
                  : `/thumbs/${performer.avatar_path}`
                : null;

              const isConfirming = confirmDeleteId === performer.id;

              return (
                <article
                  key={performer.id}
                  className="flex flex-col justify-between rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-5 transition-colors hover:border-zinc-700/90"
                >
                  <div className="flex items-start gap-4">
                    <a
                      href={getPerformerHref(performer.id)}
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        onOpenProfile(performer.id);
                      }}
                      className="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    >
                      {avatarSrc ? (
                        <img
                          src={avatarSrc}
                          alt={performer.name}
                          referrerPolicy="no-referrer"
                          className={`h-full w-full object-cover transition-all duration-200 ${
                            isBlurred ? 'blur-xl scale-110 brightness-75' : ''
                          }`}
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-zinc-600">
                          <User className="h-7 w-7" />
                        </div>
                      )}
                    </a>

                    <div className="min-w-0 flex-1">
                      <a
                        href={getPerformerHref(performer.id)}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onOpenProfile(performer.id);
                        }}
                        className="block truncate text-left text-base font-semibold text-zinc-100 hover:text-rose-400 transition-colors"
                      >
                        {performer.name}
                      </a>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                        <span className="font-mono tabular-nums">
                          {performer.media_count}{' '}
                          {performer.media_count === 1 ? 'item' : 'items'}
                        </span>
                        <span aria-hidden="true" className="text-zinc-600">
                          ·
                        </span>
                        <span className="font-mono tabular-nums">
                          {performer.source_count}{' '}
                          {performer.source_count === 1 ? 'source' : 'sources'}
                        </span>
                      </div>

                      {performer.aliases.length > 0 && (
                        <p className="mt-1.5 truncate font-mono text-[11px] text-zinc-500">
                          {performer.aliases.join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>

                  {performer.bio && (
                    <p className="mt-3.5 line-clamp-2 text-xs leading-relaxed text-zinc-400">
                      {performer.bio}
                    </p>
                  )}

                  {performer.tracked_sources.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                      {performer.tracked_sources.map((src) => (
                        <span key={src.id} className="truncate">
                          {getSourceDisplayLabel(src.platform, src.url)}
                          {src.handle ? ` (${src.handle})` : ''}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-3.5">
                    <div className="flex items-center gap-3">
                      <a
                        href={getPerformerHref(performer.id)}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onOpenProfile(performer.id);
                        }}
                        className="text-xs font-medium text-zinc-200 hover:text-rose-400 transition-colors"
                      >
                        Open Profile
                      </a>

                      <a
                        href={getGalleryHref({ performerId: performer.id })}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onOpenGallery(performer.id);
                        }}
                        className="text-xs text-zinc-400 hover:text-zinc-200 transition-colors"
                      >
                        Gallery
                      </a>

                      {performer.tracked_sources.some((s) => s.is_active) && (
                        <button
                          type="button"
                          onClick={() => onSyncPerformer(performer.id)}
                          className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-rose-400 transition-colors"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>Sync</span>
                        </button>
                      )}

                      {isSafeHttpUrl(performer.babepedia_url) && (
                        <a
                          href={performer.babepedia_url!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
                        >
                          <span>Babepedia</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {isConfirming ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onDelete(performer);
                              setConfirmDeleteId(null);
                            }}
                            className="rounded bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onEdit(performer)}
                            aria-label={`Edit ${performer.name}`}
                            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(performer.id)}
                            aria-label={`Delete ${performer.name}`}
                            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
