import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { LogOut, Save, Settings2, Star } from 'lucide-react';
import { ErrorBanner } from '../components/Skeletons';
import { useAuth } from '../context/AuthContext';
import { ANIME_GENRES, formatRelativeTime } from '../lib/assets';
import { api } from '../services/api';
import type { CommunityPost } from '../types/anime';

export function ProfilePage() {
  const { username } = useParams();
  const { user, loading: authLoading, watchlist, updateProfile, logout } = useAuth();
  const navigate = useNavigate();

  const isOwnProfile = !username || (user && user.username.toLowerCase() === username.toLowerCase());

  const [publicData, setPublicData] = useState<{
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
  } | null>(null);
  const [loadingPublic, setLoadingPublic] = useState(false);
  const [publicError, setPublicError] = useState<string | null>(null);

  // Edit own profile state
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [favoriteGenres, setFavoriteGenres] = useState<string[]>([]);
  const [spoilerFreeAI, setSpoilerFreeAI] = useState(true);
  const [discoverView, setDiscoverView] = useState<'grid' | 'list'>('grid');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name);
      setBio(user.bio || '');
      setFavoriteGenres(user.favorite_genres || []);
      setSpoilerFreeAI(user.preferences?.spoilerFreeAI !== false);
      setDiscoverView(user.preferences?.discoverView === 'list' ? 'list' : 'grid');
    }
  }, [user]);

  const targetUsername = username || user?.username;

  useEffect(() => {
    if (!targetUsername) return;
    let cancelled = false;
    setLoadingPublic(true);
    setPublicError(null);
    api
      .getPublicProfile(targetUsername)
      .then((res) => {
        if (!cancelled) setPublicData(res);
      })
      .catch((err) => {
        if (!cancelled) setPublicError(err instanceof Error ? err.message : 'Unable to load profile.');
      })
      .finally(() => {
        if (!cancelled) setLoadingPublic(false);
      });
    return () => {
      cancelled = true;
    };
  }, [targetUsername]);

  if (authLoading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <div className="h-40 animate-pulse rounded-lg bg-[#111111]" />
      </div>
    );
  }

  if (!username && !user) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <div className="rounded-lg border border-[#252525] bg-[#111111] p-10">
          <h1 className="font-display text-3xl font-bold text-white">Sign in to view your profile</h1>
          <p className="mt-3 text-sm text-[#A1A1AA]">
            Manage your bio, favorite genres, AI spoiler preferences, and anime library stats.
          </p>
          <div className="mt-8 flex justify-center gap-3">
            <Link
              to="/login?next=%2Fprofile"
              className="inline-flex h-11 items-center rounded-md bg-[#E50914] px-6 text-sm font-medium text-white hover:bg-[#B20710]"
            >
              Sign In
            </Link>
            <Link
              to="/register"
              className="inline-flex h-11 items-center rounded-md border border-[#252525] bg-[#080808] px-6 text-sm font-medium text-white hover:border-[#404040]"
            >
              Register
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (publicError && !isOwnProfile) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <ErrorBanner message={publicError} />
      </div>
    );
  }

  const profileInfo = isOwnProfile && user ? user : publicData?.profile;
  const stats = isOwnProfile
    ? {
        total: watchlist.length,
        watching: watchlist.filter((i) => i.status === 'watching').length,
        completed: watchlist.filter((i) => i.status === 'completed').length,
        favorites: watchlist.filter((i) => i.is_favorite).length,
        episodes: watchlist.reduce((sum, i) => sum + (i.episodes_watched || 0), 0),
      }
    : publicData?.stats || { total: 0, watching: 0, completed: 0, favorites: 0, episodes: 0 };

  const toggleGenre = (name: string) => {
    setFavoriteGenres((prev) =>
      prev.includes(name) ? prev.filter((g) => g !== name) : [...prev, name].slice(0, 6)
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      await updateProfile({
        display_name: displayName,
        bio,
        favorite_genres: favoriteGenres,
        preferences: { spoilerFreeAI, discoverView },
      });
      const trimmedName = displayName.trim();
      setPublicData((prev) =>
        prev
          ? {
              ...prev,
              profile: {
                ...prev.profile,
                display_name: trimmedName || prev.profile.display_name,
                bio,
                favorite_genres: favoriteGenres,
              },
              posts: prev.posts.map((p) => ({
                ...p,
                author_name: trimmedName || p.author_name,
              })),
            }
          : prev
      );
      setSaveMessage('Profile and preferences saved.');
      setTimeout(() => setSaveMessage(null), 3500);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  if (loadingPublic && !profileInfo) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <div className="h-48 animate-pulse rounded-lg bg-[#111111]" />
      </div>
    );
  }

  if (!profileInfo) return null;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      {/* Header Identity Block */}
      <div className="flex flex-col justify-between gap-6 border-b border-[#252525] pb-8 md:flex-row md:items-center">
        <div className="flex items-center gap-5">
          {profileInfo.avatar_url ? (
            <img
              src={profileInfo.avatar_url}
              alt={profileInfo.display_name}
              referrerPolicy="no-referrer"
              className="h-20 w-20 rounded-lg border border-[#E50914]/50 object-cover shrink-0"
            />
          ) : (
            <div className="flex h-20 w-20 items-center justify-center rounded-lg border border-[#E50914]/50 bg-[#E50914]/15 font-display text-3xl font-bold text-white shrink-0">
              {(profileInfo.display_name || profileInfo.username || 'A').charAt(0).toUpperCase()}
            </div>
          )}
          <div>
            <h1 className="font-display text-3xl font-bold text-white">
              {profileInfo.display_name}
            </h1>
            <p className="mt-1 font-mono text-xs text-[#A1A1AA]">
              @{profileInfo.username}
              {isOwnProfile && user?.email ? ` · ${user.email}` : ''}
              {' · '}Joined {formatRelativeTime(profileInfo.created_at)}
            </p>
            {profileInfo.bio && (
              <p className="mt-2.5 max-w-xl text-sm leading-relaxed text-[#D4D4D8]">
                {profileInfo.bio}
              </p>
            )}
          </div>
        </div>

        {isOwnProfile && (
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {(user?.role === 'admin' || user?.role === 'moderator') && (
              <Link
                to="/admin/streaming"
                className="inline-flex h-10 items-center gap-2 rounded-md border border-[#E50914]/50 bg-[#E50914]/10 px-4 text-sm font-medium text-[#FCA5A5] hover:bg-[#E50914] hover:text-white transition-colors"
              >
                <Settings2 className="h-4 w-4" />
                <span>Streaming Admin</span>
              </Link>
            )}
            <Link
              to="/watchlist"
              className="inline-flex h-10 items-center rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white hover:border-[#404040]"
            >
              Open Watchlist
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-[#A1A1AA] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </button>
          </div>
        )}
      </div>

      {/* Stats Grid */}
      <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-5">
        {[
          { label: 'Saved Anime', value: String(stats.total) },
          { label: 'Watching', value: String(stats.watching) },
          { label: 'Completed', value: String(stats.completed) },
          { label: 'Favorites', value: String(stats.favorites) },
          { label: 'Episodes Watched', value: stats.episodes.toLocaleString() },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-[#252525] bg-[#111111] px-5 py-4">
            <p className="text-xs text-[#A1A1AA]">{s.label}</p>
            <p className="mt-1 font-mono text-2xl font-bold text-white tabular-nums">{s.value}</p>
          </div>
        ))}
      </div>

      <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Edit Profile & Preferences (own profile only) */}
        {isOwnProfile && (
          <section className="lg:col-span-5">
            <form
              onSubmit={handleSave}
              className="rounded-lg border border-[#252525] bg-[#111111] p-6 space-y-5"
            >
              <h2 className="font-display text-xl font-bold text-white">
                Profile & Preferences
              </h2>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Display Name</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Bio</label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Share your favorite studios, eras, or all-time top anime..."
                  className="mt-1.5 w-full rounded-md border border-[#252525] bg-[#080808] p-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-[#A1A1AA]">
                  Favorite Genres (up to 6)
                </span>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ANIME_GENRES.map((g) => {
                    const active = favoriteGenres.includes(g.name);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => toggleGenre(g.name)}
                        className={`h-8 rounded px-3 text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#E50914] text-white'
                            : 'border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        {g.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 border-t border-[#1f1f1f] pt-4">
                <label className="flex items-center justify-between gap-4 text-sm text-[#D4D4D8] cursor-pointer">
                  <span>Keep ANIME AI Spoiler-Free by default</span>
                  <input
                    type="checkbox"
                    checked={spoilerFreeAI}
                    onChange={(e) => setSpoilerFreeAI(e.target.checked)}
                    className="h-4 w-4 accent-[#E50914]"
                  />
                </label>

                <div className="flex items-center justify-between gap-4 text-sm text-[#D4D4D8]">
                  <span>Default Discover layout</span>
                  <select
                    value={discoverView}
                    onChange={(e) =>
                      setDiscoverView(e.target.value === 'list' ? 'list' : 'grid')
                    }
                    className="h-9 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white"
                  >
                    <option value="grid">Poster Grid</option>
                    <option value="list">Editorial List</option>
                  </select>
                </div>
              </div>

              {saveMessage && (
                <p className="rounded-md border border-[#252525] bg-[#161616] px-3 py-2 text-xs font-medium text-white">
                  {saveMessage}
                </p>
              )}
              {saveError && (
                <p className="rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-3 py-2 text-xs font-medium text-[#FCA5A5]">
                  {saveError}
                </p>
              )}

              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[#E50914] text-sm font-medium text-white hover:bg-[#B20710] transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>{saving ? 'Saving...' : 'Save Changes'}</span>
              </button>
            </form>
          </section>
        )}

        {/* Community Posts Activity */}
        <section className={isOwnProfile ? 'lg:col-span-7' : 'lg:col-span-12'}>
          <h2 className="font-display text-xl font-bold text-white">Recent Community Posts</h2>
          <div className="mt-4 space-y-4">
            {(publicData?.posts || []).length === 0 ? (
              <div className="rounded-lg border border-[#252525] bg-[#111111] p-10 text-center">
                <p className="text-sm text-[#A1A1AA]">No community posts published yet.</p>
                {isOwnProfile && (
                  <Link
                    to="/community"
                    className="mt-4 inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-xs font-medium text-white hover:bg-[#B20710]"
                  >
                    Visit Community
                  </Link>
                )}
              </div>
            ) : (
              publicData!.posts.map((post) => (
                <article
                  key={post.id}
                  className="rounded-lg border border-[#252525] bg-[#111111] p-5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                    <span className="capitalize">
                      {post.category} · {formatRelativeTime(post.created_at)}
                    </span>
                    {typeof post.rating === 'number' && (
                      <span className="inline-flex items-center gap-1 font-mono text-white tabular-nums">
                        <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                        {post.rating}/10
                      </span>
                    )}
                  </div>
                  <h3 className="mt-2 font-display text-lg font-bold text-white">{post.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#D4D4D8]">{post.content}</p>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
