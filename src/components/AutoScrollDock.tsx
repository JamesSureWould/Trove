import {
  ArrowUpToLine,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  X,
} from 'lucide-react';
import {
  AUTO_SCROLL_SPEEDS,
  type UseAutoScrollResult,
} from '@/src/hooks/useAutoScroll';

interface AutoScrollDockProps {
  controller: UseAutoScrollResult;
  /** Shifts dock upward when BulkActionToolbar is also mounted. */
  liftForBulkToolbar?: boolean;
}

export function AutoScrollDock({
  controller,
  liftForBulkToolbar = false,
}: AutoScrollDockProps) {
  const {
    isOpen,
    isPlaying,
    reachedEnd,
    isYielding,
    speedIndex,
    speedOption,
    loop,
    togglePlayPause,
    setSpeedIndex,
    stepSpeed,
    toggleLoop,
    scrollToTopAndPlay,
    stop,
  } = controller;

  if (!isOpen) return null;

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 transition-all duration-200 ${
        liftForBulkToolbar ? 'bottom-20' : 'bottom-5'
      }`}
    >
      <div
        role="region"
        aria-label="Auto-scroll controls"
        className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/95 px-2.5 py-2 shadow-2xl backdrop-blur-md"
      >
        {/* Play / Pause Button */}
        <button
          type="button"
          onClick={togglePlayPause}
          title={isPlaying ? 'Pause auto-scroll (Space)' : 'Resume auto-scroll (Space)'}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap ${
            isPlaying
              ? 'bg-rose-600 text-white hover:bg-rose-500'
              : 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
          }`}
        >
          {isPlaying ? (
            <>
              <Pause className="h-3.5 w-3.5 fill-current" />
              <span>{isYielding ? 'Yielding…' : 'Scrolling'}</span>
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{reachedEnd ? 'Restart' : 'Paused'}</span>
            </>
          )}
        </button>

        <span aria-hidden="true" className="h-4 w-px bg-zinc-800" />

        {/* Speed Controls */}
        <div
          role="group"
          aria-label="Auto-scroll speed"
          className="flex items-center gap-1"
        >
          <button
            type="button"
            onClick={() => stepSpeed(-1)}
            disabled={speedIndex === 0}
            aria-label="Slower auto-scroll"
            title="Slower (-)"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <div className="hidden sm:flex items-center rounded-lg border border-zinc-800/90 bg-zinc-900 p-0.5">
            {AUTO_SCROLL_SPEEDS.map((opt, idx) => {
              const active = idx === speedIndex;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSpeedIndex(idx)}
                  aria-pressed={active}
                  className={`rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? 'bg-zinc-800 font-semibold text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <span className="sm:hidden min-w-[2.5rem] text-center font-mono text-xs tabular-nums text-zinc-200">
            {speedOption.label}
          </span>

          <button
            type="button"
            onClick={() => stepSpeed(1)}
            disabled={speedIndex === AUTO_SCROLL_SPEEDS.length - 1}
            aria-label="Faster auto-scroll"
            title="Faster (+)"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <span aria-hidden="true" className="h-4 w-px bg-zinc-800" />

        {/* Loop Toggle */}
        <button
          type="button"
          onClick={toggleLoop}
          aria-pressed={loop}
          title={
            loop
              ? 'Loop enabled: jumps back to top at end of feed'
              : 'Loop off: stops at end of feed'
          }
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
            loop
              ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Repeat className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Loop</span>
        </button>

        {/* Back to Top */}
        <button
          type="button"
          onClick={scrollToTopAndPlay}
          title="Back to top & scroll"
          aria-label="Back to top"
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
        >
          <ArrowUpToLine className="h-3.5 w-3.5" />
        </button>

        {/* Close */}
        <button
          type="button"
          onClick={stop}
          title="Stop auto-scroll (Esc)"
          aria-label="Stop auto-scroll"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
