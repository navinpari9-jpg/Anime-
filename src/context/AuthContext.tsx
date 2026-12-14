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
    if (!auth.currentUser) {
      setWatchlist([]);
      return;
    }
    setWatchlistLoading(true);
    try {
      const res = await api.getWatchlist();
      setWatchlist(Array.isArray(res.items) ? res.items : []);
    } catch {
      setWatchlist([]);
    } finally {
      setWatchlistLoading(false);
    }
  }, []);

  const refreshContinueWatching = useCallback(async () => {
    if (!auth.currentUser) {
      setContinueWatching([]);
      return;
    }
    setContinueWatchingLoading(true);
    try {
      const res = await api.getContinueWatching();
      setContinueWatching(Array.isArray(res.items) ? res.items : []);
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
      return res.item;
    },
    []
  );

  const removeFromWatchlist = useCallback(async (malId: number) => {
    await api.removeWatchlist(malId);
    setWatchlist((prev) => prev.filter((i) => i.mal_id !== malId));
  }, []);

  const saveWatchProgress = useCallback(
    async (payload: SaveWatchProgressPayload) => {
      const res = await api.saveWatchProgress(payload);
      setContinueWatching((prev) => {
        const filtered = prev.filter((i) => i.mal_id !== res.item.mal_id);
        return [res.item, ...filtered];
      });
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
