import { auth } from '../lib/firebase';
import type {
  AdminEpisodeDashboardPayload,
  AdminStreamingSource,
  AnimeEpisodeRecord,
  AnimeWatchPayload,
  AvailabilityStatus,
  CommunityComment,
  CommunityPoll,
  CommunityPost,
  CsvValidationPayload,
  EpisodePlaybackAccessResponse,
  FirebaseStorageAvailability,
  ManagedSourceType,
  PermissionStatus,
  UserProfile,
  WatchHistoryEntry,
  WatchlistItem,
  WatchProgressItem,
  WatchSourceType,
  WatchStatus,
} from '../types/anime';

async function getBearerToken(forceRefresh = false): Promise<string | null> {
  const currentUser = auth.currentUser;
  if (!currentUser) return null;
  try {
    return await currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  options: { forceTokenRefresh?: boolean; explicitToken?: string } = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const token =
    options.explicitToken ?? (await getBearerToken(Boolean(options.forceTokenRefresh)));
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, {
    ...init,
    headers,
  });

  // If token just expired, refresh once and retry automatically
  if (res.status === 401 && !options.forceTokenRefresh && !options.explicitToken && auth.currentUser) {
    return apiRequest<T>(path, init, { forceTokenRefresh: true });
  }

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      throw new Error('Server returned an unexpected non-JSON response.');
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export const api = {
  // Firebase-backed Auth Sync & Validation
  checkUsername: (username: string) =>
    apiRequest<{ available: boolean; error?: string }>(
      `/api/auth/check-username?username=${encodeURIComponent(username)}`
    ),
  getMe: (explicitToken?: string) =>
    apiRequest<{ user: UserProfile | null }>('/api/auth/me', {}, { explicitToken }),
  syncAuthProfile: (
    payload: { username?: string; displayName?: string } = {},
    explicitToken?: string
  ) =>
    apiRequest<{ user: UserProfile }>(
      '/api/auth/sync',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { explicitToken }
    ),

  // Profile
  updateProfile: (payload: Partial<UserProfile>) =>
    apiRequest<{ user: UserProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getPublicProfile: (username: string) =>
    apiRequest<{
      profile: {
        username: string;
        display_name: string;
        avatar_url: string;
        bio: string;
        favorite_genres: string[];
        created_at: string;
      };
      stats: { total: number; watching: number; completed: number; favorites: number; episodes: number };
      posts: CommunityPost[];
    }>(`/api/profile/${encodeURIComponent(username)}`),

  // Watchlist
  getWatchlist: () => apiRequest<{ items: WatchlistItem[] }>('/api/watchlist'),
  upsertWatchlist: (payload: {
    mal_id: number;
    title: string;
    image_url?: string;
    episodes_total?: number;
    episodes_watched?: number;
    status?: WatchStatus;
    score?: number;
    is_favorite?: boolean;
    year?: number | null;
    genres?: string[];
  }) =>
    apiRequest<{ item: WatchlistItem }>('/api/watchlist', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeWatchlist: (malId: number) =>
    apiRequest<{ ok: boolean }>(`/api/watchlist/${malId}`, { method: 'DELETE' }),

  // Watch Page, Continue Watching, Watch History & Secure Short-Lived Playback Access
  getWatchData: (malId: number) => apiRequest<AnimeWatchPayload>(`/api/watch/anime/${malId}`),
  requestEpisodePlaybackAccess: (episodeId: number) =>
    apiRequest<EpisodePlaybackAccessResponse>(`/api/watch/episodes/${episodeId}/playback-access`, {
      method: 'POST',
    }),
  getContinueWatching: () => apiRequest<{ items: WatchProgressItem[] }>('/api/watch/continue'),
  saveWatchProgress: (payload: {
    mal_id: number;
    anime_title: string;
    poster_url?: string;
    season_label?: string;
    episode_number: number;
    episode_title?: string;
    episodes_total?: number;
    position_seconds?: number;
    duration_seconds?: number;
    progress_percent?: number;
    completed?: boolean;
    source_type?: WatchSourceType;
    source_label?: string;
    sync_watchlist?: boolean;
  }) =>
    apiRequest<{ item: WatchProgressItem; episode_entry: WatchHistoryEntry }>('/api/watch/progress', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeContinueWatching: (malId: number) =>
    apiRequest<{ ok: boolean }>(`/api/watch/continue/${malId}`, { method: 'DELETE' }),
  getWatchHistory: () => apiRequest<{ items: WatchHistoryEntry[] }>('/api/watch/history'),
  deleteWatchHistoryItem: (id: number) =>
    apiRequest<{ ok: boolean }>(`/api/watch/history/${id}`, { method: 'DELETE' }),
  clearWatchHistory: () => apiRequest<{ ok: boolean }>('/api/watch/history', { method: 'DELETE' }),

  // Admin-Only Streaming Source & Official Provider Management
  getAdminStreamingSources: (filters?: {
    animeId?: number;
    status?: string;
    sourceType?: string;
  }) => {
    const qs = new URLSearchParams();
    if (filters?.animeId) qs.set('animeId', String(filters.animeId));
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.sourceType) qs.set('sourceType', filters.sourceType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{ sources: AdminStreamingSource[]; allowedIframeOrigins: string[] }>(
      `/api/admin/streaming-sources${suffix}`
    );
  },
  createAdminStreamingSource: (payload: {
    animeId: number;
    animeTitle?: string;
    poster?: string;
    episodeCount?: number;
    episodeNumber: number;
    sourceType: ManagedSourceType;
    embedUrl?: string;
    providerName: string;
    officialWebsiteUrl?: string;
    officialUrl?: string;
    region: string;
    availabilityStatus: AvailabilityStatus;
    permissionStatus: PermissionStatus;
    licensingNotes?: string;
    verifiedAt?: string;
    enabled: boolean;
  }) =>
    apiRequest<{ source: AdminStreamingSource }>('/api/admin/streaming-sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAdminStreamingSource: (
    id: number,
    payload: Partial<{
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
      verifiedAt: string;
      enabled: boolean;
    }>
  ) =>
    apiRequest<{ source: AdminStreamingSource }>(`/api/admin/streaming-sources/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteAdminStreamingSource: (id: number) =>
    apiRequest<{ ok: boolean }>(`/api/admin/streaming-sources/${id}`, { method: 'DELETE' }),
  uploadAdminVideoFile: async (
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ streamUrl: string; filename: string; sizeBytes: number; mimeType: string }> => {
    const token = await getBearerToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/streaming-sources/upload');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onerror = () => reject(new Error('Network error while uploading video file.'));
      xhr.onload = () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(
            parsed as { streamUrl: string; filename: string; sizeBytes: number; mimeType: string }
          );
        } else {
          reject(
            new Error(
              typeof parsed.error === 'string'
                ? parsed.error
                : `Upload failed (${xhr.status}).`
            )
          );
        }
      };
      const formData = new FormData();
      formData.append('video', file);
      xhr.send(formData);
    });
  },

  // Admin-Only Bulk Episode Management, Dashboard & CSV Import
  getAdminEpisodesDashboard: () =>
    apiRequest<AdminEpisodeDashboardPayload>('/api/admin/episodes/dashboard'),

  getAdminEpisodes: (filters?: {
    animeId?: number;
    seasonNumber?: number;
    uploadStatus?: string;
    permissionStatus?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (filters?.animeId) qs.set('animeId', String(filters.animeId));
    if (filters?.seasonNumber) qs.set('seasonNumber', String(filters.seasonNumber));
    if (filters?.uploadStatus) qs.set('uploadStatus', filters.uploadStatus);
    if (filters?.permissionStatus) qs.set('permissionStatus', filters.permissionStatus);
    if (filters?.q) qs.set('q', filters.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{ episodes: AnimeEpisodeRecord[] }>(`/api/admin/episodes${suffix}`);
  },

  getFirebaseStorageStatus: (forceRefresh = false) =>
    apiRequest<{ firebaseStorage: FirebaseStorageAvailability }>(
      `/api/admin/episodes/storage-status${forceRefresh ? '?refresh=1' : ''}`
    ),

  registerAdminFirebaseEpisodeUpload: (payload: {
    animeId: number;
    animeTitle?: string;
    poster?: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    storagePath: string;
    contentType: 'video/mp4' | 'video/webm';
    fileSize: number;
    originalFilename?: string;
    duration?: number;
    overwrite?: boolean;
    authorizedToDistribute: boolean;
    permissionStatus?: PermissionStatus;
  }) =>
    apiRequest<{ episode: AnimeEpisodeRecord }>('/api/admin/episodes/register-upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  uploadAdminEpisodeFile: async (
    payload: {
      file: File;
      animeId: number;
      animeTitle?: string;
      poster?: string;
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle: string;
      duration?: number;
      overwrite?: boolean;
      authorizedToDistribute: boolean;
      permissionStatus?: PermissionStatus;
    },
    onProgress?: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<{ episode: AnimeEpisodeRecord }> => {
    const token = await getBearerToken();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Upload cancelled.', 'AbortError'));
        return;
      }

      const xhr = new XMLHttpRequest();
      const onAbort = () => {
        xhr.abort();
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const cleanupAbort = () => {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      xhr.open('POST', '/api/admin/episodes/upload');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onabort = () => {
        cleanupAbort();
        reject(new DOMException('Upload cancelled.', 'AbortError'));
      };
      xhr.onerror = () => {
        cleanupAbort();
        reject(new Error('Network error while uploading episode video.'));
      };
      xhr.onload = () => {
        cleanupAbort();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed as { episode: AnimeEpisodeRecord });
        } else {
          reject(
            new Error(
              typeof parsed.error === 'string'
                ? parsed.error
                : `Upload failed (${xhr.status}).`
            )
          );
        }
      };

      const formData = new FormData();
      formData.append('video', payload.file);
      formData.append('animeId', String(payload.animeId));
      formData.append('seasonNumber', String(payload.seasonNumber));
      formData.append('episodeNumber', String(payload.episodeNumber));
      formData.append('episodeTitle', payload.episodeTitle);
      if (payload.animeTitle) formData.append('animeTitle', payload.animeTitle);
      if (payload.poster) formData.append('poster', payload.poster);
      if (typeof payload.duration === 'number' && payload.duration > 0) {
        formData.append('duration', String(payload.duration));
      }
      if (payload.overwrite) formData.append('overwrite', 'true');
      formData.append('authorizedToDistribute', payload.authorizedToDistribute ? 'true' : 'false');
      if (payload.permissionStatus) {
        formData.append('permissionStatus', payload.permissionStatus);
      }
      xhr.send(formData);
    });
  },

  attachAdminEpisodeUrl: (payload: {
    animeId: number;
    animeTitle?: string;
    poster?: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    playbackUrl: string;
    duration?: number;
    overwrite?: boolean;
    permissionStatus?: PermissionStatus;
  }) =>
    apiRequest<{ episode: AnimeEpisodeRecord }>('/api/admin/episodes/attach-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  validateEpisodeCsv: (csv: string) =>
    apiRequest<CsvValidationPayload>('/api/admin/episodes/import-csv/validate', {
      method: 'POST',
      body: JSON.stringify({ csv }),
    }),

  commitEpisodeCsv: (csv: string, overwrite = false) =>
    apiRequest<{
      imported: number;
      updated: number;
      skippedErrors: number;
      skippedDuplicates: number;
      notice: string;
    }>('/api/admin/episodes/import-csv/commit', {
      method: 'POST',
      body: JSON.stringify({ csv, overwrite }),
    }),

  saveAdminEpisodeMetadata: (payload: {
    animeId: number;
    animeTitle?: string;
    poster?: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    overwrite?: boolean;
  }) =>
    apiRequest<{ episode: AnimeEpisodeRecord; notice: string }>('/api/admin/episodes/metadata', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAdminEpisode: (
    id: number,
    payload: Partial<{
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle: string;
      duration: number;
      permissionStatus: PermissionStatus;
    }>
  ) =>
    apiRequest<{ episode: AnimeEpisodeRecord }>(`/api/admin/episodes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteAdminEpisode: (id: number) =>
    apiRequest<{ ok: boolean }>(`/api/admin/episodes/${id}`, { method: 'DELETE' }),

  // Jikan Live Data (rate-limited & cached AnimeService + character directory)
  getAnimeSection: async (
    key: import('./animeService').AnimeSectionKey,
    limit = 10
  ) => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.getSection(key, limit);
  },

  searchAnime: async (params: {
    q?: string;
    genres?: string;
    status?: string;
    year?: string;
    order_by?: string;
    sort?: string;
    page?: number;
    limit?: number;
  }) => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.searchAnime(params);
  },

  getAnimeDetails: async (id: number) => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.getAnimeDetails(id);
  },

  getIconicCharacters: async () => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.getIconicCharacters();
  },

  searchCharacters: async (q: string, page = 1) => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.searchCharacters(q, page);
  },

  getCharacterDetails: async (id: number) => {
    const { AnimeService } = await import('./animeService');
    return AnimeService.getCharacterDetails(id);
  },

  // Community
  getPosts: (category = 'all', sort = 'recent') =>
    apiRequest<{ posts: CommunityPost[] }>(
      `/api/community/posts?category=${encodeURIComponent(category)}&sort=${encodeURIComponent(sort)}`
    ),
  createPost: (payload: {
    category: string;
    title: string;
    content: string;
    anime_mal_id?: number;
    anime_title?: string;
    rating?: number;
  }) =>
    apiRequest<{ post: CommunityPost }>('/api/community/posts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deletePost: (postId: number) =>
    apiRequest<{ ok: boolean }>(`/api/community/posts/${postId}`, { method: 'DELETE' }),
  toggleLikePost: (postId: number) =>
    apiRequest<{ liked: boolean; likes_count: number }>(`/api/community/posts/${postId}/like`, {
      method: 'POST',
    }),
  addComment: (postId: number, content: string) =>
    apiRequest<{ comment: CommunityComment }>(`/api/community/posts/${postId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  getPolls: () => apiRequest<{ polls: CommunityPoll[] }>('/api/community/polls'),
  createPoll: (payload: { question: string; description?: string; options: string[] }) =>
    apiRequest<{ poll: CommunityPoll }>('/api/community/polls', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  votePoll: (pollId: number, optionId: number) =>
    apiRequest<{ options: CommunityPoll['options']; total_votes: number; user_vote_option_id: number }>(
      `/api/community/polls/${pollId}/vote`,
      {
        method: 'POST',
        body: JSON.stringify({ optionId }),
      }
    ),
  submitReport: (payload: {
    target_type: 'post' | 'comment';
    target_id: number;
    reason: string;
    details?: string;
  }) =>
    apiRequest<{ ok: boolean; message: string }>('/api/community/reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ANIME AI streaming
  async streamAnimeAI(
    payload: {
      messages: Array<{ role: 'user' | 'model'; content: string }>;
      spoilerFree: boolean;
      contextTitle?: string;
    },
    onChunk: (text: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    };
    const token = await getBearerToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({ error: 'ANIME AI request failed.' }));
      throw new Error(errBody.error || 'ANIME AI request failed.');
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('Unable to read AI stream.');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    const processEvent = (evt: string) => {
      const line = evt.trim();
      if (!line.startsWith('data:')) return;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) return;
      let parsed: { text?: string; error?: string; done?: boolean };
      try {
        parsed = JSON.parse(jsonStr);
      } catch {
        return;
      }
      if (parsed.error) {
        throw new Error(parsed.error);
      }
      if (parsed.text) {
        onChunk(parsed.text);
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const evt of events) {
          processEvent(evt);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        processEvent(buffer);
      }
    } finally {
      reader.releaseLock();
    }
  },
};
