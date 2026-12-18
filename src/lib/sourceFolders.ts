import type { PlatformType } from '@/src/types/api';

/**
 * Preset destination source folders for the Add / Edit Tracked Source modal.
 * `Auto-Detect` is represented separately as `null`.
 */
export const SOURCE_OVERRIDE_PRESETS = [
  'Instagram',
  'TikTok',
  'OnlyFans',
  'Fansly',
  'X',
  'Gallery',
] as const;

/**
 * Preset destination folders for moving existing media files in the Inspector
 * and Bulk Action Toolbar.
 */
export const MOVE_SOURCE_PRESETS = [
  'Instagram',
  'TikTok',
  'OnlyFans',
  'Fansly',
  'X',
  'Patreon',
  'Snapchat',
  'Gallery',
] as const;

/**
 * Extract the `<Source>` segment from a relative `/media` path
 * formatted as `<Performer>/<Source>/<filename>`.
 */
export function extractSourceFolder(filePath: string): string {
  const parts = filePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);
  if (parts.length >= 3) {
    return parts[1];
  }
  return 'Gallery';
}

/**
 * Map a human-readable destination folder name to its normalized PlatformType.
 */
export function folderToPlatform(folderName: string): PlatformType {
  const lower = folderName.trim().toLowerCase();
  if (lower === 'instagram' || lower === 'ig') return 'instagram';
  if (lower === 'tiktok') return 'tiktok';
  if (lower === 'x' || lower === 'twitter') return 'twitter';
  if (lower === 'reddit') return 'reddit';
  return 'other';
}

/**
 * Sanitize a user-entered folder name client-side to match backend Unraid/SMB safety rules.
 */
export function sanitizeSourceFolderClient(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return '';
  }
  return cleaned.slice(0, 128);
}

/**
 * Preview label for how Auto-Detect resolves a given platform.
 */
export function autoDetectFolderForPlatform(platform: PlatformType): string {
  switch (platform) {
    case 'instagram':
      return 'Instagram';
    case 'tiktok':
      return 'TikTok';
    case 'twitter':
      return 'X';
    default:
      return 'Gallery';
  }
}
