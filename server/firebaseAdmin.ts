import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

interface FirebaseAppletPublicConfig {
  projectId?: string;
  storageBucket?: string;
}

const DEFAULT_PUBLIC_FIREBASE_CONFIG: Required<FirebaseAppletPublicConfig> = {
  projectId: 'knitted-insight-mq6d2',
  storageBucket: 'knitted-insight-mq6d2.firebasestorage.app',
};

function loadPublicFirebaseConfig(): Required<FirebaseAppletPublicConfig> {
  const candidates: string[] = [path.resolve(process.cwd(), 'firebase-applet-config.json')];
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(dir, '../firebase-applet-config.json'));
  } catch {
    // Ignore if import.meta.url cannot be converted to a file path
  }

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as FirebaseAppletPublicConfig;
        const parsedProjectId =
          typeof parsed.projectId === 'string' &&
          parsed.projectId.trim() &&
          parsed.projectId !== 'remixed-project-id'
            ? parsed.projectId.trim()
            : DEFAULT_PUBLIC_FIREBASE_CONFIG.projectId;
        const parsedBucket =
          typeof parsed.storageBucket === 'string' && parsed.storageBucket.trim()
            ? parsed.storageBucket.trim()
            : DEFAULT_PUBLIC_FIREBASE_CONFIG.storageBucket;
        return { projectId: parsedProjectId, storageBucket: parsedBucket };
      }
    } catch {
      // Try next candidate or fall back to public defaults
    }
  }

  return DEFAULT_PUBLIC_FIREBASE_CONFIG;
}

const { projectId, storageBucket } = loadPublicFirebaseConfig();

let adminApp: App | null = null;

function getFirebaseAdminApp(): App {
  if (!projectId) {
    throw new Error(
      'Firebase projectId is not configured in firebase-applet-config.json.'
    );
  }
  if (!adminApp) {
    // Reuse any existing singleton Firebase Admin app; never initialize a duplicate app.
    // verifyIdToken(token) only requires projectId (no IAM role required).
    // Cloud Storage operations use Application Default Credentials when IAM roles are granted.
    adminApp = getApps().length
      ? getApp()
      : initializeApp({
          projectId,
          ...(storageBucket ? { storageBucket } : {}),
        });
  }
  return adminApp;
}

export function getFirebaseProjectId(): string {
  return projectId;
}

export function getFirebaseStorageBucketName(): string {
  return storageBucket;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken> {
  const app = getFirebaseAdminApp();
  return getAuth(app).verifyIdToken(idToken);
}

export function getAdminStorageBucket() {
  if (!storageBucket) {
    throw new Error(
      'Firebase storageBucket is not configured in firebase-applet-config.json.'
    );
  }
  const app = getFirebaseAdminApp();
  return getStorage(app).bucket(storageBucket);
}

/**
 * Generates a short-lived V4 signed read URL for an object in Firebase Cloud Storage.
 * Requires Application Default Credentials with storage object read + signBlob capability.
 */
export async function issueFirebaseStorageSignedReadUrl(
  storagePath: string,
  ttlSeconds = 900
): Promise<{ url: string; expiresAt: string }> {
  const bucket = getAdminStorageBucket();
  const file = bucket.file(storagePath);
  const expiresMs = Date.now() + ttlSeconds * 1000;
  const [url] = await file.getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: expiresMs,
  });
  return {
    url,
    expiresAt: new Date(expiresMs).toISOString(),
  };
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

const STORAGE_STATUS_CACHE_TTL_MS = 60_000;
const STORAGE_PROBE_TIMEOUT_MS = 4_000;
let cachedStorageStatus: { value: FirebaseStorageAvailability; expiresAt: number } | null = null;

function buildStorageRequirements(bucketName: string): string[] {
  return [
    `Enable Cloud Storage for existing Firebase project "${projectId || 'knitted-insight-mq6d2'}" in Firebase Console (bucket: ${bucketName || 'unconfigured'}).`,
    'Deploy the prepared restrictive security rules with: firebase deploy --only storage',
    'Configure bucket CORS rules for your ANIMEVERSE origin to allow browser resumable uploads.',
    'Grant the backend runtime service account Storage Object Viewer (and Service Account Token Creator for V4 signed playback URLs).',
  ];
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Firebase Storage verification timed out.'));
    }, timeoutMs);
    promise
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Safely verifies whether the configured Firebase Cloud Storage bucket is provisioned
 * and accessible by this backend. Never alters billing, never creates buckets or projects,
 * and never exposes raw service account credentials.
 */
