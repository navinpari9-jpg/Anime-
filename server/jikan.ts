import { Router } from 'express';
import { db } from './db.ts';

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
// Optional self-hosted Jikan v4 base URL (public api.jikan.moe shut down Oct 1, 2026)
const SELF_HOSTED_JIKAN_BASE = process.env.JIKAN_API_BASE?.trim().replace(/\/+$/, '') || '';

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

interface FetchCacheResult<T> {
  data: T;
  cached: boolean;
}

const memoryCache = new Map<string, CacheEntry>();
const staleMemoryCache = new Map<string, unknown>();
const inFlightRequests = new Map<string, Promise<FetchCacheResult<unknown>>>();

// Conservative start-slot rate limiter (max ~4.5 req/sec, well under AniList's 90 req/min burst)
const MIN_REQUEST_GAP_MS = 220;
let nextRequestSlotAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireRateLimitSlot(): Promise<void> {
  const now = Date.now();
  const scheduled = Math.max(now, nextRequestSlotAt);
  nextRequestSlotAt = scheduled + MIN_REQUEST_GAP_MS;
  const waitMs = scheduled - now;
  if (waitMs > 0) {
    await sleep(waitMs);
  }
}

function isNonEmptyPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if ('data' in payload && Array.isArray((payload as { data: unknown }).data)) {
    return (payload as { data: unknown[] }).data.length > 0;
  }
  return true;
}

function readPersistentCache(key: string, allowStale = false): unknown | null {
  try {
    const row = db
      .prepare('SELECT payload, expires_at FROM jikan_cache WHERE cache_key = ?')
      .get(key) as { payload: string; expires_at: number } | undefined;
    if (!row) return null;
    if (!allowStale && row.expires_at < Date.now()) {
      return null;
    }
    const parsed = JSON.parse(row.payload);
    return isNonEmptyPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writePersistentCache(key: string, data: unknown, ttlMs: number): void {
  if (!isNonEmptyPayload(data)) return;
  try {
    db.prepare(
      'INSERT OR REPLACE INTO jikan_cache (cache_key, payload, expires_at) VALUES (?, ?, ?)'
    ).run(key, JSON.stringify(data), Date.now() + ttlMs);
  } catch {
    // Non-fatal SQLite cache write failure
  }
}

async function fetchWithCache<T>(
  cacheKey: string,
  ttlMs: number,
  fetcher: () => Promise<T>
): Promise<FetchCacheResult<T>> {
  const now = Date.now();
  const mem = memoryCache.get(cacheKey);
  if (mem && mem.expiresAt > now) {
    return { data: mem.data as T, cached: false };
  }

  const persistedFresh = readPersistentCache(cacheKey, false);
  if (persistedFresh !== null) {
    memoryCache.set(cacheKey, {
      data: persistedFresh,
      expiresAt: now + Math.min(ttlMs, 15 * 60 * 1000),
    });
    staleMemoryCache.set(cacheKey, persistedFresh);
    return { data: persistedFresh as T, cached: false };
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return existing as Promise<FetchCacheResult<T>>;
  }

  const promise = (async (): Promise<FetchCacheResult<T>> => {
    try {
      const fresh = await fetcher();
      if (isNonEmptyPayload(fresh)) {
        memoryCache.set(cacheKey, { data: fresh, expiresAt: Date.now() + ttlMs });
        staleMemoryCache.set(cacheKey, fresh);
        writePersistentCache(cacheKey, fresh, ttlMs);
      }
      return { data: fresh, cached: false };
    } catch (err) {
      // Stale-cache fallback: serve previously cached real anime data on temporary upstream outage
      const stale = staleMemoryCache.get(cacheKey) ?? readPersistentCache(cacheKey, true);
      if (stale !== null) {
        return { data: stale as T, cached: true };
      }
      throw err;
    }
  })().finally(() => {
    inFlightRequests.delete(cacheKey);
  });

  inFlightRequests.set(cacheKey, promise as Promise<FetchCacheResult<unknown>>);
  return promise;
}

// ==================== ANILIST GRAPHQL CLIENT (WITH RETRY & BACKOFF) ====================

async function queryAniList<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await acquireRateLimitSlot();

    try {
      const res = await fetch(ANILIST_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'ANIMEVERSE/1.0',
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(8000),
      });

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after')) || 0;
        const backoffMs = Math.min(4000, Math.max(retryAfter * 1000, 700 * 2 ** attempt));
        lastError = new Error('Anime catalog rate limit reached. Retrying shortly.');
        await sleep(backoffMs);
        continue;
      }

      if (res.status >= 500) {
        lastError = new Error(`Upstream anime catalog returned HTTP ${res.status}.`);
        if (attempt < 2) {
          await sleep(600 * 2 ** attempt);
          continue;
        }
        throw lastError;
      }

      if (res.status === 404) {
        throw new Error('Requested anime or character was not found.');
      }

      if (!res.ok) {
        throw new Error(`Upstream anime catalog returned HTTP ${res.status}.`);
      }

      const json = (await res.json()) as { data?: T; errors?: Array<{ message?: string; status?: number }> };
      if (json.errors?.length && !json.data) {
        const firstErr = json.errors[0];
        if (firstErr?.status === 404) {
          throw new Error('Requested anime or character was not found.');
        }
        throw new Error(firstErr?.message || 'Upstream catalog query failed.');
      }

      if (!json.data) {
        throw new Error('Received empty response from anime catalog.');
      }

      return json.data;
    } catch (err) {
      lastError =
        err instanceof Error && err.name === 'TimeoutError'
          ? new Error('Anime catalog request timed out.')
          : err instanceof Error
            ? err
            : new Error(String(err));

      if (lastError.message.toLowerCase().includes('not found')) {
        throw lastError;
      }
      if (attempt < 2) {
        await sleep(500 * 2 ** attempt);
      }
    }
  }

  throw lastError ?? new Error('Anime catalog is temporarily unavailable.');
}

