import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AutoScrollDock } from '@/src/components/AutoScrollDock';
import { BabepediaImportModal } from '@/src/components/BabepediaImportModal';
import { BulkActionToolbar } from '@/src/components/BulkActionToolbar';
import { GalleryToolbar } from '@/src/components/GalleryToolbar';
import { InspectorSidebar } from '@/src/components/InspectorSidebar';
import { JobsView } from '@/src/components/JobsView';
import { Lightbox } from '@/src/components/Lightbox';
import { LockScreen } from '@/src/components/LockScreen';
import { MasonryGallery } from '@/src/components/MasonryGallery';
import { NearDuplicatesView } from '@/src/components/NearDuplicatesView';
import { PerformerDetailView } from '@/src/components/PerformerDetailView';
import { PerformerModal } from '@/src/components/PerformerModal';
import { PerformersView } from '@/src/components/PerformersView';
import { SettingsView } from '@/src/components/SettingsView';
import { Sidebar } from '@/src/components/Sidebar';
import { useAutoScroll } from '@/src/hooks/useAutoScroll';
import { usePrivacyBlur } from '@/src/hooks/usePrivacyBlur';
import { useUnitSystem } from '@/src/hooks/useUnitSystem';
import { api } from '@/src/lib/api';
import {
  type PerformerTab,
  buildRouteUrl,
  parseLocation,
} from '@/src/lib/routes';
import type {
  AuthPinUpdatePayload,
  BabepediaImportPayload,
  CookieScope,
  MediaItem,
  MediaType,
  NavSection,
  Performer,
  PerformerCreatePayload,
  PerformerUpdatePayload,
  RuntimeSettingsUpdatePayload,
  ScrapeJob,
  ScrapeJobListResponse,
  SortOrder,
  SyncRunOptions,
  TrackedSourceCreatePayload,
  TrackedSourceUpdatePayload,
} from '@/src/types/api';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

