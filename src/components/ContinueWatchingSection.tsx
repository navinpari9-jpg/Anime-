import { Link } from 'react-router-dom';
import { Clock, Play, X } from 'lucide-react';
import { AnimePoster } from './AnimePoster';
import { useAuth } from '../context/AuthContext';
import { formatRelativeTime } from '../lib/assets';

function formatResumeTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function ContinueWatchingSection() {
  const { user, continueWatching, removeContinueWatching } = useAuth();

  if (!user || continueWatching.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="continue-watching-heading" className="mt-14">
      <div className="mb-6 flex items-end justify-between gap-4 border-b border-[#1c1c1c] pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
            Resume Playback
          </p>
          <h2
            id="continue-watching-heading"
            className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl"
          >
            Continue Watching
          </h2>
          <p className="mt-1 text-sm text-[#A1A1AA]">
            Pick up right where you left off across your recently watched anime
          </p>
        </div>

        <Link
          to="/watchlist?tab=history"
          className="font-mono text-xs uppercase tracking-wider text-[#A1A1AA] hover:text-[#E50914] transition-colors whitespace-nowrap shrink-0"
        >
          Watch History →
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {continueWatching.slice(0, 8).map((item) => {
          const nextEp =
            item.completed && item.episodes_total > 0 && item.episode_number < item.episodes_total
              ? item.episode_number + 1
              : item.episode_number;
          const resumeLabel =
            item.completed && nextEp > item.episode_number
              ? `Next: Ep ${nextEp}`
              : `Resume Ep ${item.episode_number}`;
          const clock = !item.completed ? formatResumeTime(item.position_seconds) : '';

          return (
            <article
              key={item.mal_id}
              className="group relative flex flex-col overflow-hidden rounded-lg border border-[#252525] bg-[#111111] transition-colors hover:border-[#E50914]/70"
            >
              <button
                type="button"
                aria-label={`Remove ${item.anime_title} from Continue Watching`}
                title="Remove from Continue Watching"
                onClick={() => removeContinueWatching(item.mal_id).catch(() => {})}
                className="absolute right-2.5 top-2.5 z-20 flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-black/75 text-[#A1A1AA] opacity-0 transition-opacity hover:border-[#E50914] hover:text-white group-hover:opacity-100 focus:opacity-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>

              <Link
                to={`/watch/${item.mal_id}?ep=${nextEp}`}
                className="relative block aspect-video w-full overflow-hidden bg-[#181818]"
              >
                <AnimePoster
                  src={item.poster_url}
                  alt={item.anime_title}
                  title={item.anime_title}
                  imgClassName="transition-transform duration-300 group-hover:scale-105"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent"
                />

                {/* Center Play Badge */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#E50914]/90 text-white shadow-xl transition-transform duration-200 group-hover:scale-110">
                    <Play className="h-5 w-5 fill-white translate-x-0.5" />
                  </span>
                </div>

                {/* Episode + Progress meta */}
                <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-between gap-2 text-[11px] font-mono text-white">
                  <span className="rounded bg-black/75 px-2 py-0.5 font-semibold tabular-nums">
                    EP {item.episode_number}
                    {item.episodes_total > 0 ? ` / ${item.episodes_total}` : ''}
                  </span>
                  <span className="text-[#D4D4D8] tabular-nums">
                    {clock || `${item.progress_percent}%`}
                  </span>
                </div>

                {/* Crimson Progress Bar */}
                <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
                  <div
                    className="h-full bg-[#E50914] transition-all"
                    style={{ width: `${Math.max(4, item.progress_percent)}%` }}
                  />
                </div>
              </Link>

              <div className="flex flex-1 flex-col justify-between p-3.5">
                <div>
                  <Link
                    to={`/watch/${item.mal_id}?ep=${nextEp}`}
                    className="font-display text-sm font-semibold text-white hover:text-[#E50914] transition-colors line-clamp-1"
                    title={item.anime_title}
                  >
                    {item.anime_title}
                  </Link>
                  <p className="mt-1 truncate text-xs text-[#A1A1AA]">
                    {item.episode_title || `Episode ${item.episode_number}`}
                  </p>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#1e1e1e] pt-2.5">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#71717A]">
                    <Clock className="h-3 w-3" />
                    {formatRelativeTime(item.last_watched_at)}
                  </span>
                  <Link
                    to={`/watch/${item.mal_id}?ep=${nextEp}`}
                    className="font-mono text-[11px] font-semibold text-[#E50914] hover:underline whitespace-nowrap"
                  >
                    {resumeLabel} →
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
