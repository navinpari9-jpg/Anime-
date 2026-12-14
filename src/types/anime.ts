export interface JikanImageSet {
  image_url: string;
  small_image_url?: string;
  large_image_url?: string;
}

export interface JikanNamedEntity {
  mal_id: number;
  type?: string;
  name: string;
  url?: string;
}

export interface JikanAnime {
  mal_id: number;
  url?: string;
  images: {
    jpg: JikanImageSet;
    webp?: JikanImageSet;
  };
  trailer?: {
    youtube_id?: string | null;
    url?: string | null;
    images?: {
      maximum_image_url?: string | null;
      large_image_url?: string | null;
    };
  };
  title: string;
  title_english?: string | null;
  title_japanese?: string | null;
  type?: string | null;
  source?: string | null;
  episodes?: number | null;
  status?: string | null;
  airing?: boolean;
  aired?: {
    string?: string | null;
    from?: string | null;
    to?: string | null;
  };
  duration?: string | null;
  rating?: string | null;
  score?: number | null;
  scored_by?: number | null;
  rank?: number | null;
  popularity?: number | null;
  members?: number | null;
  favorites?: number | null;
  synopsis?: string | null;
  background?: string | null;
  season?: string | null;
  year?: number | null;
  studios?: JikanNamedEntity[];
  genres?: JikanNamedEntity[];
  themes?: JikanNamedEntity[];
  demographics?: JikanNamedEntity[];
  relations?: Array<{
    relation: string;
    entry: JikanNamedEntity[];
  }>;
}

export interface JikanCharacterRole {
  character: {
    mal_id: number;
    name: string;
    images: {
      jpg: { image_url: string };
      webp?: { image_url: string };
    };
  };
  role: string;
  favorites?: number;
  voice_actors?: Array<{
    person: {
      mal_id: number;
      name: string;
      images?: { jpg?: { image_url: string } };
    };
    language: string;
  }>;
}

export interface JikanRecommendation {
  entry: {
    mal_id: number;
    title: string;
    images: {
      jpg: JikanImageSet;
      webp?: JikanImageSet;
    };
  };
  votes?: number;
}

export interface JikanCharacter {
  mal_id: number;
  url?: string;
  images: {
    jpg: { image_url: string };
    webp?: { image_url: string };
  };
  name: string;
  name_kanji?: string | null;
  nicknames?: string[];
  favorites?: number;
  about?: string | null;
  featured_series?: string | null;
  abilities?: string[];
  relationships?: string[];
  anime?: Array<{
    role: string;
    anime: {
      mal_id: number;
      title: string;
      images: {
        jpg: JikanImageSet;
        webp?: JikanImageSet;
      };
    };
  }>;
  voices?: Array<{
    language: string;
    person: {
      mal_id: number;
      name: string;
      images?: { jpg?: { image_url: string } };
    };
  }>;
}

export interface JikanPagination {
  last_visible_page: number;
  has_next_page: boolean;
  current_page?: number;
  items?: {
    count: number;
    total: number;
    per_page: number;
  };
}

export type WatchStatus = 'watching' | 'completed' | 'plan_to_watch' | 'on_hold' | 'dropped';

export interface WatchlistItem {
  id: number;
  user_id: number;
  mal_id: number;
  title: string;
  image_url: string;
  episodes_total: number;
  episodes_watched: number;
  status: WatchStatus;
  score: number;
  is_favorite: boolean;
  year: number | null;
  genres: string[];
  updated_at: string;
}

export interface UserProfile {
  id: number;
  firebase_uid?: string;
  username: string;
  email: string;
  display_name: string;
  avatar_url: string;
  bio: string;
  favorite_genres: string[];
  preferences: {
    spoilerFreeAI: boolean;
    discoverView: 'grid' | 'list';
  };
  role: string;
  created_at: string;
}

export interface CommunityComment {
  id: number;
  post_id: number;
  user_id: number | null;
  author_name: string;
  author_username: string;
  content: string;
  created_at: string;
}

