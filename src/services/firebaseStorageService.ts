import {
  ref,
  uploadBytesResumable,
  type StorageError,
  type UploadTask,
  type UploadTaskSnapshot,
} from 'firebase/storage';
import { auth, firebaseStorageBucket, storage } from '../lib/firebase';
import type { PermissionStatus } from '../types/anime';

export const MAX_FIREBASE_VIDEO_BYTES = 250 * 1024 * 1024; // 250 MB

export type SupportedFirstReleaseVideoMime = 'video/mp4' | 'video/webm';
export type SupportedFirstReleaseVideoExt = 'mp4' | 'webm';

export const SUPPORTED_FIRST_RELEASE_VIDEO_MIMES: readonly SupportedFirstReleaseVideoMime[] = [
  'video/mp4',
  'video/webm',
];

export interface ValidatedVideoFile {
  ok: true;
  contentType: SupportedFirstReleaseVideoMime;
  ext: SupportedFirstReleaseVideoExt;
  fileSize: number;
}

export interface InvalidVideoFile {
  ok: false;
  error: string;
}

export type VideoFileValidationResult = ValidatedVideoFile | InvalidVideoFile;

/**
 * Validates an episode video file for permanent Firebase Cloud Storage uploads:
 * strictly MP4 or WebM, non-empty, and <= 250 MB.
 */
export function validateVideoFileForStorage(file: File): VideoFileValidationResult {
  if (!file || !file.name) {
    return { ok: false, error: 'Invalid video file selected.' };
  }

  if (file.size <= 0) {
    return { ok: false, error: `${file.name}: File is empty (0 bytes).` };
  }

  if (file.size > MAX_FIREBASE_VIDEO_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `${file.name}: ${mb} MB exceeds the 250 MB limit.`,
    };
  }

  const lowerName = file.name.trim().toLowerCase();
  const mime = (file.type || '').trim().toLowerCase();

  if (lowerName.endsWith('.mp4')) {
    if (mime && mime !== 'video/mp4' && mime !== 'application/octet-stream') {
      return {
        ok: false,
        error: `${file.name}: Unexpected MIME type "${mime}" for an MP4 file.`,
      };
    }
    return {
      ok: true,
      contentType: 'video/mp4',
      ext: 'mp4',
      fileSize: file.size,
    };
  }

  if (lowerName.endsWith('.webm')) {
    if (mime && mime !== 'video/webm' && mime !== 'application/octet-stream') {
      return {
        ok: false,
        error: `${file.name}: Unexpected MIME type "${mime}" for a WebM file.`,
      };
    }
    return {
      ok: true,
      contentType: 'video/webm',
      ext: 'webm',
      fileSize: file.size,
    };
  }

  return {
    ok: false,
    error: `${file.name}: Only MP4 (.mp4) and WebM (.webm) video files are supported in this release.`,
  };
}

/**
 * Canonical ANIMEVERSE episode storage path:
 * anime/{animeId}/seasons/{seasonNumber}/episodes/{episodeNumber}.{mp4|webm}
 */
export function buildEpisodeStoragePath(
  animeId: number,
  seasonNumber: number,
  episodeNumber: number,
  ext: SupportedFirstReleaseVideoExt
): string {
  const safeAnimeId = Math.max(1, Math.floor(animeId));
  const safeSeason = Math.max(1, Math.floor(seasonNumber));
  const safeEpisode = Math.max(1, Math.floor(episodeNumber));
  return `anime/${safeAnimeId}/seasons/${safeSeason}/episodes/${safeEpisode}.${ext}`;
}

export function mapFirebaseStorageError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as StorageError).code) : '';

  switch (code) {
    case 'storage/unauthorized':
      return 'Firebase Storage denied this upload. Confirm you are signed in as a verified administrator and that restrictive storage.rules have been deployed.';
    case 'storage/canceled':
      return 'Upload cancelled by administrator.';
    case 'storage/bucket-not-found':
    case 'storage/project-not-found':
    case 'storage/bucket-not-enabled':
      return `Firebase Cloud Storage bucket "${firebaseStorageBucket || 'unconfigured'}" is not enabled yet. Enable Cloud Storage for project knitted-insight-mq6d2 before uploading permanent videos.`;
    case 'storage/quota-exceeded':
      return 'Firebase Cloud Storage quota has been exceeded for this project.';
    case 'storage/unauthenticated':
      return 'Authentication expired. Please sign in again and retry the upload.';
    case 'storage/retry-limit-exceeded':
      return 'Network interruption: upload timed out after retries. Check your connection or Firebase Storage CORS settings and click Retry.';
    case 'storage/invalid-checksum':
      return 'File checksum mismatch during transfer (interrupted upload). Please retry the upload.';
    case 'storage/cannot-slice-blob':
      return 'The local video file changed or became unreadable during upload. Re-select the file and retry.';
    case 'storage/server-file-wrong-size':
      return 'Transferred file size did not match the source video. Please retry the upload.';
    case 'storage/unknown':
      return 'Firebase Storage could not complete the request. Verify Cloud Storage is enabled, storage.rules are deployed, and CORS is configured for this app origin.';
    default:
      if (err instanceof Error && err.message) {
        return err.message;
      }
      return 'Firebase Cloud Storage upload failed due to a network or storage error. You can retry safely.';
  }
}

