import type {
  JikanAnime,
  JikanCharacter,
  JikanCharacterRole,
  JikanPagination,
  JikanRecommendation,
} from '../types/anime';

export const JIKAN_API_BASE = '/api/jikan';

export type AnimeSectionKey =
  | 'trending'
  | 'popular'
  | 'top_rated'
  | 'upcoming'
  | 'current_season'
  | 'action'
  | 'adventure'
  | 'fantasy'
  | 'romance'
  | 'comedy'
  | 'scifi'
  | 'mystery';

export interface AnimeCatalogSectionConfig {
  key: AnimeSectionKey;
  title: string;
  shortLabel: string;
  subtitle: string;
  endpoint: string;
  viewAllTo: string;
  eager?: boolean;
}

export interface AnimeSearchParams {
  q?: string;
  genres?: string;
  status?: string;
  year?: string;
  order_by?: string;
  sort?: string;
  page?: number;
  limit?: number;
}

export interface AnimeListResponse {
  data: JikanAnime[];
  pagination?: JikanPagination;
  cached?: boolean;
}

export interface AnimeDetailsResponse {
  anime: JikanAnime | null;
  characters: JikanCharacterRole[];
  recommendations: JikanRecommendation[];
  cached?: boolean;
}

export interface CharacterListResponse {
  data: JikanCharacter[];
  pagination?: JikanPagination;
  cached?: boolean;
}

export interface CharacterDetailsResponse {
  data: JikanCharacter | null;
  cached?: boolean;
}

export const ANIME_CATALOG_SECTIONS: AnimeCatalogSectionConfig[] = [
  {
    key: 'trending',
    title: 'TRENDING ANIME',
    shortLabel: 'Trending',
    subtitle: 'Top currently airing series capturing global audiences right now',
    endpoint: '/top/anime?filter=airing',
    viewAllTo: '/discover?status=airing&order_by=score',
    eager: true,
  },
  {
    key: 'popular',
    title: 'MOST POPULAR ANIME',
    shortLabel: 'Most Popular',
    subtitle: 'All-time fan-favorite classics and modern titans ranked by popularity',
    endpoint: '/top/anime?filter=bypopularity',
    viewAllTo: '/discover?order_by=popularity',
    eager: true,
  },
  {
    key: 'top_rated',
    title: 'TOP RATED ANIME',
    shortLabel: 'Top Rated',
    subtitle: 'Highest-scoring masterpieces across anime history',
    endpoint: '/top/anime',
    viewAllTo: '/discover?order_by=score',
    eager: true,
  },
  {
    key: 'upcoming',
    title: 'UPCOMING ANIME',
    shortLabel: 'Upcoming',
    subtitle: 'Most anticipated premieres and next-season releases',
    endpoint: '/seasons/upcoming',
    viewAllTo: '/discover?status=upcoming&order_by=popularity',
  },
  {
    key: 'current_season',
    title: 'CURRENT SEASON ANIME',
    shortLabel: 'Current Season',
    subtitle: 'Freshly broadcast series airing in the current anime season',
    endpoint: '/seasons/now',
    viewAllTo: '/discover?status=airing&order_by=start_date',
  },
  {
    key: 'action',
    title: 'ACTION ANIME',
    shortLabel: 'Action',
    subtitle: 'High-stakes battles, kinetic choreography, and relentless intensity',
    endpoint: '/anime?genres=1',
    viewAllTo: '/discover?genre=1',
  },
  {
    key: 'adventure',
    title: 'ADVENTURE ANIME',
    shortLabel: 'Adventure',
    subtitle: 'Grand expeditions across uncharted worlds and legendary horizons',
    endpoint: '/anime?genres=2',
    viewAllTo: '/discover?genre=2',
  },
  {
    key: 'fantasy',
    title: 'FANTASY ANIME',
    shortLabel: 'Fantasy',
    subtitle: 'Arcane realms, mythic lore, and epic worldbuilding',
    endpoint: '/anime?genres=10',
    viewAllTo: '/discover?genre=10',
  },
  {
    key: 'romance',
    title: 'ROMANCE ANIME',
    shortLabel: 'Romance',
    subtitle: 'Heartfelt connections, quiet confessions, and unforgettable bonds',
    endpoint: '/anime?genres=22',
    viewAllTo: '/discover?genre=22',
  },
  {
    key: 'comedy',
    title: 'COMEDY ANIME',
    shortLabel: 'Comedy',
    subtitle: 'Sharp timing, expressive animation, and crowd-favorite humor',
    endpoint: '/anime?genres=4',
    viewAllTo: '/discover?genre=4',
  },
  {
    key: 'scifi',
    title: 'SCI-FI ANIME',
    shortLabel: 'Sci-Fi',
    subtitle: 'Cyberpunk futures, orbital odysseys, and speculative cinema',
    endpoint: '/anime?genres=24',
    viewAllTo: '/discover?genre=24',
  },
  {
    key: 'mystery',
    title: 'MYSTERY ANIME',
    shortLabel: 'Mystery',
    subtitle: 'Psychological labyrinths, twists, and investigative tension',
    endpoint: '/anime?genres=7',
    viewAllTo: '/discover?genre=7',
  },
];