export interface CommunityPost {
  id: number;
  user_id: number | null;
  author_name: string;
  author_username: string;
  category: 'discussion' | 'review' | 'theory' | 'recommendation';
  title: string;
  content: string;
  anime_mal_id: number | null;
  anime_title: string;
  rating: number | null;
  likes_count: number;
  comments_count: number;
  liked_by_me: boolean;
  comments: CommunityComment[];
  created_at: string;
}

export interface PollOption {
  id: number;
  poll_id: number;
  label: string;
  character_mal_id: number | null;
  votes_count: number;
}

export interface CommunityPoll {
  id: number;
  question: string;
  description: string;
  created_by_name: string;
  created_at: string;
  options: PollOption[];
  total_votes: number;
  user_vote_option_id: number | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  content: string;
  timestamp: string;
}

export type WatchSourceType =
  | 'owned_video'
  | 'licensed_video'
  | 'hls_stream'
  | 'authorized_iframe'
  | 'youtube_playlist'
  | 'trailer'
  | 'provider';

export type ManagedSourceType =
  | 'owned_video'
  | 'licensed_video'
  | 'hls_stream'
  | 'authorized_iframe'
  | 'official_trailer'
  | 'official_provider';

export type AvailabilityStatus =
  | 'available'
  | 'subscription_required'
  | 'regional_restriction'
  | 'coming_soon'
  | 'unavailable';

export type PermissionStatus = 'verified' | 'pending' | 'revoked';

export interface WatchSeasonOption {
  mal_id: number;
  title: string;
  relation: string;
  format: string | null;
  episodes: number | null;
  year: number | null;
  poster_url: string;
  is_current: boolean;
}

export type EpisodeUploadStatus =
  | 'uploaded'
  | 'awaiting_video'
  | 'failed'
  | 'external_hls'
  | 'external_mp4';

export type EpisodeStorageProvider = 'firebase_storage' | 'local' | 'external';

export interface WatchEpisode {
  number: number;
  title: string;
  description: string;
  thumbnail: string;
  provider_url: string | null;
  provider_site: string | null;
  duration_minutes: number | null;
  is_official_metadata: boolean;
  upload_status?: EpisodeUploadStatus | 'none';
  video_format?: string;
  has_playable_video?: boolean;
}

export interface VerifiedEmbeddedSource {
  sourceId: string;
  managedEpisodeId?: number;
  requiresPlaybackAuth?: boolean;
  storageProvider?: EpisodeStorageProvider;
  contentType?: string;
  animeId: number;
  seasonNumber?: number;
  episodeNumber: number;
  episodeTitle?: string;
  sourceType: ManagedSourceType | 'youtube_playlist';
  embedUrl: string;
  streamUrl: string;
  providerName: string;
  officialUrl: string;
  region: string;
  permissionStatus: 'verified';
  verifiedAt: string | null;
  playbackEngine: 'html5_video' | 'hls_video' | 'iframe';
  videoFormat?: string;
  durationSeconds?: number;
  isFullEpisode: boolean;
  isExternalChannelEmbed?: boolean;
  supportsProgressTracking: boolean;
  managedByAdmin: boolean;
  playlistId?: string | null;
  notes?: string | null;
}

export interface EpisodePlaybackAccessResponse {
  episodeId: number;
  playbackUrl: string;
  expiresAt: string;
  ttlSeconds: number;
  contentType: string;
  videoFormat: string;
  playbackEngine: 'html5_video' | 'hls_video';
  storageProvider: EpisodeStorageProvider;
  providerName: string;
}

export interface OfficialStreamingProvider {
  id: string;
  site: string;
  providerName: string;
  officialWebsiteUrl: string;
  url: string;
  officialUrl: string;
  region: string;
  availabilityStatus: AvailabilityStatus;
  verifiedAt: string | null;
  notes: string | null;
  language: string | null;
  color: string | null;
  icon: string | null;
  embeddable: boolean;
  embed_url: string | null;
  embed_type: 'youtube_playlist' | 'youtube_video' | null;
  playlist_id: string | null;
  requires_subscription: boolean;
  managedByAdmin: boolean;
}

