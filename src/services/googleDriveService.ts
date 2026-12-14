import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  auth,
  googleDriveProvider,
  GOOGLE_DRIVE_SCOPES,
  isFirebaseConfigured,
  mapFirebaseAuthError,
  persistenceReady,
} from '../lib/firebase';

export const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

export const SCOPES = [...GOOGLE_DRIVE_SCOPES];

export interface DriveUserAbout {
  displayName: string;
  emailAddress: string;
  photoLink?: string;
  storageQuota?: {
    limit?: string;
    usage?: string;
    usageInDrive?: string;
  };
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  iconLink?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  trashed?: boolean;
}

export interface DriveListResult {
  files: DriveFileItem[];
  nextPageToken?: string;
}

export interface DriveUploadProgress {
  percent: number;
  bytesTransferred: number;
  totalBytes: number;
  state: 'running' | 'paused' | 'success' | 'canceled' | 'error';
}

export class DriveAuthRequiredError extends Error {
  readonly code = 'drive/auth-required';
  constructor(message = 'Connect your Google Drive account to continue.') {
    super(message);
    this.name = 'DriveAuthRequiredError';
  }
}

// ============================================================================
// IN-MEMORY OAUTH ACCESS TOKEN CACHE ONLY
// Never persisted in localStorage or sessionStorage.
// Cleared automatically whenever Firebase Auth signs out.
// ============================================================================
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedTokenUserUid: string | null = null;
let cachedTokenAcquiredAt = 0;

const tokenListeners = new Set<() => void>();

