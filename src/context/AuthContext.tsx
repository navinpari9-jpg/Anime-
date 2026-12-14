import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile as updateFirebaseProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  auth,
  googleProvider,
  isFirebaseConfigured,
  mapFirebaseAuthError,
  persistenceReady,
} from '../lib/firebase';
import { api } from '../services/api';
import {
  canSyncFirestoreForUser,
  deleteFirestoreWatchlistItem,
  deleteFirestoreWatchProgress,
  ensureFirestoreUserProfile,
  loadFirestoreWatchlist,
  loadFirestoreWatchProgress,
  upsertFirestoreWatchlistItem,
  upsertFirestoreWatchProgress,
} from '../services/firestoreService';
import { clearDriveAccessToken } from '../services/googleDriveService';
import type {
  UserProfile,
  WatchlistItem,
  WatchProgressItem,
  WatchSourceType,
  WatchStatus,
} from '../types/anime';

export interface SaveWatchProgressPayload {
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
}

interface AuthContextValue {
  user: UserProfile | null;
  firebaseUser: FirebaseUser | null;
  loading: boolean;
  authError: string | null;
  watchlist: WatchlistItem[];
  watchlistLoading: boolean;
  continueWatching: WatchProgressItem[];
  continueWatchingLoading: boolean;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (payload: {
    username: string;
    displayName: string;
    email: string;
    password: string;
  }) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (payload: Partial<UserProfile>) => Promise<UserProfile>;
  refreshWatchlist: () => Promise<void>;
  refreshContinueWatching: () => Promise<void>;
  getWatchlistEntry: (malId: number) => WatchlistItem | undefined;
  getContinueWatchingEntry: (malId: number) => WatchProgressItem | undefined;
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
  }) => Promise<WatchlistItem>;
  removeFromWatchlist: (malId: number) => Promise<void>;
  saveWatchProgress: (payload: SaveWatchProgressPayload) => Promise<WatchProgressItem>;
  removeContinueWatching: (malId: number) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  const [continueWatching, setContinueWatching] = useState<WatchProgressItem[]>([]);
  const [continueWatchingLoading, setContinueWatchingLoading] = useState(false);

  // Holds chosen registration metadata while createUserWithEmailAndPassword triggers onAuthStateChanged
  const pendingRegistrationRef = useRef<{ username?: string; displayName?: string } | null>(null);
  const syncSeqRef = useRef(0);

  const refreshWatchlist = useCallback(async () => {
    const currentFbUser = auth.currentUser;
    if (!currentFbUser) {
      setWatchlist([]);
      return;
    }
    setWatchlistLoading(true);
    try {
      const [apiItems, cloudItems] = await Promise.all([
        api
          .getWatchlist()
          .then((res) => (Array.isArray(res.items) ? res.items : []))
          .catch(() => [] as WatchlistItem[]),
        canSyncFirestoreForUser(currentFbUser)
          ? loadFirestoreWatchlist(currentFbUser.uid).catch(() => [] as WatchlistItem[])
          : Promise.resolve([] as WatchlistItem[]),
      ]);

      // Merge cloud Firestore entries (cross-device source of truth) with API entries by mal_id
      const merged = new Map<number, WatchlistItem>();
      for (const item of apiItems) merged.set(item.mal_id, item);
      for (const item of cloudItems) {
        const existing = merged.get(item.mal_id);
        if (!existing || item.updated_at >= existing.updated_at) {
          merged.set(item.mal_id, item);
        }
      }
      setWatchlist(
        Array.from(merged.values()).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      );
    } catch {
      setWatchlist([]);
    } finally {
      setWatchlistLoading(false);
    }
  }, []);

  const refreshContinueWatching = useCallback(async () => {
    const currentFbUser = auth.currentUser;
    if (!currentFbUser) {
      setContinueWatching([]);
      return;
    }
    setContinueWatchingLoading(true);
    try {
      const [apiItems, cloudItems] = await Promise.all([
        api
          .getContinueWatching()
          .then((res) => (Array.isArray(res.items) ? res.items : []))
          .catch(() => [] as WatchProgressItem[]),
        canSyncFirestoreForUser(currentFbUser)
          ? loadFirestoreWatchProgress(currentFbUser.uid).catch(() => [] as WatchProgressItem[])
          : Promise.resolve([] as WatchProgressItem[]),
      ]);

      const merged = new Map<number, WatchProgressItem>();
      for (const item of apiItems) merged.set(item.mal_id, item);
      for (const item of cloudItems) {
        const existing = merged.get(item.mal_id);
        if (!existing || item.last_watched_at >= existing.last_watched_at) {
          merged.set(item.mal_id, item);
        }
      }
      setContinueWatching(
        Array.from(merged.values()).sort((a, b) =>
          b.last_watched_at.localeCompare(a.last_watched_at)
        )
      );
    } catch {
      setContinueWatching([]);
    } finally {
      setContinueWatchingLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    persistenceReady.finally(() => {
      if (!active) return;

      unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
        const seq = ++syncSeqRef.current;
        if (!active) return;

        setFirebaseUser(fbUser);
        setAuthError(null);

        if (!fbUser) {
          setUser(null);
          setWatchlist([]);
          setContinueWatching([]);
          setLoading(false);
          return;
        }

        // If registerWithEmail is actively performing its own sync, let it finish cleanly
        if (pendingRegistrationRef.current) {
          return;
        }

        try {
          const token = await fbUser.getIdToken();
          const res = await api.syncAuthProfile({}, token);
          if (!active || seq !== syncSeqRef.current) return;
          setUser(res.user);
          if (canSyncFirestoreForUser(fbUser)) {
            await ensureFirestoreUserProfile(fbUser, res.user).catch(() => {});
          }
          await Promise.all([refreshWatchlist(), refreshContinueWatching()]);
        } catch (err) {
          if (!active || seq !== syncSeqRef.current) return;
          setUser(null);
          setWatchlist([]);
          setContinueWatching([]);
          setAuthError(err instanceof Error ? err.message : 'Unable to restore user session.');
        } finally {
          if (active && seq === syncSeqRef.current) {
            setLoading(false);
          }
        }
      });
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [refreshWatchlist, refreshContinueWatching]);

  const loginWithEmail = useCallback(
    async (email: string, password: string) => {
      if (!isFirebaseConfigured) {
        throw new Error('Firebase Authentication is not configured yet.');
      }
      setAuthError(null);
      await persistenceReady;
      try {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        const token = await cred.user.getIdToken(true);
        const res = await api.syncAuthProfile({}, token);
        setFirebaseUser(cred.user);
        setUser(res.user);
        setLoading(false);
        await Promise.all([refreshWatchlist(), refreshContinueWatching()]);
      } catch (err) {
        const message = mapFirebaseAuthError(err);
        setAuthError(message);
        throw new Error(message);
      }
    },
    [refreshWatchlist, refreshContinueWatching]
  );

  const registerWithEmail = useCallback(
    async (payload: { username: string; displayName: string; email: string; password: string }) => {
      if (!isFirebaseConfigured) {
        throw new Error('Firebase Authentication is not configured yet.');
      }
      setAuthError(null);
      await persistenceReady;

      const cleanUsername = payload.username.trim();
      const cleanDisplay = payload.displayName.trim() || cleanUsername;
      const cleanEmail = payload.email.trim();

      // Prevent duplicate usernames before creating a Firebase Auth record
      const availability = await api.checkUsername(cleanUsername);
      if (!availability.available) {
        throw new Error(availability.error || 'That username is already taken.');
      }

      pendingRegistrationRef.current = {
        username: cleanUsername,
        displayName: cleanDisplay,
      };

      try {
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, payload.password);
        await updateFirebaseProfile(cred.user, { displayName: cleanDisplay });
        const token = await cred.user.getIdToken(true);
        const res = await api.syncAuthProfile(
          { username: cleanUsername, displayName: cleanDisplay },
          token
        );
        setFirebaseUser(cred.user);
        setUser(res.user);
        setWatchlist([]);
        setContinueWatching([]);
        setLoading(false);
      } catch (err) {
        const message = mapFirebaseAuthError(err);
        setAuthError(message);
        throw new Error(message);
      } finally {
        pendingRegistrationRef.current = null;
      }
    },
    []
  );

  const loginWithGoogle = useCallback(async () => {
    if (!isFirebaseConfigured) {
      throw new Error('Firebase Authentication is not configured yet.');
    }
    setAuthError(null);
    await persistenceReady;
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const token = await cred.user.getIdToken(true);
      const res = await api.syncAuthProfile(
        { displayName: cred.user.displayName || undefined },
        token
      );
      setFirebaseUser(cred.user);
      setUser(res.user);
      setLoading(false);
      if (canSyncFirestoreForUser(cred.user)) {
        await ensureFirestoreUserProfile(cred.user, res.user).catch(() => {});
      }
      await Promise.all([refreshWatchlist(), refreshContinueWatching()]);
    } catch (err) {
      const message = mapFirebaseAuthError(err);
      setAuthError(message);
      throw new Error(message);
    }
  }, [refreshWatchlist, refreshContinueWatching]);

  const logout = useCallback(async () => {
    setAuthError(null);
    clearDriveAccessToken();
    try {
      await signOut(auth);
    } finally {
      clearDriveAccessToken();
      setFirebaseUser(null);
      setUser(null);
      setWatchlist([]);
      setContinueWatching([]);
    }
  }, []);

  const updateProfile = useCallback(async (payload: Partial<UserProfile>) => {
    const res = await api.updateProfile(payload);
    setUser(res.user);
    if (auth.currentUser && typeof payload.display_name === 'string' && payload.display_name.trim()) {
      updateFirebaseProfile(auth.currentUser, { displayName: payload.display_name.trim() }).catch(
        () => {
          // Non-fatal if Firebase displayName mirror fails
        }
      );
    }
    if (canSyncFirestoreForUser(auth.currentUser)) {
      ensureFirestoreUserProfile(auth.currentUser, res.user).catch(() => {});
    }
    return res.user;
  }, []);

  const getWatchlistEntry = useCallback(
    (malId: number) => watchlist.find((item) => item.mal_id === malId),
    [watchlist]
  );

  const getContinueWatchingEntry = useCallback(
    (malId: number) => continueWatching.find((item) => item.mal_id === malId),
    [continueWatching]
  );

  const upsertWatchlist = useCallback(
    async (payload: Parameters<AuthContextValue['upsertWatchlist']>[0]) => {
      const res = await api.upsertWatchlist(payload);
      setWatchlist((prev) => {
        const exists = prev.some((i) => i.mal_id === res.item.mal_id);
        if (exists) {
          return prev.map((i) => (i.mal_id === res.item.mal_id ? res.item : i));
        }
        return [res.item, ...prev];
      });
      if (canSyncFirestoreForUser(auth.currentUser)) {
        upsertFirestoreWatchlistItem(auth.currentUser.uid, res.item).catch(() => {});
      }
      return res.item;
    },
    []
  );

  const removeFromWatchlist = useCallback(async (malId: number) => {
    await api.removeWatchlist(malId);
    setWatchlist((prev) => prev.filter((i) => i.mal_id !== malId));
    if (canSyncFirestoreForUser(auth.currentUser)) {
      deleteFirestoreWatchlistItem(auth.currentUser.uid, malId).catch(() => {});
    }
  }, []);

  const saveWatchProgress = useCallback(
    async (payload: SaveWatchProgressPayload) => {
      const res = await api.saveWatchProgress(payload);
      setContinueWatching((prev) => {
        const filtered = prev.filter((i) => i.mal_id !== res.item.mal_id);
        return [res.item, ...filtered];
      });
      if (canSyncFirestoreForUser(auth.currentUser)) {
        upsertFirestoreWatchProgress(auth.currentUser.uid, res.item).catch(() => {});
      }
      if (payload.sync_watchlist !== false) {
        refreshWatchlist().catch(() => {
          // Non-fatal background sync
        });
      }
      return res.item;
    },
    [refreshWatchlist]
  );

  const removeContinueWatching = useCallback(async (malId: number) => {
    await api.removeContinueWatching(malId);
    setContinueWatching((prev) => prev.filter((i) => i.mal_id !== malId));
    if (canSyncFirestoreForUser(auth.currentUser)) {
      deleteFirestoreWatchProgress(auth.currentUser.uid, malId).catch(() => {});
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        firebaseUser,
        loading,
        authError,
        watchlist,
        watchlistLoading,
        continueWatching,
        continueWatchingLoading,
        loginWithEmail,
        registerWithEmail,
        loginWithGoogle,
        logout,
        updateProfile,
        refreshWatchlist,
        refreshContinueWatching,
        getWatchlistEntry,
        getContinueWatchingEntry,
        upsertWatchlist,
        removeFromWatchlist,
        saveWatchProgress,
        removeContinueWatching,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
