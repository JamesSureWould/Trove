import { FormEvent, useEffect, useState } from 'react';
import { CheckSquare, FolderOutput, Loader2, X } from 'lucide-react';
import {
  MOVE_SOURCE_PRESETS,
  sanitizeSourceFolderClient,
} from '@/src/lib/sourceFolders';

interface BulkActionToolbarProps {
  selectedCount: number;
  totalVisibleCount: number;
  isMoving: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onMoveSourceFolder: (sourceFolder: string) => Promise<void>;
}

export function BulkActionToolbar({
  selectedCount,
  totalVisibleCount,
  isMoving,
  onSelectAll,
  onClearSelection,
  onMoveSourceFolder,
}: BulkActionToolbarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<string>('OnlyFans');
  const [customInput, setCustomInput] = useState('');
  const [useCustom, setUseCustom] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedCount === 0) {
      setPickerOpen(false);
      setError(null);
    }
  }, [selectedCount]);

  if (selectedCount === 0) return null;

  const targetFolder = useCustom
    ? sanitizeSourceFolderClient(customInput)
    : selectedFolder;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetFolder) {
      setError('Enter a valid destination folder name.');
      return;
    }
    setError(null);
    try {
      await onMoveSourceFolder(targetFolder);
      setPickerOpen(false);
      setCustomInput('');
      setUseCustom(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to move selected files.'
      );
    }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
      <div className="pointer-events-auto relative flex flex-col items-center">
        {pickerOpen && (
          <form
            onSubmit={handleSubmit}
            className="mb-2.5 w-[min(92vw,420px)] rounded-xl border border-zinc-800 bg-zinc-950/95 p-4 shadow-2xl backdrop-blur-md space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                <FolderOutput className="h-3.5 w-3.5 text-rose-400" />
                <span>
                  Move {selectedCount} {selectedCount === 1 ? 'file' : 'files'} to
                  source folder
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                aria-label="Close folder picker"
                className="rounded p-1 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200 transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {error && (
              <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                {error}
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {MOVE_SOURCE_PRESETS.map((preset) => {
                const active = !useCustom && selectedFolder === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setUseCustom(false);
                      setSelectedFolder(preset);
                    }}
                    aria-pressed={active}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setUseCustom(true)}
                aria-pressed={useCustom}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  useCustom
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                Custom
              </button>
            </div>

            {useCustom && (
              <input
                type="text"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder="Custom folder name (e.g., VIP, Passes)..."
                maxLength={128}
                autoFocus
                className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-500/60 focus:outline-none"
              />
            )}

            <div className="flex items-center justify-between gap-2 border-t border-zinc-800/80 pt-2.5">
              <span className="truncate font-mono text-[11px] text-zinc-500">
                /media/&lt;Performer&gt;/{targetFolder || '…'}/
              </span>
              <button
                type="submit"
                disabled={isMoving || !targetFolder}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors shrink-0"
              >
                {isMoving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  Move {selectedCount} {selectedCount === 1 ? 'File' : 'Files'}
                </span>
              </button>
            </div>
          </form>
        )}

        <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/95 px-3.5 py-2 shadow-2xl backdrop-blur-md">
          <div className="flex items-center gap-2 pr-1 text-xs font-medium text-zinc-200">
            <CheckSquare className="h-4 w-4 text-rose-400" />
            <span className="font-mono tabular-nums">
              {selectedCount} selected
            </span>
          </div>

          <span aria-hidden="true" className="h-4 w-px bg-zinc-800" />

          {selectedCount < totalVisibleCount && (
            <button
              type="button"
              onClick={onSelectAll}
              className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors whitespace-nowrap"
            >
              Select All ({totalVisibleCount})
            </button>
          )}

          <button
            type="button"
            onClick={() => setPickerOpen((prev) => !prev)}
            disabled={isMoving}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            {isMoving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderOutput className="h-3.5 w-3.5" />
            )}
            <span>Change Source Folder</span>
          </button>

          <button
            type="button"
            onClick={onClearSelection}
            aria-label="Clear selection"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
