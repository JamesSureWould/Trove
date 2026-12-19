import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Cookie,
  Eye,
  EyeOff,
  FileUp,
  FolderSearch,
  KeyRound,
  Loader2,
  Lock,
  Menu,
  Play,
  Ruler,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatDate } from '@/src/lib/format';
import type { UnitSystem } from '@/src/lib/performerStats';
import { SYNC_INTERVAL_OPTIONS } from '@/src/lib/syncIntervals';
import type {
  AuthPinUpdatePayload,
  AuthStatus,
  CookieFileInfo,
  CookieScope,
  HealthResponse,
  RuntimeSettings,
  RuntimeSettingsUpdatePayload,
  ScanStatusResponse,
  SyncMode,
} from '@/src/types/api';

interface SettingsViewProps {
  health: HealthResponse | undefined;
  runtimeSettings: RuntimeSettings | undefined;
  cookies: CookieFileInfo[];
  scanStatus: ScanStatusResponse | undefined;
  authStatus: AuthStatus | undefined;
  isTriggeringScan: boolean;
  isSavingSettings: boolean;
  isSavingCookie: boolean;
  isTriggeringAutoSync: boolean;
  isUpdatingPin: boolean;
  onScanLibrary: () => void;
  onSaveRuntimeSettings: (payload: RuntimeSettingsUpdatePayload) => Promise<void>;
  onSaveCookieText: (scope: CookieScope, content: string) => Promise<void>;
  onUploadCookieFile: (scope: CookieScope, file: File) => Promise<void>;
  onDeleteCookie: (scope: CookieScope) => Promise<void>;
  onTriggerScheduledSync: () => Promise<void>;
  onUpdatePinLock: (payload: AuthPinUpdatePayload) => Promise<void>;
  onLockNow: () => Promise<void>;
  isBlurred: boolean;
  onToggleBlur: () => void;
  unitSystem: UnitSystem;
  onChangeUnitSystem: (unit: UnitSystem) => void;
  onOpenMobileNav: () => void;
}

const SCOPE_META: Record<
  CookieScope,
  { label: string; description: string }
> = {
  global: {
    label: 'Global Fallback',
    description: 'Used automatically when a platform-specific cookies.txt is not set.',
  },
  instagram: {
    label: 'Instagram',
    description: 'Recommended for profiles, stories, highlights, and reels.',
  },
  tiktok: {
    label: 'TikTok',
    description: 'Session cookies for high-rate profile scraping.',
  },
  twitter: {
    label: 'X / Twitter',
    description: 'Required by X for media timelines and NSFW-flagged accounts.',
  },
  reddit: {
    label: 'Reddit',
    description: 'Helps bypass quarantined/NSFW subreddit gates and rate limits.',
  },
  other: {
    label: 'Other Extractors',
    description: 'Used for Linktree targets and miscellaneous gallery-dl extractors.',
  },
};

const SHORTCUTS = [
  { key: 'B', action: 'Toggle global Privacy Blur across all thumbnails and previews' },
  { key: '← / →', action: 'Navigate previous / next media item inside Lightbox' },
  { key: 'F', action: 'Toggle Favorite on active media item in Lightbox' },
  { key: '1 – 5', action: 'Assign 1 to 5 star rating in Lightbox (0 clears rating)' },
  { key: 'T', action: 'Open quick-tag popover with live tag autocomplete inside Lightbox' },
  { key: 'Delete', action: 'Soft-trash active media item in Lightbox' },
  { key: 'Esc', action: 'Close quick-tag popover or exit Lightbox viewer' },
];

