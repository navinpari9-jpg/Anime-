import { api } from './api';
import {
  buildEpisodeStoragePath,
  createResumableEpisodeUpload,
  validateVideoFileForStorage,
  type ResumableUploadController,
  type SupportedFirstReleaseVideoExt,
  type SupportedFirstReleaseVideoMime,
} from './firebaseStorageService';
import {
  deleteDriveFile,
  downloadDriveFileBlob,
  DriveAuthRequiredError,
  ensureDriveFolderPath,
  hasDriveAccessToken,
  listDriveFiles,
  uploadFileToDriveResumable,
  type DriveFileItem,
} from './googleDriveService';
import type {
  AnimeEpisodeRecord,
  FirebaseStorageAvailability,
  PermissionStatus,
} from '../types/anime';

/**
 * Provider-independent video storage identifier.
 * - 'local_preview': Stage 1 development & testing only (temporary browser Object URL, never permanently stored).
 * - 'local_server': Self-hosted ANIMEVERSE backend storage (no cloud billing required).
 * - 'firebase_storage': Firebase Cloud Storage adapter (connect later when Cloud Storage is enabled).
 * - 'google_drive': User-authorized Google Drive cloud storage (client-side resumable uploads, Vercel-friendly).
 */
export type VideoStorageProviderId =
  | 'local_preview'
  | 'local_server'
  | 'firebase_storage'
  | 'google_drive';

export const DEFAULT_VIDEO_STORAGE_PROVIDER: VideoStorageProviderId = 'local_preview';

export type VideoPersistenceKind =
  | 'temporary_local_preview'
  | 'server_storage'
  | 'firebase_cloud_storage'
  | 'google_drive';

export interface UploadVideoParams {
  file: File;
  animeId: number;
  animeTitle?: string;
  poster?: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  overwrite?: boolean;
  authorizedToDistribute?: boolean;
  permissionStatus?: PermissionStatus;
  onProgress?: (progress: {
    percent: number;
    bytesTransferred: number;
    totalBytes: number;
    state: 'running' | 'paused' | 'success' | 'canceled' | 'error';
  }) => void;
  onControllerReady?: (controller: {
    pause?: () => boolean;
    resume?: () => boolean;
    cancel: () => void;
  }) => void;
  signal?: AbortSignal;
}

export interface UploadVideoResult {
  id: string;
  provider: VideoStorageProviderId;
  persistence: VideoPersistenceKind;
  isTemporary: boolean;
  animeId: number;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  storagePath: string;
  contentType: SupportedFirstReleaseVideoMime;
  videoFormat: SupportedFirstReleaseVideoExt;
  fileSizeBytes: number;
  originalFilename: string;
  previewObjectUrl?: string;
  savedEpisode?: AnimeEpisodeRecord;
  notice: string;
}

export interface EpisodePlaybackRef {
  episodeId?: number;
  animeId: number;
  seasonNumber?: number;
  episodeNumber: number;
  driveFileId?: string;
}

export interface PlaybackUrlResult {
  url: string;
  provider: VideoStorageProviderId;
  persistence: VideoPersistenceKind;
  isTemporary: boolean;
  playbackEngine: 'html5_video' | 'hls_video';
  contentType: string;
  expiresAt?: string;
  originalFilename?: string;
  fileSizeBytes?: number;
  episodeTitle?: string;
  notice?: string;
}

export interface EpisodeDeleteRef {
  episodeId?: number;
  animeId?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  localPreviewKey?: string;
  driveFileId?: string;
}

export interface ListEpisodesFilter {
  animeId?: number;
  seasonNumber?: number;
  uploadStatus?: string;
  permissionStatus?: string;
  q?: string;
}

export interface StoredEpisodeSummary {
  id: string;
  numericEpisodeId?: number;
  provider: VideoStorageProviderId;
  persistence: VideoPersistenceKind;
  isTemporary: boolean;
  animeId: number;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  storagePath: string;
  contentType: string;
  videoFormat: string;
  fileSizeBytes: number;
  originalFilename: string;
  attachmentStatus:
    | 'temporary_local_preview'
    | 'uploaded'
    | 'external_hls'
    | 'external_mp4'
    | 'awaiting_video'
    | 'failed';
  permissionStatus: PermissionStatus | 'local_preview_only';
  createdAt: string;
  previewObjectUrl?: string;
}

