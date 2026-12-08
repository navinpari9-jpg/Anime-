import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Bookmark, BookmarkCheck, Heart, Star } from 'lucide-react';
import { AnimePoster } from './AnimePoster';
import type { JikanAnime } from '../types/anime';

export interface AnimeCardProps {
  anime: JikanAnime;
  variant?: 'grid' | 'list';
  inWatchlist?: boolean;
  isFavorite?: boolean;
  priority?: boolean;
  onQuickSave?: (anime: JikanAnime) => void;
  onToggleFavorite?: (anime: JikanAnime) => void;
}

function formatShortStatus(status?: string | null): string {
  if (!status) return '';
  return status
    .replace('Currently Airing', 'Airing')
    .replace('Finished Airing', 'Completed')
    .replace('Not yet aired', 'Upcoming');
}

export function AnimeCard({
  anime,
  variant = 'grid',
  inWatchlist = false,
  isFavorite = false,
  priority = false,
  onQuickSave,
  onToggleFavorite,
}: AnimeCardProps) {
  const year =
    anime.year ||
    (anime.aired?.from && !Number.isNaN(new Date(anime.aired.from).getFullYear())
      ? new Date(anime.aired.from).getFullYear()
      : null);
  const genreNames = (anime.genres || []).slice(0, 3).map((g) => g.name);
  const statusShort = formatShortStatus(anime.status);
  const episodesLabel =
    typeof anime.episodes === 'number' && anime.episodes > 0
      ? `${anime.episodes} ep${anime.episodes === 1 ? '' : 's'}`
      : 'TBA';

  const handleWatchlistClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onQuickSave?.(anime);
  };

  const handleFavoriteClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onToggleFavorite?.(anime);
  };

  if (variant === 'list') {
    return (
      <article className="group flex flex-col gap-5 rounded-lg border border-[#252525] bg-[#111111] p-4 transition-colors duration-200 hover:border-[#3d3d3d] sm:flex-row">
        <Link
          to={`/anime/${anime.mal_id}`}
          className="relative block aspect-[2/3] w-full shrink-0 self-start overflow-hidden rounded-md bg-[#181818] sm:w-32"
        >
          <AnimePoster
            anime={anime}
            alt={anime.title}
            title={anime.title}
            subtitle={year ? String(year) : undefined}
            loading={priority ? 'eager' : 'lazy'}
            imgClassName="transition-transform duration-300 ease-out group-hover:scale-105"
          />
        </Link>

        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <Link
                  to={`/anime/${anime.mal_id}`}
                  className="font-display text-lg font-semibold text-white transition-colors hover:text-[#E50914] line-clamp-1"
                >
                  {anime.title}
                </Link>
                {anime.title_japanese && (
                  <p className="mt-0.5 font-mono text-xs text-[#71717A] truncate">
                    {anime.title_japanese}
                  </p>
                )}
              </div>

              {typeof anime.score === 'number' && (
                <div className="flex items-center gap-1 font-mono text-sm font-semibold text-white tabular-nums shrink-0">
                  <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                  <span>{anime.score.toFixed(2)}</span>
                </div>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A1AA]">
              {year && <span className="font-mono tabular-nums">{year}</span>}
              {year && <span aria-hidden="true">·</span>}
              <span className="font-mono tabular-nums">{episodesLabel}</span>
              {statusShort && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#D4D4D8]">{statusShort}</span>
                </>
              )}
              {genreNames.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{genreNames.join(' / ')}</span>
                </>
              )}
            </div>

            {anime.synopsis && (
              <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA] line-clamp-2">
                {anime.synopsis}
              </p>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <Link
              to={`/anime/${anime.mal_id}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
            >
              <span>View Details</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>

            {onQuickSave && (
              <button
                type="button"
                onClick={handleWatchlistClick}
                className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  inWatchlist
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#0c0c0c] text-[#A1A1AA] hover:border-[#404040] hover:text-white'
                }`}
              >
                {inWatchlist ? (
                  <BookmarkCheck className="h-3.5 w-3.5 text-[#E50914]" />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" />
                )}
                <span>{inWatchlist ? 'In Watchlist' : 'Add to Watchlist'}</span>
              </button>
            )}

            {onToggleFavorite && (
              <button
                type="button"
                onClick={handleFavoriteClick}
                aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isFavorite
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#0c0c0c] text-[#A1A1AA] hover:border-[#404040] hover:text-white'
                }`}
              >
                <Heart className={`h-3.5 w-3.5 ${isFavorite ? 'fill-[#E50914] text-[#E50914]' : ''}`} />
                <span>{isFavorite ? 'Favorited' : 'Favorite'}</span>
              </button>
            )}
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="group flex flex-col overflow-hidden rounded-lg border border-[#252525] bg-[#111111] transition-colors duration-200 hover:border-[#3d3d3d]">
      {/* 2:3 Poster Image Container */}
      <Link
        to={`/anime/${anime.mal_id}`}
        className="relative block aspect-[2/3] w-full overflow-hidden bg-[#181818]"
      >
        <AnimePoster
          anime={anime}
          alt={anime.title}
          title={anime.title}
          subtitle={year ? String(year) : statusShort || undefined}
          loading={priority ? 'eager' : 'lazy'}
          imgClassName="transition-transform duration-300 ease-out group-hover:scale-[1.04]"
        />

        {/* Compact bottom scrim only for score/status legibility */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent"
        />

        {/* Score + Status bottom overlay */}
        <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-10 flex items-center justify-between gap-2">
          {typeof anime.score === 'number' ? (
            <div className="flex items-center gap-1 font-mono text-xs font-semibold text-white tabular-nums">
              <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
              <span>{anime.score.toFixed(1)}</span>
            </div>
          ) : (
            <span className="font-mono text-[11px] text-[#A1A1AA]">NR</span>
          )}

          {statusShort && (
            <span className="font-mono text-[10px] uppercase tracking-wider text-white/90">
              {statusShort}
            </span>
          )}
        </div>
      </Link>

      {/* Card Body */}
      <div className="flex flex-1 flex-col justify-between p-3.5">
        <div>
          <Link
            to={`/anime/${anime.mal_id}`}
            className="font-display text-[15px] font-semibold leading-snug text-white transition-colors hover:text-[#E50914] line-clamp-1"
            title={anime.title}
          >
            {anime.title}
          </Link>

          {anime.title_japanese && (
            <p
              className="mt-0.5 font-mono text-[11px] text-[#71717A] truncate"
              title={anime.title_japanese}
            >
              {anime.title_japanese}
            </p>
          )}

          <div className="mt-2 flex items-center gap-1.5 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
            <span>{year ?? 'TBA'}</span>
            <span aria-hidden="true">·</span>
            <span>{episodesLabel}</span>
          </div>

          {genreNames.length > 0 && (
            <p className="mt-1 text-xs text-[#A1A1AA] truncate" title={genreNames.join(' / ')}>
              {genreNames.slice(0, 2).join(' · ')}
            </p>
          )}
        </div>

        {/* Action Row: View Details + Watchlist + Favorite */}
        <div className="mt-3.5 flex items-center gap-1.5 border-t border-[#1e1e1e] pt-3">
          <Link
            to={`/anime/${anime.mal_id}`}
            className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded bg-[#181818] border border-[#282828] px-2 text-xs font-medium text-white transition-colors hover:border-[#E50914] hover:bg-[#E50914] whitespace-nowrap"
          >
            <span>Details</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>

          {onQuickSave && (
            <button
              type="button"
              onClick={handleWatchlistClick}
              aria-label={inWatchlist ? 'Remove from watchlist' : 'Add to watchlist'}
              title={inWatchlist ? 'In Watchlist' : 'Add to Watchlist'}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer ${
                inWatchlist
                  ? 'border-[#E50914] bg-[#E50914] text-white'
                  : 'border-[#282828] bg-[#141414] text-[#A1A1AA] hover:border-[#E50914] hover:text-white'
              }`}
            >
              {inWatchlist ? <BookmarkCheck className="h-3.5 w-3.5" /> : <Bookmark className="h-3.5 w-3.5" />}
            </button>
          )}

          {onToggleFavorite && (
            <button
              type="button"
              onClick={handleFavoriteClick}
              aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              title={isFavorite ? 'Favorited' : 'Add to Favorites'}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer ${
                isFavorite
                  ? 'border-[#E50914] bg-[#E50914]/20 text-[#E50914]'
                  : 'border-[#282828] bg-[#141414] text-[#A1A1AA] hover:border-[#E50914] hover:text-white'
              }`}
            >
              <Heart className={`h-3.5 w-3.5 ${isFavorite ? 'fill-[#E50914]' : ''}`} />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