function TroveWorkspace() {
  const qc = useQueryClient();
  const { isBlurred, toggleBlur } = usePrivacyBlur();
  const { unitSystem, setUnitSystem } = useUnitSystem();

  const initialRoute = useMemo(
    () => parseLocation(window.location.pathname, window.location.search),
    []
  );

  const [activeSection, setActiveSection] = useState<NavSection>(initialRoute.section);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Performer Detail Page state (when viewing a single performer under 'performers')
  const [activeProfileId, setActiveProfileId] = useState<number | null>(
    initialRoute.profileId
  );
  const [activeProfileTab, setActiveProfileTab] = useState<PerformerTab>(
    initialRoute.profileTab
  );

  // Gallery filter & selection state
  const [selectedPerformerId, setSelectedPerformerId] = useState<number | null>(
    initialRoute.galleryPerformerId
  );
  const [searchQuery, setSearchQuery] = useState(initialRoute.q);
  const [mediaType, setMediaType] = useState<MediaType | null>(initialRoute.mediaType);
  const [favoritesOnly, setFavoritesOnly] = useState(initialRoute.favoritesOnly);
  const [sort, setSort] = useState<SortOrder>(initialRoute.sort);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedMediaId, setSelectedMediaId] = useState<number | null>(null);
  const [lightboxMediaId, setLightboxMediaId] = useState<number | null>(null);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<number>>(() => new Set());
  const [lastBulkAnchorId, setLastBulkAnchorId] = useState<number | null>(null);
  const isPopStateRef = useRef(false);
  const lastGalleryPerformerRef = useRef<number | null>(initialRoute.galleryPerformerId);
  const galleryScrollRef = useRef<HTMLDivElement>(null);

  // Modals state
  const [performerModalOpen, setPerformerModalOpen] = useState(false);
  const [editingPerformer, setEditingPerformer] = useState<Performer | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [babepediaModalOpen, setBabepediaModalOpen] = useState(false);
  const [babepediaError, setBabepediaError] = useState<string | null>(null);

  // Near-duplicates review filter state
  const [dupMinDistance, setDupMinDistance] = useState(7);
  const [dupMaxDistance, setDupMaxDistance] = useState(10);
  const [dupGlobalScope, setDupGlobalScope] = useState(false);

  // Lock screen error state
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Auth status query (always public)
  const authStatusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api.getAuthStatus(),
    staleTime: 60_000,
  });

  const isLocked = Boolean(authStatusQuery.data?.enabled && authStatusQuery.data?.locked);
  const canLoadWorkspace = !authStatusQuery.isLoading && !isLocked;

  // Queries
  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => api.getHealth(),
  });

  const performersQuery = useQuery({
    queryKey: ['performers'],
    queryFn: () => api.listPerformers(),
    enabled: canLoadWorkspace,
  });

  const tagsQuery = useQuery({
    queryKey: ['tags'],
    queryFn: () => api.listTags(),
    enabled: canLoadWorkspace,
  });

  const scannerStatusQuery = useQuery({
    queryKey: ['scanner-status'],
    queryFn: () => api.getScannerStatus(),
    enabled: canLoadWorkspace,
    refetchInterval: (query) => (query.state.data?.is_running ? 1500 : false),
  });

  const runtimeSettingsQuery = useQuery({
    queryKey: ['runtime-settings'],
    queryFn: () => api.getRuntimeSettings(),
    enabled: canLoadWorkspace,
  });

  const cookiesQuery = useQuery({
    queryKey: ['cookies'],
    queryFn: () => api.listCookies(),
    enabled: canLoadWorkspace,
  });

  const jobsQuery = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs(),
    enabled: canLoadWorkspace,
  });

  const duplicatesQuery = useQuery({
    queryKey: ['duplicates', dupMinDistance, dupMaxDistance, dupGlobalScope],
    queryFn: () =>
      api.listNearDuplicates({
        min_distance: dupMinDistance,
        max_distance: dupMaxDistance,
        global_scope: dupGlobalScope,
      }),
    enabled: canLoadWorkspace,
  });

  // Subscribe to real-time SSE job & log stream
  useEffect(() => {
    if (!canLoadWorkspace) return;
    const recomputeCounts = (items: ScrapeJob[], prev?: ScrapeJobListResponse): ScrapeJobListResponse => ({
      items,
      total: items.length,
      queued_count: items.filter((j) => j.status === 'queued').length,
      running_count: items.filter((j) => j.status === 'running').length,
      completed_count: items.filter((j) => j.status === 'completed').length,
      failed_count: items.filter((j) => j.status === 'failed').length,
      scheduler_enabled: prev?.scheduler_enabled ?? false,
      next_auto_sync_at: prev?.next_auto_sync_at ?? null,
    });

    return api.subscribeJobsStream({
      onJobUpdated: (updatedJob) => {
        qc.setQueryData<ScrapeJobListResponse>(['jobs'], (prev) => {
          const existing = prev?.items ?? [];
          const idx = existing.findIndex((j) => j.id === updatedJob.id);
          const nextItems =
            idx >= 0
              ? existing.map((j) => (j.id === updatedJob.id ? updatedJob : j))
              : [updatedJob, ...existing];
          return recomputeCounts(nextItems, prev);
        });
        if (updatedJob.status === 'completed') {
          qc.invalidateQueries({ queryKey: ['performers'] });
          qc.invalidateQueries({ queryKey: ['performer-timeline'] });
          qc.invalidateQueries({ queryKey: ['media'] });
          qc.invalidateQueries({ queryKey: ['tags'] });
          qc.invalidateQueries({ queryKey: ['duplicates'] });
        }
      },
      onJobLog: (logEv) => {
        qc.setQueryData<ScrapeJobListResponse>(['jobs'], (prev) => {
          if (!prev) return prev;
          const nextItems = prev.items.map((j) => {
            if (j.id !== logEv.id) return j;
            const nextLog = j.log_output ? `${j.log_output}\n${logEv.line}` : logEv.line;
            return {
              ...j,
              items_downloaded: logEv.items_downloaded,
              items_deduped: logEv.items_deduped,
              log_output: nextLog,
              progress_message: logEv.line,
              progress: logEv.progress ?? j.progress,
            };
          });
          return { ...prev, items: nextItems };
        });
      },
      onJobProgress: (progEv) => {
        qc.setQueryData<ScrapeJobListResponse>(['jobs'], (prev) => {
          if (!prev) return prev;
          const nextItems = prev.items.map((j) => {
            if (j.id !== progEv.id) return j;
            return {
              ...j,
              items_downloaded: progEv.items_downloaded,
              items_deduped: progEv.items_deduped,
              progress: progEv.progress,
            };
          });
          return { ...prev, items: nextItems };
        });
      },
      onJobDeleted: (deletedId) => {
        qc.setQueryData<ScrapeJobListResponse>(['jobs'], (prev) => {
          if (!prev) return prev;
          return recomputeCounts(
            prev.items.filter((j) => j.id !== deletedId),
            prev
          );
        });
      },
    });
  }, [canLoadWorkspace, qc]);

  // Determine which performer filter is active for media fetching
  const isViewingPerformerProfile =
    activeSection === 'performers' && activeProfileId !== null;

  const mediaParams = useMemo(
    () =>
      isViewingPerformerProfile
        ? {
            performer_id: activeProfileId,
            sort: 'newest' as SortOrder,
            page_size: 120,
          }
        : {
            performer_id: selectedPerformerId,
            media_type: mediaType,
            is_favorite: favoritesOnly ? true : null,
            q: searchQuery,
            sort,
            page_size: 80,
          },
    [
      activeProfileId,
      favoritesOnly,
      isViewingPerformerProfile,
      mediaType,
      searchQuery,
      selectedPerformerId,
      sort,
    ]
  );

  const mediaQuery = useInfiniteQuery({
    queryKey: ['media', mediaParams],
    queryFn: ({ pageParam }) =>
      api.listMedia({ ...mediaParams, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.page + 1 : undefined,
    enabled: canLoadWorkspace,
  });

  const performerTimelineQuery = useQuery({
    queryKey: ['performer-timeline', activeProfileId],
    queryFn: () => api.getPerformerTimeline(activeProfileId!),
    enabled:
      canLoadWorkspace &&
      activeSection === 'performers' &&
      activeProfileId !== null,
  });

  const performers = performersQuery.data?.items ?? [];
  const mediaItems = useMemo(() => {
    const pages = mediaQuery.data?.pages ?? [];
    if (pages.length === 0) return [];
    if (pages.length === 1) return pages[0].items;
    const seen = new Set<number>();
    const combined: MediaItem[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          combined.push(item);
        }
      }
    }
    return combined;
  }, [mediaQuery.data?.pages]);

  const totalMediaCount =
    mediaQuery.data?.pages[0]?.total ?? mediaItems.length;
  const hasMoreMedia = Boolean(mediaQuery.hasNextPage);
  const isFetchingMoreMedia = mediaQuery.isFetchingNextPage;

  const handleLoadMoreMedia = useCallback(() => {
    if (mediaQuery.hasNextPage && !mediaQuery.isFetchingNextPage) {
      void mediaQuery.fetchNextPage();
    }
  }, [mediaQuery]);

  const galleryAutoScroll = useAutoScroll(galleryScrollRef, {
    suspended:
      activeSection !== 'gallery' ||
      lightboxMediaId !== null ||
      performerModalOpen ||
      babepediaModalOpen ||
      isLocked,
    hasMore: hasMoreMedia,
    isFetchingMore: isFetchingMoreMedia,
    onReachNearBottom: handleLoadMoreMedia,
    resetKey: `${selectedPerformerId ?? 'all'}-${mediaType ?? 'all'}-${favoritesOnly}-${sort}-${searchQuery}`,
  });

  useEffect(() => {
    if (activeSection !== 'gallery' && galleryAutoScroll.isOpen) {
      galleryAutoScroll.stop();
    }
  }, [activeSection, galleryAutoScroll]);

  const tags = tagsQuery.data ?? [];

  const activeGalleryPerformer = useMemo(
    () => performers.find((p) => p.id === selectedPerformerId) ?? null,
    [performers, selectedPerformerId]
  );

  const activeProfilePerformer = useMemo(
    () => performers.find((p) => p.id === activeProfileId) ?? null,
    [performers, activeProfileId]
  );

  const selectedMedia = useMemo(() => {
    if (selectedMediaId != null) {
      const found = mediaItems.find((m) => m.id === selectedMediaId);
      if (found) return found;
    }
    return mediaItems[0] ?? null;
  }, [mediaItems, selectedMediaId]);

  const lightboxIndex = useMemo(() => {
    if (lightboxMediaId == null) return -1;
    return mediaItems.findIndex((m) => m.id === lightboxMediaId);
  }, [mediaItems, lightboxMediaId]);

  // Mutations
  const updateMediaMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: number;
      payload: Parameters<typeof api.updateMedia>[1];
    }) => api.updateMedia(id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['performer-timeline'] });
    },
  });

  const moveSourceMutation = useMutation({
    mutationFn: ({
      mediaId,
      sourceFolder,
    }: {
      mediaId: number;
      sourceFolder: string;
    }) => api.moveMediaSource(mediaId, sourceFolder),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['duplicates'] });
    },
  });

  const bulkMoveSourceMutation = useMutation({
    mutationFn: ({
      mediaIds,
      sourceFolder,
    }: {
      mediaIds: number[];
      sourceFolder: string;
    }) => api.bulkMoveMediaSource(mediaIds, sourceFolder),
    onSuccess: () => {
      setBulkSelectedIds(new Set());
      setLastBulkAnchorId(null);
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['duplicates'] });
    },
  });

  const addTagMutation = useMutation({
    mutationFn: ({ mediaId, name }: { mediaId: number; name: string }) =>
      api.addMediaTag(mediaId, name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
    },
  });

  const removeTagMutation = useMutation({
    mutationFn: ({ mediaId, tag }: { mediaId: number; tag: string }) =>
      api.removeMediaTag(mediaId, tag),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
    },
  });

  const createPerformerMutation = useMutation({
    mutationFn: (payload: PerformerCreatePayload) => api.createPerformer(payload),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['performers'] });
      setPerformerModalOpen(false);
      setModalError(null);
      setActiveSection('performers');
      setActiveProfileId(created.id);
    },
    onError: (err: Error) => setModalError(err.message),
  });

  const updatePerformerMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: PerformerUpdatePayload }) =>
      api.updatePerformer(id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['performer-timeline'] });
      qc.invalidateQueries({ queryKey: ['media'] });
      setPerformerModalOpen(false);
      setEditingPerformer(null);
      setModalError(null);
    },
    onError: (err: Error) => setModalError(err.message),
  });

  const deletePerformerMutation = useMutation({
    mutationFn: (id: number) => api.deletePerformer(id),
    onSuccess: (_data, deletedId) => {
      if (selectedPerformerId === deletedId) setSelectedPerformerId(null);
      if (activeProfileId === deletedId) setActiveProfileId(null);
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['media'] });
    },
  });

  const babepediaPreviewMutation = useMutation({
    mutationFn: ({ url, html }: { url: string; html?: string }) =>
      api.previewBabepedia(url, html),
  });

  const babepediaImportMutation = useMutation({
    mutationFn: (payload: BabepediaImportPayload) => api.importBabepedia(payload),
    onSuccess: (imported) => {
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['performer-timeline'] });
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
      setBabepediaModalOpen(false);
      setBabepediaError(null);
      setActiveSection('performers');
      setActiveProfileId(imported.id);
    },
    onError: (err: Error) => setBabepediaError(err.message),
  });

  const addSourceMutation = useMutation({
    mutationFn: ({
      performerId,
      payload,
    }: {
      performerId: number;
      payload: TrackedSourceCreatePayload;
    }) => api.addTrackedSource(performerId, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['performers'] });
    },
  });

  const updateSourceMutation = useMutation({
    mutationFn: ({
      performerId,
      sourceId,
      payload,
    }: {
      performerId: number;
      sourceId: number;
      payload: TrackedSourceUpdatePayload;
    }) => api.updateTrackedSource(performerId, sourceId, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['performers'] });
    },
  });

  const deleteSourceMutation = useMutation({
    mutationFn: ({
      performerId,
      sourceId,
    }: {
      performerId: number;
      sourceId: number;
    }) => api.deleteTrackedSource(performerId, sourceId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['performers'] });
    },
  });

  const triggerScanMutation = useMutation({
    mutationFn: (performerFolder?: string) => api.triggerLocalScan(performerFolder),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['scanner-status'] });
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['performer-timeline'] });
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
    },
  });

  const updateRuntimeSettingsMutation = useMutation({
    mutationFn: (payload: RuntimeSettingsUpdatePayload) =>
      api.updateRuntimeSettings(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['runtime-settings'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
      qc.invalidateQueries({ queryKey: ['health'] });
    },
  });

  const saveCookieTextMutation = useMutation({
    mutationFn: ({ scope, content }: { scope: CookieScope; content: string }) =>
      api.saveCookieText(scope, content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['cookies'] });
    },
  });

  const uploadCookieFileMutation = useMutation({
    mutationFn: ({ scope, file }: { scope: CookieScope; file: File }) =>
      api.uploadCookieFile(scope, file),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['cookies'] });
    },
  });

  const deleteCookieMutation = useMutation({
    mutationFn: (scope: CookieScope) => api.deleteCookie(scope),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['cookies'] });
    },
  });

  const syncPerformerMutation = useMutation({
    mutationFn: ({
      performerId,
      options,
    }: {
      performerId: number;
      options?: SyncRunOptions;
    }) => api.syncPerformer(performerId, options),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const syncSourceMutation = useMutation({
    mutationFn: ({
      sourceId,
      options,
    }: {
      sourceId: number;
      options?: SyncRunOptions;
    }) => api.syncSource(sourceId, options),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const triggerScheduledSyncMutation = useMutation({
    mutationFn: () => api.triggerScheduledSync(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const cancelJobMutation = useMutation({
    mutationFn: (jobId: number) => api.cancelJob(jobId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const retryJobMutation = useMutation({
    mutationFn: ({ jobId, options }: { jobId: number; options?: SyncRunOptions }) =>
      api.retryJob(jobId, options),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const deleteJobMutation = useMutation({
    mutationFn: (jobId: number) => api.deleteJob(jobId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const mergeDuplicateMutation = useMutation({
    mutationFn: ({ keepId, discardId }: { keepId: number; discardId: number }) =>
      api.mergeNearDuplicate(keepId, discardId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['duplicates'] });
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['performers'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
    },
  });

  const dismissDuplicateMutation = useMutation({
    mutationFn: ({ itemAId, itemBId }: { itemAId: number; itemBId: number }) =>
      api.dismissNearDuplicate(itemAId, itemBId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['duplicates'] });
    },
  });

  const unlockMutation = useMutation({
    mutationFn: (secret: string) => api.unlockApp(secret),
    onSuccess: (statusData) => {
      setUnlockError(null);
      qc.setQueryData(['auth-status'], statusData);
      qc.invalidateQueries();
    },
    onError: (err: Error) => {
      setUnlockError(err.message);
    },
  });

  const lockMutation = useMutation({
    mutationFn: () => api.lockApp(),
    onSuccess: (statusData) => {
      setLightboxMediaId(null);
      qc.setQueryData(['auth-status'], statusData);
    },
  });

  const updatePinMutation = useMutation({
    mutationFn: (payload: AuthPinUpdatePayload) => api.updateAuthPin(payload),
    onSuccess: (statusData) => {
      qc.setQueryData(['auth-status'], statusData);
    },
  });

  // Action Handlers
  const handleToggleFavorite = (item: MediaItem) => {
    updateMediaMutation.mutate({
      id: item.id,
      payload: { is_favorite: !item.is_favorite },
    });
  };

  const handleRate = (id: number, rating: number) => {
    updateMediaMutation.mutate({ id, payload: { rating } });
  };

  const handleTrash = (item: MediaItem) => {
    if (lightboxMediaId === item.id) {
      const idx = mediaItems.findIndex((m) => m.id === item.id);
      const nextItem = mediaItems[idx + 1] ?? mediaItems[idx - 1] ?? null;
      setLightboxMediaId(nextItem ? nextItem.id : null);
    }
    updateMediaMutation.mutate({ id: item.id, payload: { is_trashed: true } });
  };

  const handleAddTag = (mediaId: number, name: string) => {
    addTagMutation.mutate({ mediaId, name });
  };

  const handleRemoveTag = (mediaId: number, tag: string) => {
    removeTagMutation.mutate({ mediaId, tag });
  };

  const handleFilterByTag = (tag: string) => {
    setActiveSection('gallery');
    setActiveProfileId(null);
    setSearchQuery((prev) => {
      const tokens = prev.trim().split(/\s+/).filter(Boolean);
      if (tokens.includes(tag)) return prev;
      return [...tokens, tag].join(' ');
    });
  };

  const handleFilterByQuery = (queryToken: string, performerId?: number | null) => {
    setActiveSection('gallery');
    setActiveProfileId(null);
    if (performerId !== undefined) {
      setSelectedPerformerId(performerId);
    }
    setSearchQuery(queryToken);
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setMediaType(null);
    setFavoritesOnly(false);
    setSelectedPerformerId(null);
  };

  const handleOpenProfile = (performerId: number, tab: PerformerTab = 'all') => {
    setActiveSection('performers');
    setActiveProfileId(performerId);
    setActiveProfileTab(tab);
    setBulkSelectedIds(new Set());
    setLastBulkAnchorId(null);
  };

  // Sync URL with active route state (supports refresh, direct deep links, and Back/Forward)
  useEffect(() => {
    const nextUrl = buildRouteUrl({
      section: activeSection,
      profileId: activeProfileId,
      profileTab: activeProfileTab,
      galleryPerformerId: selectedPerformerId,
      q: searchQuery,
      mediaType,
      favoritesOnly,
      sort,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    const currentPathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const nextPathname = nextUrl.split('?')[0].replace(/\/+$/, '') || '/';

    if (isPopStateRef.current) {
      isPopStateRef.current = false;
      lastGalleryPerformerRef.current = selectedPerformerId;
      return;
    }

    if (nextUrl !== currentUrl) {
      const pathChanged = currentPathname !== nextPathname;
      const galleryPerformerChanged =
        activeSection === 'gallery' &&
        lastGalleryPerformerRef.current !== selectedPerformerId;
      if (pathChanged || galleryPerformerChanged) {
        window.history.pushState(null, '', nextUrl);
      } else {
        window.history.replaceState(null, '', nextUrl);
      }
    }
    lastGalleryPerformerRef.current = selectedPerformerId;
  }, [
    activeSection,
    activeProfileId,
    activeProfileTab,
    selectedPerformerId,
    searchQuery,
    mediaType,
    favoritesOnly,
    sort,
  ]);

  // Listen to browser Back / Forward navigation
  useEffect(() => {
    const handlePopState = () => {
      const parsed = parseLocation(window.location.pathname, window.location.search);
      isPopStateRef.current = true;
      setActiveSection(parsed.section);
      setActiveProfileId(parsed.profileId);
      setActiveProfileTab(parsed.profileTab);
      setSelectedPerformerId(parsed.galleryPerformerId);
      setSearchQuery(parsed.q);
      setMediaType(parsed.mediaType);
      setFavoritesOnly(parsed.favoritesOnly);
      setSort(parsed.sort);
      setLightboxMediaId(null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Keep browser tab title informative for multi-tab workflows
  useEffect(() => {
    if (activeSection === 'performers' && activeProfilePerformer) {
      document.title = `${activeProfilePerformer.name} — Trove`;
    } else if (activeSection === 'performers') {
      document.title = 'Performers — Trove';
    } else if (activeSection === 'duplicates') {
      document.title = 'Duplicates — Trove';
    } else if (activeSection === 'jobs') {
      document.title = 'Jobs — Trove';
    } else if (activeSection === 'settings') {
      document.title = 'Settings — Trove';
    } else if (activeGalleryPerformer) {
      document.title = `${activeGalleryPerformer.name} Gallery — Trove`;
    } else {
      document.title = 'Trove — Media Archive & Gallery Manager';
    }
  }, [activeSection, activeProfilePerformer, activeGalleryPerformer]);

  useEffect(() => {
    setBulkSelectedIds(new Set());
    setLastBulkAnchorId(null);
  }, [activeSection, activeProfileId, selectedPerformerId, mediaType, favoritesOnly, searchQuery]);

  const handleToggleBulkSelect = (
    item: MediaItem,
    shiftKey: boolean,
    visibleList: MediaItem[]
  ) => {
    setBulkSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastBulkAnchorId != null) {
        const anchorIdx = visibleList.findIndex((m) => m.id === lastBulkAnchorId);
        const targetIdx = visibleList.findIndex((m) => m.id === item.id);
        if (anchorIdx !== -1 && targetIdx !== -1) {
          const [start, end] =
            anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
          for (let i = start; i <= end; i += 1) {
            next.add(visibleList[i].id);
          }
          return next;
        }
      }
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
      return next;
    });
    setLastBulkAnchorId(item.id);
  };

  const handleSelectAllBulk = (visibleList: MediaItem[]) => {
    setBulkSelectedIds(new Set(visibleList.map((m) => m.id)));
  };

  const handleClearBulkSelection = () => {
    setBulkSelectedIds(new Set());
    setLastBulkAnchorId(null);
  };

  const handleMoveSourceFolder = async (mediaId: number, sourceFolder: string) => {
    await moveSourceMutation.mutateAsync({ mediaId, sourceFolder });
  };

  const handleBulkMoveSourceFolder = async (sourceFolder: string) => {
    const ids = Array.from(bulkSelectedIds);
    if (ids.length === 0) return;
    await bulkMoveSourceMutation.mutateAsync({ mediaIds: ids, sourceFolder });
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    mediaType !== null ||
    favoritesOnly ||
    selectedPerformerId !== null;

  const sidebarHighlightedPerformerId = isViewingPerformerProfile
    ? activeProfileId
    : activeSection === 'gallery'
      ? selectedPerformerId
      : null;

  if (authStatusQuery.isLoading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-zinc-950 text-xs text-zinc-500">
        Loading Trove…
      </div>
    );
  }

  if (isLocked) {
    return (
      <LockScreen
        isUnlocking={unlockMutation.isPending}
        errorMessage={unlockError}
        onUnlock={async (secret) => {
          setUnlockError(null);
          await unlockMutation.mutateAsync(secret);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={(section) => {
          setActiveSection(section);
          if (section === 'performers') {
            setActiveProfileId(null);
          }
        }}
        performers={performers}
        selectedPerformerId={sidebarHighlightedPerformerId}
        onSelectPerformer={(id) => {
          if (id == null) {
            setSelectedPerformerId(null);
            setActiveProfileId(null);
          } else {
            handleOpenProfile(id);
          }
        }}
        isBlurred={isBlurred}
        onToggleBlur={toggleBlur}
        activeJobsCount={
          (jobsQuery.data?.running_count ?? 0) + (jobsQuery.data?.queued_count ?? 0)
        }
        nearDuplicatesCount={duplicatesQuery.data?.total ?? 0}
        pinLockEnabled={Boolean(authStatusQuery.data?.enabled)}
        onLockApp={() => lockMutation.mutate()}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {activeSection === 'gallery' && (
          <div className="flex h-full min-h-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <GalleryToolbar
                query={searchQuery}
                onQueryChange={setSearchQuery}
                mediaType={mediaType}
                onMediaTypeChange={setMediaType}
                favoritesOnly={favoritesOnly}
                onToggleFavorites={() => setFavoritesOnly((prev) => !prev)}
                sort={sort}
                onSortChange={setSort}
                inspectorOpen={inspectorOpen}
                onToggleInspector={() => setInspectorOpen((prev) => !prev)}
                onOpenMobileNav={() => setMobileNavOpen(true)}
                tags={tags}
                performers={performers}
                activePerformerName={activeGalleryPerformer?.name ?? null}
                onClearPerformer={() => setSelectedPerformerId(null)}
                totalCount={totalMediaCount}
                autoScrollOpen={galleryAutoScroll.isOpen}
                autoScrollPlaying={galleryAutoScroll.isPlaying}
                onToggleAutoScroll={galleryAutoScroll.toggleOpen}
              />

              <div
                ref={galleryScrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (
                    hasMoreMedia &&
                    !isFetchingMoreMedia &&
                    el.scrollHeight - el.scrollTop - el.clientHeight < 800
                  ) {
                    handleLoadMoreMedia();
                  }
                }}
                className="flex-1 overflow-y-auto"
              >
                <MasonryGallery
                  items={mediaItems}
                  isLoading={mediaQuery.isLoading}
                  selectedId={selectedMedia?.id ?? null}
                  bulkSelectedIds={bulkSelectedIds}
                  isBlurred={isBlurred}
                  inspectorOpen={inspectorOpen}
                  onSelect={(item) => setSelectedMediaId(item.id)}
                  onToggleBulkSelect={(item, shiftKey) =>
                    handleToggleBulkSelect(item, shiftKey, mediaItems)
                  }
                  onOpenLightbox={(item) => {
                    setSelectedMediaId(item.id);
                    setLightboxMediaId(item.id);
                  }}
                  onToggleFavorite={handleToggleFavorite}
                  onClearFilters={handleClearFilters}
                  hasActiveFilters={hasActiveFilters}
                />

                {(hasMoreMedia || isFetchingMoreMedia) && (
                  <div className="flex justify-center pb-10 pt-2">
                    <button
                      type="button"
                      onClick={handleLoadMoreMedia}
                      disabled={isFetchingMoreMedia}
                      className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-60 transition-colors"
                    >
                      {isFetchingMoreMedia && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>
                        {isFetchingMoreMedia
                          ? 'Loading more media…'
                          : `Load more (${mediaItems.length} of ${totalMediaCount})`}
                      </span>
                    </button>
                  </div>
                )}

                <AutoScrollDock
                  controller={galleryAutoScroll}
                  liftForBulkToolbar={bulkSelectedIds.size > 0}
                />

                <BulkActionToolbar
                  selectedCount={bulkSelectedIds.size}
                  totalVisibleCount={mediaItems.length}
                  isMoving={bulkMoveSourceMutation.isPending}
                  onSelectAll={() => handleSelectAllBulk(mediaItems)}
                  onClearSelection={handleClearBulkSelection}
                  onMoveSourceFolder={handleBulkMoveSourceFolder}
                />
              </div>
            </div>

            {inspectorOpen && (
              <div className="hidden xl:block h-full">
                <InspectorSidebar
                  item={selectedMedia}
                  availableTags={tags}
                  isBlurred={isBlurred}
                  isMovingSource={moveSourceMutation.isPending}
                  onClose={() => setInspectorOpen(false)}
                  onOpenLightbox={(item) => setLightboxMediaId(item.id)}
                  onRate={handleRate}
                  onToggleFavorite={handleToggleFavorite}
                  onTrash={handleTrash}
                  onAddTag={handleAddTag}
                  onRemoveTag={handleRemoveTag}
                  onFilterByTag={handleFilterByTag}
                  onFilterByQuery={handleFilterByQuery}
                  onSelectPerformer={handleOpenProfile}
                  onMoveSourceFolder={handleMoveSourceFolder}
                />
              </div>
            )}
          </div>
        )}

        {activeSection === 'performers' &&
          activeProfileId !== null &&
          !activeProfilePerformer &&
          performersQuery.isLoading && (
            <div className="flex flex-1 items-center justify-center bg-zinc-950 text-xs text-zinc-500">
              Loading performer profile…
            </div>
          )}

        {activeSection === 'performers' && activeProfilePerformer && (
          <PerformerDetailView
            performer={activeProfilePerformer}
            timeline={performerTimelineQuery.data}
            activeTab={activeProfileTab}
            onChangeTab={setActiveProfileTab}
            mediaItems={mediaItems}
            totalMediaCount={totalMediaCount}
            hasMoreMedia={hasMoreMedia}
            isFetchingMoreMedia={isFetchingMoreMedia}
            onLoadMoreMedia={handleLoadMoreMedia}
            isLightboxOpen={lightboxMediaId !== null}
            availableTags={tags}
            isLoadingMedia={mediaQuery.isLoading}
            isBlurred={isBlurred}
            unitSystem={unitSystem}
            isScanning={
              triggerScanMutation.isPending ||
              Boolean(scannerStatusQuery.data?.is_running)
            }
            isSyncing={
              syncPerformerMutation.isPending || syncSourceMutation.isPending
            }
            isMovingSource={moveSourceMutation.isPending}
            isBulkMovingSource={bulkMoveSourceMutation.isPending}
            defaultSyncIntervalMinutes={
              runtimeSettingsQuery.data?.auto_sync_interval_minutes ?? 360
            }
            defaultSyncMode={
              runtimeSettingsQuery.data?.default_sync_mode ?? 'unlimited'
            }
            defaultMaxItemsPerSync={
              runtimeSettingsQuery.data?.max_items_per_sync ?? 0
            }
            inspectorOpen={inspectorOpen}
            selectedMediaId={selectedMedia?.id ?? null}
            bulkSelectedIds={bulkSelectedIds}
            onToggleInspector={() => setInspectorOpen((prev) => !prev)}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onBack={() => {
              setActiveProfileId(null);
              setActiveProfileTab('all');
            }}
            onEditPerformer={(performer) => {
              setEditingPerformer(performer);
              setModalError(null);
              setPerformerModalOpen(true);
            }}
            onScanFolder={(performerName) =>
              triggerScanMutation.mutate(performerName)
            }
            onSyncPerformer={async (performerId, options) => {
              await syncPerformerMutation.mutateAsync({ performerId, options });
            }}
            onSyncSource={async (sourceId, options) => {
              await syncSourceMutation.mutateAsync({ sourceId, options });
            }}
            onOpenJobs={() => setActiveSection('jobs')}
            onSelectMedia={(item) => setSelectedMediaId(item.id)}
            onToggleBulkSelect={handleToggleBulkSelect}
            onSelectAllBulk={handleSelectAllBulk}
            onClearBulkSelection={handleClearBulkSelection}
            onOpenLightbox={(item) => {
              setSelectedMediaId(item.id);
              setLightboxMediaId(item.id);
            }}
            onToggleFavorite={handleToggleFavorite}
            onRate={handleRate}
            onTrash={handleTrash}
            onAddTag={handleAddTag}
            onRemoveTag={handleRemoveTag}
            onMoveSourceFolder={handleMoveSourceFolder}
            onBulkMoveSourceFolder={handleBulkMoveSourceFolder}
            onFilterByTagInGallery={handleFilterByTag}
            onFilterInGallery={handleFilterByQuery}
            onAddSource={async (performerId, payload) => {
              await addSourceMutation.mutateAsync({ performerId, payload });
            }}
            onUpdateSource={async (performerId, sourceId, payload) => {
              await updateSourceMutation.mutateAsync({
                performerId,
                sourceId,
                payload,
              });
            }}
            onDeleteSource={(performerId, sourceId) =>
              deleteSourceMutation.mutate({ performerId, sourceId })
            }
          />
        )}

        {activeSection === 'performers' &&
          !activeProfilePerformer &&
          !(activeProfileId !== null && performersQuery.isLoading) && (
          <PerformersView
            performers={performers}
            isLoading={performersQuery.isLoading}
            isBlurred={isBlurred}
            scanStatus={scannerStatusQuery.data}
            isTriggeringScan={triggerScanMutation.isPending}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onOpenCreate={() => {
              setEditingPerformer(null);
              setModalError(null);
              setPerformerModalOpen(true);
            }}
            onOpenBabepediaImport={() => {
              setBabepediaError(null);
              setBabepediaModalOpen(true);
            }}
            onScanLibrary={() => triggerScanMutation.mutate(undefined)}
            onEdit={(performer) => {
              setEditingPerformer(performer);
              setModalError(null);
              setPerformerModalOpen(true);
            }}
            onDelete={(performer) => deletePerformerMutation.mutate(performer.id)}
            onOpenProfile={handleOpenProfile}
            onOpenGallery={(performerId) => {
              setSelectedPerformerId(performerId);
              setActiveProfileId(null);
              setActiveSection('gallery');
            }}
            onSyncPerformer={(performerId) => {
              syncPerformerMutation.mutate(
                { performerId },
                {
                  onSuccess: () => setActiveSection('jobs'),
                }
              );
            }}
          />
        )}

        {activeSection === 'jobs' && (
          <JobsView
            jobsData={jobsQuery.data}
            performers={performers}
            isLoading={jobsQuery.isLoading}
            isSyncing={
              syncPerformerMutation.isPending ||
              syncSourceMutation.isPending ||
              triggerScheduledSyncMutation.isPending
            }
            defaultSyncMode={
              runtimeSettingsQuery.data?.default_sync_mode ?? 'unlimited'
            }
            defaultMaxItemsPerSync={
              runtimeSettingsQuery.data?.max_items_per_sync ?? 0
            }
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onSyncPerformer={async (performerId, options) => {
              await syncPerformerMutation.mutateAsync({ performerId, options });
            }}
            onSyncSource={async (sourceId, options) => {
              await syncSourceMutation.mutateAsync({ sourceId, options });
            }}
            onTriggerScheduledSync={async () => {
              await triggerScheduledSyncMutation.mutateAsync();
            }}
            onCancelJob={(jobId) => cancelJobMutation.mutate(jobId)}
            onRetryJob={(jobId, options) => retryJobMutation.mutate({ jobId, options })}
            onDeleteJob={(jobId) => deleteJobMutation.mutate(jobId)}
            onOpenSettings={() => setActiveSection('settings')}
            onOpenPerformerProfile={handleOpenProfile}
          />
        )}

        {activeSection === 'duplicates' && (
          <NearDuplicatesView
            data={duplicatesQuery.data}
            isLoading={duplicatesQuery.isLoading || duplicatesQuery.isFetching}
            isMerging={mergeDuplicateMutation.isPending}
            isDismissing={dismissDuplicateMutation.isPending}
            isBlurred={isBlurred}
            minDistance={dupMinDistance}
            maxDistance={dupMaxDistance}
            globalScope={dupGlobalScope}
            onChangeRange={(min, max) => {
              setDupMinDistance(min);
              setDupMaxDistance(max);
            }}
            onToggleGlobalScope={() => setDupGlobalScope((prev) => !prev)}
            onRefresh={() => {
              void duplicatesQuery.refetch();
            }}
            onMerge={async (keepId, discardId) => {
              await mergeDuplicateMutation.mutateAsync({ keepId, discardId });
            }}
            onDismiss={async (itemAId, itemBId) => {
              await dismissDuplicateMutation.mutateAsync({ itemAId, itemBId });
            }}
            onOpenMobileNav={() => setMobileNavOpen(true)}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            health={healthQuery.data}
            runtimeSettings={runtimeSettingsQuery.data}
            cookies={cookiesQuery.data ?? []}
            scanStatus={scannerStatusQuery.data}
            authStatus={authStatusQuery.data}
            isTriggeringScan={triggerScanMutation.isPending}
            isSavingSettings={updateRuntimeSettingsMutation.isPending}
            isSavingCookie={
              saveCookieTextMutation.isPending ||
              uploadCookieFileMutation.isPending ||
              deleteCookieMutation.isPending
            }
            isTriggeringAutoSync={triggerScheduledSyncMutation.isPending}
            isUpdatingPin={updatePinMutation.isPending || lockMutation.isPending}
            onScanLibrary={() => triggerScanMutation.mutate(undefined)}
            onSaveRuntimeSettings={async (payload) => {
              await updateRuntimeSettingsMutation.mutateAsync(payload);
            }}
            onSaveCookieText={async (scope, content) => {
              await saveCookieTextMutation.mutateAsync({ scope, content });
            }}
            onUploadCookieFile={async (scope, file) => {
              await uploadCookieFileMutation.mutateAsync({ scope, file });
            }}
            onDeleteCookie={async (scope) => {
              await deleteCookieMutation.mutateAsync(scope);
            }}
            onTriggerScheduledSync={async () => {
              await triggerScheduledSyncMutation.mutateAsync();
              setActiveSection('jobs');
            }}
            onUpdatePinLock={async (payload) => {
              await updatePinMutation.mutateAsync(payload);
            }}
            onLockNow={async () => {
              await lockMutation.mutateAsync();
            }}
            isBlurred={isBlurred}
            onToggleBlur={toggleBlur}
            unitSystem={unitSystem}
            onChangeUnitSystem={setUnitSystem}
            onOpenMobileNav={() => setMobileNavOpen(true)}
          />
        )}
      </main>

      {lightboxIndex >= 0 && (
        <Lightbox
          items={mediaItems}
          currentIndex={lightboxIndex}
          hasMore={hasMoreMedia}
          onLoadMore={handleLoadMoreMedia}
          availableTags={tags}
          isBlurred={isBlurred}
          onToggleBlur={toggleBlur}
          onClose={() => setLightboxMediaId(null)}
          onNavigate={(nextIdx) => {
            const next = mediaItems[nextIdx];
            if (next) {
              setLightboxMediaId(next.id);
              setSelectedMediaId(next.id);
            }
          }}
          onToggleFavorite={handleToggleFavorite}
          onRate={handleRate}
          onAddTag={handleAddTag}
          onRemoveTag={handleRemoveTag}
          onTrash={handleTrash}
        />
      )}

      <PerformerModal
        open={performerModalOpen}
        editingPerformer={editingPerformer}
        isSubmitting={
          createPerformerMutation.isPending || updatePerformerMutation.isPending
        }
        errorMessage={modalError}
        onClose={() => {
          setPerformerModalOpen(false);
          setEditingPerformer(null);
          setModalError(null);
        }}
        onSubmit={(payload) => {
          if (editingPerformer) {
            updatePerformerMutation.mutate({
              id: editingPerformer.id,
              payload,
            });
          } else {
            createPerformerMutation.mutate(payload as PerformerCreatePayload);
          }
        }}
      />

      <BabepediaImportModal
        open={babepediaModalOpen}
        isBlurred={isBlurred}
        isFetchingPreview={babepediaPreviewMutation.isPending}
        isImporting={babepediaImportMutation.isPending}
        errorMessage={babepediaError}
        onClose={() => {
          setBabepediaModalOpen(false);
          setBabepediaError(null);
        }}
        onFetchPreview={(url, html) =>
          babepediaPreviewMutation.mutateAsync({ url, html })
        }
        onImport={(payload) => babepediaImportMutation.mutate(payload)}
      />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TroveWorkspace />
    </QueryClientProvider>
  );
}