export function SettingsView({
  health,
  runtimeSettings,
  cookies,
  scanStatus,
  authStatus,
  isTriggeringScan,
  isSavingSettings,
  isSavingCookie,
  isTriggeringAutoSync,
  isUpdatingPin,
  onScanLibrary,
  onSaveRuntimeSettings,
  onSaveCookieText,
  onUploadCookieFile,
  onDeleteCookie,
  onTriggerScheduledSync,
  onUpdatePinLock,
  onLockNow,
  isBlurred,
  onToggleBlur,
  unitSystem,
  onChangeUnitSystem,
  onOpenMobileNav,
}: SettingsViewProps) {
  const isScanning = isTriggeringScan || Boolean(scanStatus?.is_running);

  // Runtime downloader settings form state
  const [sleepMin, setSleepMin] = useState('1.5');
  const [sleepMax, setSleepMax] = useState('4.5');
  const [sleepBetweenJobs, setSleepBetweenJobs] = useState('3');
  const [maxConcurrent, setMaxConcurrent] = useState('1');
  const [defaultSyncMode, setDefaultSyncMode] = useState<SyncMode>('unlimited');
  const [maxItems, setMaxItems] = useState('30');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);
  const [autoSyncInterval, setAutoSyncInterval] = useState(360);
  const [globalPhashDedup, setGlobalPhashDedup] = useState(false);
  const [phashThreshold, setPhashThreshold] = useState('6');
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Cookie manager UI state
  const [pasteScope, setPasteScope] = useState<CookieScope | null>(null);
  const [pasteContent, setPasteContent] = useState('');
  const [cookieFeedback, setCookieFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [uploadTargetScope, setUploadTargetScope] = useState<CookieScope>('global');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Optional PIN / Password lock form state
  const [pinFormOpen, setPinFormOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinFeedback, setPinFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!runtimeSettings) return;
    setSleepMin(String(runtimeSettings.sleep_request_min));
    setSleepMax(String(runtimeSettings.sleep_request_max));
    setSleepBetweenJobs(String(runtimeSettings.sleep_between_jobs_sec));
    setMaxConcurrent(String(runtimeSettings.max_concurrent_jobs));
    setDefaultSyncMode(runtimeSettings.default_sync_mode ?? 'unlimited');
    setMaxItems(
      runtimeSettings.max_items_per_sync > 0
        ? String(runtimeSettings.max_items_per_sync)
        : '30'
    );
    setAutoSyncEnabled(runtimeSettings.auto_sync_enabled);
    setAutoSyncInterval(runtimeSettings.auto_sync_interval_minutes);
    setGlobalPhashDedup(runtimeSettings.global_phash_dedup);
    setPhashThreshold(String(runtimeSettings.phash_threshold));
  }, [runtimeSettings]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSettingsFeedback(null);

    const minVal = Number(sleepMin);
    const maxVal = Number(sleepMax);
    const betweenVal = Number(sleepBetweenJobs);
    const concurrentVal = Number(maxConcurrent);
    const maxItemsVal = Number(maxItems);
    const phashVal = Number(phashThreshold);

    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal < 0 || maxVal < minVal) {
      setSettingsFeedback({
        type: 'error',
        text: 'Maximum request sleep must be a valid number greater than or equal to minimum sleep.',
      });
      return;
    }

    if (
      defaultSyncMode !== 'unlimited' &&
      (!Number.isFinite(maxItemsVal) || Math.round(maxItemsVal) < 1)
    ) {
      setSettingsFeedback({
        type: 'error',
        text: 'Default item limit must be at least 1 when using Latest X or Backfill X mode.',
      });
      return;
    }

    try {
      await onSaveRuntimeSettings({
        sleep_request_min: minVal,
        sleep_request_max: maxVal,
        sleep_between_jobs_sec: Number.isFinite(betweenVal) ? Math.max(0, betweenVal) : 3,
        max_concurrent_jobs: Number.isFinite(concurrentVal)
          ? Math.min(4, Math.max(1, Math.round(concurrentVal)))
          : 1,
        default_sync_mode: defaultSyncMode,
        max_items_per_sync:
          defaultSyncMode === 'unlimited'
            ? Number.isFinite(maxItemsVal)
              ? Math.min(50000, Math.max(0, Math.round(maxItemsVal)))
              : 0
            : Math.min(50000, Math.max(1, Math.round(maxItemsVal))),
        auto_sync_enabled: autoSyncEnabled,
        auto_sync_interval_minutes: autoSyncInterval,
        global_phash_dedup: globalPhashDedup,
        phash_threshold: Number.isFinite(phashVal)
          ? Math.min(32, Math.max(0, Math.round(phashVal)))
          : 6,
      });
      setSettingsFeedback({
        type: 'success',
        text: 'Downloader & schedule settings saved.',
      });
    } catch (err) {
      setSettingsFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    }
  };

  const handleTriggerFileUpload = (scope: CookieScope) => {
    setCookieFeedback(null);
    setUploadTargetScope(scope);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCookieFeedback(null);
    try {
      await onUploadCookieFile(uploadTargetScope, file);
      setCookieFeedback({
        type: 'success',
        text: `Saved /config/cookies/${uploadTargetScope}.txt from ${file.name}.`,
      });
    } catch (err) {
      setCookieFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to upload cookie file.',
      });
    }
  };

  const handleSubmitPastedCookies = async (e: FormEvent) => {
    e.preventDefault();
    if (!pasteScope || !pasteContent.trim()) return;
    setCookieFeedback(null);
    try {
      await onSaveCookieText(pasteScope, pasteContent);
      setCookieFeedback({
        type: 'success',
        text: `Saved /config/cookies/${pasteScope}.txt with 0600 permissions.`,
      });
      setPasteScope(null);
      setPasteContent('');
    } catch (err) {
      setCookieFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to parse pasted cookies.',
      });
    }
  };

  const handleDeleteCookieScope = async (scope: CookieScope) => {
    setCookieFeedback(null);
    try {
      await onDeleteCookie(scope);
      setCookieFeedback({
        type: 'success',
        text: `Removed /config/cookies/${scope}.txt.`,
      });
    } catch (err) {
      setCookieFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to remove cookie file.',
      });
    }
  };

  const handleSavePinLock = async (e: FormEvent) => {
    e.preventDefault();
    setPinFeedback(null);
    if (newPin.length < 4) {
      setPinFeedback({
        type: 'error',
        text: 'PIN or password must be at least 4 characters long.',
      });
      return;
    }
    if (newPin !== confirmPin) {
      setPinFeedback({
        type: 'error',
        text: 'Confirmation PIN/password does not match.',
      });
      return;
    }

    try {
      await onUpdatePinLock({
        enabled: true,
        current_secret: authStatus?.enabled && currentPin ? currentPin : undefined,
        new_secret: newPin,
      });
      setPinFeedback({
        type: 'success',
        text: authStatus?.enabled
          ? 'Lock screen PIN/password updated.'
          : 'Lock screen enabled. Your session remains unlocked until locked or expired.',
      });
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      setPinFormOpen(false);
    } catch (err) {
      setPinFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update lock screen.',
      });
    }
  };

  const handleDisablePinLock = async () => {
    setPinFeedback(null);
    try {
      await onUpdatePinLock({
        enabled: false,
        current_secret: currentPin || undefined,
      });
      setPinFeedback({
        type: 'success',
        text: 'PIN/password lock screen disabled.',
      });
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      setPinFormOpen(false);
    } catch (err) {
      setPinFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to disable lock screen.',
      });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-5 backdrop-blur-sm">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation"
          className="lg:hidden rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Menu className="h-4 w-4" />
        </button>
        <h1 className="text-base font-semibold tracking-tight text-zinc-100">
          Settings
        </h1>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,text/plain"
        onChange={handleFileSelected}
        className="hidden"
      />

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-4xl space-y-8">
          {/* Cookie Manager */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs font-medium text-zinc-400">
                  Cookie Manager (Netscape cookies.txt)
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Upload or paste per-platform cookies stored under{' '}
                  <code className="font-mono text-zinc-400">/config/cookies/</code> with
                  restricted permissions. Raw session tokens are never sent back to the browser.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-500">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>0600 file mode</span>
              </span>
            </div>

            {cookieFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-xs ${
                  cookieFeedback.type === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                {cookieFeedback.text}
              </div>
            )}

            <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-900/40">
              {cookies.map((cookie) => {
                const meta = SCOPE_META[cookie.scope];
                const isEditingPaste = pasteScope === cookie.scope;

                return (
                  <div key={cookie.scope} className="px-5 py-4 space-y-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <Cookie className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                          <span className="font-semibold text-zinc-100">
                            {meta.label}
                          </span>
                          <span aria-hidden="true" className="text-zinc-600">
                            ·
                          </span>
                          <code className="font-mono text-[11px] text-zinc-400">
                            {cookie.filename}
                          </code>
                          {cookie.exists && (
                            <>
                              <span aria-hidden="true" className="text-zinc-600">
                                ·
                              </span>
                              <span
                                className={`font-mono text-[11px] tabular-nums ${
                                  cookie.has_expired_entries
                                    ? 'text-amber-300'
                                    : 'text-emerald-400'
                                }`}
                              >
                                {cookie.cookie_count}{' '}
                                {cookie.cookie_count === 1 ? 'entry' : 'entries'}
                              </span>
                              <span aria-hidden="true" className="text-zinc-600">
                                ·
                              </span>
                              <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                                {formatBytes(cookie.file_size)}
                              </span>
                            </>
                          )}
                        </div>

                        <p className="text-xs text-zinc-500">{meta.description}</p>

                        {cookie.exists ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-zinc-400">
                            {cookie.domains.length > 0 && (
                              <span className="font-mono text-zinc-400 truncate max-w-md">
                                Domains: {cookie.domains.slice(0, 4).join(', ')}
                                {cookie.domains.length > 4
                                  ? ` +${cookie.domains.length - 4}`
                                  : ''}
                              </span>
                            )}
                            {cookie.updated_at && (
                              <span className="text-zinc-500">
                                Updated {formatDate(cookie.updated_at)}
                              </span>
                            )}
                            {cookie.has_expired_entries && (
                              <span className="inline-flex items-center gap-1 text-amber-300">
                                <AlertTriangle className="h-3 w-3" />
                                <span>
                                  {cookie.expired_count} expired cookie
                                  {cookie.expired_count === 1 ? '' : 's'} detected
                                </span>
                              </span>
                            )}
                          </div>
                        ) : (
                          <p className="text-[11px] text-zinc-600">
                            Not configured
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isSavingCookie}
                          onClick={() => handleTriggerFileUpload(cookie.scope)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                        >
                          <FileUp className="h-3.5 w-3.5" />
                          <span>Upload</span>
                        </button>

                        <button
                          type="button"
                          disabled={isSavingCookie}
                          onClick={() => {
                            setCookieFeedback(null);
                            if (isEditingPaste) {
                              setPasteScope(null);
                              setPasteContent('');
                            } else {
                              setPasteScope(cookie.scope);
                              setPasteContent('');
                            }
                          }}
                          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                            isEditingPaste
                              ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                              : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                          }`}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          <span>{isEditingPaste ? 'Close' : 'Paste'}</span>
                        </button>

                        {cookie.exists && (
                          <button
                            type="button"
                            disabled={isSavingCookie}
                            onClick={() => handleDeleteCookieScope(cookie.scope)}
                            aria-label={`Delete ${cookie.filename}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-rose-500/40 hover:text-rose-400 disabled:opacity-50 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditingPaste && (
                      <form
                        onSubmit={handleSubmitPastedCookies}
                        className="space-y-2.5 border-t border-zinc-800/70 pt-3"
                      >
                        <label className="block text-[11px] font-medium text-zinc-400">
                          Paste Netscape HTTP Cookie File contents for{' '}
                          <code className="font-mono text-zinc-200">{cookie.filename}</code>
                        </label>
                        <textarea
                          rows={6}
                          required
                          value={pasteContent}
                          onChange={(e) => setPasteContent(e.target.value)}
                          placeholder={
                            '# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t1893456000\tsessionid\t...'
                          }
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                        />
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-[11px] text-zinc-500">
                            Export using a browser extension like “Get cookies.txt LOCALLY”.
                          </span>
                          <button
                            type="submit"
                            disabled={isSavingCookie || !pasteContent.trim()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
                          >
                            {isSavingCookie ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>Save {cookie.filename}</span>
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Rate Limits & Scheduled Incremental Sync */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs font-medium text-zinc-400">
                  gallery-dl Rate Limits &amp; Scheduled Incremental Sync
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Controls randomized request sleeps (<code className="font-mono">--sleep-request</code>),
                  concurrency, and automated incremental archive runs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void onTriggerScheduledSync()}
                disabled={isTriggeringAutoSync}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
              >
                {isTriggeringAutoSync ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 text-rose-400" />
                )}
                <span>Run Auto-Sync Now</span>
              </button>
            </div>

            <form
              onSubmit={handleSaveSettings}
              className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5 space-y-5"
            >
              {settingsFeedback && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    settingsFeedback.type === 'error'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  }`}
                >
                  {settingsFeedback.text}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="sleep-min"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Min Request Sleep (sec)
                  </label>
                  <input
                    id="sleep-min"
                    type="number"
                    step="0.5"
                    min="0"
                    max="60"
                    value={sleepMin}
                    onChange={(e) => setSleepMin(e.target.value)}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sleep-max"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Max Request Sleep (sec)
                  </label>
                  <input
                    id="sleep-max"
                    type="number"
                    step="0.5"
                    min="0"
                    max="120"
                    value={sleepMax}
                    onChange={(e) => setSleepMax(e.target.value)}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sleep-between"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Cooldown Between Jobs (sec)
                  </label>
                  <input
                    id="sleep-between"
                    type="number"
                    step="1"
                    min="0"
                    max="300"
                    value={sleepBetweenJobs}
                    onChange={(e) => setSleepBetweenJobs(e.target.value)}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="max-concurrent"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Max Concurrent Jobs
                  </label>
                  <select
                    id="max-concurrent"
                    value={maxConcurrent}
                    onChange={(e) => setMaxConcurrent(e.target.value)}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
                  >
                    <option value="1">1 (Recommended — safest rate limit)</option>
                    <option value="2">2 concurrent workers</option>
                    <option value="3">3 concurrent workers</option>
                    <option value="4">4 concurrent workers</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="phash-threshold"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    pHash Match Threshold (Hamming)
                  </label>
                  <input
                    id="phash-threshold"
                    type="number"
                    min="0"
                    max="32"
                    value={phashThreshold}
                    onChange={(e) => setPhashThreshold(e.target.value)}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Default Sync Mode & Item Limit */}
              <div className="space-y-3 border-t border-zinc-800/70 pt-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="default-sync-mode"
                      className="block text-xs font-medium text-zinc-300"
                    >
                      Default Sync Mode
                    </label>
                    <select
                      id="default-sync-mode"
                      value={defaultSyncMode}
                      onChange={(e) => {
                        const nextMode = e.target.value as SyncMode;
                        setDefaultSyncMode(nextMode);
                        if (nextMode !== 'unlimited') {
                          const parsed = Number(maxItems);
                          if (!Number.isFinite(parsed) || parsed <= 0) {
                            setMaxItems('30');
                          }
                        }
                      }}
                      className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
                    >
                      <option value="unlimited">Unlimited — Sync entire feed</option>
                      <option value="latest">Latest X — Check only newest X items</option>
                      <option value="backfill">Backfill X — Download next X unseen items</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="max-items"
                      className="block text-xs font-medium text-zinc-300"
                    >
                      {defaultSyncMode === 'backfill'
                        ? 'Default Backfill Batch Size (new items)'
                        : defaultSyncMode === 'latest'
                          ? 'Default Latest Window (newest items)'
                          : 'Default Item Limit (unused in Unlimited)'}
                    </label>
                    <input
                      id="max-items"
                      type="number"
                      min={defaultSyncMode === 'unlimited' ? 0 : 1}
                      max="50000"
                      step="10"
                      disabled={defaultSyncMode === 'unlimited'}
                      value={defaultSyncMode === 'unlimited' ? '' : maxItems}
                      placeholder={defaultSyncMode === 'unlimited' ? 'All items (Unlimited)' : '30'}
                      onChange={(e) => setMaxItems(e.target.value)}
                      className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 font-mono text-xs tabular-nums text-zinc-100 placeholder:text-zinc-600 disabled:opacity-50 focus:border-zinc-600 focus:outline-none"
                    />
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed text-zinc-500">
                  {defaultSyncMode === 'latest' ? (
                    <>
                      <span className="font-medium text-amber-300">Latest X</span> inspects only
                      the newest{' '}
                      <span className="font-mono text-zinc-300">{maxItems || '30'}</span> feed
                      items (including already-archived posts). Ideal for fast catch-up checks
                      without scrolling deep into older history. Used by both default manual syncs
                      and scheduled Auto-Sync.
                    </>
                  ) : defaultSyncMode === 'backfill' ? (
                    <>
                      <span className="font-medium text-sky-300">Backfill X</span> skips past
                      already-archived posts and stops cleanly after downloading{' '}
                      <span className="font-mono text-zinc-300">{maxItems || '30'}</span>{' '}
                      brand-new files, then ingests them normally. Great for steadily archiving
                      long-running feeds in safe batches. Used by both default manual syncs and
                      scheduled Auto-Sync.
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-zinc-300">Unlimited</span> runs until the
                      entire feed completes (still skipping items already in the SQLite archive).
                      Used by both default manual syncs and scheduled Auto-Sync, and can be
                      overridden per run on Jobs or Performer Sources.
                    </>
                  )}
                </p>
              </div>

              {/* Scheduled Auto-Sync Row */}
              <div className="grid grid-cols-1 gap-4 border-t border-zinc-800/70 pt-4 sm:grid-cols-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-zinc-200">
                      Scheduled Incremental Auto-Sync
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      Automatically queues tracked sources with Auto-Sync enabled using
                      per-source SQLite archives.
                    </p>
                    {runtimeSettings?.next_auto_sync_at && autoSyncEnabled && (
                      <p className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400">
                        <Clock className="h-3 w-3" />
                        <span>Next check: {formatDate(runtimeSettings.next_auto_sync_at)}</span>
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoSyncEnabled}
                    onClick={() => setAutoSyncEnabled((v) => !v)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors shrink-0 ${
                      autoSyncEnabled
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                    }`}
                  >
                    {autoSyncEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="auto-sync-interval"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Default Sync Interval
                  </label>
                  <select
                    id="auto-sync-interval"
                    value={autoSyncInterval}
                    onChange={(e) => setAutoSyncInterval(Number(e.target.value))}
                    disabled={!autoSyncEnabled}
                    className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 disabled:opacity-50 focus:border-zinc-600 focus:outline-none"
                  >
                    {SYNC_INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.minutes} value={opt.minutes}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-zinc-500">
                    Can be overridden individually per source on each performer’s Sources tab.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800/70 pt-4">
                <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={globalPhashDedup}
                    onChange={(e) => setGlobalPhashDedup(e.target.checked)}
                    className="accent-rose-600"
                  />
                  <span>Enable global cross-performer pHash deduplication</span>
                </label>

                <button
                  type="submit"
                  disabled={isSavingSettings}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
                >
                  {isSavingSettings ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>Save Settings</span>
                </button>
              </div>
            </form>
          </section>

          {/* Local Library Scanner */}
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-zinc-400">
              Local Library Scanner
            </h2>
            <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium text-zinc-100">
                    Scan{' '}
                    <code className="font-mono text-zinc-300">
                      /media/&lt;Performer&gt;/&lt;Platform&gt;/
                    </code>
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Registers existing files into SQLite, computes SHA-256 and pHash, and
                    generates WebP thumbnails in{' '}
                    <code className="font-mono text-zinc-400">/config/thumbs</code>.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={onScanLibrary}
                  disabled={isScanning}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 text-xs font-medium text-zinc-100 hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isScanning ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Scanning…</span>
                    </>
                  ) : (
                    <>
                      <FolderSearch className="h-3.5 w-3.5 text-rose-400" />
                      <span>Scan /media Now</span>
                    </>
                  )}
                </button>
              </div>

              {scanStatus && (
                <div className="grid grid-cols-2 gap-4 border-t border-zinc-800/70 pt-3.5 text-xs sm:grid-cols-4">
                  <div>
                    <p className="text-zinc-500">Scanned</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                      {scanStatus.files_scanned}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Added</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                      {scanStatus.files_added}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Thumbs Built</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                      {scanStatus.thumbs_generated}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Last Scan</p>
                    <p className="mt-0.5 text-xs font-medium text-zinc-300">
                      {scanStatus.is_running
                        ? 'In progress'
                        : formatDate(scanStatus.finished_at)}
                    </p>
                  </div>
                </div>
              )}

              {scanStatus?.current_file && (
                <p className="truncate font-mono text-[11px] text-zinc-500">
                  Processing: {scanStatus.current_file}
                </p>
              )}
            </div>
          </section>

          {/* Privacy & Display */}
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-zinc-400">Privacy &amp; Display</h2>

            <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-900/40">
              {/* Global Privacy Blur */}
              <div className="flex items-center justify-between gap-4 px-5 py-4">
                <div>
                  <p className="text-sm font-medium text-zinc-100">Global Privacy Blur</p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Instantly blurs all media thumbnails, avatars, and lightbox previews. Press{' '}
                    <kbd className="rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                      B
                    </kbd>{' '}
                    at any time.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleBlur}
                  aria-pressed={isBlurred}
                  className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors shrink-0 ${
                    isBlurred
                      ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  {isBlurred ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  <span>{isBlurred ? 'Enabled' : 'Disabled'}</span>
                </button>
              </div>

              {/* Measurement Units (Metric vs Imperial) */}
              <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <Ruler className="h-3.5 w-3.5 text-zinc-400" />
                    <p className="text-sm font-medium text-zinc-100">Measurement Units</p>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Choose how performer height, weight, and body measurements display
                    (values are stored standardized in metric).
                  </p>
                </div>

                <div
                  role="group"
                  aria-label="Measurement unit system"
                  className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 shrink-0"
                >
                  <button
                    type="button"
                    aria-pressed={unitSystem === 'metric'}
                    onClick={() => onChangeUnitSystem('metric')}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      unitSystem === 'metric'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Metric (cm, kg)
                  </button>
                  <button
                    type="button"
                    aria-pressed={unitSystem === 'imperial'}
                    onClick={() => onChangeUnitSystem('imperial')}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      unitSystem === 'imperial'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Imperial (ft/in, lbs)
                  </button>
                </div>
              </div>

              {/* Optional PIN / Password Lock Screen */}
              <div className="px-5 py-4 space-y-3.5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <Lock className="h-3.5 w-3.5 text-zinc-400" />
                      <p className="text-sm font-medium text-zinc-100">
                        PIN / Password Lock Screen
                      </p>
                      <span
                        className={`font-mono text-[11px] ${
                          authStatus?.enabled ? 'text-emerald-400' : 'text-zinc-500'
                        }`}
                      >
                        · {authStatus?.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      Require a PIN or password before viewing performers, media files, or
                      API endpoints. Stored hashed with scrypt and enforced via HttpOnly
                      session cookies.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {authStatus?.enabled && (
                      <button
                        type="button"
                        disabled={isUpdatingPin}
                        onClick={() => void onLockNow()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                      >
                        <Lock className="h-3.5 w-3.5 text-rose-400" />
                        <span>Lock Now</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isUpdatingPin}
                      onClick={() => {
                        setPinFeedback(null);
                        setPinFormOpen((prev) => !prev);
                      }}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                        pinFormOpen
                          ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                      }`}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>
                        {pinFormOpen
                          ? 'Cancel'
                          : authStatus?.enabled
                            ? 'Change PIN'
                            : 'Enable Lock'}
                      </span>
                    </button>

                    {authStatus?.enabled && (
                      <button
                        type="button"
                        disabled={isUpdatingPin}
                        onClick={() => void handleDisablePinLock()}
                        className="inline-flex h-8 items-center rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50 transition-colors"
                      >
                        Disable
                      </button>
                    )}
                  </div>
                </div>

                {pinFeedback && (
                  <div
                    className={`rounded-lg border px-3.5 py-2 text-xs ${
                      pinFeedback.type === 'error'
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {pinFeedback.text}
                  </div>
                )}

                {pinFormOpen && (
                  <form
                    onSubmit={handleSavePinLock}
                    className="grid grid-cols-1 gap-3 border-t border-zinc-800/70 pt-3.5 sm:grid-cols-3"
                  >
                    {authStatus?.enabled && (
                      <div className="space-y-1">
                        <label
                          htmlFor="current-pin"
                          className="block text-[11px] font-medium text-zinc-400"
                        >
                          Current PIN / Password
                        </label>
                        <input
                          id="current-pin"
                          type="password"
                          value={currentPin}
                          onChange={(e) => setCurrentPin(e.target.value)}
                          placeholder="Optional while unlocked"
                          className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                        />
                      </div>
                    )}

                    <div className="space-y-1">
                      <label
                        htmlFor="new-pin"
                        className="block text-[11px] font-medium text-zinc-400"
                      >
                        New PIN / Password (min 4 chars)
                      </label>
                      <input
                        id="new-pin"
                        type="password"
                        required
                        minLength={4}
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value)}
                        placeholder="e.g. 4829 or passphrase"
                        className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="confirm-pin"
                        className="block text-[11px] font-medium text-zinc-400"
                      >
                        Confirm PIN / Password
                      </label>
                      <input
                        id="confirm-pin"
                        type="password"
                        required
                        minLength={4}
                        value={confirmPin}
                        onChange={(e) => setConfirmPin(e.target.value)}
                        placeholder="Repeat PIN or password"
                        className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                      />
                    </div>

                    <div className="sm:col-span-3 flex justify-end">
                      <button
                        type="submit"
                        disabled={isUpdatingPin || !newPin || !confirmPin}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
                      >
                        {isUpdatingPin ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {authStatus?.enabled ? 'Update Lock Screen' : 'Enable Lock Screen'}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </section>

          {/* Unraid Storage & Runtime Configuration */}
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-zinc-400">
              Unraid Volumes &amp; Runtime Environment
            </h2>
            <dl className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-900/40 text-xs">
              <div className="flex items-center justify-between px-5 py-3.5">
                <dt className="text-zinc-400">Config Volume</dt>
                <dd className="font-mono text-zinc-200">
                  {health?.config_dir ?? '/config'}
                </dd>
              </div>
              <div className="flex items-center justify-between px-5 py-3.5">
                <dt className="text-zinc-400">Downloads / Temp Volume</dt>
                <dd className="font-mono text-zinc-200">
                  {health?.downloads_dir ?? '/downloads'}
                </dd>
              </div>
              <div className="flex items-center justify-between px-5 py-3.5">
                <dt className="text-zinc-400">Media Volume</dt>
                <dd className="font-mono text-zinc-200">
                  {health?.media_dir ?? '/media'}
                </dd>
              </div>
              <div className="flex items-center justify-between px-5 py-3.5">
                <dt className="text-zinc-400">SQLite Journal Mode</dt>
                <dd className="font-mono text-zinc-200">
                  {health?.database_wal ? 'WAL' : 'Standard'}
                </dd>
              </div>
              <div className="flex items-center justify-between px-5 py-3.5">
                <dt className="text-zinc-400">gallery-dl Binary</dt>
                <dd className="font-mono text-zinc-200">
                  {runtimeSettings?.gallery_dl_available === false
                    ? 'Not found in PATH'
                    : 'Ready'}
                </dd>
              </div>
            </dl>
          </section>

          {/* Keyboard Shortcuts Reference */}
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-zinc-400">Keyboard Shortcuts</h2>
            <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-900/40">
              {SHORTCUTS.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-4 px-5 py-3"
                >
                  <span className="text-xs text-zinc-300">{item.action}</span>
                  <kbd className="rounded border border-zinc-700/90 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-300 shrink-0">
                    {item.key}
                  </kbd>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