export interface WatchTrailerInfo {
  available: boolean;
  site: string | null;
  video_id: string | null;
  embed_url: string | null;
  watch_url: string | null;
  thumbnail: string | null;
}

export interface WatchProgressItem {
  id: number;
  user_id: number;
  mal_id: number;
  anime_title: string;
  poster_url: string;
  season_label: string;
  episode_number: number;
  episode_title: string;
  episodes_total: number;
  position_seconds: number;
  duration_seconds: number;
  progress_percent: number;
  completed: boolean;
  source_type: WatchSourceType;
  source_label: string;
  last_watched_at: string;
}

export interface WatchHistoryEntry {
  id: number;
  user_id: number;
  mal_id: number;
  anime_title: string;
  poster_url: string;
  episode_number: number;
  episode_title: string;
  position_seconds: number;
  duration_seconds: number;
  progress_percent: number;
  completed: boolean;
  source_type: WatchSourceType;
  source_label: string;
  watched_at: string;
}

export interface AdminStreamingSource {
  sourceId: number;
  id: number;
  animeId: number;
  animeTitle: string;
  episodeNumber: number;
  sourceType: ManagedSourceType;
  embedUrl: string;
  providerName: string;
  officialWebsiteUrl: string;
  officialUrl: string;
  region: string;
  availabilityStatus: AvailabilityStatus;
  permissionStatus: PermissionStatus;
  licensingNotes: string;
  verifiedAt: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AnimeWatchPayload {
  anime: JikanAnime;
  seasons: WatchSeasonOption[];
  episodes: WatchEpisode[];
  recommendations: JikanRecommendation[];
  verified_episode_sources: VerifiedEmbeddedSource[];
  verified_embedded_sources: VerifiedEmbeddedSource[];
  official_providers: OfficialStreamingProvider[];
  trailer: WatchTrailerInfo;
  allowed_iframe_domains: string[];
  user_progress: WatchProgressItem | null;
  episode_history: WatchHistoryEntry[];
  cached?: boolean;
}

export interface AnimeEpisodeRecord {
  id: number;
  animeId: number;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  storagePath: string;
  storageProvider: EpisodeStorageProvider;
  playbackUrl: string;
  videoFormat: string;
  contentType: string;
  duration: number;
  fileSizeBytes: number;
  originalFilename: string;
  uploadStatus: EpisodeUploadStatus;
  permissionStatus: PermissionStatus;
  errorMessage: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminEpisodeDashboardMetrics {
  totalAnime: number;
  totalEpisodeRecords: number;
  uploadedEpisodes: number;
  verifiedPlayableEpisodes: number;
  awaitingVideoEpisodes: number;
  failedUploads: number;
  totalStorageBytes: number;
}

export type FirebaseStorageStatusCode =
  | 'ready'
  | 'bucket_not_enabled'
  | 'iam_unconfigured'
  | 'unconfigured'
  | 'unreachable';

export interface FirebaseStorageAvailability {
  configured: boolean;
  available: boolean;
  verified: boolean;
  projectId: string;
  bucketName: string;
  statusCode: FirebaseStorageStatusCode;
  reason: string;
  checkedAt: string;
  requirements: string[];
}

export interface AdminEpisodeDashboardPayload {
  metrics: AdminEpisodeDashboardMetrics;
  storageInfo: {
    mode: string;
    firebaseStorageBucket: string;
    firebaseStorage?: FirebaseStorageAvailability;
    folderTemplate: string;
    maxUploadBytes: number;
  };
  recentActivity: AnimeEpisodeRecord[];
}

export interface CsvValidationRow {
  rowNumber: number;
  animeId: number | null;
  animeTitle: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string;
  storagePath: string;
  duration: number;
  status: 'valid' | 'duplicate' | 'error';
  errors: string[];
  existsInDb: boolean;
}

export interface CsvValidationPayload {
  headerError?: string;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  rows: CsvValidationRow[];
}



