import {
  getAnimeBannerCandidates,
  getAnimeImage,
  getAnimeImageCandidates,
  getAnimeImageUrlForStorage,
  LOCAL_POSTER_FALLBACK,
  type JikanImageCarrier,
} from './animeImage';

export {
  getAnimeBannerCandidates,
  getAnimeImage,
  getAnimeImageCandidates,
  getAnimeImageUrlForStorage,
  LOCAL_POSTER_FALLBACK,
};

export const ARTWORK = {
  heroCitadel: '/src/assets/images/hero_anime_citadel_1796477163369.jpg',
  heroEclipse: '/src/assets/images/hero_sword_eclipse_1796477162747.jpg',
  aiArchive: '/src/assets/images/ai_studio_archive_1796477163402.jpg',
  aboutShrine: '/src/assets/images/about_shrine_horizon_1796477163398.jpg',
} as const;

export interface AnimeGenreOption {
  id: number;
  name: string;
  tagline: string;
}

export const ANIME_GENRES: AnimeGenreOption[] = [
  { id: 1, name: 'Action', tagline: 'High-stakes battles & kinetic choreography' },
  { id: 2, name: 'Adventure', tagline: 'Uncharted worlds & odysseys' },
  { id: 10, name: 'Fantasy', tagline: 'Arcane realms & mythic lore' },
  { id: 4, name: 'Comedy', tagline: 'Razor-sharp timing & chaos' },
  { id: 8, name: 'Drama', tagline: 'Character studies with emotional weight' },
  { id: 22, name: 'Romance', tagline: 'Tender arcs & slow-burn tension' },
  { id: 24, name: 'Sci-Fi', tagline: 'Cybernetic futures & cosmic scale' },
  { id: 7, name: 'Mystery', tagline: 'Labyrinths, twists & psychological depth' },
  { id: 30, name: 'Sports', tagline: 'Grit, rivalry & championship momentum' },
  { id: 37, name: 'Supernatural', tagline: 'Spirits, curses & hidden dimensions' },
];

export const WATCH_STATUS_LABELS: Record<string, string> = {
  watching: 'Currently Watching',
  completed: 'Completed',
  plan_to_watch: 'Plan to Watch',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

export function getAnimePoster(anime?: JikanImageCarrier | null): string {
  return getAnimeImageUrlForStorage(anime);
}

export function formatRelativeTime(isoString: string): string {
  const normalized = isoString.includes('T') ? isoString : `${isoString.replace(' ', 'T')}Z`;
  const time = new Date(normalized).getTime();
  if (Number.isNaN(time)) return 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
