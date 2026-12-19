import { parseBabepediaHtmlClient } from '@/src/lib/babepediaParser';
import { computeAgeAtPosting, parseBirthdateParts } from '@/src/lib/postedDate';
import { matchesSearchQuery } from '@/src/lib/searchParser';
import {
  folderToPlatform,
  sanitizeSourceFolderClient,
} from '@/src/lib/sourceFolders';
import type {
  BabepediaImportPayload,
  BabepediaPreviewResponse,
  BulkMediaMoveSourceResponse,
  HealthResponse,
  MediaItem,
  MediaListResponse,
  MediaQueryParams,
  MediaUpdatePayload,
  NearDuplicateListResponse,
  NearDuplicatePair,
  NearDuplicateQueryParams,
  Performer,
  PerformerCreatePayload,
  PerformerListResponse,
  PerformerTimeline,
  PerformerUpdatePayload,
  ScanStatusResponse,
  TagSummary,
  TrackedSource,
  TrackedSourceCreatePayload,
  TrackedSourceUpdatePayload,
} from '@/src/types/api';

const STORAGE_KEY = 'trove_preview_v1';

interface PreviewState {
  performers: Performer[];
  media: MediaItem[];
  nextPerformerId: number;
  dismissedDuplicatePairs?: string[];
  phase5Seeded?: boolean;
}

const IMG_PORTRAIT_STUDIO = '/src/assets/images/editorial_portrait_studio_1797581959523.jpg';
const IMG_GOLDEN_HOUR = '/src/assets/images/editorial_golden_hour_1797581961412.jpg';
const IMG_NOIR_SILHOUETTE = '/src/assets/images/editorial_noir_silhouette_1797581960698.jpg';
const IMG_URBAN_DUSK = '/src/assets/images/editorial_urban_dusk_1797581961390.jpg';
const IMG_BOTANICAL_GLASS = '/src/assets/images/editorial_botanical_glass_1797581961864.jpg';
const IMG_STUDIO_AVATAR = '/src/assets/images/editorial_studio_avatar_1797581963533.jpg';

