import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Heart, RotateCcw, Search } from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { CharacterGridSkeleton, ErrorBanner } from '../components/Skeletons';
import { api } from '../services/api';
import type { JikanCharacter, JikanPagination } from '../types/anime';

export function CharactersPage() {
  const [iconic, setIconic] = useState<JikanCharacter[]>([]);
  const [iconicLoading, setIconicLoading] = useState(true);
  const [iconicError, setIconicError] = useState<string | null>(null);
  const iconicSeqRef = useRef(0);

  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [directory, setDirectory] = useState<JikanCharacter[]>([]);
  const [pagination, setPagination] = useState<JikanPagination | null>(null);
  const [dirLoading, setDirLoading] = useState(true);
  const [dirError, setDirError] = useState<string | null>(null);
  const dirSeqRef = useRef(0);

  const loadIconic = useCallback(() => {
    const seq = ++iconicSeqRef.current;
    setIconicLoading(true);
    setIconicError(null);
    api
      .getIconicCharacters()
      .then((res) => {
        if (seq !== iconicSeqRef.current) return;
        setIconic(Array.isArray(res.data) ? res.data : []);
      })
      .catch((err) => {
        if (seq !== iconicSeqRef.current) return;
        setIconicError(err instanceof Error ? err.message : 'Unable to load featured characters.');
      })
      .finally(() => {
        if (seq === iconicSeqRef.current) setIconicLoading(false);
      });
  }, []);

  const loadDirectory = useCallback(() => {
    const seq = ++dirSeqRef.current;
    setDirLoading(true);
    setDirError(null);
    api
      .searchCharacters(activeQuery, page)
      .then((res) => {
        if (seq !== dirSeqRef.current) return;
        setDirectory(Array.isArray(res.data) ? res.data : []);
        setPagination(res.pagination || null);
      })
      .catch((err) => {
        if (seq !== dirSeqRef.current) return;
        setDirError(err instanceof Error ? err.message : 'Unable to search characters.');
      })
      .finally(() => {
        if (seq === dirSeqRef.current) setDirLoading(false);
      });
  }, [activeQuery, page]);

  useEffect(() => {
    loadIconic();
  }, [loadIconic]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setActiveQuery(queryInput.trim());
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      <div className="border-b border-[#252525] pb-8">
        <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
          Character Universe
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-4xl">
          Iconic Legends & Profiles
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-[#A1A1AA]">
          Explore biographies, signature abilities, relationships, and anime appearances for
          legendary heroes, rivals, and thousands of characters across the anime canon.
        </p>

        <form onSubmit={handleSearch} className="mt-6 flex max-w-xl gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Search characters (e.g., Levi Ackerman, Killua, Makima, Spike)..."
              className="h-11 w-full rounded-md border border-[#252525] bg-[#111111] pl-10 pr-4 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="h-11 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Search
          </button>
          {activeQuery && (
            <button
              type="button"
              onClick={() => {
                setQueryInput('');
                setActiveQuery('');
                setPage(1);
              }}
              aria-label="Reset character search"
              className="inline-flex h-11 items-center justify-center rounded-md border border-[#252525] bg-[#111111] px-3 text-[#A1A1AA] hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
        </form>
      </div>

      {/* Iconic Featured Characters (hidden while searching so search results stay above the fold) */}
      {!activeQuery && (
        <section className="mt-12">
          <div className="mb-6">
            <h2 className="font-display text-2xl font-bold text-white">Featured Icons</h2>
            <p className="mt-1 text-sm text-[#A1A1AA]">
              Eight defining anime protagonists and rivals with expanded abilities & relationship dossiers
            </p>
          </div>

          {iconicError ? (
            <ErrorBanner message={iconicError} onRetry={loadIconic} />
          ) : iconicLoading ? (
            <CharacterGridSkeleton count={8} />
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {iconic.map((char) => (
                <CharacterPortraitCard key={char.mal_id} character={char} />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Search / All-Time Top Characters Directory */}
      <section className="mt-16">
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-bold text-white">
              {activeQuery ? `Search Results for “${activeQuery}”` : 'Most Favorited Characters'}
            </h2>
            <p className="mt-1 text-sm text-[#A1A1AA]">
              {activeQuery
                ? 'Live character profiles from Jikan API'
                : 'Ranked by global fan favorites on MyAnimeList'}
            </p>
          </div>
          {pagination && (
            <span className="font-mono text-xs text-[#A1A1AA] tabular-nums">
              Page {page}
            </span>
          )}
        </div>

        {dirError ? (
          <ErrorBanner message={dirError} onRetry={loadDirectory} />
        ) : dirLoading ? (
          <CharacterGridSkeleton count={8} />
        ) : directory.length === 0 ? (
          <div className="rounded-lg border border-[#252525] bg-[#111111] px-6 py-14 text-center">
            <p className="font-display text-lg font-semibold text-white">No characters matched “{activeQuery}”</p>
            <p className="mt-1 text-sm text-[#A1A1AA]">Try searching by first name or last name.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {directory.map((char) => (
              <CharacterPortraitCard key={char.mal_id} character={char} />
            ))}
          </div>
        )}

        {!dirLoading && !dirError && directory.length > 0 && pagination && (
          <div className="mt-10 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white hover:border-[#404040] disabled:opacity-40 cursor-pointer"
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
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white hover:border-[#404040] disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function CharacterPortraitCard({ character }: { character: JikanCharacter }) {
  const seriesName =
    character.featured_series || character.anime?.[0]?.anime?.title || character.name_kanji || '';

  return (
    <Link
      to={`/characters/${character.mal_id}`}
      className="group flex flex-col overflow-hidden rounded-lg border border-[#252525] bg-[#111111] transition-colors duration-200 hover:border-[#E50914]/65"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#181818]">
        <AnimePoster
          anime={character}
          alt={character.name}
          title={character.name}
          subtitle={seriesName || undefined}
          objectPosition="top"
          imgClassName="transition-transform duration-300 ease-out group-hover:scale-[1.04]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-gradient-to-t from-black/90 via-black/40 to-transparent"
        />
        {typeof character.favorites === 'number' && (
          <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-1.5 font-mono text-xs text-white tabular-nums">
            <Heart className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
            <span>{character.favorites.toLocaleString()}</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between p-4">
        <div>
          <h3 className="font-display text-base font-semibold text-white transition-colors group-hover:text-[#E50914] truncate">
            {character.name}
          </h3>
          {seriesName && (
            <p className="mt-1 text-xs text-[#A1A1AA] truncate">{seriesName}</p>
          )}
        </div>
        {character.abilities && character.abilities.length > 0 && (
          <p className="mt-3 text-xs text-[#71717A] truncate">
            {character.abilities[0]}
          </p>
        )}
      </div>
    </Link>
  );
}
