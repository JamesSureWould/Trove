import { useEffect } from 'react';

interface LightboxShortcutHandlers {
  enabled: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onToggleFavorite: () => void;
  onRate: (rating: number) => void;
  onFocusTagInput: () => void;
  onTrash: () => void;
  onToggleAutoPlay?: () => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function useLightboxShortcuts({
  enabled,
  onPrev,
  onNext,
  onClose,
  onToggleFavorite,
  onRate,
  onFocusTagInput,
  onTrash,
  onToggleAutoPlay,
}: LightboxShortcutHandlers) {
  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (isEditableElement(event.target)) return;

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onPrev();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNext();
      } else if (event.key.toLowerCase() === 'a' && onToggleAutoPlay) {
        event.preventDefault();
        onToggleAutoPlay();
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        onToggleFavorite();
      } else if (event.key.toLowerCase() === 't') {
        event.preventDefault();
        onFocusTagInput();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        onTrash();
      } else if (/^[0-5]$/.test(event.key)) {
        event.preventDefault();
        onRate(Number(event.key));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    enabled,
    onClose,
    onFocusTagInput,
    onNext,
    onPrev,
    onRate,
    onToggleAutoPlay,
    onToggleFavorite,
    onTrash,
  ]);
}