function createInitialState(): PreviewState {
  const now = '2026-12-16T18:30:00Z';

  const performers: Performer[] = [
    {
      id: 1,
      name: 'Clara Vance',
      slug: 'clara-vance',
      bio: 'Editorial model and visual artist based between Milan and Montreal. Archived across Instagram, X, and Reddit communities.',
      avatar_path: IMG_STUDIO_AVATAR,
      babepedia_url: 'https://www.babepedia.com/babe/Clara_Vance',
      aliases: ['@claravance', 'Clara V.'],
      metadata_json: {
        birthdate: '04/18/2001',
        height: '175',
        nationality: 'Canadian',
        years_active: '2021–Present',
      },
      stash_id: null,
      created_at: '2026-11-04T12:00:00Z',
      media_count: 3,
      source_count: 2,
      tracked_sources: [
        {
          id: 101,
          performer_id: 1,
          platform: 'instagram',
          url: 'https://www.instagram.com/claravance',
          handle: '@claravance',
          is_active: true,
          last_synced_at: '2026-12-15T22:10:00Z',
          auto_sync_enabled: true,
          created_at: '2026-11-04T12:05:00Z',
        },
        {
          id: 102,
          performer_id: 1,
          platform: 'reddit',
          url: 'https://www.reddit.com/r/editorialportraits',
          handle: 'r/editorialportraits',
          is_active: true,
          last_synced_at: '2026-12-15T22:14:00Z',
          auto_sync_enabled: false,
          created_at: '2026-11-04T12:06:00Z',
        },
      ],
    },
    {
      id: 2,
      name: 'Nadia Laurent',
      slug: 'nadia-laurent',
      bio: 'Architectural and monochrome studio portfolio. Cross-posted reels and high-resolution editorial sets.',
      avatar_path: IMG_NOIR_SILHOUETTE,
      babepedia_url: null,
      aliases: ['@nadialaurent', 'Nadia L.'],
      metadata_json: {
        birthdate: '09/12/1999',
        height: '172',
        nationality: 'French',
        years_active: '2020–Present',
      },
      stash_id: null,
      created_at: '2026-11-12T09:15:00Z',
      media_count: 2,
      source_count: 2,
      tracked_sources: [
        {
          id: 103,
          performer_id: 2,
          platform: 'twitter',
          url: 'https://x.com/nadialaurent',
          handle: '@nadialaurent',
          is_active: true,
          last_synced_at: '2026-12-14T19:40:00Z',
          auto_sync_enabled: true,
          created_at: '2026-11-12T09:20:00Z',
        },
        {
          id: 104,
          performer_id: 2,
          platform: 'tiktok',
          url: 'https://www.tiktok.com/@nadialaurent',
          handle: '@nadialaurent',
          is_active: true,
          last_synced_at: '2026-12-14T19:45:00Z',
          auto_sync_enabled: true,
          created_at: '2026-11-12T09:22:00Z',
        },
      ],
    },
    {
      id: 3,
      name: 'Amara Osei',
      slug: 'amara-osei',
      bio: 'Contemporary concrete studio sets and natural light lookbooks.',
      avatar_path: IMG_PORTRAIT_STUDIO,
      babepedia_url: null,
      aliases: ['@amaraosei'],
      metadata_json: {
        birthdate: '2002',
        height: '178',
        nationality: 'British',
        years_active: '2022–Present',
      },
      stash_id: null,
      created_at: '2026-12-01T15:00:00Z',
      media_count: 1,
      source_count: 1,
      tracked_sources: [
        {
          id: 105,
          performer_id: 3,
          platform: 'instagram',
          url: 'https://www.instagram.com/amaraosei',
          handle: '@amaraosei',
          is_active: true,
          last_synced_at: '2026-12-16T08:00:00Z',
          auto_sync_enabled: true,
          created_at: '2026-12-01T15:05:00Z',
        },
      ],
    },
  ];

  const media: MediaItem[] = [
    {
      id: 1001,
      performer_id: 3,
      performer_name: 'Amara Osei',
      performer_slug: 'amara-osei',
      file_path: 'Amara Osei/Instagram/2026-12-15_studio_blazer_01.jpg',
      thumb_path: '1001_thumb.webp',
      media_url: IMG_PORTRAIT_STUDIO,
      thumb_url: IMG_PORTRAIT_STUDIO,
      media_type: 'image',
      primary_platform: 'instagram',
      width: 1536,
      height: 2048,
      file_size: 4_182_400,
      duration_sec: null,
      sha256: 'a9f4c12e8b0d319c71e2fa45e8a20117c9812fe700b1d2e3448a109c72f1e011',
      phash: 'f8c4e2910b3a4d12',
      original_posted_at: '2026-12-15T16:20:00Z',
      rating: 5,
      is_favorite: true,
      is_trashed: false,
      created_at: now,
      tags: ['platform:instagram', 'set:concrete-studio', 'outfit:blazer', 'lighting:window'],
      provenance: [
        {
          id: 201,
          media_item_id: 1001,
          platform: 'instagram',
          source_url: 'https://www.instagram.com/p/C9xK2aStudio01/',
          post_id: 'C9xK2aStudio01',
          post_title: 'Concrete Studio Session',
          post_caption: 'Afternoon light against raw concrete in East London.',
          posted_at: '2026-12-15T16:20:00Z',
          subreddit: null,
          discovered_at: '2026-12-15T18:02:00Z',
        },
        {
          id: 202,
          media_item_id: 1001,
          platform: 'reddit',
          source_url: 'https://www.reddit.com/r/editorialportraits/comments/1a2b3c/',
          post_id: '1a2b3c',
          post_title: 'Amara Osei — Studio Portrait (Leica 50mm)',
          post_caption: null,
          posted_at: '2026-12-16T04:11:00Z',
          subreddit: 'editorialportraits',
          discovered_at: '2026-12-16T08:05:00Z',
        },
      ],
    },
    {
      id: 1002,
      performer_id: 1,
      performer_name: 'Clara Vance',
      performer_slug: 'clara-vance',
      file_path: 'Clara Vance/Instagram/2026-12-14_limestone_golden_hour.jpg',
      thumb_path: '1002_thumb.webp',
      media_url: IMG_GOLDEN_HOUR,
      thumb_url: IMG_GOLDEN_HOUR,
      media_type: 'image',
      primary_platform: 'instagram',
      width: 2048,
      height: 1536,
      file_size: 3_640_920,
      duration_sec: null,
      sha256: '4b7d9e1038c4aa2180fe9b73d5519822e4f12b7c3029f1a81c450d91a3f28c90',
      phash: 'd4a1b8e20f1c6e34',
      original_posted_at: '2026-12-14T18:45:00Z',
      rating: 4,
      is_favorite: true,
      is_trashed: false,
      created_at: '2026-12-15T19:10:00Z',
      tags: ['platform:instagram', 'location:terrace', 'lighting:golden-hour', 'outfit:linen'],
      provenance: [
        {
          id: 203,
          media_item_id: 1002,
          platform: 'instagram',
          source_url: 'https://www.instagram.com/p/C9vL8Terrace/',
          post_id: 'C9vL8Terrace',
          post_title: 'Mallorca Golden Hour',
          post_caption: 'Last light across the limestone terrace.',
          posted_at: '2026-12-14T18:45:00Z',
          subreddit: null,
          discovered_at: '2026-12-15T19:10:00Z',
        },
      ],
    },
    {
      id: 1003,
      performer_id: 2,
      performer_name: 'Nadia Laurent',
      performer_slug: 'nadia-laurent',
      file_path: 'Nadia Laurent/Twitter/2026-12-13_noir_shadow_study.jpg',
      thumb_path: '1003_thumb.webp',
      media_url: IMG_NOIR_SILHOUETTE,
      thumb_url: IMG_NOIR_SILHOUETTE,
      media_type: 'image',
      primary_platform: 'twitter',
      width: 1536,
      height: 2048,
      file_size: 2_915_800,
      duration_sec: null,
      sha256: 'c2e189ab77410fe34a9d881167c220f9e53d104a89bc3301f74128a6509de721',
      phash: '8a9e3c1f402d7b55',
      original_posted_at: '2026-12-13T11:30:00Z',
      rating: 5,
      is_favorite: false,
      is_trashed: false,
      created_at: '2026-12-14T14:22:00Z',
      tags: ['platform:twitter', 'style:monochrome', 'set:noir-study', 'sub:editorialportraits'],
      provenance: [
        {
          id: 204,
          media_item_id: 1003,
          platform: 'twitter',
          source_url: 'https://x.com/nadialaurent/status/18691029384710',
          post_id: '18691029384710',
          post_title: 'Window shadow study II',
          post_caption: 'Tri-X grain and hard rim light in Paris.',
          posted_at: '2026-12-13T11:30:00Z',
          subreddit: null,
          discovered_at: '2026-12-14T14:22:00Z',
        },
        {
          id: 205,
          media_item_id: 1003,
          platform: 'reddit',
          source_url: 'https://www.reddit.com/r/editorialportraits/comments/9z8y7x/',
          post_id: '9z8y7x',
          post_title: 'Monochrome portrait with geometric shadows',
          post_caption: null,
          posted_at: '2026-12-14T09:00:00Z',
          subreddit: 'editorialportraits',
          discovered_at: '2026-12-14T19:45:00Z',
        },
      ],
    },
    {
      id: 1004,
      performer_id: 2,
      performer_name: 'Nadia Laurent',
      performer_slug: 'nadia-laurent',
      file_path: 'Nadia Laurent/TikTok/2026-12-12_rooftop_twilight_reel.mp4',
      thumb_path: '1004_thumb.webp',
      media_url: IMG_URBAN_DUSK,
      thumb_url: IMG_URBAN_DUSK,
      media_type: 'video',
      primary_platform: 'tiktok',
      width: 1920,
      height: 1080,
      file_size: 18_420_000,
      duration_sec: 14.5,
      sha256: '91b40e7c23f5d1108e72ab3c49d8102a6f33e9045b1c88d2a7e51903f4c82d10',
      phash: '1c7d9e4a2b80f319',
      original_posted_at: '2026-12-12T21:15:00Z',
      rating: 4,
      is_favorite: false,
      is_trashed: false,
      created_at: '2026-12-13T09:05:00Z',
      tags: ['platform:tiktok', 'location:rooftop', 'lighting:blue-hour', 'outfit:trench'],
      provenance: [
        {
          id: 206,
          media_item_id: 1004,
          platform: 'tiktok',
          source_url: 'https://www.tiktok.com/@nadialaurent/video/7449201938471',
          post_id: '7449201938471',
          post_title: 'Blue hour overlook',
          post_caption: 'Rain clearing right before nightfall.',
          posted_at: '2026-12-12T21:15:00Z',
          subreddit: null,
          discovered_at: '2026-12-13T09:05:00Z',
        },
      ],
    },
    {
      id: 1005,
      performer_id: 1,
      performer_name: 'Clara Vance',
      performer_slug: 'clara-vance',
      file_path: 'Clara Vance/Instagram/2026-12-10_conservatory_portrait.jpg',
      thumb_path: '1005_thumb.webp',
      media_url: IMG_BOTANICAL_GLASS,
      thumb_url: IMG_BOTANICAL_GLASS,
      media_type: 'image',
      primary_platform: 'instagram',
      width: 1536,
      height: 2048,
      file_size: 4_890_120,
      duration_sec: null,
      sha256: '7e3a51f0b2c84d91a60f234e81d75c2a0948b1e63f7d2201c85a9e44b310f678',
      phash: '5e2a9b7c1d408f63',
      original_posted_at: '2026-12-10T14:00:00Z',
      rating: 5,
      is_favorite: true,
      is_trashed: false,
      created_at: '2026-12-11T10:40:00Z',
      tags: ['platform:instagram', 'location:conservatory', 'outfit:knitwear', 'lighting:natural'],
      provenance: [
        {
          id: 207,
          media_item_id: 1005,
          platform: 'instagram',
          source_url: 'https://www.instagram.com/p/C9pGlassHouse/',
          post_id: 'C9pGlassHouse',
          post_title: 'Botanical Glasshouse',
          post_caption: 'Quiet morning shoot inside the winter conservatory.',
          posted_at: '2026-12-10T14:00:00Z',
          subreddit: null,
          discovered_at: '2026-12-11T10:40:00Z',
        },
      ],
    },
    {
      id: 1006,
      performer_id: 1,
      performer_name: 'Clara Vance',
      performer_slug: 'clara-vance',
      file_path: 'Clara Vance/Instagram/2026-12-08_studio_headshot.jpg',
      thumb_path: '1006_thumb.webp',
      media_url: IMG_STUDIO_AVATAR,
      thumb_url: IMG_STUDIO_AVATAR,
      media_type: 'image',
      primary_platform: 'instagram',
      width: 1600,
      height: 1600,
      file_size: 2_310_400,
      duration_sec: null,
      sha256: '2d8c4a19f071b6e35c92a48d11e073fb6492a8c501d3e74b8a2019c45f7e3d62',
      phash: 'a1c4f920e7b35d82',
      original_posted_at: '2026-12-08T10:30:00Z',
      rating: 3,
      is_favorite: false,
      is_trashed: false,
      created_at: '2026-12-09T11:15:00Z',
      tags: ['platform:instagram', 'set:headshots', 'lighting:studio'],
      provenance: [
        {
          id: 208,
          media_item_id: 1006,
          platform: 'instagram',
          source_url: 'https://www.instagram.com/p/C9mCharcoalPortrait/',
          post_id: 'C9mCharcoalPortrait',
          post_title: 'Charcoal Backdrop Portrait',
          post_caption: 'Updated agency digitals.',
          posted_at: '2026-12-08T10:30:00Z',
          subreddit: null,
          discovered_at: '2026-12-09T11:15:00Z',
        },
      ],
    },
    {
      id: 1007,
      performer_id: 1,
      performer_name: 'Clara Vance',
      performer_slug: 'clara-vance',
      file_path: 'Clara Vance/Reddit/2026-12-15_limestone_terrace_repost.jpg',
      thumb_path: '1007_thumb.webp',
      media_url: IMG_GOLDEN_HOUR,
      thumb_url: IMG_GOLDEN_HOUR,
      media_type: 'image',
      primary_platform: 'reddit',
      width: 1280,
      height: 960,
      file_size: 842_300,
      duration_sec: null,
      sha256: '81a3e29f4d00b71c654a10e9817c22d4f019a8b3c2e7701d9a4c621b80f3e109',
      phash: 'c5b0a9f30f1c6e34',
      original_posted_at: '2026-12-15T12:15:00Z',
      rating: 3,
      is_favorite: false,
      is_trashed: false,
      created_at: '2026-12-16T07:10:00Z',
      tags: ['platform:reddit', 'sub:editorialportraits', 'tag:golden-hour'],
      provenance: [
        {
          id: 209,
          media_item_id: 1007,
          platform: 'reddit',
          source_url: 'https://www.reddit.com/r/editorialportraits/comments/7k9m2p/',
          post_id: '7k9m2p',
          post_title: 'Clara Vance on the limestone terrace (cropped repost)',
          post_caption: 'Cross-posted from IG story set — lower compression mirror.',
          posted_at: '2026-12-15T12:15:00Z',
          subreddit: 'editorialportraits',
          discovered_at: '2026-12-16T07:10:00Z',
        },
      ],
    },
  ];

  return {
    performers,
    media,
    nextPerformerId: 4,
    dismissedDuplicatePairs: [],
    phase5Seeded: true,
  };
}

