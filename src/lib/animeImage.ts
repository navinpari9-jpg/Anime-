export const LOCAL_POSTER_FALLBACK = '/images/poster-fallback.svg';

export interface JikanImageVariant {
  image_url?: string | null;
  small_image_url?: string | null;
  large_image_url?: string | null;
}

export interface JikanImageCarrier {
  images?: {
    webp?: JikanImageVariant | null;
    jpg?: JikanImageVariant | null;
  } | null;
  trailer?: {
    images?: {
      maximum_image_url?: string | null;
      large_image_url?: string | null;
      medium_image_url?: string | null;
    } | null;
  } | null;
  image_url?: string | null;
}

const PLACEHOLDER_URL_PATTERNS = [
  /questionmark_\d+\.gif/i,
  /qm_\d+\.gif/i,
  /apple-touch-icon/i,
  /icon-banned-youtube/i,
  /\/images\/na\.(gif|jpg|png|webp)$/i,
];

const PROXY_ALLOWED_HOSTS = new Set([
  'cdn.myanimelist.net',
  'myanimelist.net',
  's4.anilist.co',
  'img.youtube.com',
  'i.ytimg.com',
]);

/**
 * Normalizes a raw image URL into a safe, valid HTTPS (or root-relative) URL.
 * Returns null for empty strings, invalid URLs, or known MAL "missing image" placeholders.
 */
export function normalizeImageUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (PLACEHOLDER_URL_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return null;
  }

  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  const upgraded = trimmed.startsWith('//')
    ? `https:${trimmed}`
    : trimmed.replace(/^http:\/\//i, 'https://');

  try {
    const parsed = new URL(upgraded);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildImageProxyUrl(httpsUrl: string): string | null {
  try {
    const parsed = new URL(httpsUrl);
    if (parsed.protocol !== 'https:' || !PROXY_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return `/api/image-proxy?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return null;
  }
}

/**
 * Returns an ordered, deduplicated list of valid HTTPS image URLs for a Jikan anime or character.
 *
 * Priority:
 * 1. images.webp.large_image_url
 * 2. images.jpg.large_image_url
 * 3. images.webp.image_url
 * 4. images.jpg.image_url
 * 5. Direct image_url (for saved watchlist entries)
 * 6. Same-origin /api/image-proxy fallbacks (only attempted if direct CDN URLs fail in browser)
 */
export function getAnimeImageCandidates(entity?: JikanImageCarrier | null): string[] {
  if (!entity || typeof entity !== 'object') return [];

  const rawCandidates = [
    entity.images?.webp?.large_image_url,
    entity.images?.jpg?.large_image_url,
    entity.images?.webp?.image_url,
    entity.images?.jpg?.image_url,
    entity.image_url,
  ];

  const directUrls: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawCandidates) {
    const normalized = normalizeImageUrl(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      directUrls.push(normalized);
    }
  }

  if (directUrls.length === 0) return [];

  // Append at most 2 proxy fallbacks in case direct CDN access is blocked by ISP/firewall.
  const proxyCandidates: string[] = [];
  const preferredJpg =
    directUrls.find((u) => /\.jpe?g(\?|$)/i.test(u)) ?? directUrls[0];
  const primary = directUrls[0];

  for (const target of [primary, preferredJpg]) {
    const proxied = buildImageProxyUrl(target);
    if (proxied && !seen.has(proxied)) {
      seen.add(proxied);
      proxyCandidates.push(proxied);
    }
  }

  return [...directUrls, ...proxyCandidates];
}

/**
 * Returns the highest-priority valid HTTPS image URL for a Jikan anime or character,
 * always falling back to the local poster asset so <img src={getAnimeImage(anime)}>
 * never receives undefined, null, or an empty string.
 */
export function getAnimeImage(entity?: JikanImageCarrier | null): string {
  const candidates = getAnimeImageCandidates(entity);
  return candidates[0] ?? LOCAL_POSTER_FALLBACK;
}

/**
 * Returns the raw remote HTTPS poster URL (or empty string if unavailable) for database persistence.
 */
export function getAnimeImageUrlForStorage(entity?: JikanImageCarrier | null): string {
  const candidates = getAnimeImageCandidates(entity);
  const remote = candidates.find((u) => u.startsWith('https://'));
  return remote ?? '';
}

/**
 * Returns banner candidates for wide hero/detail backdrops:
 * tries trailer banner thumbnails first, then falls back seamlessly to poster candidates.
 */
export function getAnimeBannerCandidates(anime?: JikanImageCarrier | null): string[] {
  if (!anime || typeof anime !== 'object') return [];

  const rawBanner = [
    anime.trailer?.images?.maximum_image_url,
    anime.trailer?.images?.large_image_url,
  ];

  const seen = new Set<string>();
  const output: string[] = [];

  for (const raw of rawBanner) {
    const normalized = normalizeImageUrl(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      output.push(normalized);
    }
  }

  for (const posterUrl of getAnimeImageCandidates(anime)) {
    if (!seen.has(posterUrl)) {
      seen.add(posterUrl);
      output.push(posterUrl);
    }
  }

  return output;
}