export async function checkFirebaseStorageAvailability(
  forceRefresh = false
): Promise<FirebaseStorageAvailability> {
  const now = Date.now();
  if (!forceRefresh && cachedStorageStatus && cachedStorageStatus.expiresAt > now) {
    return cachedStorageStatus.value;
  }

  const checkedAt = new Date(now).toISOString();
  const requirements = buildStorageRequirements(storageBucket);

  if (!projectId || !storageBucket) {
    const status: FirebaseStorageAvailability = {
      configured: false,
      available: false,
      verified: false,
      projectId,
      bucketName: storageBucket,
      statusCode: 'unconfigured',
      reason:
        'Firebase storageBucket is not configured in firebase-applet-config.json.',
      checkedAt,
      requirements,
    };
    cachedStorageStatus = { value: status, expiresAt: now + STORAGE_STATUS_CACHE_TTL_MS };
    return status;
  }

  try {
    const bucket = getAdminStorageBucket();
    const [exists] = await withTimeout(bucket.exists(), STORAGE_PROBE_TIMEOUT_MS);

    if (!exists) {
      const status: FirebaseStorageAvailability = {
        configured: true,
        available: false,
        verified: false,
        projectId,
        bucketName: storageBucket,
        statusCode: 'bucket_not_enabled',
        reason: `Cloud Storage bucket "${storageBucket}" is not yet enabled on project "${projectId}". Use Local Preview until Firebase Storage is activated.`,
        checkedAt,
        requirements,
      };
      cachedStorageStatus = { value: status, expiresAt: now + STORAGE_STATUS_CACHE_TTL_MS };
      return status;
    }

    const status: FirebaseStorageAvailability = {
      configured: true,
      available: true,
      verified: true,
      projectId,
      bucketName: storageBucket,
      statusCode: 'ready',
      reason: `Firebase Cloud Storage bucket "${storageBucket}" is configured and verified for permanent episode uploads.`,
      checkedAt,
      requirements: [],
    };
    cachedStorageStatus = { value: status, expiresAt: now + STORAGE_STATUS_CACHE_TTL_MS };
    return status;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '';
    const lower = rawMsg.toLowerCase();
    const httpCode =
      err && typeof err === 'object' && 'code' in err ? Number((err as { code?: unknown }).code) : 0;

    let statusCode: FirebaseStorageStatusCode = 'bucket_not_enabled';
    let reason = `Cloud Storage bucket "${storageBucket}" is currently unavailable on project "${projectId}". Enable Firebase Cloud Storage before uploading permanent videos.`;

    if (httpCode === 404 || lower.includes('not found') || lower.includes('does not exist')) {
      statusCode = 'bucket_not_enabled';
      reason = `Cloud Storage bucket "${storageBucket}" has not been created/enabled yet on project "${projectId}" (Google AI Studio Starter Tier does not provision Cloud Storage).`;
    } else if (
      httpCode === 401 ||
      httpCode === 403 ||
      lower.includes('could not load the default credentials') ||
      lower.includes('default credentials') ||
      lower.includes('permission') ||
      lower.includes('forbidden') ||
      lower.includes('unauthorized')
    ) {
      statusCode = 'iam_unconfigured';
      reason = `Cloud Storage bucket "${storageBucket}" could not be verified by the backend (bucket not enabled on Starter Tier or backend storage IAM permissions are not yet configured).`;
    } else if (lower.includes('timed out') || lower.includes('network') || lower.includes('enotfound')) {
      statusCode = 'unreachable';
      reason = `Unable to reach Firebase Cloud Storage for "${storageBucket}" right now. Check network connectivity and bucket availability.`;
    }

    const status: FirebaseStorageAvailability = {
      configured: true,
      available: false,
      verified: false,
      projectId,
      bucketName: storageBucket,
      statusCode,
      reason,
      checkedAt,
      requirements,
    };
    cachedStorageStatus = { value: status, expiresAt: now + STORAGE_STATUS_CACHE_TTL_MS };
    return status;
  }
}

export interface FirebaseStorageObjectMetadata {
  size: number;
  contentType: string;
  customMetadata: Record<string, string>;
}

export async function getFirebaseStorageFileMetadata(
  storagePath: string
): Promise<FirebaseStorageObjectMetadata | null> {
  const bucket = getAdminStorageBucket();
  const file = bucket.file(storagePath);
  const [exists] = await file.exists();
  if (!exists) return null;
  const [meta] = await file.getMetadata();
  const size = Number(meta.size || 0);
  const contentType = String(meta.contentType || 'video/mp4').toLowerCase();
  const rawCustom = (meta.metadata || {}) as Record<string, unknown>;
  const customMetadata: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawCustom)) {
    if (v !== undefined && v !== null) {
      customMetadata[k] = String(v);
    }
  }
  return { size, contentType, customMetadata };
}

export function openFirebaseStorageReadStream(
  storagePath: string,
  range?: { start: number; end: number }
): Readable {
  const bucket = getAdminStorageBucket();
  const file = bucket.file(storagePath);
  return range ? file.createReadStream({ start: range.start, end: range.end }) : file.createReadStream();
}

export async function deleteFirebaseStorageObjectIfExists(storagePath: string): Promise<void> {
  if (!storageBucket || !storagePath) return;
  try {
    const bucket = getAdminStorageBucket();
    await bucket.file(storagePath).delete({ ignoreNotFound: true });
  } catch {
    // Non-fatal if bucket is not yet enabled or IAM is not configured in this environment
  }
}