function loadState(): PreviewState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const initial = createInitialState();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
      return initial;
    }
    const parsed = JSON.parse(raw) as PreviewState;
    if (!Array.isArray(parsed.performers) || !Array.isArray(parsed.media)) {
      return createInitialState();
    }
    // One-time upgrade for existing preview sessions so Near-Duplicates Review has a realistic borderline pair
    if (!parsed.phase5Seeded) {
      const has1002 = parsed.media.some((m) => m.id === 1002 && !m.is_trashed);
      const has1007 = parsed.media.some((m) => m.id === 1007);
      if (has1002 && !has1007) {
        const seedItem = createInitialState().media.find((m) => m.id === 1007);
        if (seedItem) {
          parsed.media.push(seedItem);
        }
      }
      parsed.dismissedDuplicatePairs = parsed.dismissedDuplicatePairs ?? [];
      parsed.phase5Seeded = true;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    }
    return parsed;
  } catch {
    return createInitialState();
  }
}

function saveState(state: PreviewState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota issues in restricted browsers
  }
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'performer'
  );
}

function hexHammingDistance(hashA: string | null, hashB: string | null): number | null {
  if (!hashA || !hashB) return null;
  const cleanA = hashA.trim().toLowerCase();
  const cleanB = hashB.trim().toLowerCase();
  if (cleanA.length !== cleanB.length || cleanA.length === 0) return null;
  let dist = 0;
  for (let i = 0; i < cleanA.length; i += 1) {
    const a = parseInt(cleanA[i], 16);
    const b = parseInt(cleanB[i], 16);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    let xor = a ^ b;
    while (xor > 0) {
      dist += xor & 1;
      xor >>= 1;
    }
  }
  return dist;
}

