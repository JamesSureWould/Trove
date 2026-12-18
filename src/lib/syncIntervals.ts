export interface SyncIntervalOption {
  label: string;
  shortLabel: string;
  minutes: number;
}

export const SYNC_INTERVAL_OPTIONS: SyncIntervalOption[] = [
  { label: 'Every 30 minutes', shortLabel: 'Every 30m', minutes: 30 },
  { label: 'Every 1 hour', shortLabel: 'Every 1h', minutes: 60 },
  { label: 'Every 3 hours', shortLabel: 'Every 3h', minutes: 180 },
  { label: 'Every 6 hours', shortLabel: 'Every 6h', minutes: 360 },
  { label: 'Every 12 hours', shortLabel: 'Every 12h', minutes: 720 },
  { label: 'Daily (24 hours)', shortLabel: 'Daily', minutes: 1440 },
  { label: 'Every 3 days', shortLabel: 'Every 3d', minutes: 4320 },
  { label: 'Weekly (7 days)', shortLabel: 'Weekly', minutes: 10080 },
  { label: 'Every 14 days', shortLabel: 'Every 14d', minutes: 20160 },
  { label: 'Monthly (30 days)', shortLabel: 'Monthly', minutes: 43200 },
];

export function formatSyncIntervalShort(minutes: number): string {
  const preset = SYNC_INTERVAL_OPTIONS.find((opt) => opt.minutes === minutes);
  if (preset) return preset.shortLabel;
  if (minutes < 60) return `Every ${minutes}m`;
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? 'Daily' : `Every ${days}d`;
  }
  if (minutes % 60 === 0) {
    return `Every ${minutes / 60}h`;
  }
  return `Every ${minutes}m`;
}
