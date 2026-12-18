import { FormEvent, useEffect, useState } from 'react';
import { FolderOutput, Loader2, X } from 'lucide-react';
import { isSafeHttpUrl } from '@/src/lib/format';
import {
  SOURCE_OVERRIDE_PRESETS,
  autoDetectFolderForPlatform,
  sanitizeSourceFolderClient,
} from '@/src/lib/sourceFolders';
import {
  SYNC_INTERVAL_OPTIONS,
  formatSyncIntervalShort,
} from '@/src/lib/syncIntervals';
import type {
  PlatformType,
  TrackedSource,
  TrackedSourceCreatePayload,
  TrackedSourceUpdatePayload,
} from '@/src/types/api';

type FolderMode = 'auto' | 'preset' | 'custom';

interface TrackedSourceModalProps {
  open: boolean;
  performerName: string;
  defaultSyncIntervalMinutes: number;
  initialSource?: TrackedSource | null;
  onClose: () => void;
  onSubmitCreate: (payload: TrackedSourceCreatePayload) => Promise<void>;
  onSubmitUpdate: (
    sourceId: number,
    payload: TrackedSourceUpdatePayload
  ) => Promise<void>;
}

const PRESET_SET = new Set<string>(SOURCE_OVERRIDE_PRESETS);

export function TrackedSourceModal({
  open,
  performerName,
  defaultSyncIntervalMinutes,
  initialSource = null,
  onClose,
  onSubmitCreate,
  onSubmitUpdate,
}: TrackedSourceModalProps) {
  const isEditing = Boolean(initialSource);

  const [platform, setPlatform] = useState<PlatformType>('instagram');
  const [url, setUrl] = useState('');
  const [handle, setHandle] = useState('');
  const [scheduleValue, setScheduleValue] = useState<string>('default');
  const [folderMode, setFolderMode] = useState<FolderMode>('auto');
  const [selectedPreset, setSelectedPreset] = useState<string>('Instagram');
  const [customFolder, setCustomFolder] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (initialSource) {
      setPlatform(initialSource.platform);
      setUrl(initialSource.url);
      setHandle(initialSource.handle ?? '');
      if (!initialSource.auto_sync_enabled) {
        setScheduleValue('manual');
      } else if (initialSource.sync_interval_minutes != null) {
        setScheduleValue(String(initialSource.sync_interval_minutes));
      } else {
        setScheduleValue('default');
      }

      const rawOverride = initialSource.source_override?.trim() || null;
      if (!rawOverride) {
        setFolderMode('auto');
        setSelectedPreset('Instagram');
        setCustomFolder('');
      } else if (PRESET_SET.has(rawOverride)) {
        setFolderMode('preset');
        setSelectedPreset(rawOverride);
        setCustomFolder('');
      } else {
        setFolderMode('custom');
        setCustomFolder(rawOverride);
      }
    } else {
      setPlatform('instagram');
      setUrl('');
      setHandle('');
      setScheduleValue('default');
      setFolderMode('auto');
      setSelectedPreset('Instagram');
      setCustomFolder('');
    }
  }, [initialSource, open]);

  if (!open) return null;

  const resolvedOverride: string | null =
    folderMode === 'auto'
      ? null
      : folderMode === 'preset'
        ? selectedPreset
        : sanitizeSourceFolderClient(customFolder) || null;

  const previewFolder =
    resolvedOverride ?? autoDetectFolderForPlatform(platform);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedUrl = url.trim();
    if (!isSafeHttpUrl(cleanedUrl)) {
      setError('Enter a valid https:// or http:// source URL.');
      return;
    }

    if (folderMode === 'custom' && !sanitizeSourceFolderClient(customFolder)) {
      setError(
        'Enter a custom destination folder name (e.g., Patreon, Snapchat) or choose a preset.'
      );
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      const isManual = scheduleValue === 'manual';
      const customMinutes =
        scheduleValue === 'manual' || scheduleValue === 'default'
          ? null
          : Number(scheduleValue);

      if (initialSource) {
        await onSubmitUpdate(initialSource.id, {
          platform,
          url: cleanedUrl,
          handle: handle.trim() || null,
          auto_sync_enabled: !isManual,
          sync_interval_minutes: customMinutes,
          source_override: resolvedOverride,
        });
      } else {
        await onSubmitCreate({
          platform,
          url: cleanedUrl,
          handle: handle.trim() || null,
          is_active: true,
          auto_sync_enabled: !isManual,
          sync_interval_minutes: customMinutes,
          source_override: resolvedOverride,
        });
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save tracked source.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tracked-source-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="min-w-0">
            <h2
              id="tracked-source-modal-title"
              className="text-base font-semibold text-zinc-100"
            >
              {isEditing ? 'Edit Tracked Source' : 'Add Tracked Source'}
            </h2>
            <p className="mt-0.5 truncate text-xs text-zinc-400">
              {performerName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* Platform & Handle */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="ts-platform"
                className="mb-1.5 block text-xs font-medium text-zinc-300"
              >
                Platform Extractor
              </label>
              <select
                id="ts-platform"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as PlatformType)}
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
              >
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
                <option value="twitter">X / Twitter</option>
                <option value="reddit">Reddit</option>
                <option value="other">OnlyFans / Fansly / Other</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="ts-handle"
                className="mb-1.5 block text-xs font-medium text-zinc-300"
              >
                Handle or Label
              </label>
              <input
                id="ts-handle"
                type="text"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="@username or r/subreddit"
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </div>
          </div>

          {/* URL */}
          <div>
            <label
              htmlFor="ts-url"
              className="mb-1.5 block text-xs font-medium text-zinc-300"
            >
              Source URL <span className="text-rose-500">*</span>
            </label>
            <input
              id="ts-url"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.instagram.com/username/"
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
          </div>

          {/* Destination Source Folder */}
          <div className="space-y-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <FolderOutput className="h-3.5 w-3.5 text-rose-400" />
                <span>Destination Source Folder</span>
              </div>
              <span className="font-mono text-[11px] text-zinc-400">
                /media/{performerName}/
                <span className="text-zinc-100">{previewFolder}</span>/
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setFolderMode('auto')}
                aria-pressed={folderMode === 'auto'}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  folderMode === 'auto'
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                Auto-Detect
              </button>

              {SOURCE_OVERRIDE_PRESETS.map((preset) => {
                const active =
                  folderMode === 'preset' && selectedPreset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setFolderMode('preset');
                      setSelectedPreset(preset);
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
                onClick={() => setFolderMode('custom')}
                aria-pressed={folderMode === 'custom'}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  folderMode === 'custom'
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                Custom
              </button>
            </div>

            {folderMode === 'custom' && (
              <div className="pt-1">
                <input
                  type="text"
                  value={customFolder}
                  onChange={(e) => setCustomFolder(e.target.value)}
                  placeholder="e.g., Patreon, Snapchat, Passes, VIP..."
                  maxLength={128}
                  autoFocus
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-500/60 focus:outline-none"
                />
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-zinc-500">
              {folderMode === 'auto'
                ? 'Auto-Detect routes Instagram, TikTok, and X natively, inherits the primary folder for deduplicated reposts, and falls back to Gallery.'
                : 'Manual override always takes priority during gallery-dl runs and ingest—ideal for Coomer, Reddit, or Bunkr mirrors of OnlyFans/Fansly sets.'}
            </p>
          </div>

          {/* Schedule */}
          <div>
            <label
              htmlFor="ts-schedule"
              className="mb-1.5 block text-xs font-medium text-zinc-300"
            >
              Auto-Sync Schedule
            </label>
            <select
              id="ts-schedule"
              value={scheduleValue}
              onChange={(e) => setScheduleValue(e.target.value)}
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
            >
              <option value="manual">Manual only</option>
              <option value="default">
                Global default ({formatSyncIntervalShort(defaultSyncIntervalMinutes)})
              </option>
              {SYNC_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.minutes} value={String(opt.minutes)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 border-t border-zinc-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !url.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{isEditing ? 'Save Source' : 'Add Source'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
