export type PlatformType = 'instagram' | 'tiktok' | 'twitter' | 'reddit' | 'other';
export type MediaType = 'image' | 'video';
export type SortOrder = 'newest' | 'oldest' | 'rating' | 'posted';
export type ScrapeJobStatus = 'queued' | 'running' | 'completed' | 'failed';
export type SyncMode = 'latest' | 'backfill' | 'unlimited';
export type PostedDateSource = 'sidecar' | 'platform_id' | 'exif';
export type NavSection = 'gallery' | 'performers' | 'duplicates' | 'jobs' | 'settings';

export interface SyncRunOptions {
  syncMode?: SyncMode | null;
  maxItems?: number | null;
}

export interface TrackedSource {
  id: number;
  performer_id: number;
  platform: PlatformType;
  url: string;
  handle: string | null;
  is_active: boolean;
  last_synced_at: string | null;
  auto_sync_enabled: boolean;
  sync_interval_minutes?: number | null;
  source_override?: string | null;
  created_at: string;
}

export interface Performer {
  id: number;
  name: string;
  slug: string;
  bio: string | null;
  avatar_path: string | null;
  babepedia_url: string | null;
  aliases: string[];
  metadata_json: Record<string, string | number | boolean | null>;
  stash_id: string | null;
  created_at: string;
  media_count: number;
  source_count: number;
  tracked_sources: TrackedSource[];
}

export interface PerformerCreatePayload {
  name: string;
  bio?: string | null;
  avatar_path?: string | null;
  babepedia_url?: string | null;
  aliases?: string[];
  metadata_json?: Record<string, string | number | boolean | null>;
  stash_id?: string | null;
}

export interface PerformerUpdatePayload {
  name?: string;
  bio?: string | null;
  avatar_path?: string | null;
  babepedia_url?: string | null;
  aliases?: string[];
  metadata_json?: Record<string, string | number | boolean | null>;
  stash_id?: string | null;
}

export interface PerformerListResponse {
  items: Performer[];
  total: number;
  page: number;
  page_size: number;
}

export interface PerformerTimelineYearCount {
  year: number;
  count: number;
}

export interface PerformerTimeline {
  performer_id: number;
  total_items: number;
  verified_count: number;
  earliest_posted_at: string | null;
  latest_posted_at: string | null;
  min_age_at_posting: number | null;
  max_age_at_posting: number | null;
  birthdate_precision: 'day' | 'month' | 'year' | null;
  years: PerformerTimelineYearCount[];
}

export interface MediaProvenance {
  id: number;
  media_item_id: number;
  platform: PlatformType;
  source_url: string;
  post_id: string | null;
  post_title: string | null;
  post_caption: string | null;
  posted_at: string | null;
  subreddit: string | null;
  discovered_at: string;
}

export interface MediaItem {
  id: number;
  performer_id: number;
  performer_name: string | null;
  performer_slug: string | null;
  performer_birthdate?: string | null;
  file_path: string;
  thumb_path: string | null;
  media_url: string;
  thumb_url: string | null;
  media_type: MediaType;
  primary_platform: PlatformType;
  width: number | null;
  height: number | null;
  file_size: number;
  duration_sec: number | null;
  sha256: string;
  phash: string | null;
  original_posted_at: string | null;
  posted_date_source?: PostedDateSource | null;
  rating: number;
  is_favorite: boolean;
  is_trashed: boolean;
  created_at: string;
  tags: string[];
  provenance: MediaProvenance[];
}

export interface MediaListResponse {
  items: MediaItem[];
  total: number;
  page: number;
  page_size: number;
  has_more: boolean;
}

export interface MediaQueryParams {
  performer_id?: number | null;
  media_type?: MediaType | null;
  platform?: PlatformType | null;
  is_favorite?: boolean | null;
  min_rating?: number | null;
  include_trashed?: boolean;
  q?: string;
  sort?: SortOrder;
  page?: number;
  page_size?: number;
}

export interface MediaUpdatePayload {
  rating?: number;
  is_favorite?: boolean;
  is_trashed?: boolean;
}

export interface BulkMediaMoveSourceResponse {
  items: MediaItem[];
  moved_count: number;
  target_folder: string;
}

export interface TagSummary {
  id: number;
  name: string;
  namespace: string | null;
  usage_count: number;
}

export interface HealthResponse {
  status: 'ok';
  app: string;
  version: string;
  config_dir: string;
  media_dir: string;
  downloads_dir?: string;
  database_wal: boolean;
  global_phash_dedup: boolean;
  phash_threshold: number;
}

export interface TrackedSourceCreatePayload {
  platform: PlatformType;
  url: string;
  handle?: string | null;
  is_active?: boolean;
  auto_sync_enabled?: boolean;
  sync_interval_minutes?: number | null;
  source_override?: string | null;
}

export interface TrackedSourceUpdatePayload {
  platform?: PlatformType;
  url?: string;
  handle?: string | null;
  is_active?: boolean;
  auto_sync_enabled?: boolean;
  sync_interval_minutes?: number | null;
  source_override?: string | null;
}

export interface BabepediaSocialLink {
  platform: PlatformType;
  url: string;
  handle: string | null;
  label: string | null;
  auto_sync_enabled?: boolean;
  sync_interval_minutes?: number | null;
  source_override?: string | null;
}