// Centralized cache (memory + localStorage with stale fallback), in-flight deduplication,
// and conservative concurrency limiter.
const STORAGE_PREFIX = 'animeverse:catalog:v3:';
const memoryCache = new Map<string, { data: unknown; expiresAt: number }>();
const staleMemoryCache = new Map<string, unknown>();
const inFlightRequests = new Map<string, Promise<unknown>>();

const MAX_CONCURRENT_REQUESTS = 3;
let activeRequests = 0;
const concurrencyWaiters: Array<() => void> = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireConcurrencySlot(): Promise<void> {
  if (activeRequests < MAX_CONCURRENT_REQUESTS) {
    activeRequests += 1;
    return;
  }
  await new Promise<void>((resolve) => concurrencyWaiters.push(resolve));
  activeRequests += 1;
}

function releaseConcurrencySlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = concurrencyWaiters.shift();
  if (next) next();
}

function isCacheablePayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if ('data' in payload && Array.isArray((payload as { data: unknown }).data)) {
    return (payload as { data: unknown[] }).data.length > 0;
  }
  return true;
}

function readPersistentStorage(key: string, allowStale = false): unknown | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data: unknown; expiresAt: number };
    if (!isCacheablePayload(parsed.data)) return null;
    if (allowStale || parsed.expiresAt > Date.now()) {
      return parsed.data;
    }
  } catch {
    // Ignore storage access/quota issues
  }
  return null;
}

