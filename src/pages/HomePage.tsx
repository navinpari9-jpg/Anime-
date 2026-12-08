import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  Heart,
  MessageSquareText,
  Play,
  Star,
} from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { AnimeSection } from '../components/AnimeSection';
import { ContinueWatchingSection } from '../components/ContinueWatchingSection';
import { useAuth } from '../context/AuthContext';
import { ANIME_GENRES, ARTWORK, getAnimeBannerCandidates, getAnimePoster } from '../lib/assets';
import {
  ANIME_CATALOG_SECTIONS,
  dedupeById,
  type AnimeSectionKey,
} from '../services/animeService';
import type { JikanAnime } from '../types/anime';

const CORE_SECTION_KEYS = new Set<AnimeSectionKey>([
  'trending',
  'popular',
  'top_rated',
  'upcoming',
  'current_season',
]);

export function HomePage() {
  const { user, getWatchlistEntry, upsertWatchlist, removeFromWatchlist } = useAuth();
  const navigate = useNavigate();

  const [spotlightSources, setSpotlightSources] = useState<{
    trending: JikanAnime[];
    popular: JikanAnime[];
    settledKeys: Record<string, boolean>;
  }>({
    trending: [],
    popular: [],
    settledKeys: {},
  });
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [forcedSections, setForcedSections] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const featuredList = useMemo(() => {
    const merged = [...spotlightSources.trending, ...spotlightSources.popular];
    return dedupeById(merged, (item) => item.mal_id).slice(0, 6);
  }, [spotlightSources.trending, spotlightSources.popular]);

  const spotlightDone = Boolean(
    spotlightSources.settledKeys.trending && spotlightSources.settledKeys.popular
  );
  const featuredLoading = featuredList.length === 0 && !spotlightDone;

  useEffect(() => {
    if (featuredList.length <= 1) return;
    const interval = window.setInterval(() => {
      setFeaturedIndex((prev) => (prev + 1) % featuredList.length);
    }, 7500);
    return () => window.clearInterval(interval);
  }, [featuredList.length]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  const handleSectionLoaded = useCallback((key: AnimeSectionKey, items: JikanAnime[]) => {
    if (key !== 'trending' && key !== 'popular') return;
    setSpotlightSources((prev) => ({
      ...prev,
      [key]: items,
      settledKeys: { ...prev.settledKeys, [key]: true },
    }));
  }, []);

  const handleSectionSettled = useCallback((key: AnimeSectionKey) => {
    if (key !== 'trending' && key !== 'popular') return;
    setSpotlightSources((prev) => ({
      ...prev,
      settledKeys: { ...prev.settledKeys, [key]: true },
    }));
  }, []);

  const handleQuickJump = useCallback((key: AnimeSectionKey) => {
    setForcedSections((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
    const target = document.getElementById(`section-${key}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleQuickSave = useCallback(
    async (anime: JikanAnime) => {
      if (!user) {
        navigate(`/login?next=${encodeURIComponent('/')}`);
        return;
      }
      const existing = getWatchlistEntry(anime.mal_id);
      try {
        if (existing) {
          await removeFromWatchlist(anime.mal_id);
          showToast(`Removed “${anime.title}” from your watchlist`);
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
          showToast(`Saved “${anime.title}” to Plan to Watch`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not update watchlist.');
      }
    },
    [user, navigate, getWatchlistEntry, removeFromWatchlist, upsertWatchlist, showToast]
  );

  const handleToggleFavorite = useCallback(
    async (anime: JikanAnime) => {
      if (!user) {
        navigate(`/login?next=${encodeURIComponent('/')}`);
        return;
      }
      const existing = getWatchlistEntry(anime.mal_id);
      const nextFavorite = !(existing?.is_favorite ?? false);
      try {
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
        showToast(
          nextFavorite
            ? `Added “${anime.title}” to Favorites`
            : `Removed “${anime.title}” from Favorites`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not update favorites.');
      }
    },
    [user, navigate, getWatchlistEntry, upsertWatchlist, showToast]
  );

  const coreSections = useMemo(
    () => ANIME_CATALOG_SECTIONS.filter((s) => CORE_SECTION_KEYS.has(s.key)),
    []
  );
  const genreSections = useMemo(
    () => ANIME_CATALOG_SECTIONS.filter((s) => !CORE_SECTION_KEYS.has(s.key)),
    []
  );

  const activeFeatured = featuredList[featuredIndex] ?? featuredList[0] ?? null;
  const activeFeaturedEntry = activeFeatured
    ? getWatchlistEntry(activeFeatured.mal_id)
    : undefined;
  const activeFeaturedSaved = Boolean(activeFeaturedEntry);
  const activeFeaturedFav = Boolean(activeFeaturedEntry?.is_favorite);

  return (
    <div className="min-h-screen bg-[#080808]">
      {/* Toast notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="fixed bottom-6 right-6 z-50 rounded-md border border-[#2f2f2f] bg-[#141414] px-4 py-3 text-sm text-white shadow-2xl"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== CINEMATIC HERO ==================== */}
      <section className="relative overflow-hidden border-b border-[#252525]">
        <div className="absolute inset-0">
          <img
            src={ARTWORK.heroCitadel}
            alt="Rain-slicked anime metropolis at twilight"
            className="h-full w-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#080808] via-[#080808]/80 to-[#080808]/35" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#080808] via-transparent to-[#080808]/40" />
        </div>

        <div className="relative mx-auto max-w-[1440px] px-4 py-24 sm:px-6 sm:py-32 lg:px-10 lg:py-36">
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="max-w-2xl"
          >
            <p className="font-mono text-xs tracking-[0.18em] text-[#E50914] uppercase">
              Curated Discovery · Live Jikan v4 Catalog · Fan Community
            </p>
            <h1 className="mt-4 font-display text-4xl font-bold leading-[1.05] tracking-tight text-white text-balance sm:text-5xl lg:text-6xl">
              ENTER THE ANIME WORLD
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#D4D4D8] sm:text-lg">
              Discover legendary stories, unforgettable characters, and endless adventures.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link
                to="/discover"
                className="inline-flex h-12 items-center gap-2.5 rounded-md bg-[#E50914] px-6 font-display text-sm font-semibold tracking-wide text-white transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
              >
                <span>EXPLORE ANIME</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/characters"
                className="inline-flex h-12 items-center gap-2.5 rounded-md border border-white/25 bg-black/50 px-6 font-display text-sm font-semibold tracking-wide text-white backdrop-blur-sm transition-colors hover:border-white hover:bg-black/75 whitespace-nowrap shrink-0"
              >
                <span>DISCOVER CHARACTERS</span>
              </Link>
            </div>
          </motion.div>
        </div>
      </section>

      {/* ==================== CATALOG QUICK-JUMP NAVIGATION ==================== */}
      <nav
        aria-label="Anime catalog sections"
        className="border-b border-[#1c1c1c] bg-[#0c0c0c]/95 backdrop-blur-sm"
      >
        <div className="mx-auto flex max-w-[1440px] items-center gap-2 overflow-x-auto px-4 py-3 sm:px-6 lg:px-10 hide-scrollbar">
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#71717A] whitespace-nowrap shrink-0 pr-2 border-r border-[#252525]">
            Catalog
          </span>
          {ANIME_CATALOG_SECTIONS.map((section) => (
            <button
              key={section.key}
              type="button"
              onClick={() => handleQuickJump(section.key)}
              className="h-8 rounded border border-[#252525] bg-[#111111] px-3 text-xs font-medium text-[#D4D4D8] transition-colors hover:border-[#E50914] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {section.shortLabel}
            </button>
          ))}
        </div>
      </nav>

      <div className="mx-auto max-w-[1440px] px-4 pb-20 sm:px-6 lg:px-10">
        {/* ==================== CONTINUE WATCHING (SIGNED-IN USERS) ==================== */}
        <ContinueWatchingSection />

        {/* ==================== FEATURED ANIME CAROUSEL ==================== */}
        <section className="mt-14">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-bold text-white sm:text-3xl">
                Featured Spotlight
              </h2>
              <p className="mt-1 text-sm text-[#A1A1AA]">
                Critically acclaimed airing and top-ranked series live from Jikan API v4
              </p>
            </div>

            {featuredList.length > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Previous featured anime"
                  onClick={() =>
                    setFeaturedIndex(
                      (prev) => (prev - 1 + featuredList.length) % featuredList.length
                    )
                  }
                  className="flex h-10 w-10 items-center justify-center rounded-md border border-[#252525] bg-[#111111] text-white transition-colors hover:border-[#E50914] cursor-pointer"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  aria-label="Next featured anime"
                  onClick={() =>
                    setFeaturedIndex((prev) => (prev + 1) % featuredList.length)
                  }
                  className="flex h-10 w-10 items-center justify-center rounded-md border border-[#252525] bg-[#111111] text-white transition-colors hover:border-[#E50914] cursor-pointer"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            )}
          </div>

          {featuredLoading ? (
            <div className="h-[360px] w-full animate-pulse rounded-lg border border-[#252525] bg-[#111111]" />
          ) : activeFeatured ? (
            <div className="relative overflow-hidden rounded-lg border border-[#252525] bg-[#111111]">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeFeatured.mal_id}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.25 }}
                  className="grid grid-cols-1 lg:grid-cols-12"
                >
                  {/* Poster / Visual column */}
                  <div className="relative min-h-[300px] overflow-hidden bg-[#0c0c0c] lg:col-span-5">
                    <div className="absolute inset-0 z-0">
                      <AnimePoster
                        candidates={getAnimeBannerCandidates(activeFeatured)}
                        alt={activeFeatured.title}
                        title={activeFeatured.title}
                        loading="eager"
                        imgClassName="opacity-45 blur-[2px] scale-105"
                      />
                    </div>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-[2] bg-gradient-to-t from-[#111111] via-[#111111]/40 to-transparent lg:bg-gradient-to-r lg:from-transparent lg:to-[#111111]"
                    />
                    <div className="relative z-10 flex h-full min-h-[300px] items-center justify-center p-6">
                      <div className="aspect-[2/3] w-44 overflow-hidden rounded-md border border-white/15 bg-[#141414] shadow-2xl sm:w-52">
                        <AnimePoster
                          anime={activeFeatured}
                          alt={activeFeatured.title}
                          title={activeFeatured.title}
                          loading="eager"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Content column */}
                  <div className="flex flex-col justify-center p-6 sm:p-8 lg:col-span-7 lg:p-10">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#A1A1AA]">
                      {activeFeatured.rank && (
                        <span className="font-mono font-semibold text-[#E50914] tabular-nums">
                          Rank #{activeFeatured.rank}
                        </span>
                      )}
                      {activeFeatured.rank && <span aria-hidden="true">·</span>}
                      {typeof activeFeatured.score === 'number' && (
                        <span className="inline-flex items-center gap-1 font-mono text-white tabular-nums">
                          <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                          {activeFeatured.score.toFixed(2)}
                        </span>
                      )}
                      {activeFeatured.year && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{activeFeatured.year}</span>
                        </>
                      )}
                      {activeFeatured.episodes && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{activeFeatured.episodes} Episodes</span>
                        </>
                      )}
                    </div>

                    <h3 className="mt-3 font-display text-2xl font-bold text-white sm:text-3xl text-balance">
                      {activeFeatured.title}
                    </h3>

                    {activeFeatured.title_japanese && (
                      <p className="mt-1 font-mono text-xs text-[#71717A]">
                        {activeFeatured.title_japanese}
                      </p>
                    )}

                    {activeFeatured.genres && activeFeatured.genres.length > 0 && (
                      <p className="mt-2 text-xs text-[#A1A1AA]">
                        {activeFeatured.genres.map((g) => g.name).join(' · ')}
                      </p>
                    )}

                    <p className="mt-4 text-sm leading-relaxed text-[#D4D4D8] line-clamp-4">
                      {activeFeatured.synopsis || 'Synopsis currently unavailable.'}
                    </p>

                    <div className="mt-6 flex flex-wrap items-center gap-3">
                      <Link
                        to={`/watch/${activeFeatured.mal_id}`}
                        className="inline-flex h-11 items-center gap-2 rounded-md bg-[#E50914] px-5 font-display text-sm font-semibold text-white transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
                      >
                        <Play className="h-4 w-4 fill-white" />
                        <span>Watch Now</span>
                      </Link>
                      <Link
                        to={`/anime/${activeFeatured.mal_id}`}
                        className="inline-flex h-11 items-center gap-2 rounded-md border border-[#252525] bg-[#171717] px-5 text-sm font-medium text-white transition-colors hover:border-[#404040] whitespace-nowrap shrink-0"
                      >
                        <span>View Details</span>
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleQuickSave(activeFeatured)}
                        className="inline-flex h-11 items-center gap-2 rounded-md border border-[#252525] bg-[#171717] px-5 text-sm font-medium text-white transition-colors hover:border-[#404040] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {activeFeaturedSaved ? (
                          <BookmarkCheck className="h-4 w-4 text-[#E50914]" />
                        ) : (
                          <Bookmark className="h-4 w-4" />
                        )}
                        <span>{activeFeaturedSaved ? 'In Watchlist' : 'Add to Watchlist'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleFavorite(activeFeatured)}
                        className={`inline-flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          activeFeaturedFav
                            ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                            : 'border-[#252525] bg-[#171717] text-[#D4D4D8] hover:border-[#404040] hover:text-white'
                        }`}
                      >
                        <Heart
                          className={`h-4 w-4 ${activeFeaturedFav ? 'fill-[#E50914] text-[#E50914]' : ''}`}
                        />
                        <span>{activeFeaturedFav ? 'Favorited' : 'Favorite'}</span>
                      </button>
                    </div>

                    {/* Carousel Indicators */}
                    <div className="mt-8 flex items-center gap-2">
                      {featuredList.map((item, idx) => (
                        <button
                          key={item.mal_id}
                          type="button"
                          aria-label={`Select featured anime ${item.title}`}
                          onClick={() => setFeaturedIndex(idx)}
                          className={`h-1.5 rounded-full transition-all cursor-pointer ${
                            idx === featuredIndex
                              ? 'w-8 bg-[#E50914]'
                              : 'w-2.5 bg-[#333333] hover:bg-[#555555]'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
          ) : null}
        </section>

        {/* ==================== CORE 5 CATALOG SECTIONS ==================== */}
        {coreSections.map((section) => (
          <AnimeSection
            key={section.key}
            section={section}
            limit={10}
            forceLoad={Boolean(forcedSections[section.key])}
            getWatchlistEntry={getWatchlistEntry}
            onQuickSave={handleQuickSave}
            onToggleFavorite={handleToggleFavorite}
            onLoaded={handleSectionLoaded}
            onSettled={handleSectionSettled}
          />
        ))}

        {/* ==================== GENRE CATEGORIES DIRECTORY ==================== */}
        <section className="mt-20">
          <div className="mb-6 flex items-end justify-between gap-4 border-b border-[#1c1c1c] pb-4">
            <div>
              <h2 className="font-display text-2xl font-bold text-white sm:text-3xl">
                Browse by Genre
              </h2>
              <p className="mt-1 text-sm text-[#A1A1AA]">
                Filter the full Jikan catalog by genre, release year, and rating
              </p>
            </div>
            <Link
              to="/discover"
              className="font-mono text-xs uppercase tracking-wider text-[#A1A1AA] hover:text-[#E50914] transition-colors whitespace-nowrap shrink-0"
            >
              All Filters →
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {ANIME_GENRES.map((genre) => (
              <Link
                key={genre.id}
                to={`/discover?genre=${genre.id}`}
                className="group flex flex-col justify-between rounded-lg border border-[#252525] bg-[#111111] p-4 transition-colors duration-200 hover:border-[#E50914]/70 hover:bg-[#151515]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-base font-semibold text-white group-hover:text-[#E50914] transition-colors">
                    {genre.name}
                  </span>
                  <ArrowRight className="h-4 w-4 text-[#52525B] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[#E50914]" />
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#A1A1AA] line-clamp-2">
                  {genre.tagline}
                </p>
              </Link>
            ))}
          </div>
        </section>

        {/* ==================== 7 GENRE CATALOG SECTIONS ==================== */}
        {genreSections.map((section) => (
          <AnimeSection
            key={section.key}
            section={section}
            limit={10}
            forceLoad={Boolean(forcedSections[section.key])}
            getWatchlistEntry={getWatchlistEntry}
            onQuickSave={handleQuickSave}
            onToggleFavorite={handleToggleFavorite}
          />
        ))}

        {/* ==================== ANIME AI EDITORIAL SPOTLIGHT ==================== */}
        <section className="mt-20">
          <div className="relative overflow-hidden rounded-lg border border-[#252525] bg-[#111111]">
            <img
              src={ARTWORK.heroEclipse}
              alt="Crimson eclipse above dark torii gate"
              className="absolute inset-0 h-full w-full object-cover object-center opacity-45"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#080808] via-[#080808]/85 to-transparent" />

            <div className="relative flex flex-col items-start justify-between gap-8 p-8 sm:p-12 lg:flex-row lg:items-center">
              <div className="max-w-xl">
                <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
                  ANIME AI Assistant
                </p>
                <h2 className="mt-3 font-display text-2xl font-bold text-white sm:text-3xl text-balance">
                  Not sure what to watch next? Ask ANIME AI.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-[#D4D4D8]">
                  Get spoiler-free storyline breakdowns, character deep-dives, and tailored
                  recommendations based on mood, genre, or series you already love.
                </p>
              </div>
              <Link
                to="/ai"
                className="inline-flex h-12 items-center gap-2.5 rounded-md bg-[#E50914] px-6 font-display text-sm font-semibold text-white transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
              >
                <MessageSquareText className="h-4 w-4" />
                <span>Launch ANIME AI</span>
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
