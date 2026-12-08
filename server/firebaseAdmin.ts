import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

interface AppletFirebaseConfig {
  projectId?: string;
  storageBucket?: string;
}

function readAppletConfig(): AppletFirebaseConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as AppletFirebaseConfig;
  } catch {
    return {};
  }
}

const appletConfig = readAppletConfig();

function resolveProjectId(): string {
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) return envProjectId;
  if (appletConfig.projectId && appletConfig.projectId !== 'remixed-project-id') {
    return appletConfig.projectId.trim();
  }
  return '';
}

function resolveStorageBucket(): string {
  const envBucket = process.env.FIREBASE_STORAGE_BUCKET?.trim();
  if (envBucket) return envBucket;
  if (appletConfig.storageBucket && appletConfig.storageBucket.trim()) {
    return appletConfig.storageBucket.trim();
  }
  return '';
}

const projectId = resolveProjectId();
const storageBucket = resolveStorageBucket();

let adminApp: App | null = null;

function getFirebaseAdminApp(): App {
  if (!projectId) {
    throw new Error(
      'Firebase projectId is not configured. Provision Firebase or set FIREBASE_PROJECT_ID.'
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
      'Firebase storageBucket is not configured. Check firebase-applet-config.json or FIREBASE_STORAGE_BUCKET.'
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

export async function getFirebaseStorageFileMetadata(
  storagePath: string
): Promise<{ size: number; contentType: string } | null> {
  const bucket = getAdminStorageBucket();
  const file = bucket.file(storagePath);
  const [exists] = await file.exists();
  if (!exists) return null;
  const [meta] = await file.getMetadata();
  const size = Number(meta.size || 0);
  const contentType = String(meta.contentType || 'video/mp4');
  return { size, contentType };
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
    // Non-fatal if bucket IAM is not configured in this environment
  }
}
