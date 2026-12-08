import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark,
  Check,
  Eye,
  Heart,
  MessageSquareText,
  Minus,
  Play,
  Plus,
  Star,
} from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { ErrorBanner } from '../components/Skeletons';
import { useAuth } from '../context/AuthContext';
import { getAnimeBannerCandidates, getAnimePoster, WATCH_STATUS_LABELS } from '../lib/assets';
import { api } from '../services/api';
import type {
  JikanAnime,
  JikanCharacterRole,
  JikanRecommendation,
  WatchStatus,
} from '../types/anime';

export function AnimeDetailsPage() {
  const { id } = useParams();
  const animeId = Number(id);
  const navigate = useNavigate();
  const {
    user,
    getWatchlistEntry,
    getContinueWatchingEntry,
    upsertWatchlist,
    removeFromWatchlist,
  } = useAuth();

  const [anime, setAnime] = useState<JikanAnime | null>(null);
  const [characters, setCharacters] = useState<JikanCharacterRole[]>([]);
  const [recommendations, setRecommendations] = useState<JikanRecommendation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadDetails = useCallback(() => {
    if (!Number.isInteger(animeId) || animeId <= 0) {
      setError('Invalid anime identifier.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api
      .getAnimeDetails(animeId)
      .then((res) => {
        if (!res.anime) {
          setError('Anime not found.');
          return;
        }
        setAnime(res.anime);
        setCharacters(res.characters || []);
        setRecommendations(res.recommendations || []);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load anime details.'))
      .finally(() => setLoading(false));
  }, [animeId]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    loadDetails();
  }, [loadDetails]);

  const savedEntry = anime ? getWatchlistEntry(anime.mal_id) : undefined;
  const watchProgress = anime ? getContinueWatchingEntry(anime.mal_id) : undefined;

  const notify = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 2600);
  };

  const saveLibraryState = async (updates: {
    status?: WatchStatus;
    is_favorite?: boolean;
    episodes_watched?: number;
    score?: number;
  }) => {
    if (!anime) return;
    if (!user) {
      navigate(`/login?next=${encodeURIComponent(`/anime/${anime.mal_id}`)}`);
      return;
    }

    setSaving(true);
    try {
      await upsertWatchlist({
        mal_id: anime.mal_id,
        title: anime.title,
        image_url: getAnimePoster(anime),
        episodes_total: anime.episodes || 0,
        episodes_watched: updates.episodes_watched ?? savedEntry?.episodes_watched ?? 0,
        status: updates.status ?? savedEntry?.status ?? 'plan_to_watch',
        score: updates.score ?? savedEntry?.score ?? 0,
        is_favorite: updates.is_favorite ?? savedEntry?.is_favorite ?? false,
        year: anime.year || null,
        genres: (anime.genres || []).map((g) => g.name),
      });
      if (updates.status) {
        notify(`Marked as ${WATCH_STATUS_LABELS[updates.status]}`);
      } else if (updates.is_favorite !== undefined) {
        notify(updates.is_favorite ? 'Added to Favorites' : 'Removed from Favorites');
      } else if (updates.score !== undefined) {
        notify(`Saved rating: ${updates.score}/10`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update your library.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10 animate-pulse">
        <div className="h-72 w-full rounded-lg bg-[#141414]" />
        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="aspect-[2/3] rounded-lg bg-[#141414] lg:col-span-3" />
          <div className="space-y-4 lg:col-span-9">
            <div className="h-10 w-2/3 rounded bg-[#181818]" />
            <div className="h-5 w-1/3 rounded bg-[#151515]" />
            <div className="h-32 w-full rounded bg-[#131313]" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !anime) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <ErrorBanner message={error || 'Anime not found.'} onRetry={loadDetails} />
      </div>
    );
  }

  const bannerCandidates = getAnimeBannerCandidates(anime);
  const studios = (anime.studios || []).map((s) => s.name).join(', ') || 'Unknown Studio';
  const relatedAnime = (() => {
    const seen = new Set<number>();
    const results: Array<{ mal_id: number; name: string; relation: string }> = [];
    for (const group of anime.relations || []) {
      for (const entry of group.entry || []) {
        if (entry.type === 'anime' && !seen.has(entry.mal_id)) {
          seen.add(entry.mal_id);
          results.push({
            mal_id: entry.mal_id,
            name: entry.name,
            relation: group.relation,
          });
        }
      }
    }
    return results.slice(0, 12);
  })();

  return (
    <div className="min-h-screen bg-[#080808]">
      {/* Large Cinematic Banner */}
      <div className="relative h-64 sm:h-80 lg:h-96 overflow-hidden border-b border-[#252525] bg-[#0c0c0c]">
        <div className="absolute inset-0 z-0">
          <AnimePoster
            candidates={bannerCandidates}
            alt={anime.title}
            title={anime.title}
            loading="eager"
            imgClassName="opacity-45 blur-[1px] scale-105"
          />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[2] bg-gradient-to-t from-[#080808] via-[#080808]/60 to-transparent"
        />
        <div className="absolute top-6 left-4 z-10 sm:left-6 lg:left-10">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-white/15 bg-black/65 px-4 text-xs font-medium text-white backdrop-blur-sm hover:border-white/40 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
        </div>
      </div>

      {/* Main Details Content */}
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10">
        <div className="-mt-32 relative z-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left Poster + Library Controls */}
          <div className="lg:col-span-3">
            <div className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-[#252525] bg-[#111111] shadow-2xl">
              <AnimePoster
                anime={anime}
                alt={anime.title}
                title={anime.title}
                subtitle={anime.year ? String(anime.year) : undefined}
                loading="eager"
              />
            </div>

            {/* Structured Fact Sheet */}
            <dl className="mt-6 divide-y divide-[#1f1f1f] rounded-lg border border-[#252525] bg-[#111111] px-4 text-sm">
              <div className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA]">Status</dt>
                <dd className="text-right font-medium text-white">{anime.status || 'Unknown'}</dd>
              </div>
              <div className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA]">Episodes</dt>
                <dd className="font-mono text-white tabular-nums">{anime.episodes ?? 'TBA'}</dd>
              </div>
              <div className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA]">Studio</dt>
                <dd className="text-right text-white">{studios}</dd>
              </div>
              <div className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA]">Released</dt>
                <dd className="text-right text-white">{anime.aired?.string || anime.year || 'TBA'}</dd>
              </div>
              {anime.duration && (
                <div className="flex justify-between gap-3 py-3">
                  <dt className="text-[#A1A1AA]">Duration</dt>
                  <dd className="text-right text-white">{anime.duration}</dd>
                </div>
              )}
              {anime.rating && (
                <div className="flex justify-between gap-3 py-3">
                  <dt className="text-[#A1A1AA]">Rating</dt>
                  <dd className="text-right text-white">{anime.rating}</dd>
                </div>
              )}
            </dl>
          </div>

          {/* Right Info, Actions, Synopsis, Characters, Related */}
          <div className="lg:col-span-9 lg:pt-14">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A1A1AA]">
              {anime.score && (
                <span className="inline-flex items-center gap-1 font-mono text-base font-bold text-white tabular-nums">
                  <Star className="h-4 w-4 fill-[#E50914] text-[#E50914]" />
                  {anime.score.toFixed(2)}
                </span>
              )}
              {anime.rank && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Ranked #{anime.rank}</span>
                </>
              )}
              {anime.popularity && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Popularity #{anime.popularity}</span>
                </>
              )}
              {anime.type && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{anime.type}</span>
                </>
              )}
            </div>

            <h1 className="mt-3 font-display text-3xl font-bold text-white sm:text-4xl lg:text-5xl text-balance">
              {anime.title}
            </h1>

            {(anime.title_english && anime.title_english !== anime.title) || anime.title_japanese ? (
              <p className="mt-2 text-sm text-[#A1A1AA]">
                {[
                  anime.title_english && anime.title_english !== anime.title ? anime.title_english : null,
                  anime.title_japanese || null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}

            {/* Genres — Clean unboxed metadata */}
            {anime.genres && anime.genres.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {anime.genres.map((g, i) => (
                  <span key={g.mal_id} className="inline-flex items-center gap-3">
                    <Link
                      to={`/discover?genre=${g.mal_id}`}
                      className="text-[#D4D4D8] hover:text-[#E50914] transition-colors"
                    >
                      {g.name}
                    </Link>
                    {i < anime.genres!.length - 1 && (
                      <span className="text-[#52525B]" aria-hidden="true">
                        /
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}

            {/* Action Buttons */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                to={
                  watchProgress
                    ? `/watch/${anime.mal_id}?ep=${watchProgress.episode_number}`
                    : `/watch/${anime.mal_id}`
                }
                className="inline-flex h-11 items-center gap-2 rounded-md bg-[#E50914] px-6 font-display text-sm font-bold tracking-wide text-white shadow-[0_0_24px_rgba(229,9,20,0.35)] transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
              >
                <Play className="h-4 w-4 fill-white" />
                <span>
                  {watchProgress
                    ? `RESUME EP ${watchProgress.episode_number}`
                    : 'WATCH NOW'}
                </span>
              </Link>

              <button
                type="button"
                disabled={saving}
                onClick={() => saveLibraryState({ status: 'plan_to_watch' })}
                className={`inline-flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  savedEntry?.status === 'plan_to_watch'
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#111111] text-white hover:border-[#404040]'
                }`}
              >
                <Bookmark className="h-4 w-4" />
                <span>
                  {savedEntry?.status === 'plan_to_watch' ? 'In Watchlist' : 'Add to Watchlist'}
                </span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => saveLibraryState({ status: 'watching' })}
                className={`inline-flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  savedEntry?.status === 'watching'
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#111111] text-white hover:border-[#404040]'
                }`}
              >
                <Eye className="h-4 w-4" />
                <span>Mark as Watching</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  saveLibraryState({
                    status: 'completed',
                    episodes_watched: anime.episodes || savedEntry?.episodes_watched || 0,
                  })
                }
                className={`inline-flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  savedEntry?.status === 'completed'
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#111111] text-white hover:border-[#404040]'
                }`}
              >
                <Check className="h-4 w-4" />
                <span>Mark as Completed</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  saveLibraryState({ is_favorite: !(savedEntry?.is_favorite ?? false) })
                }
                className={`inline-flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  savedEntry?.is_favorite
                    ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                    : 'border-[#252525] bg-[#111111] text-white hover:border-[#404040]'
                }`}
              >
                <Heart
                  className={`h-4 w-4 ${savedEntry?.is_favorite ? 'fill-[#E50914] text-[#E50914]' : ''}`}
                />
                <span>{savedEntry?.is_favorite ? 'Favorited' : 'Add to Favorites'}</span>
              </button>

              <Link
                to={`/ai?title=${encodeURIComponent(anime.title)}`}
                className="inline-flex h-11 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-[#D4D4D8] hover:border-[#E50914]/60 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <MessageSquareText className="h-4 w-4 text-[#E50914]" />
                <span>Ask ANIME AI</span>
              </Link>
            </div>

            {feedback && (
              <p className="mt-3 text-xs font-medium text-[#E50914]">{feedback}</p>
            )}

            {/* Inline Personal Tracking Strip when saved */}
            {savedEntry && (
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#252525] bg-[#111111] px-5 py-4">
                <div className="flex flex-wrap items-center gap-5 text-sm">
                  <div>
                    <span className="text-xs text-[#A1A1AA] block">Your Status</span>
                    <span className="font-medium text-white">
                      {WATCH_STATUS_LABELS[savedEntry.status]}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#A1A1AA]">Episodes</span>
                    <button
                      type="button"
                      aria-label="Decrease watched episodes"
                      onClick={() =>
                        saveLibraryState({
                          episodes_watched: Math.max(0, savedEntry.episodes_watched - 1),
                        })
                      }
                      className="flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-white hover:border-[#404040] cursor-pointer"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="font-mono text-sm text-white tabular-nums min-w-[54px] text-center">
                      {savedEntry.episodes_watched}/{anime.episodes || '?'}
                    </span>
                    <button
                      type="button"
                      aria-label="Increase watched episodes"
                      onClick={() =>
                        saveLibraryState({
                          episodes_watched: anime.episodes
                            ? Math.min(anime.episodes, savedEntry.episodes_watched + 1)
                            : savedEntry.episodes_watched + 1,
                        })
                      }
                      className="flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-white hover:border-[#404040] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <label htmlFor="personal-rating" className="text-xs text-[#A1A1AA]">
                      Your Score
                    </label>
                    <select
                      id="personal-rating"
                      value={savedEntry.score || 0}
                      onChange={(e) => saveLibraryState({ score: Number(e.target.value) })}
                      className="h-8 rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                    >
                      <option value={0}>Unrated</option>
                      {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={n}>
                          {n} / 10
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await removeFromWatchlist(anime.mal_id);
                      notify('Removed from your watchlist');
                    } catch (err) {
                      notify(err instanceof Error ? err.message : 'Unable to remove title.');
                    }
                  }}
                  className="text-xs text-[#A1A1AA] hover:text-[#E50914] transition-colors cursor-pointer"
                >
                  Remove from Library
                </button>
              </div>
            )}

            {/* Synopsis */}
            <div className="mt-8 border-t border-[#252525] pt-8">
              <h2 className="font-display text-xl font-bold text-white">Synopsis</h2>
              <p className="mt-3 max-w-3xl text-base leading-relaxed text-[#D4D4D8] whitespace-pre-line">
                {anime.synopsis || 'No synopsis available for this series yet.'}
              </p>
              {anime.background && (
                <p className="mt-4 max-w-3xl text-sm leading-relaxed text-[#A1A1AA]">
                  {anime.background}
                </p>
              )}
            </div>

            {/* Characters */}
            {characters.length > 0 && (
              <div className="mt-12 border-t border-[#252525] pt-8">
                <div className="mb-5 flex items-center justify-between">
                  <h2 className="font-display text-xl font-bold text-white">Key Characters</h2>
                  <Link
                    to="/characters"
                    className="text-xs font-medium text-[#A1A1AA] hover:text-white transition-colors"
                  >
                    Explore Character Universe →
                  </Link>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
                  {characters.slice(0, 8).map((role) => (
                    <CharacterRoleCard key={role.character.mal_id} role={role} />
                  ))}
                </div>
              </div>
            )}

            {/* Related Anime (Sequels, Prequels, Side Stories, Spin-Offs from Jikan relations) */}
            {relatedAnime.length > 0 && (
              <div className="mt-12 border-t border-[#252525] pt-8">
                <h2 className="mb-5 font-display text-xl font-bold text-white">Related Anime</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {relatedAnime.map((rel) => (
                    <Link
                      key={`${rel.relation}-${rel.mal_id}`}
                      to={`/anime/${rel.mal_id}`}
                      className="group flex flex-col justify-between rounded-lg border border-[#252525] bg-[#111111] p-4 transition-colors hover:border-[#E50914]/70 hover:bg-[#151515]"
                    >
                      <span className="font-mono text-[11px] uppercase tracking-wider text-[#E50914]">
                        {rel.relation}
                      </span>
                      <p className="mt-1.5 font-display text-sm font-semibold text-white group-hover:text-[#E50914] transition-colors line-clamp-2">
                        {rel.name}
                      </p>
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* Recommended Anime */}
            {recommendations.length > 0 && (
              <div className="mt-12 border-t border-[#252525] pt-8">
                <h2 className="mb-5 font-display text-xl font-bold text-white">
                  Recommended Anime
                </h2>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {recommendations.slice(0, 12).map((rec) => (
                    <RecommendationCard key={rec.entry.mal_id} rec={rec} />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function CharacterRoleCard({ role }: { role: JikanCharacterRole }) {
  return (
    <Link
      to={`/characters/${role.character.mal_id}`}
      className="group flex items-center gap-3 rounded-lg border border-[#252525] bg-[#111111] p-2.5 transition-colors hover:border-[#E50914]/60"
    >
      <div className="aspect-[2/3] w-11 shrink-0 overflow-hidden rounded bg-[#181818]">
        <AnimePoster
          anime={role.character}
          alt={role.character.name}
          title={role.character.name}
          objectPosition="top"
          compact
        />
      </div>
      <div className="min-w-0">
        <p className="truncate font-display text-sm font-semibold text-white group-hover:text-[#E50914] transition-colors">
          {role.character.name}
        </p>
        <p className="mt-0.5 text-xs text-[#A1A1AA]">{role.role}</p>
      </div>
    </Link>
  );
}

function RecommendationCard({ rec }: { rec: JikanRecommendation }) {
  return (
    <Link
      to={`/anime/${rec.entry.mal_id}`}
      className="group overflow-hidden rounded-lg border border-[#252525] bg-[#111111] transition-colors hover:border-[#3d3d3d]"
    >
      <div className="aspect-[2/3] w-full overflow-hidden bg-[#181818]">
        <AnimePoster
          anime={rec.entry}
          alt={rec.entry.title}
          title={rec.entry.title}
          imgClassName="transition-transform duration-300 group-hover:scale-105"
        />
      </div>
      <div className="p-2.5">
        <p className="font-display text-xs font-semibold text-white group-hover:text-[#E50914] line-clamp-2">
          {rec.entry.title}
        </p>
      </div>
    </Link>
  );
}
