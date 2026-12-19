import type { SyncMode, SyncRunOptions } from '@/src/types/api';

export type SyncModeChoice = 'default' | SyncMode;

export const SYNC_COUNT_PRESETS = ['10', '30', '50', '100'] as const;

export function formatSyncModeLabel(
  mode?: SyncMode | null,
  maxItems?: number | null
): string {
  if (mode === 'backfill' && maxItems && maxItems > 0) {
    return `Backfill ${maxItems}`;
  }
  if (mode === 'latest' && maxItems && maxItems > 0) {
    return `Latest ${maxItems}`;
  }
  if (mode === 'unlimited') {
    return 'Unlimited';
  }
  if (maxItems && maxItems > 0) {
    return `Latest ${maxItems}`;
  }
  return 'Unlimited';
}

export function resolveSyncRunOptions(
  modeChoice: SyncModeChoice,
  countPreset: string,
  customCount: string
): SyncRunOptions | undefined {
  if (modeChoice === 'default') return undefined;
  if (modeChoice === 'unlimited') {
    return { syncMode: 'unlimited', maxItems: 0 };
  }
  const raw = countPreset === 'custom' ? customCount : countPreset;
  const parsed = Number.parseInt(raw, 10);
  const clamped = Number.isFinite(parsed) && parsed > 0 ? Math.min(50000, parsed) : 30;
  return { syncMode: modeChoice, maxItems: clamped };
}

interface SyncModeSelectorProps {
  modeChoice: SyncModeChoice;
  countPreset: string;
  customCount: string;
  defaultSyncMode: SyncMode;
  defaultMaxItemsPerSync: number;
  onModeChange: (mode: SyncModeChoice) => void;
  onCountPresetChange: (preset: string) => void;
  onCustomCountChange: (value: string) => void;
  ariaLabel?: string;
}

export function SyncModeSelector({
  modeChoice,
  countPreset,
  customCount,
  defaultSyncMode,
  defaultMaxItemsPerSync,
  onModeChange,
  onCountPresetChange,
  onCustomCountChange,
  ariaLabel = 'Sync mode for this run',
}: SyncModeSelectorProps) {
  const defaultLabel = formatSyncModeLabel(
    defaultSyncMode,
    defaultSyncMode === 'unlimited' ? null : defaultMaxItemsPerSync
  );
  const needsCount = modeChoice === 'latest' || modeChoice === 'backfill';

  const modeToneClass =
    modeChoice === 'backfill'
      ? 'border-sky-500/40 text-sky-200'
      : modeChoice === 'latest'
        ? 'border-amber-500/40 text-amber-200'
        : 'border-zinc-800 text-zinc-200';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label={ariaLabel}
        value={modeChoice}
        onChange={(e) => onModeChange(e.target.value as SyncModeChoice)}
        className={`h-8 rounded-lg border bg-zinc-900 px-2.5 text-xs focus:border-zinc-600 focus:outline-none ${modeToneClass}`}
      >
        <option value="default">Default ({defaultLabel})</option>
        <option value="latest">Latest X</option>
        <option value="backfill">Backfill X</option>
        <option value="unlimited">Unlimited</option>
      </select>

      {needsCount && (
        <>
          <select
            aria-label="Item count for this run"
            value={countPreset}
            onChange={(e) => onCountPresetChange(e.target.value)}
            className="h-8 rounded-lg border border-zinc-800 bg-zinc-900 px-2 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
          >
            {SYNC_COUNT_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {preset} {modeChoice === 'backfill' ? 'new' : 'items'}
              </option>
            ))}
            <option value="custom">Custom…</option>
          </select>

          {countPreset === 'custom' && (
            <input
              type="number"
              min={1}
              max={50000}
              value={customCount}
              onChange={(e) => onCustomCountChange(e.target.value)}
              aria-label="Custom item count"
              placeholder="30"
              className="h-8 w-20 rounded-lg border border-zinc-800 bg-zinc-900 px-2 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-600 focus:outline-none"
            />
          )}
        </>
      )}
    </div>
  );
}