// Optional self-hosted Jikan v4 fetcher if JIKAN_API_BASE env var is explicitly configured
async function trySelfHostedJikan<T>(endpoint: string): Promise<T | null> {
  if (!SELF_HOSTED_JIKAN_BASE) return null;
  try {
    const res = await fetch(`${SELF_HOSTED_JIKAN_BASE}${endpoint}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'ANIMEVERSE/1.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ==================== JIKAN V4 SCHEMA NORMALIZATION ====================

const GENRE_ID_TO_NAME: Record<number, string> = {
  1: 'Action',
  2: 'Adventure',
  4: 'Comedy',
  7: 'Mystery',
  8: 'Drama',
  10: 'Fantasy',
  14: 'Horror',
  22: 'Romance',
  24: 'Sci-Fi',
  30: 'Sports',
  36: 'Slice of Life',
  37: 'Supernatural',
  40: 'Psychological',
  41: 'Thriller',
};

const GENRE_NAME_TO_ID: Record<string, number> = Object.fromEntries(
  Object.entries(GENRE_ID_TO_NAME).map(([id, name]) => [name.toLowerCase(), Number(id)])
);

interface AniListDate {
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

interface AniListMedia {
  id: number;
  idMal?: number | null;
  siteUrl?: string | null;
  title?: {
    romaji?: string | null;
    english?: string | null;
    native?: string | null;
  } | null;
  coverImage?: {
    extraLarge?: string | null;
    large?: string | null;
    medium?: string | null;
  } | null;
  bannerImage?: string | null;
  trailer?: {
    id?: string | null;
    site?: string | null;
    thumbnail?: string | null;
  } | null;
  format?: string | null;
  source?: string | null;
  episodes?: number | null;
  duration?: number | null;
  status?: string | null;
  season?: string | null;
  seasonYear?: number | null;
  startDate?: AniListDate | null;
  endDate?: AniListDate | null;
  averageScore?: number | null;
  popularity?: number | null;
  favourites?: number | null;
  description?: string | null;
  genres?: string[] | null;
  isAdult?: boolean | null;
  rankings?: Array<{
    rank: number;
    type: string;
    allTime: boolean;
  }> | null;
  studios?: {
    nodes?: Array<{ id?: number; name: string }> | null;
  } | null;
  characters?: {
    edges?: Array<{
      role?: string | null;
      node?: {
        id: number;
        name?: { full?: string | null; native?: string | null } | null;
        image?: { large?: string | null; medium?: string | null } | null;
        favourites?: number | null;
      } | null;
      voiceActors?: Array<{
        id: number;
        name?: { full?: string | null } | null;
        languageV2?: string | null;
        image?: { large?: string | null; medium?: string | null } | null;
      }> | null;
    }> | null;
  } | null;
  relations?: {
    edges?: Array<{
      relationType?: string | null;
      node?: {
        id: number;
        idMal?: number | null;
        type?: string | null;
        format?: string | null;
        episodes?: number | null;
        season?: string | null;
        seasonYear?: number | null;
        coverImage?: { large?: string | null; medium?: string | null } | null;
        title?: { romaji?: string | null; english?: string | null } | null;
      } | null;
    }> | null;
  } | null;
  streamingEpisodes?: Array<{
    title?: string | null;
    thumbnail?: string | null;
    url?: string | null;
    site?: string | null;
  }> | null;
  externalLinks?: Array<{
    id?: number | null;
    url?: string | null;
    site?: string | null;
    type?: string | null;
    language?: string | null;
    color?: string | null;
    icon?: string | null;
    isDisabled?: boolean | null;
    notes?: string | null;
  }> | null;
  recommendations?: {
    nodes?: Array<{
      rating?: number | null;
      mediaRecommendation?: {
        id: number;
        idMal?: number | null;
        title?: { romaji?: string | null; english?: string | null } | null;
        coverImage?: { extraLarge?: string | null; large?: string | null; medium?: string | null } | null;
      } | null;
    }> | null;
  } | null;
}

interface AniListPageInfo {
  total?: number;
  currentPage?: number;
  lastPage?: number;
  hasNextPage?: boolean;
  perPage?: number;
}

function stripHtml(raw?: string | null): string | null {
  if (!raw) return null;
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?i>/gi, '')
    .replace(/<\/?b>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatDateString(d?: AniListDate | null): string | null {
  if (!d?.year) return null;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = d.month && d.month >= 1 && d.month <= 12 ? months[d.month - 1] : null;
  if (month && d.day) return `${month} ${d.day}, ${d.year}`;
  if (month) return `${month} ${d.year}`;
  return String(d.year);
}

function toIsoDate(d?: AniListDate | null): string | null {
  if (!d?.year) return null;
  const m = String(d.month || 1).padStart(2, '0');
  const day = String(d.day || 1).padStart(2, '0');
  return `${d.year}-${m}-${day}T00:00:00+00:00`;
}

function mapStatus(status?: string | null): string {
  switch (status) {
    case 'RELEASING':
      return 'Currently Airing';
    case 'FINISHED':
      return 'Finished Airing';
    case 'NOT_YET_RELEASED':
      return 'Not yet aired';
    case 'CANCELLED':
      return 'Cancelled';
    case 'HIATUS':
      return 'On Hiatus';
    default:
      return 'Unknown';
  }
}

function mapFormat(format?: string | null): string | null {
  switch (format) {
    case 'TV':
      return 'TV';
    case 'TV_SHORT':
      return 'TV Short';
    case 'MOVIE':
      return 'Movie';
    case 'SPECIAL':
      return 'Special';
    case 'OVA':
      return 'OVA';
    case 'ONA':
      return 'ONA';
    case 'MUSIC':
      return 'Music';
    default:
      return format || null;
  }
}

function mapRelationType(rel?: string | null): string {
  if (!rel) return 'Related';
  return rel
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function mapAniListToJikanAnime(media: AniListMedia) {
  const animeId = media.idMal || media.id;
  const largePoster =
    media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium || '';
  const stdPoster =
    media.coverImage?.large || media.coverImage?.extraLarge || media.coverImage?.medium || '';
  const smallPoster = media.coverImage?.medium || stdPoster;

  const trailerMax =
    media.bannerImage ||
    (media.trailer?.site === 'youtube' && media.trailer?.id
      ? `https://img.youtube.com/vi/${media.trailer.id}/maxresdefault.jpg`
      : media.trailer?.thumbnail || null);

  const startStr = formatDateString(media.startDate);
  const endStr = formatDateString(media.endDate);
  const airedString = startStr
    ? endStr
      ? `${startStr} to ${endStr}`
      : media.status === 'RELEASING'
        ? `${startStr} to ?`
        : startStr
    : null;

  const ratedRank = media.rankings?.find((r) => r.type === 'RATED' && r.allTime)?.rank ?? null;
  const popRank = media.rankings?.find((r) => r.type === 'POPULAR' && r.allTime)?.rank ?? null;

  const titlePrimary =
    media.title?.english || media.title?.romaji || media.title?.native || 'Untitled Anime';

  // Group relations by relationType (matching Jikan's relations[] structure)
  const relationMap = new Map<string, Array<{ mal_id: number; type: string; name: string }>>();
  for (const edge of media.relations?.edges || []) {
    if (!edge?.node) continue;
    const relName = mapRelationType(edge.relationType);
    const entryType = edge.node.type === 'ANIME' ? 'anime' : (edge.node.type || 'other').toLowerCase();
    const list = relationMap.get(relName) ?? [];
    list.push({
      mal_id: edge.node.idMal || edge.node.id,
      type: entryType,
      name: edge.node.title?.english || edge.node.title?.romaji || 'Related Title',
    });
    relationMap.set(relName, list);
  }

  return {
    mal_id: animeId,
    url: media.siteUrl || undefined,
    images: {
      jpg: {
        image_url: stdPoster,
        small_image_url: smallPoster,
        large_image_url: largePoster,
      },
      webp: {
        image_url: stdPoster,
        small_image_url: smallPoster,
        large_image_url: largePoster,
      },
    },
    trailer: trailerMax
      ? {
          youtube_id: media.trailer?.site === 'youtube' ? media.trailer.id ?? null : null,
          url:
            media.trailer?.site === 'youtube' && media.trailer.id
              ? `https://www.youtube.com/watch?v=${media.trailer.id}`
              : null,
          images: {
            maximum_image_url: trailerMax,
            large_image_url: media.bannerImage || trailerMax,
          },
        }
      : undefined,
    title: titlePrimary,
    title_english: media.title?.english || null,
    title_japanese: media.title?.native || null,
    type: mapFormat(media.format),
    source: media.source ? mapRelationType(media.source) : null,
    episodes: media.episodes ?? null,
    status: mapStatus(media.status),
    airing: media.status === 'RELEASING',
    aired: {
      string: airedString,
      from: toIsoDate(media.startDate),
      to: toIsoDate(media.endDate),
    },
    duration: media.duration ? `${media.duration} min per ep` : null,
    rating: media.isAdult ? 'R+ - Mild Nudity' : 'PG-13 - Teens 13 or older',
    score: typeof media.averageScore === 'number' ? Number((media.averageScore / 10).toFixed(2)) : null,
    scored_by: media.popularity ?? null,
    rank: ratedRank,
    popularity: popRank ?? media.popularity ?? null,
    members: media.popularity ?? null,
    favorites: media.favourites ?? null,
    synopsis: stripHtml(media.description),
    background: null,
    season: media.season ? media.season.toLowerCase() : null,
    year: media.seasonYear ?? media.startDate?.year ?? null,
    studios: (media.studios?.nodes || []).map((s, idx) => ({
      mal_id: s.id ?? idx + 1,
      type: 'anime',
      name: s.name,
    })),
    genres: (media.genres || []).map((name, idx) => ({
      mal_id: GENRE_NAME_TO_ID[name.toLowerCase()] ?? 100 + idx,
      type: 'anime',
      name,
    })),
    relations: Array.from(relationMap.entries()).map(([relation, entry]) => ({
      relation,
      entry,
    })),
  };
}

function mapPagination(pageInfo: AniListPageInfo | undefined, itemCount: number, fallbackPage: number, perPage: number) {
  const current = pageInfo?.currentPage ?? fallbackPage;
  const last = pageInfo?.lastPage ?? (pageInfo?.hasNextPage ? current + 1 : current);
  return {
    last_visible_page: Math.max(1, last),
    has_next_page: Boolean(pageInfo?.hasNextPage),
    current_page: current,
    items: {
      count: itemCount,
      total: pageInfo?.total ?? itemCount,
      per_page: pageInfo?.perPage ?? perPage,
    },
  };
}

function getCurrentAnimeSeason(): { season: string; year: number } {
  const now = new Date();
  const month = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear();
  if (month <= 3) return { season: 'WINTER', year };
  if (month <= 6) return { season: 'SPRING', year };
  if (month <= 9) return { season: 'SUMMER', year };
  return { season: 'FALL', year };
}

const ANIME_CARD_FIELDS = `
  id
  idMal
  siteUrl
  title { romaji english native }
  coverImage { extraLarge large medium }
  bannerImage
  trailer { id site thumbnail }
  format
  source
  episodes
  duration
  status
  season
  seasonYear
  startDate { year month day }
  endDate { year month day }
  averageScore
  popularity
  favourites
  description(asHtml: false)
  genres
  isAdult
  rankings { rank type allTime }
  studios(isMain: true) { nodes { id name } }
`;

// Iconic character roster with verified AniList IDs + curated lore highlights
export const ICONIC_CHARACTER_IDS = [
  {
    mal_id: 40,
    anilist_id: 40,
    series: 'One Piece',
    abilities: [
      'Gomu Gomu no Mi / Hito Hito no Mi, Model: Nika',
      'Gear 5 Awakening',
      "Supreme King's Haki (Haoshoku)",
      'Advanced Armament & Observation Haki',
    ],
    relationships: [
      'Roronoa Zoro (First Mate)',
      'Shanks (Mentor & Inspiration)',
      'Portgas D. Ace & Sabo (Sworn Brothers)',
      'Straw Hat Pirates (Crew)',
    ],
  },
  {
    mal_id: 62,
    anilist_id: 62,
    series: 'One Piece',
    abilities: [
      'Santoryu (Three-Sword Style)',
      'King of Hell Style (Enma Mastery)',
      'Advanced Conqueror & Armament Haki',
      'Nine-Sword Style: Asura',
    ],
    relationships: [
      'Monkey D. Luffy (Captain)',
      'Dracule Mihawk (Rival & Mentor)',
      'Sanji (Crewmate & Rival)',
      'Kuina (Childhood Promise)',
    ],
  },
  {
    mal_id: 17,
    anilist_id: 17,
    series: 'Naruto',
    abilities: [
      'Rasengan & Rasenshuriken',
      'Shadow Clone Jutsu',
      'Sage Mode (Mount Myoboku)',
      'Nine-Tails Chakra Mode & Baryon Mode',
    ],
    relationships: [
      'Sasuke Uchiha (Best Friend & Rival)',
      'Hinata Hyuga (Wife)',
      'Jiraiya & Kakashi Hatake (Mentors)',
      'Sakura Haruno (Team 7)',
    ],
  },
  {
    mal_id: 13,
    anilist_id: 13,
    series: 'Naruto',
    abilities: [
      'Eternal Mangekyo Sharingan',
      'Rinnegan (Amenotejikara)',
      'Chidori & Kirin',
      'Susanoo & Amaterasu',
    ],
    relationships: [
      'Naruto Uzumaki (Best Friend & Rival)',
      'Itachi Uchiha (Older Brother)',
      'Sakura Haruno (Wife)',
      'Sarada Uchiha (Daughter)',
    ],
  },
  {
    mal_id: 127691,
    anilist_id: 127691,
    series: 'Jujutsu Kaisen',
    abilities: [
      'Limitless (Infinity, Blue, Red, Hollow Purple)',
      'Six Eyes (Atomic Cursed Energy Perception)',
      'Domain Expansion: Unlimited Void',
      'Reverse Cursed Technique',
    ],
    relationships: [
      'Suguru Geto (Former Best Friend)',
      'Yuji Itadori (Student)',
      'Megumi Fushiguro (Ward & Student)',
      'Kento Nanami (Colleague)',
    ],
  },
  {
    mal_id: 126071,
    anilist_id: 126071,
    series: 'Demon Slayer: Kimetsu no Yaiba',
    abilities: [
      'Hinokami Kagura (Sun Breathing)',
      'Water Breathing Mastery',
      'Demon Slayer Mark & Transparent World',
      'Enhanced Sense of Smell',
    ],
    relationships: [
      'Nezuko Kamado (Younger Sister)',
      'Zenitsu Agatsuma & Inosuke Hashibira (Comrades)',
      'Giyu Tomioka (Ally)',
      'Kyojuro Rengoku (Inspiration)',
    ],
  },
  {
    mal_id: 40882,
    anilist_id: 40882,
    series: 'Attack on Titan',
    abilities: [
      'Attack Titan (Future Memory Inheritance)',
      'Founding Titan Coordinate',
      'War Hammer Titan Hardening',
      'ODM Gear Combat Mastery',
    ],
    relationships: [
      'Mikasa Ackerman (Adoptive Sister & Devoted Ally)',
      'Armin Arlert (Childhood Best Friend)',
      'Levi Ackerman (Captain)',
      'Zeke Yeager (Half-Brother)',
    ],
  },
  {
    mal_id: 5,
    anilist_id: 5,
    series: 'Bleach',
    abilities: [
      'Zangetsu (Shikai & True Bankai: Tensa Zangetsu)',
      'Getsuga Tensho & Getsuga Jujisho',
      'Hollowfication & Horn of Salvation',
      'Quincy Blut Vene',
    ],
    relationships: [
      'Rukia Kuchiki (Catalyst & Close Friend)',
      'Orihime Inoue (Wife)',
      'Uryu Ishida & Chad (Allies)',
      'Kisuke Urahara (Mentor)',
    ],
  },
];

interface AniListCharacterNode {
  id: number;
  siteUrl?: string | null;
  name?: {
    full?: string | null;
    native?: string | null;
    alternative?: string[] | null;
  } | null;
  image?: {
    large?: string | null;
    medium?: string | null;
  } | null;
  favourites?: number | null;
  description?: string | null;
  media?: {
    edges?: Array<{
      characterRole?: string | null;
      voiceActors?: Array<{
        id: number;
        name?: { full?: string | null } | null;
        languageV2?: string | null;
        image?: { large?: string | null; medium?: string | null } | null;
      }> | null;
      node?: {
        id: number;
        idMal?: number | null;
        title?: { romaji?: string | null; english?: string | null } | null;
        coverImage?: { extraLarge?: string | null; large?: string | null; medium?: string | null } | null;
      } | null;
    }> | null;
  } | null;
}

function mapAniListToJikanCharacter(
  char: AniListCharacterNode,
  iconicMeta?: (typeof ICONIC_CHARACTER_IDS)[number]
) {
  const imgLarge = char.image?.large || char.image?.medium || '';
  const imgStd = char.image?.medium || imgLarge;

  const animeAppearances: Array<{
    role: string;
    anime: {
      mal_id: number;
      title: string;
      images: {
        jpg: { image_url: string; large_image_url: string };
        webp: { image_url: string; large_image_url: string };
      };
    };
  }> = [];

  const voicesSeen = new Set<string>();
  const voices: Array<{
    language: string;
    person: {
      mal_id: number;
      name: string;
      images?: { jpg?: { image_url: string } };
    };
  }> = [];

  for (const edge of char.media?.edges || []) {
    if (edge?.node) {
      const posterLarge =
        edge.node.coverImage?.extraLarge || edge.node.coverImage?.large || edge.node.coverImage?.medium || '';
      const posterStd = edge.node.coverImage?.large || posterLarge;
      animeAppearances.push({
        role: edge.characterRole === 'MAIN' ? 'Main' : 'Supporting',
        anime: {
          mal_id: edge.node.idMal || edge.node.id,
          title: edge.node.title?.english || edge.node.title?.romaji || 'Anime',
          images: {
            jpg: { image_url: posterStd, large_image_url: posterLarge },
            webp: { image_url: posterStd, large_image_url: posterLarge },
          },
        },
      });
    }

    for (const va of edge?.voiceActors || []) {
      const lang = va.languageV2 || 'Japanese';
      const vKey = `${va.id}-${lang}`;
      if (!voicesSeen.has(vKey)) {
        voicesSeen.add(vKey);
        voices.push({
          language: lang,
          person: {
            mal_id: va.id,
            name: va.name?.full || 'Voice Actor',
            images: {
              jpg: { image_url: va.image?.large || va.image?.medium || '' },
            },
          },
        });
      }
    }
  }

  return {
    mal_id: char.id,
    url: char.siteUrl || undefined,
    images: {
      jpg: { image_url: imgLarge, large_image_url: imgLarge, small_image_url: imgStd },
      webp: { image_url: imgLarge, large_image_url: imgLarge, small_image_url: imgStd },
    },
    name: char.name?.full || 'Character',
    name_kanji: char.name?.native || null,
    nicknames: (char.name?.alternative || []).filter(Boolean).slice(0, 6),
    favorites: char.favourites ?? 0,
    about: stripHtml(char.description),
    featured_series: iconicMeta?.series ?? animeAppearances[0]?.anime?.title ?? null,
    abilities: iconicMeta?.abilities ?? [],
    relationships: iconicMeta?.relationships ?? [],
    anime: animeAppearances.slice(0, 12),
    voices: voices.slice(0, 8),
  };
}

// ==================== SECTION QUERY DEFINITIONS ====================

interface SectionSpec {
  jikanEndpoint: string;
  ttlMs: number;
  buildVariables: (limit: number) => Record<string, unknown>;
}

const SECTION_SPECS: Record<string, SectionSpec> = {
  trending: {
    jikanEndpoint: '/top/anime?filter=airing&sfw=true',
    ttlMs: 15 * 60 * 1000,
    buildVariables: (perPage) => ({
      perPage,
      status: 'RELEASING',
      sort: ['TRENDING_DESC', 'SCORE_DESC'],
    }),
  },
  popular: {
    jikanEndpoint: '/top/anime?filter=bypopularity&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({
      perPage,
      sort: ['POPULARITY_DESC'],
    }),
  },
  top_rated: {
    jikanEndpoint: '/top/anime?sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({
      perPage,
      sort: ['SCORE_DESC', 'POPULARITY_DESC'],
    }),
  },
  upcoming: {
    jikanEndpoint: '/seasons/upcoming?sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({
      perPage,
      status: 'NOT_YET_RELEASED',
      sort: ['POPULARITY_DESC'],
    }),
  },
  current_season: {
    jikanEndpoint: '/seasons/now?sfw=true',
    ttlMs: 20 * 60 * 1000,
    buildVariables: (perPage) => {
      const { season, year } = getCurrentAnimeSeason();
      return {
        perPage,
        season,
        seasonYear: year,
        sort: ['POPULARITY_DESC'],
      };
    },
  },
  action: {
    jikanEndpoint: '/anime?genres=1&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Action', sort: ['POPULARITY_DESC'] }),
  },
  adventure: {
    jikanEndpoint: '/anime?genres=2&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Adventure', sort: ['POPULARITY_DESC'] }),
  },
  fantasy: {
    jikanEndpoint: '/anime?genres=10&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Fantasy', sort: ['POPULARITY_DESC'] }),
  },
  romance: {
    jikanEndpoint: '/anime?genres=22&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Romance', sort: ['POPULARITY_DESC'] }),
  },
  comedy: {
    jikanEndpoint: '/anime?genres=4&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Comedy', sort: ['POPULARITY_DESC'] }),
  },
  scifi: {
    jikanEndpoint: '/anime?genres=24&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Sci-Fi', sort: ['POPULARITY_DESC'] }),
  },
  mystery: {
    jikanEndpoint: '/anime?genres=7&sfw=true',
    ttlMs: 30 * 60 * 1000,
    buildVariables: (perPage) => ({ perPage, genre: 'Mystery', sort: ['POPULARITY_DESC'] }),
  },
};

