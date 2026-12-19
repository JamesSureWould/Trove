import { RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface AutoScrollSpeedOption {
  id: string;
  label: string;
  pxPerSec: number;
}

export const AUTO_SCROLL_SPEEDS: AutoScrollSpeedOption[] = [
  { id: '0.5x', label: '0.5×', pxPerSec: 40 },
  { id: '1x', label: '1×', pxPerSec: 85 },
  { id: '1.5x', label: '1.5×', pxPerSec: 145 },
  { id: '2.5x', label: '2.5×', pxPerSec: 240 },
  { id: '4x', label: '4×', pxPerSec: 390 },
];

const SPEED_STORAGE_KEY = 'trove_autoscroll_speed_idx';
const LOOP_STORAGE_KEY = 'trove_autoscroll_loop';

function readStoredSpeedIndex(): number {
  try {
    const raw = window.localStorage.getItem(SPEED_STORAGE_KEY);
    if (raw !== null) {
      const idx = Number(raw);
      if (Number.isInteger(idx) && idx >= 0 && idx < AUTO_SCROLL_SPEEDS.length) {
        return idx;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 1; // Default 1x (85 px/s)
}

function readStoredLoop(): boolean {
  try {
    return window.localStorage.getItem(LOOP_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export interface UseAutoScrollOptions {
  /** Temporarily pause scrolling (e.g., when a lightbox or modal is open). */
  suspended?: boolean;
  /** Whether additional items can still be fetched when nearing the bottom. */
  hasMore?: boolean;
  /** Whether the next page is currently loading. */
  isFetchingMore?: boolean;
  /** Callback invoked when scroll nears the bottom and hasMore is true. */
  onReachNearBottom?: () => void;
  /** Optional key that resets end-of-feed state when the view/filter changes. */
  resetKey?: string | number;
}

export interface UseAutoScrollResult {
  /** True whenever auto-scroll mode is open (active or paused). */
  isOpen: boolean;
  /** True when actively scrolling down right now. */
  isPlaying: boolean;
  /** True when scrolling paused cleanly at the bottom of the feed. */
  reachedEnd: boolean;
  /** True while temporarily yielding to manual wheel/touch scrolling. */
  isYielding: boolean;
  speedIndex: number;
  speedOption: AutoScrollSpeedOption;
  loop: boolean;
  toggleOpen: () => void;
  start: () => void;
  stop: () => void;
  togglePlayPause: () => void;
  setSpeedIndex: (index: number) => void;
  stepSpeed: (delta: -1 | 1) => void;
  toggleLoop: () => void;
  scrollToTopAndPlay: () => void;
}

export function useAutoScroll(
  containerRef: RefObject<HTMLElement | null>,
  options: UseAutoScrollOptions = {}
): UseAutoScrollResult {
  const {
    suspended = false,
    hasMore = false,
    isFetchingMore = false,
    onReachNearBottom,
    resetKey,
  } = options;

  const [isOpen, setIsOpen] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [isYielding, setIsYielding] = useState(false);
  const [speedIndex, setSpeedIndexState] = useState<number>(readStoredSpeedIndex);
  const [loop, setLoop] = useState<boolean>(readStoredLoop);

  const speedIndexRef = useRef(speedIndex);
  speedIndexRef.current = speedIndex;

  const loopRef = useRef(loop);
  loopRef.current = loop;

  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;

  const isFetchingMoreRef = useRef(isFetchingMore);
  isFetchingMoreRef.current = isFetchingMore;

  const onReachNearBottomRef = useRef(onReachNearBottom);
  onReachNearBottomRef.current = onReachNearBottom;

  const yieldUntilRef = useRef<number>(0);
  const yieldTimerRef = useRef<number | null>(null);
  const loopPauseUntilRef = useRef<number>(0);

  const setSpeedIndex = useCallback((nextIdx: number) => {
    const clamped = Math.max(0, Math.min(AUTO_SCROLL_SPEEDS.length - 1, nextIdx));
    setSpeedIndexState(clamped);
    try {
      window.localStorage.setItem(SPEED_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const stepSpeed = useCallback(
    (delta: -1 | 1) => {
      setSpeedIndex(speedIndexRef.current + delta);
    },
    [setSpeedIndex]
  );

  const toggleLoop = useCallback(() => {
    setLoop((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(LOOP_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const start = useCallback(() => {
    const el = containerRef.current;
    if (el) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll > 0 && el.scrollTop >= maxScroll - 2) {
        el.scrollTop = 0;
      }
    }
    yieldUntilRef.current = 0;
    loopPauseUntilRef.current = 0;
    setIsYielding(false);
    setReachedEnd(false);
    setIsOpen(true);
    setIsPlaying(true);
  }, [containerRef]);

  const stop = useCallback(() => {
    setIsPlaying(false);
    setIsOpen(false);
    setReachedEnd(false);
    setIsYielding(false);
    yieldUntilRef.current = 0;
    loopPauseUntilRef.current = 0;
  }, []);

  const toggleOpen = useCallback(() => {
    if (isOpen) {
      stop();
    } else {
      start();
    }
  }, [isOpen, start, stop]);

  const togglePlayPause = useCallback(() => {
    if (!isOpen) {
      start();
      return;
    }
    if (isPlaying) {
      setIsPlaying(false);
      setIsYielding(false);
      return;
    }
    const el = containerRef.current;
    if (el) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (reachedEnd || (maxScroll > 0 && el.scrollTop >= maxScroll - 2)) {
        el.scrollTop = 0;
      }
    }
    yieldUntilRef.current = 0;
    loopPauseUntilRef.current = 0;
    setReachedEnd(false);
    setIsYielding(false);
    setIsPlaying(true);
  }, [containerRef, isOpen, isPlaying, reachedEnd, start]);

  const scrollToTopAndPlay = useCallback(() => {
    const el = containerRef.current;
    if (el) {
      el.scrollTo({ top: 0, behavior: 'smooth' });
    }
    yieldUntilRef.current = performance.now() + 550;
    loopPauseUntilRef.current = 0;
    setReachedEnd(false);
    setIsOpen(true);
    setIsPlaying(true);
  }, [containerRef]);

  // Clear reached-end flag when filter/view changes
  useEffect(() => {
    setReachedEnd(false);
    loopPauseUntilRef.current = 0;
  }, [resetKey]);

  // Yield briefly when user manually scrolls via wheel or touch so it never fights their input
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isPlaying || suspended) return;

    const triggerYield = () => {
      yieldUntilRef.current = performance.now() + 1200;
      setIsYielding(true);
      if (yieldTimerRef.current !== null) {
        window.clearTimeout(yieldTimerRef.current);
      }
      yieldTimerRef.current = window.setTimeout(() => {
        setIsYielding(false);
        yieldTimerRef.current = null;
      }, 1250);
    };

    el.addEventListener('wheel', triggerYield, { passive: true });
    el.addEventListener('touchstart', triggerYield, { passive: true });
    return () => {
      el.removeEventListener('wheel', triggerYield);
      el.removeEventListener('touchstart', triggerYield);
      if (yieldTimerRef.current !== null) {
        window.clearTimeout(yieldTimerRef.current);
        yieldTimerRef.current = null;
      }
    };
  }, [containerRef, isPlaying, suspended]);

  // Core requestAnimationFrame scroll loop with sub-pixel accumulator
  useEffect(() => {
    if (!isOpen || !isPlaying || suspended) return;

    let rafId = 0;
    let lastTs = performance.now();
    let carryPx = 0;

    const tick = (now: number) => {
      const dtSec = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const el = containerRef.current;
      if (document.hidden || !el) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Respect temporary manual-scroll yield window
      if (now < yieldUntilRef.current) {
        carryPx = 0;
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const distanceFromBottom = maxScroll - el.scrollTop;

      // Proactively trigger next-page fetch before hitting bottom
      if (
        hasMoreRef.current &&
        !isFetchingMoreRef.current &&
        distanceFromBottom < 800
      ) {
        onReachNearBottomRef.current?.();
      }

      if (maxScroll <= 1) {
        // Nothing scrollable yet (still loading or very few items)
        if (!hasMoreRef.current && !isFetchingMoreRef.current) {
          setReachedEnd(true);
          setIsPlaying(false);
          return;
        }
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      if (distanceFromBottom <= 1.5) {
        // Wait while next page is loading
        if (hasMoreRef.current || isFetchingMoreRef.current) {
          if (!isFetchingMoreRef.current) {
            onReachNearBottomRef.current?.();
          }
          rafId = window.requestAnimationFrame(tick);
          return;
        }

        if (loopRef.current) {
          if (loopPauseUntilRef.current === 0) {
            loopPauseUntilRef.current = now + 950;
          } else if (now >= loopPauseUntilRef.current) {
            el.scrollTop = 0;
            carryPx = 0;
            loopPauseUntilRef.current = 0;
          }
          rafId = window.requestAnimationFrame(tick);
          return;
        }

        // End of feed reached without loop
        setReachedEnd(true);
        setIsPlaying(false);
        return;
      }

      loopPauseUntilRef.current = 0;

      const pxPerSec =
        AUTO_SCROLL_SPEEDS[speedIndexRef.current]?.pxPerSec ?? 85;
      carryPx += pxPerSec * dtSec;
      const wholePx = Math.floor(carryPx);
      if (wholePx >= 1) {
        el.scrollTop = Math.min(maxScroll, el.scrollTop + wholePx);
        carryPx -= wholePx;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [containerRef, isOpen, isPlaying, suspended]);

  // Keyboard shortcuts while Auto Scroll dock is open
  useEffect(() => {
    if (!isOpen || suspended) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
      } else if (event.key === ' ' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        togglePlayPause();
      } else if (event.key === '[' || event.key === '-') {
        event.preventDefault();
        stepSpeed(-1);
      } else if (event.key === ']' || event.key === '=' || event.key === '+') {
        event.preventDefault();
        stepSpeed(1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, stepSpeed, stop, suspended, togglePlayPause]);

  return useMemo(
    () => ({
      isOpen,
      isPlaying,
      reachedEnd,
      isYielding,
      speedIndex,
      speedOption: AUTO_SCROLL_SPEEDS[speedIndex] ?? AUTO_SCROLL_SPEEDS[1],
      loop,
      toggleOpen,
      start,
      stop,
      togglePlayPause,
      setSpeedIndex,
      stepSpeed,
      toggleLoop,
      scrollToTopAndPlay,
    }),
    [
      isOpen,
      isPlaying,
      reachedEnd,
      isYielding,
      speedIndex,
      loop,
      toggleOpen,
      start,
      stop,
      togglePlayPause,
      setSpeedIndex,
      stepSpeed,
      toggleLoop,
      scrollToTopAndPlay,
    ]
  );
}