export interface ResumableUploadProgress {
  percent: number;
  bytesTransferred: number;
  totalBytes: number;
  state: 'running' | 'paused' | 'success' | 'canceled' | 'error';
}

export interface ResumableUploadResult {
  storagePath: string;
  contentType: SupportedFirstReleaseVideoMime;
  videoFormat: SupportedFirstReleaseVideoExt;
  fileSize: number;
  bucket: string;
}

export interface ResumableUploadController {
  storagePath: string;
  pause: () => boolean;
  resume: () => boolean;
  cancel: () => boolean;
  promise: Promise<ResumableUploadResult>;
}

export interface CreateResumableUploadParams {
  file: File;
  animeId: number;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  permissionStatus?: PermissionStatus;
  onStateChange?: (progress: ResumableUploadProgress) => void;
}

/**
 * Starts a resumable upload to Firebase Cloud Storage using uploadBytesResumable
 * on the existing singleton Firebase app (never initializes Firebase twice).
 * Intentionally does NOT call getDownloadURL() so private episode media is never
 * exposed via public download tokens.
 */
export function createResumableEpisodeUpload(
  params: CreateResumableUploadParams
): ResumableUploadController {
  const validation = validateVideoFileForStorage(params.file);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  if (!firebaseStorageBucket) {
    const err = new Error(
      'Firebase storageBucket is not configured. Check firebase-applet-config.json or VITE_FIREBASE_STORAGE_BUCKET.'
    ) as Error & { code?: string };
    err.code = 'storage/bucket-not-enabled';
    throw err;
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    const err = new Error(
      'You must be signed in as a verified administrator to upload episode videos to Firebase Cloud Storage.'
    ) as Error & { code?: string };
    err.code = 'storage/unauthenticated';
    throw err;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const err = new Error(
      'No network connection detected. Reconnect to the internet and retry the resumable upload.'
    ) as Error & { code?: string };
    err.code = 'storage/retry-limit-exceeded';
    throw err;
  }

  const storagePath = buildEpisodeStoragePath(
    params.animeId,
    params.seasonNumber,
    params.episodeNumber,
    validation.ext
  );

  const objectRef = ref(storage, storagePath);
  const task: UploadTask = uploadBytesResumable(objectRef, params.file, {
    contentType: validation.contentType,
    cacheControl: 'private, max-age=0, no-transform',
    customMetadata: {
      uploaderUid: currentUser.uid,
      animeId: String(Math.max(1, Math.floor(params.animeId))),
      seasonNumber: String(Math.max(1, Math.floor(params.seasonNumber))),
      episodeNumber: String(Math.max(1, Math.floor(params.episodeNumber))),
      episodeTitle: params.episodeTitle.trim().slice(0, 200),
      originalFilename: params.file.name.slice(0, 180),
      permissionStatus: params.permissionStatus === 'verified' ? 'verified' : 'pending',
    },
  });

  const emitSnapshot = (snap: UploadTaskSnapshot) => {
    const total = snap.totalBytes || params.file.size || 1;
    const percent = Math.min(100, Math.round((snap.bytesTransferred / total) * 100));
    params.onStateChange?.({
      percent,
      bytesTransferred: snap.bytesTransferred,
      totalBytes: total,
      state: snap.state,
    });
  };

  // Gracefully pause/resume active resumable transfers across transient browser network drops
  const handleOffline = () => {
    try {
      task.pause();
    } catch {
      // Ignore if task already settled
    }
  };
  const handleOnline = () => {
    try {
      task.resume();
    } catch {
      // Ignore if task already settled
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
  }

  const cleanupNetworkListeners = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    }
  };

  const promise = new Promise<ResumableUploadResult>((resolve, reject) => {
    task.on(
      'state_changed',
      (snapshot) => {
        emitSnapshot(snapshot);
      },
      (error) => {
        cleanupNetworkListeners();
        const mappedMessage = mapFirebaseStorageError(error);
        const wrapped = new Error(mappedMessage) as Error & { code?: string };
        wrapped.code = error.code;
        params.onStateChange?.({
          percent: 0,
          bytesTransferred: task.snapshot?.bytesTransferred ?? 0,
          totalBytes: params.file.size,
          state: error.code === 'storage/canceled' ? 'canceled' : 'error',
        });
        reject(wrapped);
      },
      () => {
        cleanupNetworkListeners();
        params.onStateChange?.({
          percent: 100,
          bytesTransferred: params.file.size,
          totalBytes: params.file.size,
          state: 'success',
        });
        resolve({
          storagePath,
          contentType: validation.contentType,
          videoFormat: validation.ext,
          fileSize: params.file.size,
          bucket: firebaseStorageBucket,
        });
      }
    );
  });

  return {
    storagePath,
    pause: () => task.pause(),
    resume: () => task.resume(),
    cancel: () => {
      cleanupNetworkListeners();
      return task.cancel();
    },
    promise,
  };
}