const CATALOG_PAGE_QUERY = `
  query CatalogPage(
    $page: Int
    $perPage: Int
    $search: String
    $genre: String
    $status: MediaStatus
    $season: MediaSeason
    $seasonYear: Int
    $sort: [MediaSort]
  ) {
    Page(page: $page, perPage: $perPage) {
      pageInfo {
        total
        currentPage
        lastPage
        hasNextPage
        perPage
      }
      media(
        type: ANIME
        isAdult: false
        search: $search
        genre: $genre
        status: $status
        season: $season
        seasonYear: $seasonYear
        sort: $sort
      ) {
        ${ANIME_CARD_FIELDS}
      }
    }
  }
`;

export const jikanRouter = Router();

// GET /api/jikan/section/:key — centralized endpoint for all 12 catalog sections
jikanRouter.get('/section/:key', async (req, res) => {
  const key = req.params.key.trim().toLowerCase();
  const spec = SECTION_SPECS[key];
  if (!spec) {
    res.status(404).json({ error: `Unknown anime catalog section: ${key}` });
    return;
  }

  const limit = Math.min(25, Math.max(1, Number(req.query.limit) || 10));
  const cacheKey = `section:${key}:limit=${limit}`;

  try {
    const result = await fetchWithCache(cacheKey, spec.ttlMs, async () => {
      const selfHosted = await trySelfHostedJikan<{ data?: unknown[]; pagination?: unknown }>(
        `${spec.jikanEndpoint}&limit=${limit}`
      );
      if (selfHosted && Array.isArray(selfHosted.data) && selfHosted.data.length > 0) {
        return selfHosted;
      }

      const vars = { page: 1, ...spec.buildVariables(limit) };
      const data = await queryAniList<{
        Page?: { pageInfo?: AniListPageInfo; media?: AniListMedia[] };
      }>(CATALOG_PAGE_QUERY, vars);

      const media = Array.isArray(data.Page?.media) ? data.Page!.media : [];
      const mapped = media.map(mapAniListToJikanAnime);
      return {
        data: mapped,
        pagination: mapPagination(data.Page?.pageInfo, mapped.length, 1, limit),
      };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load anime section.';
    res.status(502).json({ error: message });
  }
});

// GET /api/jikan/anime — discovery search, genre/status/year filter, sort, pagination
jikanRouter.get('/anime', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const genresParam = typeof req.query.genres === 'string' ? req.query.genres.trim() : '';
  const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const yearParam = typeof req.query.year === 'string' ? req.query.year.trim() : '';
  const orderBy = typeof req.query.order_by === 'string' ? req.query.order_by.trim() : 'popularity';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(25, Math.max(1, Number(req.query.limit) || 20));

  const firstGenreId = genresParam ? Number(genresParam.split(',')[0]) : NaN;
  const genreName = Number.isInteger(firstGenreId) ? GENRE_ID_TO_NAME[firstGenreId] : undefined;

  const statusMap: Record<string, string> = {
    airing: 'RELEASING',
    complete: 'FINISHED',
    upcoming: 'NOT_YET_RELEASED',
  };
  const aniStatus = statusMap[statusParam] || undefined;
  const seasonYear = /^\d{4}$/.test(yearParam) ? Number(yearParam) : undefined;

  const sortMap: Record<string, string[]> = {
    popularity: ['POPULARITY_DESC'],
    score: ['SCORE_DESC', 'POPULARITY_DESC'],
    start_date: ['START_DATE_DESC', 'POPULARITY_DESC'],
    title: ['TITLE_ROMAJI'],
    favorites: ['FAVOURITES_DESC'],
  };
  const sort = q && orderBy === 'popularity' ? ['SEARCH_MATCH', 'POPULARITY_DESC'] : sortMap[orderBy] || ['POPULARITY_DESC'];

  const cacheKey = `search:q=${q}:g=${genreName || ''}:s=${aniStatus || ''}:y=${seasonYear || ''}:o=${orderBy}:p=${page}:l=${limit}`;

  try {
    const result = await fetchWithCache(cacheKey, 10 * 60 * 1000, async () => {
      const vars: Record<string, unknown> = {
        page,
        perPage: limit,
        sort,
      };
      if (q) vars.search = q;
      if (genreName) vars.genre = genreName;
      if (aniStatus) vars.status = aniStatus;
      if (seasonYear) vars.seasonYear = seasonYear;

      const data = await queryAniList<{
        Page?: { pageInfo?: AniListPageInfo; media?: AniListMedia[] };
      }>(CATALOG_PAGE_QUERY, vars);

      const media = Array.isArray(data.Page?.media) ? data.Page!.media : [];
      const mapped = media.map(mapAniListToJikanAnime);
      return {
        data: mapped,
        pagination: mapPagination(data.Page?.pageInfo, mapped.length, page, limit),
      };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to search anime catalog.';
    res.status(502).json({ error: message });
  }
});

const ANIME_DETAILS_FIELDS = `
  ${ANIME_CARD_FIELDS}
  characters(page: 1, perPage: 16, sort: [ROLE, FAVOURITES_DESC]) {
    edges {
      role
      node {
        id
        name { full native }
        image { large medium }
        favourites
      }
      voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) {
        id
        name { full }
        languageV2
        image { large medium }
      }
    }
  }
  relations {
    edges {
      relationType
      node {
        id
        idMal
        type
        format
        episodes
        season
        seasonYear
        coverImage { large medium }
        title { romaji english }
      }
    }
  }
  streamingEpisodes {
    title
    thumbnail
    url
    site
  }
  externalLinks {
    id
    url
    site
    type
    language
    color
    icon
    isDisabled
    notes
  }
  recommendations(page: 1, perPage: 12, sort: RATING_DESC) {
    nodes {
      rating
      mediaRecommendation {
        id
        idMal
        title { romaji english }
        coverImage { extraLarge large medium }
      }
    }
  }
`;

export interface WatchSeasonOption {
  mal_id: number;
  title: string;
  relation: string;
  format: string | null;
  episodes: number | null;
  year: number | null;
  poster_url: string;
  is_current: boolean;
}

export interface WatchStreamingEpisodeRaw {
  title: string;
  thumbnail: string;
  url: string;
  site: string;
}

export interface WatchExternalLinkRaw {
  id: number;
  url: string;
  site: string;
  type: string;
  language: string | null;
  color: string | null;
  icon: string | null;
  notes: string | null;
}

export interface WatchRecommendationItem {
  entry: {
    mal_id: number;
    title: string;
    images: {
      jpg: { image_url: string; large_image_url: string };
      webp: { image_url: string; large_image_url: string };
    };
  };
  votes: number;
}

export interface AnimeWatchBundle {
  anime: ReturnType<typeof mapAniListToJikanAnime>;
  duration_minutes: number | null;
  trailer_raw: { id: string | null; site: string | null; thumbnail: string | null } | null;
  seasons: WatchSeasonOption[];
  streaming_episodes: WatchStreamingEpisodeRaw[];
  external_links: WatchExternalLinkRaw[];
  recommendations: WatchRecommendationItem[];
  cached: boolean;
}

function upgradeToHttpsUrl(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export async function fetchAnimeWatchBundle(id: number): Promise<AnimeWatchBundle> {
  const cacheKey = `anime:watch:v2:${id}`;

  const result = await fetchWithCache(cacheKey, 60 * 60 * 1000, async () => {
    let media: AniListMedia | null = null;
    try {
      const byMal = await queryAniList<{ Media?: AniListMedia }>(
        `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { ${ANIME_DETAILS_FIELDS} } }`,
        { idMal: id }
      );
      media = byMal.Media ?? null;
    } catch {
      media = null;
    }

    if (!media) {
      const byAniId = await queryAniList<{ Media?: AniListMedia }>(
        `query ($id: Int) { Media(id: $id, type: ANIME) { ${ANIME_DETAILS_FIELDS} } }`,
        { id }
      );
      media = byAniId.Media ?? null;
    }

    if (!media) {
      throw new Error('Anime not found.');
    }

    const anime = mapAniListToJikanAnime(media);

    // Build season/installment switcher from current anime + anime franchise relations
    const seasonRelations = new Set(['PREQUEL', 'SEQUEL', 'PARENT', 'SIDE_STORY', 'ALTERNATIVE', 'SPIN_OFF']);
    const seasons: WatchSeasonOption[] = [
      {
        mal_id: anime.mal_id,
        title: anime.title,
        relation: 'Current Season',
        format: anime.type ?? null,
        episodes: anime.episodes ?? null,
        year: anime.year ?? null,
        poster_url: anime.images.webp.large_image_url || anime.images.jpg.large_image_url || '',
        is_current: true,
      },
    ];
    const seenSeasonIds = new Set<number>([anime.mal_id]);

    for (const edge of media.relations?.edges || []) {
      const node = edge?.node;
      if (!node || node.type !== 'ANIME') continue;
      if (edge.relationType && !seasonRelations.has(edge.relationType)) continue;
      const relMalId = node.idMal || node.id;
      if (seenSeasonIds.has(relMalId)) continue;
      seenSeasonIds.add(relMalId);
      seasons.push({
        mal_id: relMalId,
        title: node.title?.english || node.title?.romaji || 'Related Season',
        relation: mapRelationType(edge.relationType),
        format: mapFormat(node.format),
        episodes: node.episodes ?? null,
        year: node.seasonYear ?? null,
        poster_url: node.coverImage?.large || node.coverImage?.medium || '',
        is_current: false,
      });
    }

    const streaming_episodes: WatchStreamingEpisodeRaw[] = (media.streamingEpisodes || [])
      .map((ep) => ({
        title: (ep.title || '').trim(),
        thumbnail: upgradeToHttpsUrl(ep.thumbnail),
        url: upgradeToHttpsUrl(ep.url),
        site: (ep.site || 'Official Provider').trim(),
      }))
      .filter((ep) => ep.title || ep.url);

    const external_links: WatchExternalLinkRaw[] = (media.externalLinks || [])
      .filter((link) => !link.isDisabled && link.url && link.type === 'STREAMING')
      .map((link, idx) => ({
        id: link.id ?? idx + 1,
        url: upgradeToHttpsUrl(link.url),
        site: (link.site || 'Official Provider').trim(),
        type: link.type || 'STREAMING',
        language: link.language ?? null,
        color: link.color ?? null,
        icon: upgradeToHttpsUrl(link.icon) || null,
        notes: link.notes ?? null,
      }))
      .filter((link) => Boolean(link.url));

    const recommendations: WatchRecommendationItem[] = (media.recommendations?.nodes || [])
      .filter((n) => n?.mediaRecommendation)
      .map((node) => {
        const rec = node.mediaRecommendation!;
        const posterLarge =
          rec.coverImage?.extraLarge || rec.coverImage?.large || rec.coverImage?.medium || '';
        const posterStd = rec.coverImage?.large || posterLarge;
        return {
          entry: {
            mal_id: rec.idMal || rec.id,
            title: rec.title?.english || rec.title?.romaji || 'Recommended Anime',
            images: {
              jpg: { image_url: posterStd, large_image_url: posterLarge },
              webp: { image_url: posterStd, large_image_url: posterLarge },
            },
          },
          votes: node.rating ?? 0,
        };
      });

    return {
      anime,
      duration_minutes: media.duration ?? null,
      trailer_raw: media.trailer
        ? {
            id: media.trailer.id ?? null,
            site: media.trailer.site ?? null,
            thumbnail: upgradeToHttpsUrl(media.trailer.thumbnail) || null,
          }
        : null,
      seasons: seasons.slice(0, 12),
      streaming_episodes,
      external_links,
      recommendations: recommendations.slice(0, 12),
    };
  });

  return {
    ...(result.data as Omit<AnimeWatchBundle, 'cached'>),
    cached: result.cached,
  };
}

// GET /api/jikan/anime/:id — full details + characters + relations + recommendations
jikanRouter.get('/anime/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid anime ID.' });
    return;
  }

  const cacheKey = `anime:details:${id}`;

  try {
    const result = await fetchWithCache(cacheKey, 60 * 60 * 1000, async () => {
      // Look up by MyAnimeList ID first (primary identifier in ANIMEVERSE), then AniList ID fallback
      let media: AniListMedia | null = null;
      try {
        const byMal = await queryAniList<{ Media?: AniListMedia }>(
          `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { ${ANIME_DETAILS_FIELDS} } }`,
          { idMal: id }
        );
        media = byMal.Media ?? null;
      } catch {
        media = null;
      }

      if (!media) {
        const byAniId = await queryAniList<{ Media?: AniListMedia }>(
          `query ($id: Int) { Media(id: $id, type: ANIME) { ${ANIME_DETAILS_FIELDS} } }`,
          { id }
        );
        media = byAniId.Media ?? null;
      }

      if (!media) {
        throw new Error('Anime not found.');
      }

      const anime = mapAniListToJikanAnime(media);

      const characters = (media.characters?.edges || [])
        .filter((e) => e?.node)
        .map((edge) => {
          const imgLarge = edge.node!.image?.large || edge.node!.image?.medium || '';
          return {
            character: {
              mal_id: edge.node!.id,
              name: edge.node!.name?.full || 'Character',
              images: {
                jpg: { image_url: imgLarge },
                webp: { image_url: imgLarge },
              },
            },
            role: edge.role === 'MAIN' ? 'Main' : 'Supporting',
            favorites: edge.node!.favourites ?? 0,
            voice_actors: (edge.voiceActors || []).slice(0, 2).map((va) => ({
              person: {
                mal_id: va.id,
                name: va.name?.full || 'Voice Actor',
                images: { jpg: { image_url: va.image?.large || va.image?.medium || '' } },
              },
              language: va.languageV2 || 'Japanese',
            })),
          };
        });

      const recommendations = (media.recommendations?.nodes || [])
        .filter((n) => n?.mediaRecommendation)
        .map((node) => {
          const rec = node.mediaRecommendation!;
          const posterLarge =
            rec.coverImage?.extraLarge || rec.coverImage?.large || rec.coverImage?.medium || '';
          const posterStd = rec.coverImage?.large || posterLarge;
          return {
            entry: {
              mal_id: rec.idMal || rec.id,
              title: rec.title?.english || rec.title?.romaji || 'Recommended Anime',
              images: {
                jpg: { image_url: posterStd, large_image_url: posterLarge },
                webp: { image_url: posterStd, large_image_url: posterLarge },
              },
            },
            votes: node.rating ?? 0,
          };
        });

      return { anime, characters, recommendations };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load anime details.';
    const status = message.toLowerCase().includes('not found') ? 404 : 502;
    res.status(status).json({ error: message });
  }
});

const CHARACTER_FIELDS = `
  id
  siteUrl
  name { full native alternative }
  image { large medium }
  favourites
  description(asHtml: false)
  media(page: 1, perPage: 10, type: ANIME, sort: POPULARITY_DESC) {
    edges {
      characterRole
      voiceActors(sort: [RELEVANCE, ID]) {
        id
        name { full }
        languageV2
        image { large medium }
      }
      node {
        id
        idMal
        title { romaji english }
        coverImage { extraLarge large medium }
      }
    }
  }
`;

// GET /api/jikan/characters/iconic — all 8 iconic characters fetched in one fast GraphQL batch
jikanRouter.get('/characters/iconic', async (_req, res) => {
  const cacheKey = 'characters:iconic:v2';
  try {
    const result = await fetchWithCache(cacheKey, 24 * 60 * 60 * 1000, async () => {
      const batchQuery = `query { ${ICONIC_CHARACTER_IDS.map(
        (c, idx) => `c${idx}: Character(id: ${c.anilist_id}) { ${CHARACTER_FIELDS} }`
      ).join('\n')} }`;

      const data = await queryAniList<Record<string, AniListCharacterNode | null>>(batchQuery);
      const list = ICONIC_CHARACTER_IDS.map((meta, idx) => {
        const node = data[`c${idx}`];
        return node ? mapAniListToJikanCharacter(node, meta) : null;
      }).filter(Boolean);

      return { data: list };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load featured characters.';
    res.status(502).json({ error: message });
  }
});

// GET /api/jikan/characters — search or list top favorited characters
jikanRouter.get('/characters', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(24, Math.max(1, Number(req.query.limit) || 16));
  const cacheKey = `characters:search:q=${q}:p=${page}:l=${limit}`;

  try {
    const result = await fetchWithCache(cacheKey, 15 * 60 * 1000, async () => {
      const query = `
        query CharacterSearch($page: Int, $perPage: Int, $search: String, $sort: [CharacterSort]) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { total currentPage lastPage hasNextPage perPage }
            characters(search: $search, sort: $sort) {
              id
              siteUrl
              name { full native }
              image { large medium }
              favourites
              media(page: 1, perPage: 2, type: ANIME, sort: POPULARITY_DESC) {
                edges {
                  characterRole
                  node {
                    id
                    idMal
                    title { romaji english }
                    coverImage { extraLarge large medium }
                  }
                }
              }
            }
          }
        }
      `;
      const vars: Record<string, unknown> = {
        page,
        perPage: limit,
        sort: q ? ['SEARCH_MATCH', 'FAVOURITES_DESC'] : ['FAVOURITES_DESC'],
      };
      if (q) vars.search = q;

      const data = await queryAniList<{
        Page?: { pageInfo?: AniListPageInfo; characters?: AniListCharacterNode[] };
      }>(query, vars);

      const chars = Array.isArray(data.Page?.characters) ? data.Page!.characters : [];
      const mapped = chars.map((c) => {
        const iconicMeta = ICONIC_CHARACTER_IDS.find((m) => m.anilist_id === c.id);
        return mapAniListToJikanCharacter(c, iconicMeta);
      });

      return {
        data: mapped,
        pagination: mapPagination(data.Page?.pageInfo, mapped.length, page, limit),
      };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to search characters.';
    res.status(502).json({ error: message });
  }
});

// GET /api/jikan/characters/:id — full character profile
jikanRouter.get('/characters/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid character ID.' });
    return;
  }

  const cacheKey = `character:detail:${id}`;
  try {
    const result = await fetchWithCache(cacheKey, 24 * 60 * 60 * 1000, async () => {
      const data = await queryAniList<{ Character?: AniListCharacterNode }>(
        `query ($id: Int) { Character(id: $id) { ${CHARACTER_FIELDS} } }`,
        { id }
      );
      if (!data.Character) {
        throw new Error('Character profile not found.');
      }
      const iconicMeta = ICONIC_CHARACTER_IDS.find((m) => m.anilist_id === id || m.mal_id === id);
      return { data: mapAniListToJikanCharacter(data.Character, iconicMeta) };
    });

    res.json({
      ...(result.data as Record<string, unknown>),
      cached: result.cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load character profile.';
    const status = message.toLowerCase().includes('not found') ? 404 : 502;
    res.status(status).json({ error: message });
  }
});
