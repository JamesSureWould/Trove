import type { MouseEvent } from 'react';
import type { MediaType, NavSection, SortOrder } from '@/src/types/api';

export type PerformerTab = 'all' | 'images' | 'clips' | 'sources';

export interface AppRouteState {
  section: NavSection;
  profileId: number | null;
  profileTab: PerformerTab;
  galleryPerformerId: number | null;
  q: string;
  mediaType: MediaType | null;
  favoritesOnly: boolean;
  sort: SortOrder;
}

const VALID_PERFORMER_TABS = new Set<PerformerTab>(['all', 'images', 'clips', 'sources']);
const VALID_MEDIA_TYPES = new Set<MediaType>(['image', 'video']);
const VALID_SORT_ORDERS = new Set<SortOrder>(['newest', 'oldest', 'rating', 'posted']);

export function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function getSectionHref(section: NavSection): string {
  switch (section) {
    case 'gallery':
      return '/';
    case 'performers':
      return '/performers';
    case 'duplicates':
      return '/duplicates';
    case 'jobs':
      return '/jobs';
    case 'settings':
      return '/settings';
  }
}

export function getPerformerHref(
  performerId: number,
  tab: PerformerTab = 'all'
): string {
  if (tab === 'all') return `/performers/${performerId}`;
  return `/performers/${performerId}/${tab}`;
}

export function getGalleryHref(options?: {
  performerId?: number | null;
  q?: string;
  mediaType?: MediaType | null;
  favoritesOnly?: boolean;
  sort?: SortOrder;
}): string {
  const params = new URLSearchParams();
  if (options?.performerId != null) {
    params.set('performer', String(options.performerId));
  }
  if (options?.q && options.q.trim()) {
    params.set('q', options.q.trim());
  }
  if (options?.mediaType) {
    params.set('type', options.mediaType);
  }
  if (options?.favoritesOnly) {
    params.set('favorites', '1');
  }
  if (options?.sort && options.sort !== 'newest') {
    params.set('sort', options.sort);
  }
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}

export function buildRouteUrl(state: AppRouteState): string {
  if (state.section === 'gallery') {
    return getGalleryHref({
      performerId: state.galleryPerformerId,
      q: state.q,
      mediaType: state.mediaType,
      favoritesOnly: state.favoritesOnly,
      sort: state.sort,
    });
  }
  if (state.section === 'performers') {
    if (state.profileId != null) {
      return getPerformerHref(state.profileId, state.profileTab);
    }
    return '/performers';
  }
  return getSectionHref(state.section);
}

export function parseLocation(pathname: string, search: string): AppRouteState {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const segments = cleanPath.split('/').filter(Boolean);
  const params = new URLSearchParams(search);

  const rawPerformerParam = params.get('performer');
  const parsedGalleryPerformer =
    rawPerformerParam && /^\d+$/.test(rawPerformerParam)
      ? Number(rawPerformerParam)
      : null;

  const rawType = params.get('type') as MediaType | null;
  const mediaType = rawType && VALID_MEDIA_TYPES.has(rawType) ? rawType : null;

  const rawSort = params.get('sort') as SortOrder | null;
  const sort: SortOrder = rawSort && VALID_SORT_ORDERS.has(rawSort) ? rawSort : 'newest';

  const favoritesOnly = params.get('favorites') === '1' || params.get('favorites') === 'true';
  const q = params.get('q') ?? '';

  const base: AppRouteState = {
    section: 'gallery',
    profileId: null,
    profileTab: 'all',
    galleryPerformerId: parsedGalleryPerformer,
    q,
    mediaType,
    favoritesOnly,
    sort,
  };

  if (segments.length === 0 || segments[0] === 'gallery') {
    return { ...base, section: 'gallery' };
  }

  if (segments[0] === 'performers') {
    if (segments.length >= 2 && /^\d+$/.test(segments[1])) {
      const profileId = Number(segments[1]);
      const rawTab = (segments[2] ?? 'all') as PerformerTab;
      const profileTab: PerformerTab = VALID_PERFORMER_TABS.has(rawTab)
        ? rawTab
        : 'all';
      return {
        ...base,
        section: 'performers',
        profileId,
        profileTab,
      };
    }
    return { ...base, section: 'performers', profileId: null, profileTab: 'all' };
  }

  if (segments[0] === 'duplicates') {
    return { ...base, section: 'duplicates' };
  }

  if (segments[0] === 'jobs') {
    return { ...base, section: 'jobs' };
  }

  if (segments[0] === 'settings') {
    return { ...base, section: 'settings' };
  }

  return base;
}