export interface BabepediaPreviewResponse {
  babepedia_url: string;
  name: string;
  bio: string | null;
  avatar_url: string | null;
  aliases: string[];
  metadata_json: Record<string, string>;
  social_links: BabepediaSocialLink[];
  gallery_images?: string[];
  preview_mode?: boolean;
}

export interface BabepediaImportPayload {
  name: string;
  bio?: string | null;
  avatar_path?: string | null;
  avatar_url?: string | null;
  babepedia_url?: string | null;
  aliases: string[];
  metadata_json: Record<string, string>;
  stash_id?: string | null;
  social_links: BabepediaSocialLink[];
  gallery_images?: string[];
}

export interface ScanStatusResponse {
  is_running: boolean;
  started_at: string | null;
  finished_at: string | null;
  target_performer: string | null;
  files_scanned: number;
  files_added: number;
  files_skipped: number;
  performers_created: number;
  thumbs_generated: number;
  current_file: string | null;
  errors: string[];
}

export type CookieScope =
  | 'global'
  | 'instagram'
  | 'tiktok'
  | 'twitter'
  | 'reddit'
  | 'other';

export type JobDiagnosticCode =
  | 'expired_cookies'
  | 'rate_limited'
  | 'auth_required'
  | 'not_found'
  | 'binary_missing'
  | 'cancelled'
  | 'unknown_error';

export interface RuntimeSettings {
  sleep_request_min: number;
  sleep_request_max: number;
  sleep_between_jobs_sec: number;
  max_concurrent_jobs: number;
  default_sync_mode: SyncMode;
  max_items_per_sync: number;
  auto_sync_enabled: boolean;
  auto_sync_interval_minutes: number;
  global_phash_dedup: boolean;
  phash_threshold: number;
  next_auto_sync_at: string | null;
  gallery_dl_available: boolean;
}

export interface RuntimeSettingsUpdatePayload {
  sleep_request_min?: number;
  sleep_request_max?: number;
  sleep_between_jobs_sec?: number;
  max_concurrent_jobs?: number;
  default_sync_mode?: SyncMode;
  max_items_per_sync?: number;
  auto_sync_enabled?: boolean;
  auto_sync_interval_minutes?: number;
  global_phash_dedup?: boolean;
  phash_threshold?: number;
}

export interface CookieFileInfo {
  scope: CookieScope;
  filename: string;
  exists: boolean;
  file_size: number;
  cookie_count: number;
  domains: string[];
  has_expired_entries: boolean;
  expired_count: number;
  earliest_expiry: string | null;
  updated_at: string | null;
}

export type JobPhase =
  | 'queued'
  | 'starting'
  | 'downloading'
  | 'ingesting'
  | 'completed'
  | 'failed';

export type JobTotalSource =
  | 'exact'
  | 'profile_estimate'
  | 'sync_limit'
  | 'backfill_target'
  | 'ingest';

export interface JobProgress {
  phase: JobPhase;
  sync_mode?: SyncMode | null;
  items_processed: number;
  items_total: number | null;
  items_remaining: number | null;
  total_source: JobTotalSource | null;
  progress_percent: number | null;
  rate_per_min: number | null;
  eta_seconds: number | null;
  elapsed_seconds: number | null;
  bytes_downloaded: number;
  archive_existing_count: number | null;
  current_item: string | null;
  queue_position: number | null;
  queue_total: number | null;
}

export interface ScrapeJob {
  id: number;
  performer_id: number;
  performer_name: string | null;
  source_id: number | null;
  source_platform: PlatformType | null;
  source_handle: string | null;
  source_url: string | null;
  status: ScrapeJobStatus;
  items_downloaded: number;
  items_deduped: number;
  sync_mode?: SyncMode | null;
  max_items?: number | null;
  log_output: string;
  staging_path: string | null;
  diagnostic_code: JobDiagnosticCode | null;
  diagnostic_hint: string | null;
  progress_message: string | null;
  progress?: JobProgress | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface ScrapeJobListResponse {
  items: ScrapeJob[];
  total: number;
  queued_count: number;
  running_count: number;
  completed_count: number;
  failed_count: number;
  scheduler_enabled: boolean;
  next_auto_sync_at: string | null;
}

export interface SyncTriggerResponse {
  jobs: ScrapeJob[];
  skipped_sources: number;
  message: string;
}

export interface JobLogEvent {
  id: number;
  line: string;
  items_downloaded: number;
  items_deduped: number;
  progress?: JobProgress | null;
}

export interface JobProgressEvent {
  id: number;
  items_downloaded: number;
  items_deduped: number;
  progress: JobProgress;
}

export interface NearDuplicatePair {
  pair_key: string;
  distance: number;
  left_item: MediaItem;
  right_item: MediaItem;
  recommended_keep_id: number;
  recommendation_reason: string;
}

export interface NearDuplicateListResponse {
  pairs: NearDuplicatePair[];
  total: number;
  min_distance: number;
  max_distance: number;
}

export interface NearDuplicateQueryParams {
  min_distance?: number;
  max_distance?: number;
  global_scope?: boolean;
  performer_id?: number | null;
}

export interface AuthStatus {
  enabled: boolean;
  locked: boolean;
}

export interface AuthPinUpdatePayload {
  enabled: boolean;
  current_secret?: string;
  new_secret?: string;
}



