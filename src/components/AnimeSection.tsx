import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { AnimeCard } from './AnimeCard';
import { ErrorBanner, PosterGridSkeleton } from './Skeletons';
import { AnimeService, type AnimeCatalogSectionConfig } from '../services/animeService';
import type { JikanAnime, WatchlistItem } from '../types/anime';

export interface AnimeSectionProps {
  section: AnimeCatalogSectionConfig;
  limit?: number;
  forceLoad?: boolean;
  getWatchlistEntry: (malId: number) => WatchlistItem | undefined;
  onQuickSave: (anime: JikanAnime) => void;
  onToggleFavorite: (anime: JikanAnime) => void;
  onLoaded?: (sectionKey: AnimeCatalogSectionConfig['key'], items: JikanAnime[]) => void;
  onSettled?: (sectionKey: AnimeCatalogSectionConfig['key']) => void;
}

export function AnimeSection({
  section,
  limit = 10,
  forceLoad = false,
  getWatchlistEntry,
  onQuickSave,
  onToggleFavorite,
  onLoaded,
  onSettled,
}: AnimeSectionProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  const [shouldFetch, setShouldFetch] = useState<boolean>(Boolean(section.eager || forceLoad));
  const [items, setItems] = useState<JikanAnime[]>([]);
  const [loading, setLoading] = useState<boolean>(Boolean(section.eager || forceLoad));
  const [isCached, setIsCached] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (forceLoad && !shouldFetch) {
      setShouldFetch(true);
    }
  }, [forceLoad, shouldFetch]);

  useEffect(() => {
    if (shouldFetch) return;
    const node = containerRef.current;
    if (!node) return;

    const checkVisible = () => {
      const rect = node.getBoundingClientRect();
      if (rect.top <= window.innerHeight + 220) {
        setShouldFetch(true);
        return true;
      }
      return false;
    };

    if (checkVisible()) return;

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setShouldFetch(true);
            observer?.disconnect();
          }
        },
        { rootMargin: '200px 0px' }
      );
      observer.observe(node);
    }

    const onScrollOrResize = () => {
      if (checkVisible()) {
        window.removeEventListener('scroll', onScrollOrResize);
        window.removeEventListener('resize', onScrollOrResize);
      }
    };

    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [shouldFetch]);

  const loadSection = useCallback(
    (bypassCache = false) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);

      AnimeService.getSection(section.key, limit, { bypassCache })
        .then((res) => {
          if (seq !== requestSeqRef.current) return;
          const list = Array.isArray(res.data) ? res.data : [];
          setItems(list);
          setIsCached(Boolean(res.cached));
          onLoadedRef.current?.(section.key, list);
        })
        .catch((err) => {
          if (seq !== requestSeqRef.current) return;
          setIsCached(false);
          setError(err instanceof Error ? err.message : `Unable to load ${section.title}.`);
        })
        .finally(() => {
          if (seq === requestSeqRef.current) {
            setLoading(false);
            onSettledRef.current?.(section.key);
          }
        });
    },
    [section.key, section.title, limit]
  );

  useEffect(() => {
    if (!shouldFetch) return;
    loadSection(false);
  }, [shouldFetch, loadSection]);

  return (
    <section
      id={`section-${section.key}`}
      ref={containerRef}
      className="mt-16 scroll-mt-24 first:mt-14"
    >
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-[#1c1c1c] pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-xl font-bold tracking-wide text-white sm:text-2xl">
              {section.title}
            </h2>
            {isCached && !loading && (
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#A1A1AA]">
                <span>Showing cached results</span>
                <button
                  type="button"
                  onClick={() => loadSection(true)}
                  className="inline-flex items-center gap-1 text-[#E50914] hover:underline cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Refresh</span>
                </button>
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-[#A1A1AA]">{section.subtitle}</p>
        </div>
        <Link
          to={section.viewAllTo}
          className="text-xs font-mono uppercase tracking-wider text-[#A1A1AA] transition-colors hover:text-[#E50914] whitespace-nowrap shrink-0"
        >
          View All →
        </Link>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => loadSection(true)} />
      ) : loading ? (
        <PosterGridSkeleton count={5} />
      ) : !shouldFetch ? (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-[#252525] bg-[#111111] px-6 py-8">
          <p className="text-sm text-[#A1A1AA]">
            Scroll closer or load <span className="text-white font-medium">{section.shortLabel}</span>.
          </p>
          <button
            type="button"
            onClick={() => setShouldFetch(true)}
            className="inline-flex h-9 items-center rounded-md border border-[#E50914] bg-[#E50914]/15 px-4 text-xs font-medium text-white hover:bg-[#E50914] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Load Section
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-[#252525] bg-[#111111] px-6 py-12 text-center">
          <p className="font-display text-base font-semibold text-white">No anime available</p>
          <p className="mt-1 text-sm text-[#A1A1AA]">
            No titles were returned for {section.shortLabel} right now.
          </p>
          <button
            type="button"
            onClick={() => loadSection(true)}
            className="mt-4 inline-flex h-9 items-center rounded-md bg-[#E50914] px-4 text-xs font-medium text-white hover:bg-[#B20710] transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((anime, index) => {
            const entry = getWatchlistEntry(anime.mal_id);
            return (
              <AnimeCard
                key={anime.mal_id}
                anime={anime}
                inWatchlist={Boolean(entry)}
                isFavorite={Boolean(entry?.is_favorite)}
                priority={Boolean(section.eager && index < 5)}
                onQuickSave={onQuickSave}
                onToggleFavorite={onToggleFavorite}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