function writePersistentStorage(key: string, data: unknown, ttlMs: number): void {
  if (typeof window === 'undefined' || !isCacheablePayload(data)) return;
  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${key}`,
      JSON.stringify({ data, expiresAt: Date.now() + ttlMs })
    );
  } catch {
    // Ignore quota exceeded
  }
}

export function dedupeById<T>(items: T[], getId: (item: T) => string | number): T[] {
  const seen = new Set<string | number>();
  const output: T[] = [];
  for (const item of items) {
    const key = getId(item);
    if (!seen.has(key)) {
      seen.add(key);
      output.push(item);
    }
  }
  return output;
}

export async function fetchJikan<T extends Record<string, unknown>>(
  endpoint: string,
  ttlMs = 15 * 60 * 1000,
  options?: { bypassCache?: boolean }
): Promise<T & { cached?: boolean }> {
  const now = Date.now();

  if (!options?.bypassCache) {
    const mem = memoryCache.get(endpoint);
    if (mem && mem.expiresAt > now) {
      return { ...(mem.data as T), cached: false };
    }

    const storedFresh = readPersistentStorage(endpoint, false);
    if (storedFresh !== null) {
      memoryCache.set(endpoint, { data: storedFresh, expiresAt: now + ttlMs });
      staleMemoryCache.set(endpoint, storedFresh);
      return { ...(storedFresh as T), cached: false };
    }
  }

  const existing = inFlightRequests.get(endpoint);
  if (existing) {
    return existing as Promise<T & { cached?: boolean }>;
  }

  const promise = (async (): Promise<T & { cached?: boolean }> => {
    await acquireConcurrencySlot();
    let lastError: Error | null = null;

    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 11000);

        try {
          const res = await fetch(`${JIKAN_API_BASE}${endpoint}`, {
            signal: controller.signal,
          });

          if (res.status === 429) {
            lastError = new Error('Anime catalog rate limit reached. Please retry shortly.');
            if (attempt < 2) {
              await sleep(800 * 2 ** attempt);
              continue;
            }
            throw lastError;
          }

          if (res.status === 404) {
            throw new Error('The requested anime or character was not found.');
          }

          if (res.status >= 500) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            lastError = new Error(body.error || `Catalog service returned HTTP ${res.status}.`);
            if (attempt < 2) {
              await sleep(600 * 2 ** attempt);
              continue;
            }
            throw lastError;
          }

          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(body.error || `Catalog service returned HTTP ${res.status}.`);
          }

          const payload = (await res.json()) as T & { cached?: boolean };
          if (!payload || typeof payload !== 'object') {
            throw new Error('Received an unexpected response from anime catalog.');
          }

          if (isCacheablePayload(payload)) {
            memoryCache.set(endpoint, { data: payload, expiresAt: Date.now() + ttlMs });
            staleMemoryCache.set(endpoint, payload);
            writePersistentStorage(endpoint, payload, ttlMs);
          }

          return payload;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            lastError = new Error('Anime catalog request timed out. Please try again.');
          } else {
            lastError = err instanceof Error ? err : new Error(String(err));
          }

          if (lastError.message.toLowerCase().includes('not found')) {
            throw lastError;
          }
          if (attempt < 2) {
            await sleep(500 * 2 ** attempt);
          }
        } finally {
          clearTimeout(timeoutId);
        }
      }

      // Temporary API failure fallback: return previously cached real anime data if available
      const stale = staleMemoryCache.get(endpoint) ?? readPersistentStorage(endpoint, true);
      if (stale !== null) {
        return { ...(stale as T), cached: true };
      }

      throw lastError ?? new Error('Anime catalog is temporarily unavailable. Please try again.');
    } finally {
      releaseConcurrencySlot();
    }
  })().finally(() => {
    inFlightRequests.delete(endpoint);
  });

  inFlightRequests.set(endpoint, promise);
  return promise;
}

export const AnimeService = {
  sections: ANIME_CATALOG_SECTIONS,

  async getSection(
    key: AnimeSectionKey,
    limit = 10,
    options?: { bypassCache?: boolean }
  ): Promise<AnimeListResponse> {
    const res = await fetchJikan<{ data?: JikanAnime[]; pagination?: JikanPagination }>(
      `/section/${encodeURIComponent(key)}?limit=${limit}`,
      15 * 60 * 1000,
      options
    );
    return {
      data: Array.isArray(res.data) ? dedupeById(res.data, (a) => a.mal_id) : [],
      pagination: res.pagination,
      cached: Boolean(res.cached),
    };
  },

  async searchAnime(params: AnimeSearchParams): Promise<AnimeListResponse> {
    const qs = new URLSearchParams();
    if (params.q && params.q.trim()) qs.set('q', params.q.trim());
    if (params.genres) qs.set('genres', params.genres);
    if (params.status) qs.set('status', params.status);
    if (params.year && /^\d{4}$/.test(params.year)) qs.set('year', params.year);
    qs.set('order_by', params.order_by || 'popularity');
    qs.set('page', String(params.page || 1));
    qs.set('limit', String(params.limit || 20));

    const res = await fetchJikan<{ data?: JikanAnime[]; pagination?: JikanPagination }>(
      `/anime?${qs.toString()}`,
      10 * 60 * 1000
    );
    return {
      data: Array.isArray(res.data) ? dedupeById(res.data, (a) => a.mal_id) : [],
      pagination: res.pagination,
      cached: Boolean(res.cached),
    };
  },

  async getAnimeDetails(id: number): Promise<AnimeDetailsResponse> {
    const res = await fetchJikan<{
      anime?: JikanAnime | null;
      characters?: JikanCharacterRole[];
      recommendations?: JikanRecommendation[];
    }>(`/anime/${id}`, 60 * 60 * 1000);

    return {
      anime: res.anime ?? null,
      characters: Array.isArray(res.characters)
        ? dedupeById(res.characters, (c) => c.character.mal_id)
        : [],
      recommendations: Array.isArray(res.recommendations)
        ? dedupeById(res.recommendations, (r) => r.entry.mal_id)
        : [],
      cached: Boolean(res.cached),
    };
  },

  async getIconicCharacters(): Promise<CharacterListResponse> {
    const res = await fetchJikan<{ data?: JikanCharacter[] }>(
      '/characters/iconic',
      24 * 60 * 60 * 1000
    );
    return {
      data: Array.isArray(res.data) ? dedupeById(res.data, (c) => c.mal_id) : [],
      cached: Boolean(res.cached),
    };
  },

  async searchCharacters(q: string, page = 1, limit = 16): Promise<CharacterListResponse> {
    const qs = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    if (q.trim()) qs.set('q', q.trim());

    const res = await fetchJikan<{ data?: JikanCharacter[]; pagination?: JikanPagination }>(
      `/characters?${qs.toString()}`,
      15 * 60 * 1000
    );
    return {
      data: Array.isArray(res.data) ? dedupeById(res.data, (c) => c.mal_id) : [],
      pagination: res.pagination,
      cached: Boolean(res.cached),
    };
  },

  async getCharacterDetails(id: number): Promise<CharacterDetailsResponse> {
    const res = await fetchJikan<{ data?: JikanCharacter | null }>(
      `/characters/${id}`,
      24 * 60 * 60 * 1000
    );
    return {
      data: res.data ?? null,
      cached: Boolean(res.cached),
    };
  },
};