function notifyTokenListeners(): void {
  tokenListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

// Automatically clear in-memory Drive OAuth token when Firebase user signs out or changes
let authListenerInitialized = false;
function ensureAuthListener(): void {
  if (authListenerInitialized) return;
  authListenerInitialized = true;
  onAuthStateChanged(auth, (user: FirebaseUser | null) => {
    if (!user) {
      if (cachedAccessToken !== null) {
        cachedAccessToken = null;
        cachedTokenUserUid = null;
        cachedTokenAcquiredAt = 0;
        notifyTokenListeners();
      }
    } else if (!isSigningIn && cachedTokenUserUid && cachedTokenUserUid !== user.uid) {
      cachedAccessToken = null;
      cachedTokenUserUid = null;
      cachedTokenAcquiredAt = 0;
      notifyTokenListeners();
    }
  });
}

ensureAuthListener();

export function subscribeDriveAuth(listener: () => void): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

export function initDriveAuth(
  onAuthSuccess?: (user: FirebaseUser, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  return onAuthStateChanged(auth, (user: FirebaseUser | null) => {
    if (user && cachedAccessToken) {
      onAuthSuccess?.(user, cachedAccessToken);
    } else if (!isSigningIn) {
      if (!user) {
        cachedAccessToken = null;
        cachedTokenUserUid = null;
        cachedTokenAcquiredAt = 0;
      }
      onAuthFailure?.();
    }
  });
}

export function clearDriveAccessToken(): void {
  cachedAccessToken = null;
  cachedTokenUserUid = null;
  cachedTokenAcquiredAt = 0;
  notifyTokenListeners();
}

export function hasDriveAccessToken(): boolean {
  return Boolean(cachedAccessToken && auth.currentUser);
}

export async function getDriveAccessToken(): Promise<string | null> {
  if (!auth.currentUser) {
    clearDriveAccessToken();
    return null;
  }
  return cachedAccessToken;
}

export function getDriveTokenAgeMinutes(): number | null {
  if (!cachedAccessToken || !cachedTokenAcquiredAt) return null;
  return Math.max(0, Math.floor((Date.now() - cachedTokenAcquiredAt) / 60_000));
}

/**
 * Authenticates via Firebase Auth popup using the existing singleton Firebase app
 * (`knitted-insight-mq6d2`) and caches the Google Drive OAuth access token in memory.
 * Must be triggered by a user click.
 */
export async function connectGoogleDrive(): Promise<{
  user: FirebaseUser;
  accessToken: string;
}> {
  if (!isFirebaseConfigured) {
    throw new Error('Firebase Authentication is not configured for this project.');
  }

  await persistenceReady;
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleDriveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google did not return a Drive access token. Please allow Google Drive permissions in the sign-in popup and try again.'
      );
    }

    cachedAccessToken = credential.accessToken;
    cachedTokenUserUid = result.user.uid;
    cachedTokenAcquiredAt = Date.now();
    notifyTokenListeners();
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

async function requireToken(): Promise<string> {
  const token = await getDriveAccessToken();
  if (!token) {
    throw new DriveAuthRequiredError();
  }
  return token;
}

async function driveJsonFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = await requireToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    clearDriveAccessToken();
    throw new DriveAuthRequiredError(
      'Your Google Drive session expired. Please click "Sign in with Google" to reconnect.'
    );
  }

  if (res.status === 204) {
    return {} as T;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: { message: text } };
    }
  }

  if (!res.ok) {
    const errObj = parsed.error as { message?: string } | undefined;
    const msg =
      (typeof errObj?.message === 'string' && errObj.message) ||
      `Google Drive API request failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  return parsed as T;
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function getDriveAccountAbout(): Promise<DriveUserAbout> {
  const data = await driveJsonFetch<{
    user?: { displayName?: string; emailAddress?: string; photoLink?: string };
    storageQuota?: { limit?: string; usage?: string; usageInDrive?: string };
  }>(`${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive)`);

  return {
    displayName: data.user?.displayName || auth.currentUser?.displayName || 'Google Drive User',
    emailAddress: data.user?.emailAddress || auth.currentUser?.email || '',
    photoLink: data.user?.photoLink || auth.currentUser?.photoURL || undefined,
    storageQuota: data.storageQuota,
  };
}

export async function listDriveFiles(options?: {
  folderId?: string;
  query?: string;
  onlyVideos?: boolean;
  pageSize?: number;
  pageToken?: string;
  appPropertiesFilter?: Record<string, string>;
}): Promise<DriveListResult> {
  const clauses: string[] = ['trashed = false'];

  if (options?.folderId) {
    clauses.push(`'${escapeDriveQueryLiteral(options.folderId)}' in parents`);
  }
  if (options?.query && options.query.trim()) {
    clauses.push(`name contains '${escapeDriveQueryLiteral(options.query.trim())}'`);
  }
  if (options?.onlyVideos) {
    clauses.push(
      `(mimeType = 'video/mp4' or mimeType = 'video/webm' or mimeType contains 'video/')`
    );
  }
  if (options?.appPropertiesFilter) {
    for (const [k, v] of Object.entries(options.appPropertiesFilter)) {
      clauses.push(
        `appProperties has { key='${escapeDriveQueryLiteral(k)}' and value='${escapeDriveQueryLiteral(v)}' }`
      );
    }
  }

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(Math.min(100, Math.max(1, options?.pageSize ?? 40))),
    orderBy: 'folder,modifiedTime desc',
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,webViewLink,thumbnailLink,iconLink,parents,appProperties)',
  });
  if (options?.pageToken) {
    params.set('pageToken', options.pageToken);
  }

  const data = await driveJsonFetch<DriveListResult>(
    `${DRIVE_API_BASE}/files?${params.toString()}`
  );
  return {
    files: Array.isArray(data.files) ? data.files : [],
    nextPageToken: data.nextPageToken,
  };
}

export async function createDriveFolder(
  name: string,
  parentId?: string
): Promise<DriveFileItem> {
  const cleanName = name.trim().slice(0, 140);
  if (!cleanName) {
    throw new Error('Folder name is required.');
  }

  const body: Record<string, unknown> = {
    name: cleanName,
    mimeType: DRIVE_FOLDER_MIME,
  };
  if (parentId) {
    body.parents = [parentId];
  }

  return driveJsonFetch<DriveFileItem>(
    `${DRIVE_API_BASE}/files?fields=id,name,mimeType,modifiedTime,parents,webViewLink`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}

/**
 * Finds or creates a nested folder path in Google Drive, e.g. ['ANIMEVERSE', 'Anime 38000', 'Season 1'].
 */
export async function ensureDriveFolderPath(segments: string[]): Promise<string> {
  let parentId: string | undefined;

  for (const rawSegment of segments) {
    const segment = rawSegment.trim().slice(0, 120);
    if (!segment) continue;

    const parentClause = parentId
      ? `'${escapeDriveQueryLiteral(parentId)}' in parents`
      : `'root' in parents`;
    const q = `trashed = false and mimeType = '${DRIVE_FOLDER_MIME}' and name = '${escapeDriveQueryLiteral(segment)}' and ${parentClause}`;
    const params = new URLSearchParams({
      q,
      pageSize: '1',
      fields: 'files(id,name)',
    });

    const found = await driveJsonFetch<{ files?: Array<{ id: string; name: string }> }>(
      `${DRIVE_API_BASE}/files?${params.toString()}`
    );

    if (found.files && found.files.length > 0) {
      parentId = found.files[0].id;
    } else {
      const created = await createDriveFolder(segment, parentId);
      parentId = created.id;
    }
  }

  return parentId || 'root';
}

/**
 * Uploads a file to Google Drive using Google Drive's resumable upload session
 * (`uploadType=resumable`) with XHR upload progress and cancellation support.
 */
export async function uploadFileToDriveResumable(params: {
  file: File | Blob;
  fileName: string;
  mimeType: string;
  parentFolderId?: string;
  appProperties?: Record<string, string>;
  existingFileId?: string;
  onProgress?: (progress: DriveUploadProgress) => void;
  signal?: AbortSignal;
}): Promise<DriveFileItem> {
  const token = await requireToken();
  const totalBytes = params.file.size;

  if (params.signal?.aborted) {
    throw new DOMException('Upload cancelled.', 'AbortError');
  }

  const metadata: Record<string, unknown> = {
    name: params.fileName.trim().slice(0, 180),
    mimeType: params.mimeType,
  };
  if (!params.existingFileId && params.parentFolderId) {
    metadata.parents = [params.parentFolderId];
  }
  if (params.appProperties) {
    metadata.appProperties = params.appProperties;
  }

  const initEndpoint = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(params.existingFileId)}?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents,appProperties`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents,appProperties`;

  const initRes = await fetch(initEndpoint, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': params.mimeType,
      'X-Upload-Content-Length': String(totalBytes),
    },
    body: JSON.stringify(metadata),
    signal: params.signal,
  });

  if (initRes.status === 401) {
    clearDriveAccessToken();
    throw new DriveAuthRequiredError();
  }
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(
      `Failed to initiate Google Drive upload (HTTP ${initRes.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`
    );
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive did not return a resumable upload session URL.');
  }

  return new Promise<DriveFileItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    params.signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', params.mimeType);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        const pct = Math.min(100, Math.round((evt.loaded / (evt.total || totalBytes || 1)) * 100));
        params.onProgress?.({
          percent: pct,
          bytesTransferred: evt.loaded,
          totalBytes: evt.total || totalBytes,
          state: 'running',
        });
      }
    };

    xhr.onabort = () => {
      params.signal?.removeEventListener('abort', onAbort);
      params.onProgress?.({
        percent: 0,
        bytesTransferred: 0,
        totalBytes,
        state: 'canceled',
      });
      reject(new DOMException('Upload cancelled by user.', 'AbortError'));
    };

    xhr.onerror = () => {
      params.signal?.removeEventListener('abort', onAbort);
      params.onProgress?.({
        percent: 0,
        bytesTransferred: 0,
        totalBytes,
        state: 'error',
      });
      reject(new Error('Network error while uploading file to Google Drive.'));
    };

    xhr.onload = () => {
      params.signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const item = JSON.parse(xhr.responseText) as DriveFileItem;
          params.onProgress?.({
            percent: 100,
            bytesTransferred: totalBytes,
            totalBytes,
            state: 'success',
          });
          resolve(item);
        } catch {
          reject(new Error('Google Drive upload completed but returned invalid metadata.'));
        }
      } else {
        if (xhr.status === 401) {
          clearDriveAccessToken();
        }
        params.onProgress?.({
          percent: 0,
          bytesTransferred: 0,
          totalBytes,
          state: 'error',
        });
        reject(new Error(`Google Drive upload failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.send(params.file);
  });
}

