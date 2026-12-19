import {
  CopyCheck,
  Eye,
  EyeOff,
  FolderKanban,
  Images,
  Lock,
  Settings,
  Users,
  X,
} from 'lucide-react';
import {
  getPerformerHref,
  getSectionHref,
  isPlainLeftClick,
} from '@/src/lib/routes';
import type { NavSection, Performer } from '@/src/types/api';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  performers: Performer[];
  selectedPerformerId: number | null;
  onSelectPerformer: (id: number | null) => void;
  isBlurred: boolean;
  onToggleBlur: () => void;
  activeJobsCount?: number;
  nearDuplicatesCount?: number;
  pinLockEnabled?: boolean;
  onLockApp?: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: NavSection; label: string; icon: typeof Images }[] = [
  { id: 'gallery', label: 'Gallery', icon: Images },
  { id: 'performers', label: 'Performers', icon: Users },
  { id: 'duplicates', label: 'Duplicates', icon: CopyCheck },
  { id: 'jobs', label: 'Jobs', icon: FolderKanban },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  performers,
  selectedPerformerId,
  onSelectPerformer,
  isBlurred,
  onToggleBlur,
  activeJobsCount = 0,
  nearDuplicatesCount = 0,
  pinLockEnabled = false,
  onLockApp,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const sidebarBody = (
    <aside className="flex h-full w-60 flex-col border-r border-zinc-800/80 bg-zinc-950 select-none">
      {/* Brand Header */}
      <div className="flex h-14 items-center justify-between border-b border-zinc-800/80 px-5">
        <a
          href="/"
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            onSelectSection('gallery');
            onSelectPerformer(null);
            onCloseMobile();
          }}
          className="text-left text-lg font-bold tracking-tight text-zinc-100 hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded"
        >
          Trove
        </a>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Navigation */}
      <nav aria-label="Primary navigation" className="px-3 py-4 space-y-1">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive =
            activeSection === id && (id !== 'gallery' || selectedPerformerId === null);
          return (
            <a
              key={id}
              href={getSectionHref(id)}
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onSelectSection(id);
                if (id === 'gallery') onSelectPerformer(null);
                onCloseMobile();
              }}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                isActive
                  ? 'bg-zinc-900 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  isActive ? 'text-rose-500' : 'text-zinc-500'
                }`}
              />
              <span className="flex-1 text-left">{label}</span>
              {id === 'jobs' && activeJobsCount > 0 && (
                <span className="font-mono text-xs tabular-nums text-rose-400">
                  {activeJobsCount}
                </span>
              )}
              {id === 'duplicates' && nearDuplicatesCount > 0 && (
                <span className="font-mono text-xs tabular-nums text-amber-300">
                  {nearDuplicatesCount}
                </span>
              )}
            </a>
          );
        })}
      </nav>

      {/* Performer Quick Filter List */}
      <div className="flex-1 overflow-y-auto border-t border-zinc-800/70 px-3 py-4">
        <div className="mb-2 flex items-center justify-between px-3">
          <span className="text-xs font-medium text-zinc-500">Performers</span>
          <span className="font-mono text-xs tabular-nums text-zinc-600">
            {performers.length}
          </span>
        </div>

        {performers.length === 0 ? (
          <p className="px-3 py-2 text-xs text-zinc-600">No performers added yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {performers.map((performer) => {
              const isSelected = selectedPerformerId === performer.id;
              return (
                <li key={performer.id}>
                  <a
                    href={getPerformerHref(performer.id)}
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onSelectPerformer(performer.id);
                      onCloseMobile();
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                      isSelected
                        ? 'bg-zinc-900 text-zinc-100 font-medium'
                        : 'text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200'
                    }`}
                  >
                    <span className="truncate">{performer.name}</span>
                    <span className="font-mono text-xs tabular-nums text-zinc-500 shrink-0">
                      {performer.media_count}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Global Privacy Blur & Optional Lock Controls */}
      <div className="border-t border-zinc-800/80 p-3 space-y-2">
        <button
          type="button"
          onClick={onToggleBlur}
          aria-pressed={isBlurred}
          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
            isBlurred
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/15'
              : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100'
          }`}
        >
          <span className="flex items-center gap-2">
            {isBlurred ? (
              <EyeOff className="h-3.5 w-3.5 text-rose-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-zinc-400" />
            )}
            <span>{isBlurred ? 'Privacy Blur On' : 'Privacy Blur Off'}</span>
          </span>
          <kbd className="rounded border border-zinc-700/80 bg-zinc-950 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
            B
          </kbd>
        </button>

        {pinLockEnabled && onLockApp && (
          <button
            type="button"
            onClick={onLockApp}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:border-zinc-700 hover:text-zinc-100 transition-colors"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>Lock Archive</span>
          </button>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block lg:shrink-0">{sidebarBody}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-50 h-full">{sidebarBody}</div>
        </div>
      )}
    </>
  );
}