const PRIMARY_PLATFORMS = new Set(['instagram', 'tiktok', 'twitter']);

function recommendWinner(left: MediaItem, right: MediaItem): { id: number; reason: string } {
  const leftPrio = PRIMARY_PLATFORMS.has(left.primary_platform) ? 1 : 2;
  const rightPrio = PRIMARY_PLATFORMS.has(right.primary_platform) ? 1 : 2;
  if (rightPrio < leftPrio) {
    return {
      id: right.id,
      reason: `Primary source beats aggregator (${right.primary_platform} > ${left.primary_platform})`,
    };
  }
  if (leftPrio < rightPrio) {
    return {
      id: left.id,
      reason: `Primary source beats aggregator (${left.primary_platform} > ${right.primary_platform})`,
    };
  }
  const leftPx = (left.width ?? 0) * (left.height ?? 0);
  const rightPx = (right.width ?? 0) * (right.height ?? 0);
  if (rightPx > leftPx) {
    return {
      id: right.id,
      reason: `Higher resolution (${right.width}×${right.height} > ${left.width}×${left.height})`,
    };
  }
  if (leftPx > rightPx) {
    return {
      id: left.id,
      reason: `Higher resolution (${left.width}×${left.height} > ${right.width}×${right.height})`,
    };
  }
  if (right.file_size > left.file_size) {
    return { id: right.id, reason: 'Larger file size at equal resolution' };
  }
  return { id: left.id, reason: 'Higher or equal quality original' };
}

