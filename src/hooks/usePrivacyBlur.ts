import { useCallback, useEffect, useState } from 'react';

const BLUR_STORAGE_KEY = 'trove_privacy_blur';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function usePrivacyBlur() {
  const [isBlurred, setIsBlurred] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(BLUR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const toggleBlur = useCallback(() => {
    setIsBlurred((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(BLUR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggleBlur();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleBlur]);

  return { isBlurred, setIsBlurred, toggleBlur };
}