/**
 * Reusable provider-independent storage contract for ANIMEVERSE episode videos.
 * Any storage backend (local preview, self-hosted server, Firebase Storage, S3/R2, etc.)
 * implements these four core methods.
 */
export interface VideoStorageService {
  readonly providerId: VideoStorageProviderId;
  readonly displayName: string;
  readonly requiresCloudBilling: boolean;

  uploadVideo(params: UploadVideoParams): Promise<UploadVideoResult>;
  getPlaybackUrl(ref: EpisodePlaybackRef): Promise<PlaybackUrlResult | null>;
  deleteVideo(ref: EpisodeDeleteRef): Promise<void>;
  listEpisodes(filter?: ListEpisodesFilter): Promise<StoredEpisodeSummary[]>;
}

// ============================================================================
// 1. LOCAL VIDEO PREVIEW IMPLEMENTATION (Development & Testing Only)
//    - No Firebase Storage, no paid billing plan, no server disk required.
//    - Uses browser Object URLs and revokes them on delete / replace / unload.
//    - Never claims temporary local previews are permanently uploaded.
// ============================================================================

export interface LocalPreviewRecord {
  key: string;
  animeId: number;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  objectUrl: string;
  contentType: SupportedFirstReleaseVideoMime;
  videoFormat: SupportedFirstReleaseVideoExt;
  fileSizeBytes: number;
  originalFilename: string;
  attachedAt: string;
}

export function buildLocalPreviewKey(
  animeId: number,
  seasonNumber: number,
  episodeNumber: number
): string {
  return `${Math.max(1, Math.floor(animeId))}:${Math.max(1, Math.floor(seasonNumber))}:${Math.max(
    1,
    Math.floor(episodeNumber)
  )}`;
}

type StoreListener = () => void;

export class LocalPreviewVideoStorageService implements VideoStorageService {
  readonly providerId: VideoStorageProviderId = 'local_preview';
  readonly displayName = 'Local Video Preview (Temporary · Testing Only)';
  readonly requiresCloudBilling = false;

  private records = new Map<string, LocalPreviewRecord>();
  private listeners = new Set<StoreListener>();
  private unloadBound = false;