export const previewStore = {
  getHealth(): HealthResponse {
    return {
      status: 'ok',
      app: 'Trove',
      version: '0.1.0',
      config_dir: '/config',
      media_dir: '/media',
      downloads_dir: '/downloads',
      database_wal: true,
      global_phash_dedup: false,
      phash_threshold: 6,
    };
  },

  listPerformers(q?: string): PerformerListResponse {
    const state = loadState();
    const activeMediaCounts = new Map<number, number>();
    for (const item of state.media) {
      if (!item.is_trashed) {
        activeMediaCounts.set(
          item.performer_id,
          (activeMediaCounts.get(item.performer_id) ?? 0) + 1
        );
      }
    }

    let items = state.performers.map((p) => ({
      ...p,
      media_count: activeMediaCounts.get(p.id) ?? 0,
      source_count: p.tracked_sources.length,
    }));

    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      items = items.filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.slug.toLowerCase().includes(needle) ||
          (p.bio?.toLowerCase().includes(needle) ?? false) ||
          p.aliases.some((a) => a.toLowerCase().includes(needle))
      );
    }

    items.sort((a, b) => a.name.localeCompare(b.name));
    return { items, total: items.length, page: 1, page_size: 48 };
  },

  createPerformer(payload: PerformerCreatePayload): Performer {
    const state = loadState();
    const baseSlug = slugify(payload.name);
    let candidate = baseSlug;
    let suffix = 2;
    while (state.performers.some((p) => p.slug === candidate)) {
      candidate = `${baseSlug}-${suffix++}`;
    }

    const performer: Performer = {
      id: state.nextPerformerId++,
      name: payload.name.trim(),
      slug: candidate,
      bio: payload.bio?.trim() || null,
      avatar_path: payload.avatar_path?.trim() || null,
      babepedia_url: payload.babepedia_url?.trim() || null,
      aliases: (payload.aliases ?? []).map((a) => a.trim()).filter(Boolean),
      metadata_json: payload.metadata_json ?? {},
      stash_id: payload.stash_id?.trim() || null,
      created_at: new Date().toISOString(),
      media_count: 0,
      source_count: 0,
      tracked_sources: [],
    };
    state.performers.push(performer);
    saveState(state);
    return performer;
  },

  updatePerformer(id: number, payload: PerformerUpdatePayload): Performer {
    const state = loadState();
    const idx = state.performers.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error('Performer not found.');

    const existing = state.performers[idx];
    const updatedName = payload.name?.trim() || existing.name;
    const updated: Performer = {
      ...existing,
      name: updatedName,
      slug: payload.name ? slugify(updatedName) : existing.slug,
      bio: payload.bio !== undefined ? payload.bio : existing.bio,
      avatar_path:
        payload.avatar_path !== undefined ? payload.avatar_path : existing.avatar_path,
      babepedia_url:
        payload.babepedia_url !== undefined
          ? payload.babepedia_url
          : existing.babepedia_url,
      aliases: payload.aliases !== undefined ? payload.aliases : existing.aliases,
      metadata_json:
        payload.metadata_json !== undefined
          ? payload.metadata_json
          : existing.metadata_json,
      stash_id: payload.stash_id !== undefined ? payload.stash_id : existing.stash_id,
    };
    state.performers[idx] = updated;
    state.media = state.media.map((m) =>
      m.performer_id === id
        ? { ...m, performer_name: updated.name, performer_slug: updated.slug }
        : m
    );
    saveState(state);
    return updated;
  },

  deletePerformer(id: number): void {
    const state = loadState();
    state.performers = state.performers.filter((p) => p.id !== id);
    state.media = state.media.filter((m) => m.performer_id !== id);
    saveState(state);
  },

  getPerformerTimeline(performerId: number): PerformerTimeline {
    const state = loadState();
    const performer = state.performers.find((p) => p.id === performerId);
    if (!performer) {
      throw new Error('Performer not found.');
    }

    const activeItems = state.media.filter(
      (m) => m.performer_id === performerId && !m.is_trashed
    );
    const verifiedDates = activeItems
      .map((m) => m.original_posted_at)
      .filter((d): d is string => Boolean(d))
      .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());

    const yearCounts = new Map<number, number>();
    for (const iso of verifiedDates) {
      const yr = new Date(iso).getUTCFullYear();
      if (!Number.isNaN(yr)) {
        yearCounts.set(yr, (yearCounts.get(yr) ?? 0) + 1);
      }
    }

    const years = Array.from(yearCounts.entries())
      .map(([year, count]) => ({ year, count }))
      .sort((a, b) => b.year - a.year);

    const rawBirth = performer.metadata_json?.birthdate;
    const birthParts = parseBirthdateParts(rawBirth);
    const birthdatePrecision: 'day' | 'month' | 'year' | null = birthParts
      ? birthParts.month !== null && birthParts.day !== null
        ? 'day'
        : birthParts.month !== null
          ? 'month'
          : 'year'
      : null;

    let minAge: number | null = null;
    let maxAge: number | null = null;
    for (const iso of verifiedDates) {
      const age = computeAgeAtPosting(rawBirth, iso);
      if (!age) continue;
      if (minAge === null || age.minAge < minAge) minAge = age.minAge;
      if (maxAge === null || age.maxAge > maxAge) maxAge = age.maxAge;
    }

    return {
      performer_id: performerId,
      total_items: activeItems.length,
      verified_count: verifiedDates.length,
      earliest_posted_at: verifiedDates[0] ?? null,
      latest_posted_at: verifiedDates[verifiedDates.length - 1] ?? null,
      min_age_at_posting: minAge,
      max_age_at_posting: maxAge,
      birthdate_precision: birthdatePrecision,
      years,
    };
  },

  listMedia(params: MediaQueryParams): MediaListResponse {
    const state = loadState();
    const performersById = new Map(state.performers.map((p) => [p.id, p]));
    let items: MediaItem[] = state.media.map((m) => {
      const perf = performersById.get(m.performer_id);
      const rawBirth = perf?.metadata_json?.birthdate;
      const performerBirthdate =
        rawBirth != null && String(rawBirth).trim() ? String(rawBirth).trim() : null;
      return {
        ...m,
        performer_birthdate: performerBirthdate,
        posted_date_source:
          m.posted_date_source ?? (m.original_posted_at ? 'sidecar' : null),
      };
    });

    if (!params.include_trashed) {
      items = items.filter((m) => !m.is_trashed);
    }
    if (params.performer_id != null) {
      items = items.filter((m) => m.performer_id === params.performer_id);
    }
    if (params.media_type) {
      items = items.filter((m) => m.media_type === params.media_type);
    }
    if (params.platform) {
      items = items.filter((m) => m.primary_platform === params.platform);
    }
    if (params.is_favorite != null) {
      items = items.filter((m) => m.is_favorite === params.is_favorite);
    }
    if (params.min_rating != null) {
      items = items.filter((m) => m.rating >= params.min_rating!);
    }
    if (params.q && params.q.trim()) {
      items = items.filter((m) => matchesSearchQuery(m, params.q!, performersById));
    }

    const sort = params.sort ?? 'newest';
    items.sort((a, b) => {
      if (sort === 'oldest') {
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      }
      if (sort === 'rating') {
        return b.rating - a.rating || b.id - a.id;
      }
      if (sort === 'posted') {
        const ta = a.original_posted_at ? new Date(a.original_posted_at).getTime() : 0;
        const tb = b.original_posted_at ? new Date(b.original_posted_at).getTime() : 0;
        return tb - ta;
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    const page = params.page ?? 1;
    const pageSize = params.page_size ?? 48;
    const start = (page - 1) * pageSize;
    const slice = items.slice(start, start + pageSize);

    return {
      items: slice,
      total: items.length,
      page,
      page_size: pageSize,
      has_more: start + slice.length < items.length,
    };
  },

  updateMedia(id: number, payload: MediaUpdatePayload): MediaItem {
    const state = loadState();
    const idx = state.media.findIndex((m) => m.id === id);
    if (idx === -1) throw new Error('Media item not found.');
    const updated: MediaItem = {
      ...state.media[idx],
      ...(payload.rating !== undefined ? { rating: payload.rating } : {}),
      ...(payload.is_favorite !== undefined ? { is_favorite: payload.is_favorite } : {}),
      ...(payload.is_trashed !== undefined ? { is_trashed: payload.is_trashed } : {}),
    };
    state.media[idx] = updated;
    saveState(state);
    return updated;
  },

  moveMediaSource(mediaId: number, rawSourceFolder: string): MediaItem {
    const res = this.bulkMoveMediaSource([mediaId], rawSourceFolder);
    if (res.items.length === 0) throw new Error('Media item not found.');
    return res.items[0];
  },

  bulkMoveMediaSource(
    mediaIds: number[],
    rawSourceFolder: string
  ): BulkMediaMoveSourceResponse {
    const targetFolder = sanitizeSourceFolderClient(rawSourceFolder);
    if (!targetFolder) {
      throw new Error('Destination source folder cannot be blank.');
    }
    const state = loadState();
    const idSet = new Set(mediaIds);
    const nextPlatform = folderToPlatform(targetFolder);
    const updatedItems: MediaItem[] = [];
    let movedCount = 0;

    state.media = state.media.map((item) => {
      if (!idSet.has(item.id)) return item;
      const parts = item.file_path
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .split('/')
        .filter(Boolean);
      const performerFolder =
        parts[0] || item.performer_name || `Performer ${item.performer_id}`;
      const filename = parts[parts.length - 1] || `media_${item.id}`;
      const nextFilePath = `${performerFolder}/${targetFolder}/${filename}`;
      const changed =
        item.file_path !== nextFilePath || item.primary_platform !== nextPlatform;
      if (changed) movedCount += 1;
      const nextItem: MediaItem = {
        ...item,
        file_path: nextFilePath,
        primary_platform: nextPlatform,
      };
      updatedItems.push(nextItem);
      return nextItem;
    });

    if (updatedItems.length === 0) {
      throw new Error('No matching media items found.');
    }
    saveState(state);
    return {
      items: updatedItems,
      moved_count: movedCount,
      target_folder: targetFolder,
    };
  },

  addTag(mediaId: number, rawName: string): MediaItem {
    const state = loadState();
    const idx = state.media.findIndex((m) => m.id === mediaId);
    if (idx === -1) throw new Error('Media item not found.');
    const normalized = rawName.trim().toLowerCase();
    if (!normalized) return state.media[idx];

    const tags = Array.from(new Set([...state.media[idx].tags, normalized])).sort();
    const updated: MediaItem = { ...state.media[idx], tags };
    state.media[idx] = updated;
    saveState(state);
    return updated;
  },

  removeTag(mediaId: number, tagName: string): MediaItem {
    const state = loadState();
    const idx = state.media.findIndex((m) => m.id === mediaId);
    if (idx === -1) throw new Error('Media item not found.');
    const normalized = tagName.trim().toLowerCase();
    const updated: MediaItem = {
      ...state.media[idx],
      tags: state.media[idx].tags.filter((t) => t.toLowerCase() !== normalized),
    };
    state.media[idx] = updated;
    saveState(state);
    return updated;
  },

  listTags(q?: string): TagSummary[] {
    const state = loadState();
    const counts = new Map<string, number>();
    for (const item of state.media) {
      if (item.is_trashed) continue;
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    let tags: TagSummary[] = Array.from(counts.entries()).map(([name, usage_count], i) => ({
      id: i + 1,
      name,
      namespace: name.includes(':') ? name.split(':', 1)[0] : null,
      usage_count,
    }));
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      tags = tags.filter((t) => t.name.toLowerCase().includes(needle));
    }
    return tags.sort((a, b) => b.usage_count - a.usage_count || a.name.localeCompare(b.name));
  },

  getPerformer(id: number): Performer {
    const list = this.listPerformers().items;
    const found = list.find((p) => p.id === id);
    if (!found) throw new Error('Performer not found.');
    return found;
  },

  addTrackedSource(
    performerId: number,
    payload: TrackedSourceCreatePayload
  ): TrackedSource {
    const state = loadState();
    const performer = state.performers.find((p) => p.id === performerId);
    if (!performer) throw new Error('Performer not found.');
    const normUrl = payload.url.trim().replace(/\/+$/, '').toLowerCase();
    if (
      performer.tracked_sources.some(
        (s) => s.url.trim().replace(/\/+$/, '').toLowerCase() === normUrl
      )
    ) {
      throw new Error('This source URL is already tracked for this performer.');
    }

    const nextId =
      Math.max(
        100,
        ...state.performers.flatMap((p) => p.tracked_sources.map((s) => s.id))
      ) + 1;

    const source: TrackedSource = {
      id: nextId,
      performer_id: performerId,
      platform: payload.platform,
      url: payload.url.trim(),
      handle: payload.handle?.trim() || null,
      is_active: payload.is_active ?? true,
      last_synced_at: null,
      auto_sync_enabled: payload.auto_sync_enabled ?? false,
      sync_interval_minutes: payload.sync_interval_minutes ?? null,
      source_override: payload.source_override
        ? sanitizeSourceFolderClient(payload.source_override) || null
        : null,
      created_at: new Date().toISOString(),
    };
    performer.tracked_sources.push(source);
    performer.source_count = performer.tracked_sources.length;
    saveState(state);
    return source;
  },

  updateTrackedSource(
    performerId: number,
    sourceId: number,
    payload: TrackedSourceUpdatePayload
  ): TrackedSource {
    const state = loadState();
    const performer = state.performers.find((p) => p.id === performerId);
    if (!performer) throw new Error('Performer not found.');
    const idx = performer.tracked_sources.findIndex((s) => s.id === sourceId);
    if (idx === -1) throw new Error('Tracked source not found.');

    const updated: TrackedSource = {
      ...performer.tracked_sources[idx],
      ...(payload.platform !== undefined ? { platform: payload.platform } : {}),
      ...(payload.url !== undefined ? { url: payload.url.trim() } : {}),
      ...(payload.handle !== undefined ? { handle: payload.handle?.trim() || null } : {}),
      ...(payload.is_active !== undefined ? { is_active: payload.is_active } : {}),
      ...(payload.auto_sync_enabled !== undefined
        ? { auto_sync_enabled: payload.auto_sync_enabled }
        : {}),
      ...(payload.sync_interval_minutes !== undefined
        ? { sync_interval_minutes: payload.sync_interval_minutes }
        : {}),
      ...(payload.source_override !== undefined
        ? {
            source_override: payload.source_override
              ? sanitizeSourceFolderClient(payload.source_override) || null
              : null,
          }
        : {}),
    };
    performer.tracked_sources[idx] = updated;
    saveState(state);
    return updated;
  },

  deleteTrackedSource(performerId: number, sourceId: number): void {
    const state = loadState();
    const performer = state.performers.find((p) => p.id === performerId);
    if (!performer) throw new Error('Performer not found.');
    performer.tracked_sources = performer.tracked_sources.filter(
      (s) => s.id !== sourceId
    );
    performer.source_count = performer.tracked_sources.length;
    saveState(state);
  },

  previewBabepedia(url: string, html?: string): BabepediaPreviewResponse {
    const cleaned = url.trim();
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      throw new Error('Enter a valid https://www.babepedia.com/babe/... URL.');
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'babepedia.com' && host !== 'www.babepedia.com') {
      throw new Error('Only babepedia.com profile URLs are permitted.');
    }

    if (html && html.trim()) {
      return parseBabepediaHtmlClient(html, cleaned);
    }

    const rawSlug =
      parsed.pathname
        .split('/')
        .filter(Boolean)
        .pop()
        ?.replace(/[_-]+/g, ' ')
        .trim() || 'New Performer';

    const formattedName = rawSlug
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

    return {
      babepedia_url: cleaned,
      name: formattedName,
      bio: null,
      avatar_url: null,
      aliases: [],
      metadata_json: {},
      social_links: [],
      gallery_images: [],
      preview_mode: true,
    };
  },

  importBabepedia(payload: BabepediaImportPayload): Performer {
    const state = loadState();
    const baseSlug = slugify(payload.name);
    let candidate = baseSlug;
    let suffix = 2;
    while (state.performers.some((p) => p.slug === candidate)) {
      candidate = `${baseSlug}-${suffix++}`;
    }

    let nextSourceId =
      Math.max(
        100,
        ...state.performers.flatMap((p) => p.tracked_sources.map((s) => s.id))
      ) + 1;

    const performerId = state.nextPerformerId++;
    const now = new Date().toISOString();

    const sources: TrackedSource[] = payload.social_links.map((link) => ({
      id: nextSourceId++,
      performer_id: performerId,
      platform: link.platform,
      url: link.url,
      handle: link.handle,
      is_active: true,
      last_synced_at: null,
      auto_sync_enabled: link.auto_sync_enabled ?? false,
      sync_interval_minutes: link.sync_interval_minutes ?? null,
      source_override: link.source_override
        ? sanitizeSourceFolderClient(link.source_override) || null
        : null,
      created_at: now,
    }));

    const galleryUrls = (payload.gallery_images ?? []).filter((u) =>
      /^https?:\/\//i.test(u)
    );
    let nextMediaId = Math.max(1000, ...state.media.map((m) => m.id)) + 1;
    let nextProvId =
      Math.max(
        200,
        ...state.media.flatMap((m) => m.provenance.map((pr) => pr.id))
      ) + 1;

    const performerName = payload.name.trim();
    const addedMedia: MediaItem[] = galleryUrls.map((imgUrl, idx) => {
      const id = nextMediaId++;
      return {
        id,
        performer_id: performerId,
        performer_name: performerName,
        performer_slug: candidate,
        file_path: `${performerName}/Gallery/babepedia_${idx + 1}.jpg`,
        thumb_path: `${id}_thumb.webp`,
        media_url: imgUrl,
        thumb_url: imgUrl,
        media_type: 'image',
        primary_platform: 'other',
        width: null,
        height: null,
        file_size: 0,
        duration_sec: null,
        sha256: `preview-babepedia-${performerId}-${idx + 1}`,
        phash: null,
        original_posted_at: null,
        rating: 0,
        is_favorite: false,
        is_trashed: false,
        created_at: now,
        tags: ['platform:other', 'source:babepedia'],
        provenance: [
          {
            id: nextProvId++,
            media_item_id: id,
            platform: 'other',
            source_url: imgUrl,
            post_id: null,
            post_title: 'Babepedia Gallery',
            post_caption: null,
            posted_at: null,
            subreddit: null,
            discovered_at: now,
          },
        ],
      };
    });

    const performer: Performer = {
      id: performerId,
      name: performerName,
      slug: candidate,
      bio: payload.bio?.trim() || null,
      avatar_path: payload.avatar_url || payload.avatar_path || null,
      babepedia_url: payload.babepedia_url?.trim() || null,
      aliases: payload.aliases.map((a) => a.trim()).filter(Boolean),
      metadata_json: payload.metadata_json,
      stash_id: payload.stash_id?.trim() || null,
      created_at: now,
      media_count: addedMedia.length,
      source_count: sources.length,
      tracked_sources: sources,
    };

    state.performers.push(performer);
    if (addedMedia.length > 0) {
      state.media.push(...addedMedia);
    }
    saveState(state);
    return performer;
  },

  getScannerStatus(): ScanStatusResponse {
    const state = loadState();
    return {
      is_running: false,
      started_at: '2026-12-16T18:28:00Z',
      finished_at: '2026-12-16T18:28:04Z',
      target_performer: null,
      files_scanned: state.media.length,
      files_added: 0,
      files_skipped: state.media.length,
      performers_created: 0,
      thumbs_generated: state.media.length,
      current_file: null,
      errors: [],
    };
  },

  triggerLocalScan(performerFolder?: string): ScanStatusResponse {
    const state = loadState();
    const matching = performerFolder
      ? state.media.filter(
          (m) =>
            m.performer_name?.toLowerCase() === performerFolder.toLowerCase()
        )
      : state.media;
    const now = new Date().toISOString();
    return {
      is_running: false,
      started_at: now,
      finished_at: now,
      target_performer: performerFolder ?? null,
      files_scanned: matching.length,
      files_added: 0,
      files_skipped: matching.length,
      performers_created: 0,
      thumbs_generated: 0,
      current_file: null,
      errors: [],
    };
  },

  listNearDuplicates(params: NearDuplicateQueryParams = {}): NearDuplicateListResponse {
    const state = loadState();
    const minDist = params.min_distance ?? 7;
    const maxDist = params.max_distance ?? 10;
    const globalScope = Boolean(params.global_scope);
    const dismissed = new Set(state.dismissedDuplicatePairs ?? []);

    const active = state.media.filter(
      (m) =>
        !m.is_trashed &&
        Boolean(m.phash) &&
        (params.performer_id == null || m.performer_id === params.performer_id)
    );

    const pairs: NearDuplicatePair[] = [];
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const a = active[i];
        const b = active[j];
        if (a.media_type !== b.media_type) continue;
        if (!globalScope && a.performer_id !== b.performer_id) continue;
        const key = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
        if (dismissed.has(key)) continue;

        const dist = hexHammingDistance(a.phash, b.phash);
        if (dist !== null && dist >= minDist && dist <= maxDist) {
          const rec = recommendWinner(a, b);
          pairs.push({
            pair_key: key,
            distance: dist,
            left_item: a,
            right_item: b,
            recommended_keep_id: rec.id,
            recommendation_reason: rec.reason,
          });
        }
      }
    }

    pairs.sort((x, y) => x.distance - y.distance);
    return {
      pairs,
      total: pairs.length,
      min_distance: minDist,
      max_distance: maxDist,
    };
  },

  mergeNearDuplicate(keepId: number, discardId: number): MediaItem {
    const state = loadState();
    const keepIdx = state.media.findIndex((m) => m.id === keepId);
    const discardItem = state.media.find((m) => m.id === discardId);
    if (keepIdx === -1 || !discardItem) {
      throw new Error('One or both media items were not found.');
    }

    const keepItem = state.media[keepIdx];
    const existingUrls = new Set(
      keepItem.provenance.map(
        (p) => `${p.platform}:${p.source_url.replace(/\/+$/, '').toLowerCase()}`
      )
    );
    const mergedProvenance = [...keepItem.provenance];
    for (const prov of discardItem.provenance) {
      const k = `${prov.platform}:${prov.source_url.replace(/\/+$/, '').toLowerCase()}`;
      if (!existingUrls.has(k)) {
        mergedProvenance.push({ ...prov, media_item_id: keepItem.id });
        existingUrls.add(k);
      }
    }

    const mergedTags = Array.from(new Set([...keepItem.tags, ...discardItem.tags])).sort();
    let earliestPosted = keepItem.original_posted_at;
    if (
      discardItem.original_posted_at &&
      (!earliestPosted ||
        new Date(discardItem.original_posted_at).getTime() <
          new Date(earliestPosted).getTime())
    ) {
      earliestPosted = discardItem.original_posted_at;
    }

    const updated: MediaItem = {
      ...keepItem,
      provenance: mergedProvenance,
      tags: mergedTags,
      rating: Math.max(keepItem.rating, discardItem.rating),
      is_favorite: keepItem.is_favorite || discardItem.is_favorite,
      original_posted_at: earliestPosted,
    };

    state.media[keepIdx] = updated;
    state.media = state.media.filter((m) => m.id !== discardId);
    saveState(state);
    return updated;
  },

  dismissNearDuplicate(itemAId: number, itemBId: number): { dismissed: boolean; pair_key: string } {
    const state = loadState();
    const key = `${Math.min(itemAId, itemBId)}:${Math.max(itemAId, itemBId)}`;
    const set = new Set(state.dismissedDuplicatePairs ?? []);
    set.add(key);
    state.dismissedDuplicatePairs = Array.from(set);
    saveState(state);
    return { dismissed: true, pair_key: key };
  },
};


