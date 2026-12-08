import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Bookmark, CheckCircle2, Clock, Heart, Minus, Play, Plus, Star, Trash2 } from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { useAuth } from '../context/AuthContext';
import { formatRelativeTime, WATCH_STATUS_LABELS } from '../lib/assets';
import { api } from '../services/api';
import type { WatchHistoryEntry, WatchlistItem, WatchStatus } from '../types/anime';

type LibraryTab = 'all' | WatchStatus | 'favorites' | 'history';

const TABS: Array<{ id: LibraryTab; label: string }> = [
  { id: 'all', label: 'All Titles' },
  { id: 'watching', label: 'Currently Watching' },
  { id: 'completed', label: 'Completed' },
  { id: 'plan_to_watch', label: 'Plan to Watch' },
  { id: 'on_hold', label: 'On Hold' },
  { id: 'dropped', label: 'Dropped' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'history', label: 'Watch History' },
];

export function WatchlistPage() {
  const {
    user,
    loading,
    watchlist,
    watchlistLoading,
    continueWatching,
    upsertWatchlist,
    removeFromWatchlist,
  } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as LibraryTab | null) || 'all';
  const [activeTab, setActiveTab] = useState<LibraryTab>(
    TABS.some((t) => t.id === initialTab) ? initialTab : 'all'
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<WatchHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    if (!user) {
      setHistoryItems([]);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    api
      .getWatchHistory()
      .then((res) => {
        if (!cancelled) setHistoryItems(Array.isArray(res.items) ? res.items : []);
      })
      .catch(() => {
        if (!cancelled) setHistoryItems([]);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user, continueWatching.length]);

  const stats = useMemo(() => {
    const total = watchlist.length;
    const episodes = watchlist.reduce((sum, i) => sum + (i.episodes_watched || 0), 0);
    const rated = watchlist.filter((i) => i.score > 0);
    const avgScore =
      rated.length > 0
        ? (rated.reduce((sum, i) => sum + i.score, 0) / rated.length).toFixed(1)
        : '—';
    const favorites = watchlist.filter((i) => i.is_favorite).length;
    return { total, episodes, avgScore, favorites };
  }, [watchlist]);

  const filtered = useMemo(() => {
    if (activeTab === 'all') return watchlist;
    if (activeTab === 'favorites') return watchlist.filter((i) => i.is_favorite);
    if (activeTab === 'history') return [];
    return watchlist.filter((i) => i.status === activeTab);
  }, [watchlist, activeTab]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <div className="h-32 animate-pulse rounded-lg bg-[#111111]" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-24 text-center">
        <div className="rounded-lg border border-[#252525] bg-[#111111] p-10">
          <Bookmark className="mx-auto h-9 w-9 text-[#E50914]" />
          <h1 className="mt-4 font-display text-3xl font-bold text-white">
            Your Personal Anime Library
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA]">
            Sign in to organize Currently Watching, Completed, Plan to Watch, On Hold, Dropped,
            and Favorites—complete with episode tracking and personal 1–10 ratings saved securely
            to your account.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/login?next=%2Fwatchlist"
              className="inline-flex h-11 items-center rounded-md bg-[#E50914] px-6 text-sm font-medium text-white hover:bg-[#B20710] transition-colors"
            >
              Sign In
            </Link>
            <Link
              to="/register"
              className="inline-flex h-11 items-center rounded-md border border-[#252525] bg-[#080808] px-6 text-sm font-medium text-white hover:border-[#404040] transition-colors"
            >
              Create Free Account
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const updateItem = async (
    item: WatchlistItem,
    changes: Partial<Pick<WatchlistItem, 'status' | 'episodes_watched' | 'score' | 'is_favorite'>>
  ) => {
    setActionError(null);
    try {
      await upsertWatchlist({
        mal_id: item.mal_id,
        title: item.title,
        image_url: item.image_url,
        episodes_total: item.episodes_total,
        episodes_watched: changes.episodes_watched ?? item.episodes_watched,
        status: changes.status ?? item.status,
        score: changes.score ?? item.score,
        is_favorite: changes.is_favorite ?? item.is_favorite,
        year: item.year,
        genres: item.genres,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update watchlist item.');
    }
  };

  const handleRemove = async (malId: number) => {
    setActionError(null);
    try {
      await removeFromWatchlist(malId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to remove anime from watchlist.');
    }
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      <div className="flex flex-col justify-between gap-4 border-b border-[#252525] pb-8 sm:flex-row sm:items-end">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
            Personal Library
          </p>
          <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-4xl">
            My Watchlist
          </h1>
          <p className="mt-2 text-sm text-[#A1A1AA]">
            Track episodes, manage series statuses, and curate your all-time favorites.
          </p>
        </div>
        <Link
          to="/discover"
          className="inline-flex h-11 items-center justify-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] transition-colors whitespace-nowrap shrink-0"
        >
          Add More Anime
        </Link>
      </div>

      {/* Stats Summary Row */}
      <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          { label: 'Total Titles', value: String(stats.total) },
          { label: 'Episodes Watched', value: stats.episodes.toLocaleString() },
          { label: 'Mean Score', value: stats.avgScore },
          { label: 'Favorites', value: String(stats.favorites) },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-lg border border-[#252525] bg-[#111111] px-5 py-4"
          >
            <p className="text-xs text-[#A1A1AA]">{stat.label}</p>
            <p className="mt-1.5 font-mono text-2xl font-bold text-white tabular-nums">
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Category Filter Tabs */}
      <div className="mt-8 flex items-center gap-1.5 overflow-x-auto pb-1 hide-scrollbar">
        {TABS.map((tab) => {
          const count =
            tab.id === 'all'
              ? watchlist.length
              : tab.id === 'favorites'
                ? watchlist.filter((i) => i.is_favorite).length
                : tab.id === 'history'
                  ? historyItems.length
                  : watchlist.filter((i) => i.status === tab.id).length;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'history') {
                  setSearchParams({ tab: 'history' }, { replace: true });
                } else {
                  setSearchParams({}, { replace: true });
                }
              }}
              className={`h-10 rounded-md px-4 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-[#E50914] text-white'
                  : 'border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
              }`}
            >
              {tab.label}{' '}
              <span className="ml-1 font-mono opacity-80 tabular-nums">({count})</span>
            </button>
          );
        })}
      </div>

      {actionError && (
        <div className="mt-6 rounded-md border border-[#E50914]/50 bg-[#1a0c0c] px-4 py-3 text-sm text-[#FCA5A5]">
          {actionError}
        </div>
      )}

      {/* Watchlist Items OR Watch History */}
      <div className="mt-8">
        {activeTab === 'history' ? (
          historyLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-24 animate-pulse rounded-lg bg-[#111111]" />
              ))}
            </div>
          ) : historyItems.length === 0 ? (
            <div className="rounded-lg border border-[#252525] bg-[#111111] px-6 py-16 text-center">
              <Clock className="mx-auto h-8 w-8 text-[#E50914]" />
              <h2 className="mt-3 font-display text-xl font-semibold text-white">
                No watch history yet
              </h2>
              <p className="mt-2 text-sm text-[#A1A1AA]">
                Open any anime and click Watch Now to track episodes and build your watch history.
              </p>
              <Link
                to="/discover"
                className="mt-6 inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710]"
              >
                Explore Anime
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4">
                <p className="text-xs text-[#A1A1AA]">
                  Showing {historyItems.length} recently watched episode
                  {historyItems.length === 1 ? '' : 's'}
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.clearWatchHistory();
                      setHistoryItems([]);
                    } catch (err) {
                      setActionError(
                        err instanceof Error ? err.message : 'Unable to clear watch history.'
                      );
                    }
                  }}
                  className="text-xs font-medium text-[#A1A1AA] hover:text-[#E50914] transition-colors cursor-pointer"
                >
                  Clear Watch History
                </button>
              </div>

              {historyItems.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-4 rounded-lg border border-[#252525] bg-[#111111] p-4 sm:flex-row sm:items-center"
                >
                  <Link
                    to={`/watch/${entry.mal_id}?ep=${entry.episode_number}`}
                    className="block aspect-[2/3] w-16 shrink-0 overflow-hidden rounded bg-[#181818]"
                  >
                    <AnimePoster
                      src={entry.poster_url}
                      alt={entry.anime_title}
                      title={entry.anime_title}
                      compact
                    />
                  </Link>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          to={`/watch/${entry.mal_id}?ep=${entry.episode_number}`}
                          className="font-display text-base font-semibold text-white hover:text-[#E50914] transition-colors line-clamp-1"
                        >
                          {entry.anime_title}
                        </Link>
                        <p className="mt-0.5 text-xs text-[#D4D4D8] truncate">
                          Episode {entry.episode_number}: {entry.episode_title}
                        </p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#A1A1AA]">
                          <span>{formatRelativeTime(entry.watched_at)}</span>
                          {entry.source_label && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{entry.source_label}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-white">
                            {entry.completed && (
                              <CheckCircle2 className="h-3 w-3 text-[#E50914]" />
                            )}
                            {entry.completed ? 'Completed' : `${entry.progress_percent}%`}
                          </span>
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to={`/watch/${entry.mal_id}?ep=${entry.episode_number}`}
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-3.5 text-xs font-semibold text-white hover:bg-[#B20710] transition-colors whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5 fill-white" />
                          <span>{entry.completed ? 'Rewatch' : 'Resume'}</span>
                        </Link>
                        <button
                          type="button"
                          aria-label="Remove history entry"
                          onClick={async () => {
                            try {
                              await api.deleteWatchHistoryItem(entry.id);
                              setHistoryItems((prev) => prev.filter((i) => i.id !== entry.id));
                            } catch (err) {
                              setActionError(
                                err instanceof Error ? err.message : 'Unable to delete entry.'
                              );
                            }
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-md border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914]/60 hover:text-[#E50914] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#222222]">
                      <div
                        className="h-full bg-[#E50914]"
                        style={{ width: `${Math.max(4, entry.progress_percent)}%` }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : watchlistLoading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-32 animate-pulse rounded-lg bg-[#111111]" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-lg border border-[#252525] bg-[#111111] px-6 py-16 text-center">
            <h2 className="font-display text-xl font-semibold text-white">
              No anime in this section yet
            </h2>
            <p className="mt-2 text-sm text-[#A1A1AA]">
              Browse the catalog and bookmark series to start building your collection.
            </p>
            <Link
              to="/discover"
              className="mt-6 inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710]"
            >
              Explore Discover
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((item) => {
              const pct =
                item.episodes_total > 0
                  ? Math.min(100, Math.round((item.episodes_watched / item.episodes_total) * 100))
                  : 0;

              return (
                <div
                  key={item.mal_id}
                  className="flex flex-col gap-5 rounded-lg border border-[#252525] bg-[#111111] p-4 sm:flex-row sm:items-center"
                >
                  <Link
                    to={`/anime/${item.mal_id}`}
                    className="block aspect-[2/3] w-20 shrink-0 overflow-hidden rounded bg-[#181818]"
                  >
                    <AnimePoster
                      src={item.image_url}
                      alt={item.title}
                      title={item.title}
                      compact
                    />
                  </Link>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <Link
                          to={`/anime/${item.mal_id}`}
                          className="font-display text-lg font-semibold text-white hover:text-[#E50914] transition-colors line-clamp-1"
                        >
                          {item.title}
                        </Link>
                        <p className="mt-1 text-xs text-[#A1A1AA]">
                          {WATCH_STATUS_LABELS[item.status]}
                          {item.year ? ` · ${item.year}` : ''}
                          {item.genres?.length ? ` · ${item.genres.slice(0, 2).join(' / ')}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to={`/watch/${item.mal_id}${item.episodes_watched > 0 ? `?ep=${Math.min(item.episodes_total || item.episodes_watched + 1, item.episodes_watched + 1)}` : ''}`}
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-3 text-xs font-semibold text-white hover:bg-[#B20710] transition-colors whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5 fill-white" />
                          <span>Watch</span>
                        </Link>
                        <button
                          type="button"
                          aria-label={item.is_favorite ? 'Remove favorite' : 'Mark as favorite'}
                          onClick={() => updateItem(item, { is_favorite: !item.is_favorite })}
                          className={`flex h-9 w-9 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                            item.is_favorite
                              ? 'border-[#E50914] bg-[#E50914]/15 text-[#E50914]'
                              : 'border-[#252525] bg-[#080808] text-[#A1A1AA] hover:text-white'
                          }`}
                        >
                          <Heart className={`h-4 w-4 ${item.is_favorite ? 'fill-[#E50914]' : ''}`} />
                        </button>
                        <button
                          type="button"
                          aria-label="Remove from watchlist"
                          onClick={() => handleRemove(item.mal_id)}
                          className="flex h-9 w-9 items-center justify-center rounded-md border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914]/60 hover:text-[#E50914] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Progress bar */}
                    {item.episodes_total > 0 && (
                      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#222222]">
                        <div
                          className="h-full bg-[#E50914] transition-all duration-200"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}

                    {/* Controls row */}
                    <div className="mt-4 flex flex-wrap items-center gap-4">
                      <select
                        aria-label={`Watching status for ${item.title}`}
                        value={item.status}
                        onChange={(e) => {
                          const nextStatus = e.target.value as WatchStatus;
                          updateItem(item, {
                            status: nextStatus,
                            episodes_watched:
                              nextStatus === 'completed' && item.episodes_total > 0
                                ? item.episodes_total
                                : item.episodes_watched,
                          });
                        }}
                        className="h-9 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                      >
                        <option value="watching">Currently Watching</option>
                        <option value="completed">Completed</option>
                        <option value="plan_to_watch">Plan to Watch</option>
                        <option value="on_hold">On Hold</option>
                        <option value="dropped">Dropped</option>
                      </select>

                      <div className="flex items-center gap-2">
                        <span className="text-xs text-[#A1A1AA]">Episodes</span>
                        <button
                          type="button"
                          aria-label="Decrement episode"
                          onClick={() =>
                            updateItem(item, {
                              episodes_watched: Math.max(0, item.episodes_watched - 1),
                            })
                          }
                          className="flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-white hover:border-[#404040] cursor-pointer"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="min-w-[56px] text-center font-mono text-xs text-white tabular-nums">
                          {item.episodes_watched} / {item.episodes_total || '?'}
                        </span>
                        <button
                          type="button"
                          aria-label="Increment episode"
                          onClick={() => {
                            const nextEp =
                              item.episodes_total > 0
                                ? Math.min(item.episodes_total, item.episodes_watched + 1)
                                : item.episodes_watched + 1;
                            const autoComplete =
                              item.episodes_total > 0 && nextEp >= item.episodes_total
                                ? 'completed'
                                : item.status;
                            updateItem(item, { episodes_watched: nextEp, status: autoComplete });
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-white hover:border-[#404040] cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Star className="h-3.5 w-3.5 text-[#E50914]" />
                        <select
                          aria-label={`Personal score for ${item.title}`}
                          value={item.score || 0}
                          onChange={(e) => updateItem(item, { score: Number(e.target.value) })}
                          className="h-9 rounded-md border border-[#252525] bg-[#080808] px-2.5 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                        >
                          <option value={0}>Rate</option>
                          {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                            <option key={n} value={n}>
                              {n} / 10
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
