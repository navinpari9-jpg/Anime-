import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import { auth, firestoreDb } from '../lib/firebase';
import type {
  UserProfile,
  WatchlistItem,
  WatchProgressItem,
  WatchSourceType,
  WatchStatus,
} from '../types/anime';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

/**
 * Structured Firestore error wrapper required for permission/rule diagnostics.
 */
export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ============================================================================
// Blueprint-Synchronized Sanitization Helpers (Matches firebase-blueprint.json)
// ============================================================================

const VALID_WATCH_STATUSES = new Set<WatchStatus>([
  'watching',
  'completed',
  'plan_to_watch',
  'on_hold',
  'dropped',
]);

const VALID_SOURCE_TYPES = new Set<WatchSourceType>([
  'owned_video',
  'licensed_video',
  'hls_stream',
  'authorized_iframe',
  'youtube_playlist',
  'trailer',
  'provider',
]);

function clampInt(value: unknown, min: number, max: number, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}

function sanitizeUsername(raw: string, fallbackUid: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 24);
  if (cleaned.length >= 3) return cleaned;
  const fallback = `user_${fallbackUid.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 12)}`;
  return fallback.length >= 3 ? fallback.slice(0, 24) : 'anime_fan';
}

function sanitizeStringList(list: unknown, maxItems: number, maxItemLen = 40): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().slice(0, maxItemLen))
    .slice(0, maxItems);
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string' && val) {
    return val;
  }
  return new Date().toISOString();
}

export function canSyncFirestoreForUser(fbUser: FirebaseUser | null): fbUser is FirebaseUser {
  return Boolean(fbUser && fbUser.uid && fbUser.emailVerified);
}

// ============================================================================
// 1. User Public Profile (/users/{uid}) & Isolated PII (/users/{uid}/private/info)
// ============================================================================

