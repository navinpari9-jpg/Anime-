import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  RotateCcw,
  Search,
} from 'lucide-react';
import { AnimeCard } from '../components/AnimeCard';
import { ErrorBanner, PosterGridSkeleton } from '../components/Skeletons';
import { useAuth } from '../context/AuthContext';
import { ANIME_GENRES, getAnimePoster } from '../lib/assets';
import { api } from '../services/api';
import type { JikanAnime, JikanPagination } from '../types/anime';

const YEARS = Array.from({ length: 32 }, (_, idx) => String(new Date().getFullYear() + 1 - idx));

export function DiscoverPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, getWatchlistEntry, upsertWatchlist, removeFromWatchlist } = useAuth();
  const navigate = useNavigate();

  const [queryInput, setQueryInput] = useState(searchParams.get('q') || '');
  const q = searchParams.get('q') || '';
  const genre = searchParams.get('genre') || '';
  const year = searchParams.get('year') || '';
  const status = searchParams.get('status') || '';
  const orderBy = searchParams.get('order_by') || 'popularity';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const userToggledView = useRef(false);
  const requestSeqRef = useRef(0);

  const [items, setItems] = useState<JikanAnime[]>([]);
  const [pagination, setPagination] = useState<JikanPagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [isCached, setIsCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const showNotice = useCallback((msg: string, durationMs = 2600) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    if (!userToggledView.current && user?.preferences?.discoverView) {
      setViewMode(user.preferences.discoverView);
    }
  }, [user?.preferences?.discoverView]);

  useEffect(() => {
    setQueryInput(q);
  }, [q]);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setSearchParams(next);
  };

  const resetFilters = () => {
    setQueryInput('');
    setSearchParams(new URLSearchParams());
  };

  const fetchAnime = useCallback(() => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    api
      .searchAnime({
        q,
        genres: genre,
        year,
        status,
        order_by: orderBy,
        page,
        limit: 20,
      })
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setItems(Array.isArray(res.data) ? res.data : []);
        setPagination(res.pagination || null);
        setIsCached(Boolean(res.cached));
      })
      .catch((err) => {
        if (seq !== requestSeqRef.current) return;
        setIsCached(false);
        setError(err instanceof Error ? err.message : 'Unable to fetch anime catalog.');
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setLoading(false);
      });
  }, [q, genre, year, status, orderBy, page]);

  useEffect(() => {
    fetchAnime();
  }, [fetchAnime]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    updateParam('q', queryInput.trim());
  };

  const currentDiscoverPath = searchParams.toString()
    ? `/discover?${searchParams.toString()}`
    : '/discover';

  const handleQuickSave = async (anime: JikanAnime) => {
    if (!user) {
      navigate(`/login?next=${encodeURIComponent(currentDiscoverPath)}`);
      return;
    }
    try {
      const existing = getWatchlistEntry(anime.mal_id);
      if (existing) {
        await removeFromWatchlist(anime.mal_id);
        showNotice(`Removed “${anime.title}” from your watchlist`);
      } else {
        await upsertWatchlist({
          mal_id: anime.mal_id,
          title: anime.title,
          image_url: getAnimePoster(anime),
          episodes_total: anime.episodes || 0,
          status: 'plan_to_watch',
          year: anime.year || null,
          genres: (anime.genres || []).map((g) => g.name),
        });
        showNotice(`Saved “${anime.title}” to Plan to Watch`);
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Could not update watchlist.', 3200);
    }
  };

  const handleToggleFavorite = async (anime: JikanAnime) => {
    if (!user) {
      navigate(`/login?next=${encodeURIComponent(currentDiscoverPath)}`);
      return;
    }
    try {
      const existing = getWatchlistEntry(anime.mal_id);
      const nextFavorite = !(existing?.is_favorite ?? false);
      await upsertWatchlist({
        mal_id: anime.mal_id,
        title: anime.title,
        image_url: getAnimePoster(anime),
        episodes_total: anime.episodes || 0,
        episodes_watched: existing?.episodes_watched ?? 0,
        status: existing?.status ?? 'plan_to_watch',
        score: existing?.score ?? 0,
        is_favorite: nextFavorite,
        year: anime.year || null,
        genres: (anime.genres || []).map((g) => g.name),
      });
      showNotice(
        nextFavorite
          ? `Added “${anime.title}” to Favorites`
          : `Removed “${anime.title}” from Favorites`
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Could not update favorites.', 3200);
    }
  };

  const hasActiveFilters = Boolean(q || genre || year || status || orderBy !== 'popularity');

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      <div className="border-b border-[#252525] pb-8">
        <h1 className="font-display text-3xl font-bold text-white sm:text-4xl">
          Discover Anime
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-[#A1A1AA]">
          Search and filter thousands of real series by genre, release year, broadcast status,
          popularity, and score via Jikan API.
        </p>

        {/* Search + Filter Controls */}
        <div className="mt-6 flex flex-col gap-4 lg:flex-row lg:items-center">
          <form onSubmit={handleSearchSubmit} className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Search by anime title (e.g., Jujutsu Kaisen, Frieren, Monster)..."
              className="h-11 w-full rounded-md border border-[#252525] bg-[#111111] pl-10 pr-24 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
            />
            <button
              type="submit"
              className="absolute right-1.5 top-1.5 h-8 rounded bg-[#E50914] px-3.5 text-xs font-medium text-white hover:bg-[#B20710] transition-colors cursor-pointer"
            >
              Search
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by release year"
              value={year}
              onChange={(e) => updateParam('year', e.target.value)}
              className="h-11 rounded-md border border-[#252525] bg-[#111111] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
            >
              <option value="">All Years</option>
              {YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by status"
              value={status}
              onChange={(e) => updateParam('status', e.target.value)}
              className="h-11 rounded-md border border-[#252525] bg-[#111111] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
            >
              <option value="">All Status</option>
              <option value="airing">Currently Airing</option>
              <option value="complete">Completed</option>
              <option value="upcoming">Upcoming</option>
            </select>

            <select
              aria-label="Sort anime"
              value={orderBy}
              onChange={(e) => updateParam('order_by', e.target.value)}
              className="h-11 rounded-md border border-[#252525] bg-[#111111] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
            >
              <option value="popularity">Sort: Popularity</option>
              <option value="score">Sort: Highest Rated</option>
              <option value="start_date">Sort: Newest</option>
              <option value="title">Sort: Title A–Z</option>
            </select>

            <div className="inline-flex h-11 items-center rounded-md border border-[#252525] bg-[#111111] p-1">
              <button
                type="button"
                aria-label="Grid view"
                onClick={() => {
                  userToggledView.current = true;
                  setViewMode('grid');
                }}
                className={`flex h-9 w-9 items-center justify-center rounded transition-colors cursor-pointer ${
                  viewMode === 'grid' ? 'bg-[#E50914] text-white' : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="List view"
                onClick={() => {
                  userToggledView.current = true;
                  setViewMode('list');
                }}
                className={`flex h-9 w-9 items-center justify-center rounded transition-colors cursor-pointer ${
                  viewMode === 'list' ? 'bg-[#E50914] text-white' : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <List className="h-4 w-4" />
              </button>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex h-11 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3 text-xs font-medium text-[#A1A1AA] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Interactive Genre Filter Bar */}
        <div className="mt-5 flex items-center gap-1.5 overflow-x-auto pb-1 hide-scrollbar">
          <button
            type="button"
            onClick={() => updateParam('genre', '')}
            className={`h-9 rounded-md px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              genre === ''
                ? 'bg-[#E50914] text-white'
                : 'border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
            }`}
          >
            All Genres
          </button>
          {ANIME_GENRES.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => updateParam('genre', String(g.id))}
              className={`h-9 rounded-md px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                genre === String(g.id)
                  ? 'bg-[#E50914] text-white'
                  : 'border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
              }`}
            >
              {g.name}
            </button>
          ))}
        </div>
      </div>

      {/* Results Header */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-xs text-[#A1A1AA]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono tabular-nums">
            {loading
              ? 'Loading catalog...'
              : pagination?.items?.total
                ? `${pagination.items.total.toLocaleString()} titles found · Page ${page}`
                : `${items.length} titles shown · Page ${page}`}
          </span>
          {isCached && !loading && (
            <span className="font-mono text-[#D4D4D8]">
              · Showing cached results{' '}
              <button
                type="button"
                onClick={fetchAnime}
                className="text-[#E50914] hover:underline cursor-pointer"
              >
                Retry
              </button>
            </span>
          )}
        </div>
        {notice && <span className="font-medium text-[#E50914]">{notice}</span>}
      </div>

      {/* Content Area */}
      <div className="mt-6">
        {error ? (
          <ErrorBanner message={error} onRetry={fetchAnime} />
        ) : loading ? (
          <PosterGridSkeleton count={10} />
        ) : items.length === 0 ? (
          <div className="rounded-lg border border-[#252525] bg-[#111111] px-6 py-16 text-center">
            <h2 className="font-display text-xl font-semibold text-white">No matching anime found</h2>
            <p className="mt-2 text-sm text-[#A1A1AA]">
              Try adjusting your search keywords, release year, or genre filter.
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-6 inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] cursor-pointer"
            >
              Clear All Filters
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {items.map((anime, index) => {
              const entry = getWatchlistEntry(anime.mal_id);
              return (
                <AnimeCard
                  key={anime.mal_id}
                  anime={anime}
                  variant="grid"
                  inWatchlist={Boolean(entry)}
                  isFavorite={Boolean(entry?.is_favorite)}
                  priority={index < 5}
                  onQuickSave={handleQuickSave}
                  onToggleFavorite={handleToggleFavorite}
                />
              );
            })}
          </div>
        ) : (
          <div className="space-y-4">
            {items.map((anime, index) => {
              const entry = getWatchlistEntry(anime.mal_id);
              return (
                <AnimeCard
                  key={anime.mal_id}
                  anime={anime}
                  variant="list"
                  inWatchlist={Boolean(entry)}
                  isFavorite={Boolean(entry?.is_favorite)}
                  priority={index < 5}
                  onQuickSave={handleQuickSave}
                  onToggleFavorite={handleToggleFavorite}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination */}
      {!loading && !error && items.length > 0 && pagination && (
        <div className="mt-12 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => updateParam('page', String(page - 1))}
            className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white transition-colors hover:border-[#404040] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Previous</span>
          </button>

          <span className="font-mono text-xs text-[#A1A1AA] tabular-nums px-2">
            Page {page} of {pagination.last_visible_page || page}
          </span>

          <button
            type="button"
            disabled={!pagination.has_next_page}
            onClick={() => updateParam('page', String(page + 1))}
            className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white transition-colors hover:border-[#404040] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