/**
 * Fetches binary media content from Google Drive using the authenticated user's
 * in-memory OAuth access token and returns a Blob (caller MUST revoke any Object URL created).
 */
export async function downloadDriveFileBlob(
  fileId: string,
  signal?: AbortSignal
): Promise<Blob> {
  const token = await requireToken();
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }
  );
  if (res.status === 401) {
    clearDriveAccessToken();
    throw new DriveAuthRequiredError();
  }
  if (!res.ok) {
    throw new Error(`Unable to read file from Google Drive (HTTP ${res.status}).`);
  }
  return res.blob();
}

export async function downloadDriveFileText(fileId: string): Promise<string> {
  const blob = await downloadDriveFileBlob(fileId);
  return blob.text();
}

/**
 * Renames a file or folder in Google Drive.
 * Callers MUST obtain explicit user confirmation before invoking this mutation.
 */
export async function renameDriveFile(
  fileId: string,
  newName: string
): Promise<DriveFileItem> {
  const cleanName = newName.trim().slice(0, 180);
  if (!cleanName) {
    throw new Error('New file name cannot be empty.');
  }
  return driveJsonFetch<DriveFileItem>(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,webViewLink,parents,appProperties`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName }),
    }
  );
}

/**
 * Moves a file to Google Drive trash or permanently deletes it.
 * Callers MUST obtain explicit user confirmation before invoking this destructive action.
 */
export async function deleteDriveFile(
  fileId: string,
  permanent = false
): Promise<void> {
  if (permanent) {
    await driveJsonFetch<Record<string, never>>(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`,
      { method: 'DELETE' }
    );
    return;
  }

  await driveJsonFetch<DriveFileItem>(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    }
  );
}