export async function ensureFirestoreUserProfile(
  fbUser: FirebaseUser,
  profile: UserProfile
): Promise<void> {
  if (!canSyncFirestoreForUser(fbUser)) return;

  const uid = fbUser.uid;
  const userPath = `users/${uid}`;
  const userRef = doc(firestoreDb, 'users', uid);

  const username = sanitizeUsername(profile.username || fbUser.displayName || 'anime_fan', uid);
  const displayName = (profile.display_name || fbUser.displayName || username).trim().slice(0, 48) || 'ANIMEVERSE User';
  const avatarUrl = (profile.avatar_url || fbUser.photoURL || '').trim().slice(0, 500);
  const bio = (profile.bio || '').trim().slice(0, 400);
  const favoriteGenres = sanitizeStringList(profile.favorite_genres, 10, 40);
  const spoilerFreeAI = Boolean(profile.preferences?.spoilerFreeAI ?? true);
  const discoverView = profile.preferences?.discoverView === 'list' ? 'list' : 'grid';

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid,
        username,
        displayName,
        avatarUrl,
        bio,
        favoriteGenres,
        spoilerFreeAI,
        discoverView,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        username,
        displayName,
        avatarUrl,
        bio,
        favoriteGenres,
        spoilerFreeAI,
        discoverView,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  // Isolated PII document (/users/{uid}/private/info)
  const verifiedEmail = (fbUser.email || '').trim().slice(0, 254);
  if (verifiedEmail.length >= 3) {
    const privatePath = `users/${uid}/private/info`;
    const privateRef = doc(firestoreDb, 'users', uid, 'private', 'info');
    try {
      const privSnap = await getDoc(privateRef);
      if (!privSnap.exists()) {
        await setDoc(privateRef, {
          uid,
          email: verifiedEmail,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(privateRef, {
          email: verifiedEmail,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

// ============================================================================
// 2. Cloud Watchlist (/users/{uid}/watchlist/{malId})
// ============================================================================

export async function loadFirestoreWatchlist(uid: string): Promise<WatchlistItem[]> {
  const colPath = `users/${uid}/watchlist`;
  try {
    const q = query(
      collection(firestoreDb, 'users', uid, 'watchlist'),
      where('userId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const malId = clampInt(data.malId, 1, 10_000_000, Number(d.id) || 1);
        const rawYear = clampInt(data.year, 0, 2100, 0);
        return {
          id: malId,
          user_id: 0,
          mal_id: malId,
          title: typeof data.title === 'string' ? data.title : `Anime #${malId}`,
          image_url: typeof data.imageUrl === 'string' ? data.imageUrl : '',
          episodes_total: clampInt(data.episodesTotal, 0, 5000, 0),
          episodes_watched: clampInt(data.episodesWatched, 0, 5000, 0),
          status: VALID_WATCH_STATUSES.has(data.status as WatchStatus)
            ? (data.status as WatchStatus)
            : 'plan_to_watch',
          score: clampInt(data.score, 0, 10, 0),
          is_favorite: Boolean(data.isFavorite),
          year: rawYear > 0 ? rawYear : null,
          genres: sanitizeStringList(data.genres, 6, 40),
          updated_at: toIsoString(data.updatedAt),
        } satisfies WatchlistItem;
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function upsertFirestoreWatchlistItem(
  uid: string,
  item: WatchlistItem
): Promise<void> {
  const malId = clampInt(item.mal_id, 1, 10_000_000, 1);
  const docId = String(malId);
  const docPath = `users/${uid}/watchlist/${docId}`;
  const ref = doc(firestoreDb, 'users', uid, 'watchlist', docId);

  const mutableFields = {
    title: (item.title || `Anime #${malId}`).trim().slice(0, 200) || `Anime #${malId}`,
    imageUrl: (item.image_url || '').trim().slice(0, 500),
    episodesTotal: clampInt(item.episodes_total, 0, 5000, 0),
    episodesWatched: clampInt(item.episodes_watched, 0, 5000, 0),
    status: VALID_WATCH_STATUSES.has(item.status) ? item.status : 'plan_to_watch',
    score: clampInt(item.score, 0, 10, 0),
    isFavorite: Boolean(item.is_favorite),
    year: item.year ? clampInt(item.year, 0, 2100, 0) : 0,
    genres: sanitizeStringList(item.genres, 6, 40),
    updatedAt: serverTimestamp(),
  };

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        userId: uid,
        malId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteFirestoreWatchlistItem(uid: string, malId: number): Promise<void> {
  const docId = String(clampInt(malId, 1, 10_000_000, 1));
  const docPath = `users/${uid}/watchlist/${docId}`;
  try {
    await deleteDoc(doc(firestoreDb, 'users', uid, 'watchlist', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

// ============================================================================
// 3. Cloud Continue Watching (/users/{uid}/watchProgress/{malId})
// ============================================================================

export async function loadFirestoreWatchProgress(uid: string): Promise<WatchProgressItem[]> {
  const colPath = `users/${uid}/watchProgress`;
  try {
    const q = query(
      collection(firestoreDb, 'users', uid, 'watchProgress'),
      where('userId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const malId = clampInt(data.malId, 1, 10_000_000, Number(d.id) || 1);
        return {
          id: malId,
          user_id: 0,
          mal_id: malId,
          anime_title: typeof data.animeTitle === 'string' ? data.animeTitle : `Anime #${malId}`,
          poster_url: typeof data.posterUrl === 'string' ? data.posterUrl : '',
          season_label: typeof data.seasonLabel === 'string' ? data.seasonLabel : 'Season 1',
          episode_number: clampInt(data.episodeNumber, 1, 5000, 1),
          episode_title: typeof data.episodeTitle === 'string' ? data.episodeTitle : '',
          episodes_total: clampInt(data.episodesTotal, 0, 5000, 0),
          position_seconds: clampInt(data.positionSeconds, 0, 86400, 0),
          duration_seconds: clampInt(data.durationSeconds, 0, 86400, 0),
          progress_percent: clampInt(data.progressPercent, 0, 100, 0),
          completed: Boolean(data.completed),
          source_type: VALID_SOURCE_TYPES.has(data.sourceType as WatchSourceType)
            ? (data.sourceType as WatchSourceType)
            : 'provider',
          source_label: typeof data.sourceLabel === 'string' ? data.sourceLabel : '',
          last_watched_at: toIsoString(data.updatedAt),
        } satisfies WatchProgressItem;
      })
      .sort((a, b) => b.last_watched_at.localeCompare(a.last_watched_at));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function upsertFirestoreWatchProgress(
  uid: string,
  progress: WatchProgressItem
): Promise<void> {
  const malId = clampInt(progress.mal_id, 1, 10_000_000, 1);
  const docId = String(malId);
  const docPath = `users/${uid}/watchProgress/${docId}`;
  const ref = doc(firestoreDb, 'users', uid, 'watchProgress', docId);

  const mutableFields = {
    animeTitle: (progress.anime_title || `Anime #${malId}`).trim().slice(0, 200) || `Anime #${malId}`,
    posterUrl: (progress.poster_url || '').trim().slice(0, 500),
    seasonLabel: (progress.season_label || 'Season 1').trim().slice(0, 60) || 'Season 1',
    episodeNumber: clampInt(progress.episode_number, 1, 5000, 1),
    episodeTitle: (progress.episode_title || '').trim().slice(0, 200),
    episodesTotal: clampInt(progress.episodes_total, 0, 5000, 0),
    positionSeconds: clampInt(progress.position_seconds, 0, 86400, 0),
    durationSeconds: clampInt(progress.duration_seconds, 0, 86400, 0),
    progressPercent: clampInt(progress.progress_percent, 0, 100, 0),
    completed: Boolean(progress.completed),
    sourceType: VALID_SOURCE_TYPES.has(progress.source_type) ? progress.source_type : 'provider',
    sourceLabel: (progress.source_label || '').trim().slice(0, 120),
    updatedAt: serverTimestamp(),
  };

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        userId: uid,
        malId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteFirestoreWatchProgress(uid: string, malId: number): Promise<void> {
  const docId = String(clampInt(malId, 1, 10_000_000, 1));
  const docPath = `users/${uid}/watchProgress/${docId}`;
  try {
    await deleteDoc(doc(firestoreDb, 'users', uid, 'watchProgress', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