  private ensureUnloadCleanup(): void {
    if (this.unloadBound || typeof window === 'undefined') return;
    this.unloadBound = true;
    window.addEventListener('beforeunload', () => {
      this.revokeAll();
    });
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber exceptions
      }
    }
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private safeRevokeObjectUrl(url: string): void {
    if (!url) return;
    try {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    } catch {
      // Ignore already-revoked URLs
    }
  }

  async uploadVideo(params: UploadVideoParams): Promise<UploadVideoResult> {
    this.ensureUnloadCleanup();

    const validation = validateVideoFileForStorage(params.file);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const animeId = Math.max(1, Math.floor(params.animeId));
    const seasonNumber = Math.max(1, Math.floor(params.seasonNumber));
    const episodeNumber = Math.max(1, Math.floor(params.episodeNumber));
    const episodeTitle = params.episodeTitle.trim() || `Episode ${episodeNumber}`;
    const key = buildLocalPreviewKey(animeId, seasonNumber, episodeNumber);

    const existing = this.records.get(key);
    if (existing && !params.overwrite) {
      throw new Error(
        `A temporary local preview is already attached for S${String(seasonNumber).padStart(
          2,
          '0'
        )}E${String(episodeNumber).padStart(2, '0')}. Enable overwrite or remove it first.`
      );
    }

    // Revoke any previous Object URL before replacing it
    if (existing) {
      this.safeRevokeObjectUrl(existing.objectUrl);
    }

    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      throw new Error('Browser Object URL API is unavailable in this environment.');
    }

    const objectUrl = URL.createObjectURL(params.file);
    const attachedAt = new Date().toISOString();
    const record: LocalPreviewRecord = {
      key,
      animeId,
      animeTitle: params.animeTitle?.trim() || `Anime #${animeId}`,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      objectUrl,
      contentType: validation.contentType,
      videoFormat: validation.ext,
      fileSizeBytes: validation.fileSize,
      originalFilename: params.file.name,
      attachedAt,
    };

    this.records.set(key, record);
    params.onProgress?.({
      percent: 100,
      bytesTransferred: validation.fileSize,
      totalBytes: validation.fileSize,
      state: 'success',
    });
    this.emitChange();

    const plannedPath = buildEpisodeStoragePath(
      animeId,
      seasonNumber,
      episodeNumber,
      validation.ext
    );

    return {
      id: key,
      provider: 'local_preview',
      persistence: 'temporary_local_preview',
      isTemporary: true,
      animeId,
      animeTitle: record.animeTitle,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      storagePath: plannedPath,
      contentType: validation.contentType,
      videoFormat: validation.ext,
      fileSizeBytes: validation.fileSize,
      originalFilename: params.file.name,
      previewObjectUrl: objectUrl,
      notice:
        'Attached as a temporary local browser preview for development/testing only. This file is NOT permanently uploaded to cloud storage and will be cleared when revoked or when the page reloads.',
    };
  }

  getRecordSync(
    animeId: number,
    episodeNumber: number,
    seasonNumber?: number
  ): LocalPreviewRecord | null {
    if (seasonNumber !== undefined) {
      const exact = this.records.get(buildLocalPreviewKey(animeId, seasonNumber, episodeNumber));
      if (exact) return exact;
    }
    for (const rec of this.records.values()) {
      if (rec.animeId === animeId && rec.episodeNumber === episodeNumber) {
        return rec;
      }
    }
    return null;
  }

  listRecordsForAnimeSync(animeId: number): LocalPreviewRecord[] {
    const list: LocalPreviewRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.animeId === animeId) list.push(rec);
    }
    return list.sort((a, b) =>
      a.seasonNumber !== b.seasonNumber
        ? a.seasonNumber - b.seasonNumber
        : a.episodeNumber - b.episodeNumber
    );
  }

  listAllRecordsSync(): LocalPreviewRecord[] {
    return Array.from(this.records.values()).sort((a, b) =>
      b.attachedAt.localeCompare(a.attachedAt)
    );
  }

  updateMetadataSync(
    key: string,
    patch: { seasonNumber?: number; episodeNumber?: number; episodeTitle?: string }
  ): LocalPreviewRecord | null {
    const existing = this.records.get(key);
    if (!existing) return null;

    const nextSeason =
      patch.seasonNumber !== undefined
        ? Math.max(1, Math.floor(patch.seasonNumber))
        : existing.seasonNumber;
    const nextEpisode =
      patch.episodeNumber !== undefined
        ? Math.max(1, Math.floor(patch.episodeNumber))
        : existing.episodeNumber;
    const nextTitle =
      patch.episodeTitle !== undefined && patch.episodeTitle.trim()
        ? patch.episodeTitle.trim().slice(0, 200)
        : existing.episodeTitle;
    const nextKey = buildLocalPreviewKey(existing.animeId, nextSeason, nextEpisode);

    if (nextKey !== key && this.records.has(nextKey)) {
      throw new Error(
        `A temporary local preview already exists for S${String(nextSeason).padStart(
          2,
          '0'
        )}E${String(nextEpisode).padStart(2, '0')}.`
      );
    }

    const updated: LocalPreviewRecord = {
      ...existing,
      key: nextKey,
      seasonNumber: nextSeason,
      episodeNumber: nextEpisode,
      episodeTitle: nextTitle,
    };

    if (nextKey !== key) {
      this.records.delete(key);
    }
    this.records.set(nextKey, updated);
    this.emitChange();
    return updated;
  }

  async getPlaybackUrl(ref: EpisodePlaybackRef): Promise<PlaybackUrlResult | null> {
    const rec = this.getRecordSync(ref.animeId, ref.episodeNumber, ref.seasonNumber);
    if (!rec) return null;
    return {
      url: rec.objectUrl,
      provider: 'local_preview',
      persistence: 'temporary_local_preview',
      isTemporary: true,
      playbackEngine: 'html5_video',
      contentType: rec.contentType,
      originalFilename: rec.originalFilename,
      fileSizeBytes: rec.fileSizeBytes,
      episodeTitle: rec.episodeTitle,
      notice:
        'Temporary Local Preview (this browser session only — not permanently stored in cloud storage).',
    };
  }

  async deleteVideo(ref: EpisodeDeleteRef): Promise<void> {
    if (ref.localPreviewKey) {
      const existing = this.records.get(ref.localPreviewKey);
      if (existing) {
        this.safeRevokeObjectUrl(existing.objectUrl);
        this.records.delete(ref.localPreviewKey);
        this.emitChange();
      }
      return;
    }

    if (ref.animeId && ref.episodeNumber) {
      const target = this.getRecordSync(ref.animeId, ref.episodeNumber, ref.seasonNumber);
      if (target) {
        this.safeRevokeObjectUrl(target.objectUrl);
        this.records.delete(target.key);
        this.emitChange();
      }
    }
  }

  revokeAll(): void {
    if (this.records.size === 0) return;
    for (const rec of this.records.values()) {
      this.safeRevokeObjectUrl(rec.objectUrl);
    }
    this.records.clear();
    this.emitChange();
  }

  async listEpisodes(filter?: ListEpisodesFilter): Promise<StoredEpisodeSummary[]> {
    const q = filter?.q?.trim().toLowerCase() || '';
    return this.listAllRecordsSync()
      .filter((rec) => {
        if (filter?.animeId && rec.animeId !== filter.animeId) return false;
        if (filter?.seasonNumber && rec.seasonNumber !== filter.seasonNumber) return false;
        if (
          q &&
          !rec.episodeTitle.toLowerCase().includes(q) &&
          !rec.animeTitle.toLowerCase().includes(q) &&
          !rec.originalFilename.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .map((rec) => ({
        id: rec.key,
        provider: 'local_preview',
        persistence: 'temporary_local_preview',
        isTemporary: true,
        animeId: rec.animeId,
        animeTitle: rec.animeTitle,
        seasonNumber: rec.seasonNumber,
        episodeNumber: rec.episodeNumber,
        episodeTitle: rec.episodeTitle,
        storagePath: buildEpisodeStoragePath(
          rec.animeId,
          rec.seasonNumber,
          rec.episodeNumber,
          rec.videoFormat
        ),
        contentType: rec.contentType,
        videoFormat: rec.videoFormat,
        fileSizeBytes: rec.fileSizeBytes,
        originalFilename: rec.originalFilename,
        attachmentStatus: 'temporary_local_preview',
        permissionStatus: 'local_preview_only',
        createdAt: rec.attachedAt,
        previewObjectUrl: rec.objectUrl,
      }));
  }
}

// ============================================================================
// 2. SELF-HOSTED ANIMEVERSE SERVER STORAGE IMPLEMENTATION (No Cloud Billing)
// ============================================================================

function mapDbRecordToSummary(ep: AnimeEpisodeRecord): StoredEpisodeSummary {
  const isFirebase = ep.storageProvider === 'firebase_storage';
  return {
    id: String(ep.id),
    numericEpisodeId: ep.id,
    provider: isFirebase ? 'firebase_storage' : 'local_server',
    persistence: isFirebase ? 'firebase_cloud_storage' : 'server_storage',
    isTemporary: false,
    animeId: ep.animeId,
    animeTitle: ep.animeTitle,
    seasonNumber: ep.seasonNumber,
    episodeNumber: ep.episodeNumber,
    episodeTitle: ep.episodeTitle,
    storagePath: ep.storagePath,
    contentType: ep.contentType || 'video/mp4',
    videoFormat: ep.videoFormat || 'mp4',
    fileSizeBytes: ep.fileSizeBytes,
    originalFilename: ep.originalFilename,
    attachmentStatus: ep.uploadStatus,
    permissionStatus: ep.permissionStatus,
    createdAt: ep.createdAt,
  };
}

export class ServerVideoStorageService implements VideoStorageService {
  readonly providerId: VideoStorageProviderId = 'local_server';
  readonly displayName = 'ANIMEVERSE Server Storage (Self-Hosted · Signed Range)';
  readonly requiresCloudBilling = false;

  async uploadVideo(params: UploadVideoParams): Promise<UploadVideoResult> {
    const validation = validateVideoFileForStorage(params.file);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const controller = new AbortController();
    if (params.signal) {
      params.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    params.onControllerReady?.({
      cancel: () => controller.abort(),
    });

    const result = await api.uploadAdminEpisodeFile(
      {
        file: params.file,
        animeId: params.animeId,
        animeTitle: params.animeTitle,
        poster: params.poster,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        episodeTitle: params.episodeTitle,
        overwrite: params.overwrite,
        authorizedToDistribute: Boolean(params.authorizedToDistribute),
        permissionStatus: params.permissionStatus,
      },
      (pct) => {
        params.onProgress?.({
          percent: pct,
          bytesTransferred: Math.round((pct / 100) * params.file.size),
          totalBytes: params.file.size,
          state: pct >= 100 ? 'success' : 'running',
        });
      },
      controller.signal
    );

    return {
      id: String(result.episode.id),
      provider: 'local_server',
      persistence: 'server_storage',
      isTemporary: false,
      animeId: result.episode.animeId,
      animeTitle: result.episode.animeTitle,
      seasonNumber: result.episode.seasonNumber,
      episodeNumber: result.episode.episodeNumber,
      episodeTitle: result.episode.episodeTitle,
      storagePath: result.episode.storagePath,
      contentType: validation.contentType,
      videoFormat: validation.ext,
      fileSizeBytes: result.episode.fileSizeBytes,
      originalFilename: result.episode.originalFilename,
      savedEpisode: result.episode,
      notice:
        result.episode.permissionStatus === 'verified'
          ? 'Saved to ANIMEVERSE server storage with 15-minute signed HTTP 206 playback.'
          : 'Saved to ANIMEVERSE server storage as Pending until distribution rights are verified.',
    };
  }

  async getPlaybackUrl(ref: EpisodePlaybackRef): Promise<PlaybackUrlResult | null> {
    if (!ref.episodeId) return null;
    const access = await api.requestEpisodePlaybackAccess(ref.episodeId);
    return {
      url: access.playbackUrl,
      provider: access.storageProvider === 'firebase_storage' ? 'firebase_storage' : 'local_server',
      persistence:
        access.storageProvider === 'firebase_storage'
          ? 'firebase_cloud_storage'
          : 'server_storage',
      isTemporary: false,
      playbackEngine: access.playbackEngine,
      contentType: access.contentType,
      expiresAt: access.expiresAt,
    };
  }

  async deleteVideo(ref: EpisodeDeleteRef): Promise<void> {
    if (!ref.episodeId) return;
    await api.deleteAdminEpisode(ref.episodeId);
  }

  async listEpisodes(filter?: ListEpisodesFilter): Promise<StoredEpisodeSummary[]> {
    const res = await api.getAdminEpisodes(filter);
    return (res.episodes || []).map(mapDbRecordToSummary);
  }
}

// ============================================================================
// 3. FIREBASE CLOUD STORAGE ADAPTER (Stage 2 Permanent Video Storage)
//    - Reuses the existing singleton Firebase app & Firebase Auth (knitted-insight-mq6d2).
//    - Verifies bucket availability before attempting resumable uploads so it NEVER
//      claims uploads succeeded when Cloud Storage is unavailable on Starter Tier.
//    - Persists canonical storage paths (never temporary browser Object URLs).
// ============================================================================

export class FirebaseVideoStorageService implements VideoStorageService {
  readonly providerId: VideoStorageProviderId = 'firebase_storage';
  readonly displayName = 'Firebase Cloud Storage';
  readonly requiresCloudBilling = true;

  private lastKnownStatus: FirebaseStorageAvailability | null = null;

  async checkAvailability(forceRefresh = false): Promise<FirebaseStorageAvailability> {
    const res = await api.getFirebaseStorageStatus(forceRefresh);
    this.lastKnownStatus = res.firebaseStorage;
    return res.firebaseStorage;
  }

  getCachedAvailability(): FirebaseStorageAvailability | null {
    return this.lastKnownStatus;
  }

  async uploadVideo(params: UploadVideoParams): Promise<UploadVideoResult> {
    const validation = validateVideoFileForStorage(params.file);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    // Preflight verification: refuse to start or claim success if Cloud Storage bucket is unavailable
    let status: FirebaseStorageAvailability;
    try {
      status = await this.checkAvailability(false);
    } catch {
      const err = new Error(
        'Unable to verify Firebase Cloud Storage availability right now. Confirm you are signed in as an administrator and retry.'
      ) as Error & { code?: string };
      err.code = 'storage/bucket-not-enabled';
      throw err;
    }

    if (!status.available || !status.verified) {
      const err = new Error(status.reason) as Error & { code?: string };
      err.code = 'storage/bucket-not-enabled';
      throw err;
    }

    const effectivePermission: PermissionStatus =
      params.authorizedToDistribute && params.permissionStatus === 'verified'
        ? 'verified'
        : params.permissionStatus === 'revoked'
          ? 'revoked'
          : 'pending';

    const fbCtrl: ResumableUploadController = createResumableEpisodeUpload({
      file: params.file,
      animeId: params.animeId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      episodeTitle: params.episodeTitle,
      permissionStatus: effectivePermission,
      onStateChange: (snap) => {
        params.onProgress?.(snap);
      },
    });

    params.onControllerReady?.({
      pause: () => fbCtrl.pause(),
      resume: () => fbCtrl.resume(),
      cancel: () => {
        fbCtrl.cancel();
      },
    });

    if (params.signal) {
      if (params.signal.aborted) {
        fbCtrl.cancel();
      } else {
        params.signal.addEventListener(
          'abort',
          () => {
            fbCtrl.cancel();
          },
          { once: true }
        );
      }
    }

    const uploaded = await fbCtrl.promise;

    // Never persist temporary browser Object URLs — only canonical Cloud Storage paths
    if (!uploaded.storagePath || uploaded.storagePath.startsWith('blob:')) {
      throw new Error('Invalid permanent storage path returned from Firebase Cloud Storage.');
    }

    const registered = await api.registerAdminFirebaseEpisodeUpload({
      animeId: params.animeId,
      animeTitle: params.animeTitle,
      poster: params.poster,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      episodeTitle: params.episodeTitle,
      storagePath: uploaded.storagePath,
      contentType: uploaded.contentType,
      fileSize: uploaded.fileSize,
      originalFilename: params.file.name,
      overwrite: params.overwrite,
      authorizedToDistribute: Boolean(params.authorizedToDistribute),
      permissionStatus: effectivePermission,
    });

    return {
      id: String(registered.episode.id),
      provider: 'firebase_storage',
      persistence: 'firebase_cloud_storage',
      isTemporary: false,
      animeId: registered.episode.animeId,
      animeTitle: registered.episode.animeTitle,
      seasonNumber: registered.episode.seasonNumber,
      episodeNumber: registered.episode.episodeNumber,
      episodeTitle: registered.episode.episodeTitle,
      storagePath: uploaded.storagePath,
      contentType: uploaded.contentType,
      videoFormat: uploaded.videoFormat,
      fileSizeBytes: uploaded.fileSize,
      originalFilename: params.file.name,
      savedEpisode: registered.episode,
      notice:
        registered.episode.permissionStatus === 'verified'
          ? 'Permanently uploaded to Firebase Cloud Storage and verified for authorized playback.'
          : 'Permanently uploaded to Firebase Cloud Storage as Pending until distribution rights are verified.',
    };
  }

  async getPlaybackUrl(ref: EpisodePlaybackRef): Promise<PlaybackUrlResult | null> {
    if (!ref.episodeId) return null;
    const access = await api.requestEpisodePlaybackAccess(ref.episodeId);
    return {
      url: access.playbackUrl,
      provider: 'firebase_storage',
      persistence: 'firebase_cloud_storage',
      isTemporary: false,
      playbackEngine: access.playbackEngine,
      contentType: access.contentType,
      expiresAt: access.expiresAt,
      notice: 'Authorized short-lived Firebase Cloud Storage playback URL.',
    };
  }

  async deleteVideo(ref: EpisodeDeleteRef): Promise<void> {
    if (!ref.episodeId) return;
    await api.deleteAdminEpisode(ref.episodeId);
  }

  async listEpisodes(filter?: ListEpisodesFilter): Promise<StoredEpisodeSummary[]> {
    const res = await api.getAdminEpisodes(filter);
    return (res.episodes || [])
      .filter((ep) => ep.storageProvider === 'firebase_storage')
      .map(mapDbRecordToSummary);
  }
}

// ============================================================================
// 4. GOOGLE DRIVE STORAGE ADAPTER (Client-Side Resumable Uploads · Vercel Friendly)
//    - Uses the authenticated user's Google Drive via in-memory OAuth token.
//    - Organizes files under ANIMEVERSE/Episodes/Anime {id}/Season {n}/.
//    - Never stores tokens in localStorage/sessionStorage or proxies video through
//      serverless functions.
// ============================================================================

export class GoogleDriveVideoStorageService implements VideoStorageService {
  readonly providerId: VideoStorageProviderId = 'google_drive';
  readonly displayName = 'Google Drive (Personal Cloud Storage)';
  readonly requiresCloudBilling = false;

  private playbackObjectUrls = new Map<string, string>();
  private unloadBound = false;

  private ensureUnloadCleanup(): void {
    if (this.unloadBound || typeof window === 'undefined') return;
    this.unloadBound = true;
    window.addEventListener('beforeunload', () => {
      this.revokeAllPlaybackUrls();
    });
  }

  revokePlaybackUrl(fileId: string): void {
    const existing = this.playbackObjectUrls.get(fileId);
    if (!existing) return;
    try {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(existing);
      }
    } catch {
      // Ignore already revoked URLs
    }
    this.playbackObjectUrls.delete(fileId);
  }

  revokeAllPlaybackUrls(): void {
    for (const fileId of Array.from(this.playbackObjectUrls.keys())) {
      this.revokePlaybackUrl(fileId);
    }
  }

  async uploadVideo(params: UploadVideoParams): Promise<UploadVideoResult> {
    const validation = validateVideoFileForStorage(params.file);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    if (!hasDriveAccessToken()) {
      throw new DriveAuthRequiredError(
        'Connect your Google Drive account using "Sign in with Google" before uploading to Google Drive.'
      );
    }

    const animeId = Math.max(1, Math.floor(params.animeId));
    const seasonNumber = Math.max(1, Math.floor(params.seasonNumber));
    const episodeNumber = Math.max(1, Math.floor(params.episodeNumber));
    const episodeTitle = params.episodeTitle.trim() || `Episode ${episodeNumber}`;
    const animeTitle = params.animeTitle?.trim() || `Anime #${animeId}`;

    const folderId = await ensureDriveFolderPath([
      'ANIMEVERSE',
      'Episodes',
      `Anime ${animeId}`,
      `Season ${seasonNumber}`,
    ]);

    const existingList = await listDriveFiles({
      folderId,
      appPropertiesFilter: {
        animeverse: 'true',
        animeId: String(animeId),
        seasonNumber: String(seasonNumber),
        episodeNumber: String(episodeNumber),
      },
      pageSize: 5,
    });

    const existingFile = existingList.files[0];
    if (existingFile && !params.overwrite) {
      throw new Error(
        `Episode S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(
          2,
          '0'
        )} already exists in Google Drive ("${existingFile.name}"). Enable overwrite to replace it.`
      );
    }

    const controller = new AbortController();
    if (params.signal) {
      if (params.signal.aborted) {
        controller.abort();
      } else {
        params.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }
    params.onControllerReady?.({
      cancel: () => controller.abort(),
    });

    const epTag = `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
    const safeTitlePart = episodeTitle
      .replace(/[^a-zA-Z0-9 _-]+/g, '')
      .trim()
      .slice(0, 60);
    const targetFileName = `${epTag}${safeTitlePart ? ` - ${safeTitlePart}` : ''}.${validation.ext}`;

    const uploaded: DriveFileItem = await uploadFileToDriveResumable({
      file: params.file,
      fileName: targetFileName,
      mimeType: validation.contentType,
      parentFolderId: folderId,
      existingFileId: existingFile?.id,
      appProperties: {
        animeverse: 'true',
        animeId: String(animeId),
        animeTitle: animeTitle.slice(0, 80),
        seasonNumber: String(seasonNumber),
        episodeNumber: String(episodeNumber),
        episodeTitle: episodeTitle.slice(0, 80),
      },
      onProgress: params.onProgress,
      signal: controller.signal,
    });

    return {
      id: uploaded.id,
      provider: 'google_drive',
      persistence: 'google_drive',
      isTemporary: false,
      animeId,
      animeTitle,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      storagePath: `gdrive://${uploaded.id}`,
      contentType: validation.contentType,
      videoFormat: validation.ext,
      fileSizeBytes: Number(uploaded.size) || validation.fileSize,
      originalFilename: uploaded.name || params.file.name,
      notice: existingFile
        ? `Replaced "${uploaded.name}" in your Google Drive (ANIMEVERSE/Episodes/Anime ${animeId}/Season ${seasonNumber}).`
        : `Uploaded "${uploaded.name}" directly to your Google Drive (ANIMEVERSE/Episodes/Anime ${animeId}/Season ${seasonNumber}).`,
    };
  }

  async getPlaybackUrl(ref: EpisodePlaybackRef): Promise<PlaybackUrlResult | null> {
    if (!hasDriveAccessToken()) {
      return null;
    }

    let fileId = ref.driveFileId || '';
    let matchedFile: DriveFileItem | undefined;

    if (!fileId) {
      const list = await listDriveFiles({
        appPropertiesFilter: {
          animeverse: 'true',
          animeId: String(Math.max(1, Math.floor(ref.animeId))),
          ...(ref.seasonNumber ? { seasonNumber: String(Math.max(1, Math.floor(ref.seasonNumber))) } : {}),
          episodeNumber: String(Math.max(1, Math.floor(ref.episodeNumber))),
        },
        pageSize: 1,
      });
      matchedFile = list.files[0];
      fileId = matchedFile?.id || '';
    }

    if (!fileId) return null;

    this.ensureUnloadCleanup();
    this.revokePlaybackUrl(fileId);

    const blob = await downloadDriveFileBlob(fileId);
    const objectUrl = URL.createObjectURL(blob);
    this.playbackObjectUrls.set(fileId, objectUrl);

    return {
      url: objectUrl,
      provider: 'google_drive',
      persistence: 'google_drive',
      isTemporary: false,
      playbackEngine: 'html5_video',
      contentType: matchedFile?.mimeType || blob.type || 'video/mp4',
      originalFilename: matchedFile?.name,
      fileSizeBytes: matchedFile?.size ? Number(matchedFile.size) : blob.size,
      episodeTitle: matchedFile?.appProperties?.episodeTitle,
      notice: 'Streaming directly from your authenticated Google Drive account.',
    };
  }

  async deleteVideo(ref: EpisodeDeleteRef): Promise<void> {
    if (!ref.driveFileId) return;
    await deleteDriveFile(ref.driveFileId, false);
    this.revokePlaybackUrl(ref.driveFileId);
  }

  async listEpisodes(filter?: ListEpisodesFilter): Promise<StoredEpisodeSummary[]> {
    if (!hasDriveAccessToken()) {
      return [];
    }

    const appPropertiesFilter: Record<string, string> = { animeverse: 'true' };
    if (filter?.animeId) {
      appPropertiesFilter.animeId = String(Math.max(1, Math.floor(filter.animeId)));
    }
    if (filter?.seasonNumber) {
      appPropertiesFilter.seasonNumber = String(Math.max(1, Math.floor(filter.seasonNumber)));
    }

    const res = await listDriveFiles({
      appPropertiesFilter,
      query: filter?.q,
      pageSize: 100,
    });

    return res.files.map((file) => {
      const props = file.appProperties || {};
      const ext = file.mimeType === 'video/webm' || file.name.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
      return {
        id: file.id,
        provider: 'google_drive',
        persistence: 'google_drive',
        isTemporary: false,
        animeId: Number(props.animeId) || 0,
        animeTitle: props.animeTitle || 'Google Drive Video',
        seasonNumber: Number(props.seasonNumber) || 1,
        episodeNumber: Number(props.episodeNumber) || 1,
        episodeTitle: props.episodeTitle || file.name,
        storagePath: `gdrive://${file.id}`,
        contentType: file.mimeType || 'video/mp4',
        videoFormat: ext,
        fileSizeBytes: Number(file.size) || 0,
        originalFilename: file.name,
        attachmentStatus: 'uploaded',
        permissionStatus: 'verified',
        createdAt: file.modifiedTime || file.createdTime || new Date().toISOString(),
      };
    });
  }
}

// Singleton provider instances for shared React usage
export const localPreviewStorageService = new LocalPreviewVideoStorageService();
export const serverVideoStorageService = new ServerVideoStorageService();
export const firebaseVideoStorageService = new FirebaseVideoStorageService();
export const googleDriveStorageService = new GoogleDriveVideoStorageService();

export function getVideoStorageService(provider: VideoStorageProviderId): VideoStorageService {
  switch (provider) {
    case 'local_preview':
      return localPreviewStorageService;
    case 'local_server':
      return serverVideoStorageService;
    case 'firebase_storage':
      return firebaseVideoStorageService;
    case 'google_drive':
      return googleDriveStorageService;
  }
}
