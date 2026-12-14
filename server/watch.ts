import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Response } from 'express';
import multer from 'multer';
import {
  isAdminUser,
  optionalAuth,
  requireAdmin,
  requireAuth,
  validateSafeUrl,
  type AuthenticatedRequest,
} from './auth.ts';
import { db } from './db.ts';
import { getAnimeEpisodesForWatch } from './episodes.ts';
import { fetchAnimeWatchBundle } from './jikan.ts';

export type AuthorizedSourceKind =
  | 'uploaded_video'
  | 'direct_video'
  | 'hls_stream'
  | 'youtube_embed'
  | 'vimeo_embed'
  | 'dailymotion_embed';

export type ManagedSourceType =
  | 'owned_video'
  | 'licensed_video'
  | 'hls_stream'
  | 'authorized_iframe'
  | 'official_trailer'
  | 'official_provider';

export type AvailabilityStatus =
  | 'available'
  | 'subscription_required'
  | 'regional_restriction'
  | 'coming_soon'
  | 'unavailable';

export type PermissionStatus = 'verified' | 'pending' | 'revoked';

export interface ValidatedStreamSource {
  stream_url: string;
  embed_url: string;
  source_kind: AuthorizedSourceKind;
}

// Secure server-side storage for admin-uploaded owned video files
export const VIDEO_UPLOAD_DIR =
  process.env.VERCEL === '1'
    ? path.join('/tmp', 'animeverse-uploads', 'videos')
    : path.resolve(process.cwd(), 'uploads', 'videos');
try {
  if (!fs.existsSync(VIDEO_UPLOAD_DIR)) {
    fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });
  }
} catch {
  // Non-fatal on read-only serverless filesystems
}

const MAX_VIDEO_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB

const VIDEO_EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
};

const ALLOWED_UPLOAD_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/x-m4v',
  'application/octet-stream',
]);

const UPLOADED_VIDEO_FILENAME_RE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm|ogg|m4v|mov)$/i;
const UPLOADED_VIDEO_URL_RE =
  /^\/api\/media\/videos\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm|ogg|m4v|mov))$/i;

export function resolveSafeUploadedVideoPath(filename: string): string | null {
  if (!UPLOADED_VIDEO_FILENAME_RE.test(filename)) return null;
  const resolved = path.resolve(VIDEO_UPLOAD_DIR, filename);
  if (!resolved.startsWith(VIDEO_UPLOAD_DIR + path.sep)) return null;
  return resolved;
}

export function verifyVideoMagicBytes(filePath: string, ext: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 12) return false;

    const lowerExt = ext.toLowerCase();
    if (lowerExt === '.mp4' || lowerExt === '.m4v' || lowerExt === '.mov') {
      const boxType = header.toString('ascii', 4, 8);
      return boxType === 'ftyp' || boxType === 'moov' || boxType === 'wide' || boxType === 'mdat';
    }
    if (lowerExt === '.webm') {
      return (
        header[0] === 0x1a &&
        header[1] === 0x45 &&
        header[2] === 0xdf &&
        header[3] === 0xa3
      );
    }
    if (lowerExt === '.ogg') {
      return header.toString('ascii', 0, 4) === 'OggS';
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

// Explicit domain allowlist for embedded iframe playback
export const ALLOWED_IFRAME_DOMAINS = [
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'youtu.be',
  'player.vimeo.com',
  'vimeo.com',
  'www.vimeo.com',
  'www.dailymotion.com',
  'dailymotion.com',
  'geo.dailymotion.com',
  'dai.ly',
] as const;

export const CSP_FRAME_SRC_ORIGINS = [
  'https://www.youtube-nocookie.com',
  'https://www.youtube.com',
  'https://player.vimeo.com',
  'https://www.dailymotion.com',
  'https://geo.dailymotion.com',
] as const;

const VALID_MANAGED_SOURCE_TYPES = new Set<ManagedSourceType>([
  'owned_video',
  'licensed_video',
  'hls_stream',
  'authorized_iframe',
  'official_trailer',
  'official_provider',
]);

const VALID_AVAILABILITY_STATUSES = new Set<AvailabilityStatus>([
  'available',
  'subscription_required',
  'regional_restriction',
  'coming_soon',
  'unavailable',
]);

const VALID_PERMISSION_STATUSES = new Set<PermissionStatus>(['verified', 'pending', 'revoked']);

const VALID_PROGRESS_SOURCE_TYPES = new Set([
  'owned_video',
  'licensed_video',
  'hls_stream',
  'authorized_iframe',
  'youtube_playlist',
  'trailer',
  'provider',
]);

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^\[::1\]$/,
  /^::1$/,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /\.local$/i,
  /\.internal$/i,
];

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(host));
}

function parseYouTubeEmbed(
  parsed: URL
): { embedUrl: string; playlistId?: string; videoId?: string } | null {
  const host = parsed.hostname.toLowerCase();
  const isYouTube =
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be' ||
    host === 'www.youtube-nocookie.com' ||
    host === 'youtube-nocookie.com';
  if (!isYouTube) return null;

  const listParam = parsed.searchParams.get('list')?.trim() || '';
  const safeList = /^[A-Za-z0-9_-]{10,80}$/.test(listParam) ? listParam : '';

  let videoId = '';
  if (host === 'youtu.be') {
    videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
  } else if (parsed.pathname.startsWith('/embed/')) {
    const seg = parsed.pathname.slice('/embed/'.length).split('/')[0] || '';
    if (seg !== 'videoseries') videoId = seg;
  } else if (parsed.pathname.startsWith('/shorts/')) {
    videoId = parsed.pathname.slice('/shorts/'.length).split('/')[0] || '';
  } else {
    videoId = parsed.searchParams.get('v')?.trim() || '';
  }

  const safeVideo = /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : '';

  if (safeVideo && safeList) {
    return {
      embedUrl: `https://www.youtube-nocookie.com/embed/${safeVideo}?list=${encodeURIComponent(safeList)}&rel=0`,
      videoId: safeVideo,
      playlistId: safeList,
    };
  }
  if (safeVideo) {
    return {
      embedUrl: `https://www.youtube-nocookie.com/embed/${safeVideo}?rel=0`,
      videoId: safeVideo,
    };
  }
  if (safeList) {
    return {
      embedUrl: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(safeList)}&rel=0`,
      playlistId: safeList,
    };
  }
  return null;
}

function parseVimeoEmbed(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (host !== 'vimeo.com' && host !== 'www.vimeo.com' && host !== 'player.vimeo.com') {
    return null;
  }
  const match = parsed.pathname.match(/\/(?:video\/)?(\d{5,15})(?:\/|$)/);
  if (!match) return null;
  return `https://player.vimeo.com/video/${match[1]}`;
}

function parseDailymotionEmbed(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (
    host !== 'dailymotion.com' &&
    host !== 'www.dailymotion.com' &&
    host !== 'dai.ly' &&
    host !== 'geo.dailymotion.com'
  ) {
    return null;
  }
  const match =
    host === 'dai.ly'
      ? parsed.pathname.match(/^\/([A-Za-z0-9]{4,16})/)
      : parsed.pathname.match(/\/(?:embed\/)?video\/([A-Za-z0-9]{4,16})/);
  if (!match) return null;
  return `https://www.dailymotion.com/embed/video/${match[1]}`;
}

export function validateExternalProviderUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) return null;
  return parsed.toString();
}

export function validateAuthorizedIframeUrl(rawUrl: string): ValidatedStreamSource | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) return null;

  const yt = parseYouTubeEmbed(parsed);
  if (yt) {
    return {
      stream_url: parsed.toString(),
      embed_url: yt.embedUrl,
      source_kind: 'youtube_embed',
    };
  }

  const vimeo = parseVimeoEmbed(parsed);
  if (vimeo) {
    return {
      stream_url: parsed.toString(),
      embed_url: vimeo,
      source_kind: 'vimeo_embed',
    };
  }

  const dm = parseDailymotionEmbed(parsed);
  if (dm) {
    return {
      stream_url: parsed.toString(),
      embed_url: dm,
      source_kind: 'dailymotion_embed',
    };
  }

  return null;
}

export function validateAuthorizedHlsUrl(rawUrl: string): ValidatedStreamSource | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) return null;

  const pathnameLower = parsed.pathname.toLowerCase();
  if (!/\.m3u8$/i.test(pathnameLower)) {
    return null;
  }

  return {
    stream_url: parsed.toString(),
    embed_url: parsed.toString(),
    source_kind: 'hls_stream',
  };
}

export function validateUploadedVideoUrl(rawUrl: string): ValidatedStreamSource | null {
  const trimmed = rawUrl.trim();
  const match = trimmed.match(UPLOADED_VIDEO_URL_RE);
  if (!match) return null;

  const safePath = resolveSafeUploadedVideoPath(match[1]);
  if (!safePath || !fs.existsSync(safePath)) return null;

  return {
    stream_url: trimmed,
    embed_url: trimmed,
    source_kind: 'uploaded_video',
  };
}

export function validateAuthorizedStreamUrl(rawUrl: string): ValidatedStreamSource | null {
  const uploadedValidated = validateUploadedVideoUrl(rawUrl);
  if (uploadedValidated) return uploadedValidated;

  const hlsValidated = validateAuthorizedHlsUrl(rawUrl);
  if (hlsValidated) return hlsValidated;

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) return null;

  // Direct HTML5 video URL owned or licensed by content owner (played strictly in <video>, never iframe)
  const pathnameLower = parsed.pathname.toLowerCase();
  const isDirectVideoPath = /\.(mp4|webm|ogg|ogv|m4v|mov)$/i.test(pathnameLower);
  if (!isDirectVideoPath) {
    return null;
  }

  return {
    stream_url: parsed.toString(),
    embed_url: parsed.toString(),
    source_kind: 'direct_video',
  };
}

function parseEpisodeNumberAndTitle(
  rawTitle: string,
  fallbackNumber: number
): { number: number; title: string } {
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return { number: fallbackNumber, title: `Episode ${fallbackNumber}` };
  }
  const match = trimmed.match(/^(?:Episode|Ep\.?)\s*(\d+(?:\.\d+)?)\s*(?:[-–—:]\s*(.*))?$/i);
  if (match) {
    const num = Math.max(1, Math.floor(Number(match[1]) || fallbackNumber));
    const subtitle = (match[2] || '').trim();
    return {
      number: num,
      title: subtitle || `Episode ${num}`,
    };
  }
  return { number: fallbackNumber, title: trimmed };
}

function isSubscriptionOnlyProvider(site: string): boolean {
  const s = site.toLowerCase();
  return (
    s.includes('crunchyroll') ||
    s.includes('netflix') ||
    s.includes('hulu') ||
    s.includes('amazon') ||
    s.includes('prime') ||
    s.includes('hidive') ||
    s.includes('disney') ||
    s.includes('funimation') ||
    s.includes('max') ||
    s.includes('apple tv') ||
    s.includes('bilibili')
  );
}

function extractOriginUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin;
  } catch {
    return '';
  }
}

interface AdminSourceRow {
  id: number;
  anime_id: number;
  anime_title: string;
  episode_number: number;
  source_type: ManagedSourceType;
  embed_url: string;
  provider_name: string;
  official_website_url: string;
  official_url: string;
  region: string;
  availability_status: AvailabilityStatus;
  permission_status: PermissionStatus;
  licensing_notes: string;
  verified_at: string | null;
  enabled: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function serializeAdminSource(row: AdminSourceRow) {
  return {
    sourceId: Number(row.id),
    id: Number(row.id),
    animeId: Number(row.anime_id),
    animeTitle: String(row.anime_title || ''),
    episodeNumber: Number(row.episode_number || 0),
    sourceType: row.source_type,
    embedUrl: String(row.embed_url || ''),
    providerName: String(row.provider_name || ''),
    officialWebsiteUrl: String(row.official_website_url || ''),
    officialUrl: String(row.official_url || ''),
    region: String(row.region || 'Global'),
    availabilityStatus: row.availability_status,
    permissionStatus: row.permission_status,
    licensingNotes: String(row.licensing_notes || ''),
    verifiedAt: row.verified_at ? String(row.verified_at) : null,
    enabled: Boolean(row.enabled),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

// Public projection strictly strips private licensing_notes and admin internals
function serializePublicEmbeddedSource(row: AdminSourceRow) {
  let validated: ValidatedStreamSource | null = null;
  if (row.source_type === 'authorized_iframe' || row.source_type === 'official_trailer') {
    validated = validateAuthorizedIframeUrl(row.embed_url);
  } else if (row.source_type === 'hls_stream') {
    validated = validateAuthorizedHlsUrl(row.embed_url);
  } else {
    validated = validateAuthorizedStreamUrl(row.embed_url);
  }

  if (!validated) return null;

  const playbackEngine: 'html5_video' | 'hls_video' | 'iframe' =
    validated.source_kind === 'hls_stream'
      ? 'hls_video'
      : validated.source_kind === 'direct_video' || validated.source_kind === 'uploaded_video'
        ? 'html5_video'
        : 'iframe';
  const supportsProgressTracking = playbackEngine === 'html5_video' || playbackEngine === 'hls_video';

  return {
    sourceId: `admin-${row.id}`,
    animeId: Number(row.anime_id),
    episodeNumber: Number(row.episode_number || 0),
    sourceType: row.source_type,
    embedUrl: validated.embed_url,
    streamUrl: validated.stream_url,
    providerName: String(row.provider_name),
    officialUrl: String(row.official_url || ''),
    region: String(row.region || 'Global'),
    permissionStatus: 'verified' as const,
    verifiedAt: row.verified_at ? String(row.verified_at) : String(row.updated_at),
    playbackEngine,
    isFullEpisode: row.source_type !== 'official_trailer',
    isExternalChannelEmbed: false,
    supportsProgressTracking,
    managedByAdmin: true,
  };
}

export const watchRouter = Router();

// GET /api/watch/anime/:id — Full Dual-Mode Watch Page payload
watchRouter.get('/anime/:id', optionalAuth, async (req: AuthenticatedRequest, res) => {
  const malId = Number(req.params.id);
  if (!Number.isInteger(malId) || malId <= 0) {
    res.status(400).json({ error: 'Invalid anime ID.' });
    return;
  }

  try {
    const bundle = await fetchAnimeWatchBundle(malId);
    const {
      anime,
      duration_minutes,
      trailer_raw,
      seasons,
      streaming_episodes,
      external_links,
      recommendations,
      cached,
    } = bundle;

    // Persist/refresh canonical Anime metadata snapshot
    try {
      const poster =
        anime.images.webp.large_image_url ||
        anime.images.jpg.large_image_url ||
        anime.images.jpg.image_url ||
        '';
      db.prepare(
        `INSERT INTO anime_catalog (anime_id, title, poster, synopsis, episode_count, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(anime_id) DO UPDATE SET
           title = excluded.title,
           poster = CASE WHEN excluded.poster != '' THEN excluded.poster ELSE anime_catalog.poster END,
           synopsis = excluded.synopsis,
           episode_count = excluded.episode_count,
           updated_at = datetime('now')`
      ).run(
        anime.mal_id,
        anime.title,
        poster,
        anime.synopsis || '',
        anime.episodes ?? streaming_episodes.length ?? 0
      );
    } catch {
      // Non-fatal catalog mirror write
    }

    // Load ONLY admin-verified & enabled StreamingSources for this anime (private licensing_notes NEVER exposed publicly)
    const adminRows = db
      .prepare(
        `SELECT * FROM streaming_sources
         WHERE anime_id = ? AND enabled = 1 AND permission_status = 'verified'
         ORDER BY episode_number ASC, updated_at DESC`
      )
      .all(anime.mal_id) as AdminSourceRow[];

    // Load ONLY verified & playable bulk-managed episodes (signed time-limited URLs or verified HTTPS HLS/MP4)
    const managedEpisodes = getAnimeEpisodesForWatch(anime.mal_id);

    const verifiedEpisodeSources: Array<{
      sourceId: string;
      managedEpisodeId?: number;
      requiresPlaybackAuth?: boolean;
      storageProvider?: 'firebase_storage' | 'local' | 'external';
      contentType?: string;
      animeId: number;
      seasonNumber?: number;
      episodeNumber: number;
      episodeTitle?: string;
      sourceType: ManagedSourceType | 'youtube_playlist';
      embedUrl: string;
      streamUrl: string;
      providerName: string;
      officialUrl: string;
      region: string;
      permissionStatus: 'verified';
      verifiedAt: string | null;
      playbackEngine: 'html5_video' | 'hls_video' | 'iframe';
      videoFormat?: string;
      durationSeconds?: number;
      isFullEpisode: boolean;
      isExternalChannelEmbed?: boolean;
      supportsProgressTracking: boolean;
      managedByAdmin: boolean;
      playlistId?: string | null;
      notes?: string | null;
    }> = [...managedEpisodes.playableSources];

    const officialProviders: Array<{
      id: string;
      site: string;
      providerName: string;
      officialWebsiteUrl: string;
      url: string;
      officialUrl: string;
      region: string;
      availabilityStatus: AvailabilityStatus;
      verifiedAt: string | null;
      notes: string | null;
      language: string | null;
      color: string | null;
      icon: string | null;
      embeddable: boolean;
      embed_url: string | null;
      embed_type: 'youtube_playlist' | 'youtube_video' | null;
      playlist_id: string | null;
      requires_subscription: boolean;
      managedByAdmin: boolean;
    }> = [];

    const seenProviderUrls = new Set<string>();
    let adminTrailerOverride: {
      available: boolean;
      site: string | null;
      video_id: string | null;
      embed_url: string | null;
      watch_url: string | null;
      thumbnail: string | null;
    } | null = null;

    // 1A. Admin-verified episode sources & official provider links
    for (const row of adminRows) {
      if (row.source_type === 'official_trailer' && row.embed_url) {
        const validatedTrailer = validateAuthorizedIframeUrl(row.embed_url);
        if (validatedTrailer && !adminTrailerOverride) {
          adminTrailerOverride = {
            available: true,
            site: row.provider_name || 'Official Trailer',
            video_id: null,
            embed_url: validatedTrailer.embed_url,
            watch_url: row.official_url || validatedTrailer.stream_url,
            thumbnail: null,
          };
        }
      } else if (row.source_type !== 'official_provider' && row.embed_url) {
        const pub = serializePublicEmbeddedSource(row);
        if (pub && pub.isFullEpisode) {
          verifiedEpisodeSources.push(pub);
        }
      }

      if (row.official_url) {
        const validOfficialUrl = validateExternalProviderUrl(row.official_url);
        if (validOfficialUrl && !seenProviderUrls.has(validOfficialUrl)) {
          seenProviderUrls.add(validOfficialUrl);
          const websiteUrl =
            validateExternalProviderUrl(row.official_website_url) ||
            extractOriginUrl(validOfficialUrl);
          officialProviders.push({
            id: `admin-${row.id}`,
            site: row.provider_name,
            providerName: row.provider_name,
            officialWebsiteUrl: websiteUrl,
            url: validOfficialUrl,
            officialUrl: validOfficialUrl,
            region: row.region || 'Global',
            availabilityStatus: row.availability_status || 'available',
            verifiedAt: row.verified_at || row.updated_at,
            notes:
              row.episode_number > 0 ? `Episode ${row.episode_number}` : 'Admin-verified link',
            language: null,
            color: null,
            icon: null,
            embeddable:
              row.source_type !== 'official_provider' &&
              row.source_type !== 'official_trailer' &&
              Boolean(row.embed_url),
            embed_url: row.embed_url || null,
            embed_type: null,
            playlist_id: null,
            requires_subscription: row.availability_status === 'subscription_required',
            managedByAdmin: true,
          });
        }
      }
    }

    // 1B. Live verified catalog official streaming providers (AniList official externalLinks type=STREAMING)
    const catalogVerifiedAt = new Date().toISOString().slice(0, 10);
    for (const link of external_links) {
      const validUrl = validateExternalProviderUrl(link.url);
      if (!validUrl || seenProviderUrls.has(validUrl)) continue;
      seenProviderUrls.add(validUrl);

      let embedUrl: string | null = null;
      let embedType: 'youtube_playlist' | 'youtube_video' | null = null;
      let playlistId: string | null = null;

      try {
        const parsed = new URL(validUrl);
        const yt = parseYouTubeEmbed(parsed);
        if (yt) {
          embedUrl = yt.embedUrl;
          embedType = yt.playlistId ? 'youtube_playlist' : 'youtube_video';
          playlistId = yt.playlistId ?? null;
        }
      } catch {
        // Not an embeddable URL
      }

      const requiresSub = !embedUrl && isSubscriptionOnlyProvider(link.site);
      const regionLabel = link.notes
        ? link.notes
        : link.language
          ? link.language
          : 'Region-dependent';

      officialProviders.push({
        id: `catalog-${link.id}`,
        site: link.site,
        providerName: link.site,
        officialWebsiteUrl: extractOriginUrl(validUrl),
        url: validUrl,
        officialUrl: validUrl,
        region: regionLabel,
        availabilityStatus: requiresSub ? 'subscription_required' : 'available',
        verifiedAt: catalogVerifiedAt,
        notes: link.notes,
        language: link.language,
        color: link.color,
        icon: link.icon,
        embeddable: Boolean(embedUrl),
        embed_url: embedUrl,
        embed_type: embedType,
        playlist_id: playlistId,
        requires_subscription: requiresSub,
        managedByAdmin: false,
      });

      // Official YouTube full-episode distributor channels (e.g. Muse Asia) are tagged as opt-in external channel embeds
      if (embedUrl) {
        verifiedEpisodeSources.push({
          sourceId: `catalog-yt-${link.id}`,
          animeId: anime.mal_id,
          episodeNumber: 0,
          sourceType: 'youtube_playlist',
          embedUrl,
          streamUrl: validUrl,
          providerName: link.notes ? `YouTube (${link.notes})` : 'Official YouTube Channel',
          officialUrl: validUrl,
          region: regionLabel,
          permissionStatus: 'verified',
          verifiedAt: catalogVerifiedAt,
          playbackEngine: 'iframe',
          isFullEpisode: true,
          isExternalChannelEmbed: true,
          supportsProgressTracking: false,
          managedByAdmin: false,
          playlistId,
          notes: link.notes,
        });
      }
    }

    // 2. Official Trailer — strictly isolated in `trailer` (NEVER mixed into episode sources!)
    let trailer: {
      available: boolean;
      site: string | null;
      video_id: string | null;
      embed_url: string | null;
      watch_url: string | null;
      thumbnail: string | null;
    } = adminTrailerOverride || {
      available: false,
      site: null,
      video_id: null,
      embed_url: null,
      watch_url: null,
      thumbnail: null,
    };

    if (!trailer.available && trailer_raw?.id && trailer_raw.site) {
      const siteLower = trailer_raw.site.toLowerCase();
      if (siteLower === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(trailer_raw.id)) {
        trailer = {
          available: true,
          site: 'YouTube',
          video_id: trailer_raw.id,
          embed_url: `https://www.youtube-nocookie.com/embed/${trailer_raw.id}?rel=0`,
          watch_url: `https://www.youtube.com/watch?v=${trailer_raw.id}`,
          thumbnail:
            trailer_raw.thumbnail || `https://img.youtube.com/vi/${trailer_raw.id}/hqdefault.jpg`,
        };
      } else if (siteLower === 'dailymotion' && /^[A-Za-z0-9]{4,16}$/.test(trailer_raw.id)) {
        trailer = {
          available: true,
          site: 'Dailymotion',
          video_id: trailer_raw.id,
          embed_url: `https://www.dailymotion.com/embed/video/${trailer_raw.id}`,
          watch_url: `https://www.dailymotion.com/video/${trailer_raw.id}`,
          thumbnail: trailer_raw.thumbnail || null,
        };
      }
    }

    // 3. Normalized Episode List with official titles, thumbnails, direct provider links, and descriptions
    const episodeMap = new Map<
      number,
      {
        number: number;
        title: string;
        description: string;
        thumbnail: string;
        provider_url: string | null;
        provider_site: string | null;
        duration_minutes: number | null;
        is_official_metadata: boolean;
      }
    >();

    streaming_episodes.forEach((rawEp, idx) => {
      const parsed = parseEpisodeNumberAndTitle(rawEp.title, idx + 1);
      if (!episodeMap.has(parsed.number)) {
        const safeProvUrl = rawEp.url ? validateExternalProviderUrl(rawEp.url) : null;
        episodeMap.set(parsed.number, {
          number: parsed.number,
          title: parsed.title,
          description: safeProvUrl
            ? `Episode ${parsed.number} (“${parsed.title}”) of ${anime.title}. Official episode stream available via ${rawEp.site || 'licensed provider'}.`
            : `Episode ${parsed.number} of ${anime.title}.`,
          thumbnail: rawEp.thumbnail || '',
          provider_url: safeProvUrl,
          provider_site: rawEp.site || null,
          duration_minutes: duration_minutes ?? null,
          is_official_metadata: true,
        });
      }
    });

    const maxAdminEp = adminRows.reduce((max, r) => Math.max(max, Number(r.episode_number || 0)), 0);
    const maxStreamingEp = episodeMap.size > 0 ? Math.max(...episodeMap.keys()) : 0;
    const totalEpisodeCount = Math.min(
      500,
      Math.max(
        anime.episodes && anime.episodes > 0 ? anime.episodes : 0,
        maxStreamingEp,
        maxAdminEp,
        managedEpisodes.maxEpisodeNumber,
        1
      )
    );

    const episodes = [];
    for (let epNum = 1; epNum <= totalEpisodeCount; epNum += 1) {
      const existing = episodeMap.get(epNum);
      const managedMeta = managedEpisodes.metadataByEpisode.get(epNum);
      const hasCustomManagedTitle =
        Boolean(managedMeta?.episodeTitle) &&
        managedMeta!.episodeTitle.toLowerCase() !== `episode ${epNum}`;
      const hasPlayableVideo =
        Boolean(managedMeta?.isPlayable) ||
        verifiedEpisodeSources.some(
          (s) => !s.isExternalChannelEmbed && (s.episodeNumber === epNum || s.episodeNumber === 0)
        );
      const managedDurationMinutes =
        managedMeta && managedMeta.durationSeconds > 0
          ? Math.max(1, Math.round(managedMeta.durationSeconds / 60))
          : null;

      if (existing) {
        episodes.push({
          ...existing,
          title: existing.is_official_metadata
            ? existing.title
            : hasCustomManagedTitle
              ? managedMeta!.episodeTitle
              : existing.title,
          duration_minutes: managedDurationMinutes ?? existing.duration_minutes,
          upload_status: managedMeta?.uploadStatus ?? 'none',
          video_format: managedMeta?.videoFormat ?? '',
          has_playable_video: hasPlayableVideo,
        });
      } else {
        const isMovieSingle = anime.type === 'Movie' && totalEpisodeCount === 1;
        episodes.push({
          number: epNum,
          title: hasCustomManagedTitle
            ? managedMeta!.episodeTitle
            : isMovieSingle
              ? anime.title
              : `Episode ${epNum}`,
          description: isMovieSingle
            ? anime.synopsis || `Feature presentation of ${anime.title}.`
            : `Episode ${epNum} of ${anime.title}${anime.duration ? ` (${anime.duration})` : ''}.`,
          thumbnail: '',
          provider_url: null,
          provider_site: null,
          duration_minutes: managedDurationMinutes ?? duration_minutes ?? null,
          is_official_metadata: false,
          upload_status: managedMeta?.uploadStatus ?? 'none',
          video_format: managedMeta?.videoFormat ?? '',
          has_playable_video: hasPlayableVideo,
        });
      }
    }

    // 4. Authenticated Firebase user's watch progress & episode history
    let userProgress: Record<string, unknown> | null = null;
    let episodeHistory: Array<Record<string, unknown>> = [];

    if (req.user) {
      const progressRow = db
        .prepare('SELECT * FROM watch_progress WHERE user_id = ? AND mal_id = ?')
        .get(req.user.id, anime.mal_id) as Record<string, unknown> | undefined;

      if (progressRow) {
        userProgress = {
          ...progressRow,
          completed: Boolean(progressRow.completed),
        };
      }

      const histRows = db
        .prepare(
          `SELECT * FROM watch_history
           WHERE user_id = ? AND mal_id = ?
           ORDER BY episode_number ASC`
        )
        .all(req.user.id, anime.mal_id) as Array<Record<string, unknown>>;

      episodeHistory = histRows.map((row) => ({
        ...row,
        completed: Boolean(row.completed),
      }));
    }

    res.json({
      anime,
      seasons,
      episodes,
      recommendations,
      verified_episode_sources: verifiedEpisodeSources,
      verified_embedded_sources: verifiedEpisodeSources,
      official_providers: officialProviders,
      trailer,
      allowed_iframe_domains: CSP_FRAME_SRC_ORIGINS,
      user_progress: userProgress,
      episode_history: episodeHistory,
      cached,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load watch data.';
    const status = message.toLowerCase().includes('not found') ? 404 : 502;
    res.status(status).json({ error: message });
  }
});

// GET /api/watch/continue — Continue Watching rail for authenticated Firebase user
watchRouter.get('/continue', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM watch_progress
       WHERE user_id = ?
       ORDER BY last_watched_at DESC
       LIMIT 24`
    )
    .all(req.user!.id) as Array<Record<string, unknown>>;

  res.json({
    items: rows.map((row) => ({
      ...row,
      completed: Boolean(row.completed),
    })),
  });
});

// POST /api/watch/progress — Save/update Continue Watching + Watch History + optional Watchlist sync
watchRouter.post('/progress', requireAuth, (req: AuthenticatedRequest, res) => {
  const {
    mal_id,
    anime_title,
    poster_url,
    season_label,
    episode_number,
    episode_title,
    episodes_total,
    position_seconds,
    duration_seconds,
    progress_percent,
    completed,
    source_type,
    source_label,
    sync_watchlist,
  } = (req.body || {}) as Record<string, unknown>;

  const malId = Number(mal_id);
  if (!Number.isInteger(malId) || malId <= 0) {
    res.status(400).json({ error: 'Valid anime ID is required.' });
    return;
  }

  const cleanTitle = typeof anime_title === 'string' ? anime_title.trim().slice(0, 200) : '';
  if (!cleanTitle) {
    res.status(400).json({ error: 'Anime title is required.' });
    return;
  }

  const epNum = Math.min(5000, Math.max(1, Math.floor(Number(episode_number) || 1)));
  const totalEps =
    typeof episodes_total === 'number' && Number.isFinite(episodes_total) && episodes_total >= 0
      ? Math.min(5000, Math.floor(episodes_total))
      : 0;

  const posSec =
    typeof position_seconds === 'number' &&
    Number.isFinite(position_seconds) &&
    position_seconds >= 0
      ? Math.min(86400, Math.floor(position_seconds))
      : 0;
  const durSec =
    typeof duration_seconds === 'number' &&
    Number.isFinite(duration_seconds) &&
    duration_seconds >= 0
      ? Math.min(86400, Math.floor(duration_seconds))
      : 0;

  let pct =
    typeof progress_percent === 'number' && Number.isFinite(progress_percent)
      ? Math.min(100, Math.max(0, Math.round(progress_percent)))
      : durSec > 0
        ? Math.min(100, Math.round((posSec / durSec) * 100))
        : 0;

  const isCompleted = Boolean(completed) || pct >= 95;
  if (isCompleted) pct = 100;

  const safePoster = typeof poster_url === 'string' ? validateSafeUrl(poster_url) : '';
  const cleanSeason =
    typeof season_label === 'string' && season_label.trim()
      ? season_label.trim().slice(0, 100)
      : 'Season 1';
  const cleanEpTitle =
    typeof episode_title === 'string' && episode_title.trim()
      ? episode_title.trim().slice(0, 200)
      : `Episode ${epNum}`;
  const cleanSourceType =
    typeof source_type === 'string' && VALID_PROGRESS_SOURCE_TYPES.has(source_type)
      ? source_type
      : 'provider';
  const cleanSourceLabel =
    typeof source_label === 'string' ? source_label.trim().slice(0, 100) : '';

  const saveTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO watch_progress (
         user_id, mal_id, anime_title, poster_url, season_label,
         episode_number, episode_title, episodes_total,
         position_seconds, duration_seconds, progress_percent, completed,
         source_type, source_label, last_watched_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, mal_id) DO UPDATE SET
         anime_title = excluded.anime_title,
         poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE watch_progress.poster_url END,
         season_label = excluded.season_label,
         episode_number = excluded.episode_number,
         episode_title = excluded.episode_title,
         episodes_total = CASE WHEN excluded.episodes_total > 0 THEN excluded.episodes_total ELSE watch_progress.episodes_total END,
         position_seconds = excluded.position_seconds,
         duration_seconds = excluded.duration_seconds,
         progress_percent = excluded.progress_percent,
         completed = excluded.completed,
         source_type = excluded.source_type,
         source_label = excluded.source_label,
         last_watched_at = datetime('now')`
    ).run(
      req.user!.id,
      malId,
      cleanTitle,
      safePoster,
      cleanSeason,
      epNum,
      cleanEpTitle,
      totalEps,
      posSec,
      durSec,
      pct,
      isCompleted ? 1 : 0,
      cleanSourceType,
      cleanSourceLabel
    );

    db.prepare(
      `INSERT INTO watch_history (
         user_id, mal_id, anime_title, poster_url,
         episode_number, episode_title,
         position_seconds, duration_seconds, progress_percent, completed,
         source_type, source_label, watched_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, mal_id, episode_number) DO UPDATE SET
         anime_title = excluded.anime_title,
         poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE watch_history.poster_url END,
         episode_title = excluded.episode_title,
         position_seconds = excluded.position_seconds,
         duration_seconds = excluded.duration_seconds,
         progress_percent = excluded.progress_percent,
         completed = MAX(watch_history.completed, excluded.completed),
         source_type = excluded.source_type,
         source_label = excluded.source_label,
         watched_at = datetime('now')`
    ).run(
      req.user!.id,
      malId,
      cleanTitle,
      safePoster,
      epNum,
      cleanEpTitle,
      posSec,
      durSec,
      pct,
      isCompleted ? 1 : 0,
      cleanSourceType,
      cleanSourceLabel
    );

    if (sync_watchlist !== false) {
      const existingWatchlist = db
        .prepare('SELECT * FROM watchlist WHERE user_id = ? AND mal_id = ?')
        .get(req.user!.id, malId) as Record<string, unknown> | undefined;

      const currentWatched = Number(existingWatchlist?.episodes_watched ?? 0);
      const nextWatched = isCompleted
        ? Math.max(currentWatched, epNum)
        : Math.max(currentWatched, epNum - 1);
      const resolvedTotal = totalEps > 0 ? totalEps : Number(existingWatchlist?.episodes_total ?? 0);
      const clampedWatched = resolvedTotal > 0 ? Math.min(resolvedTotal, nextWatched) : nextWatched;
      const nextStatus =
        resolvedTotal > 0 && clampedWatched >= resolvedTotal
          ? 'completed'
          : existingWatchlist && String(existingWatchlist.status) === 'completed'
            ? 'completed'
            : 'watching';

      db.prepare(
        `INSERT INTO watchlist (user_id, mal_id, title, image_url, episodes_total, episodes_watched, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, mal_id) DO UPDATE SET
           episodes_total = CASE WHEN excluded.episodes_total > 0 THEN excluded.episodes_total ELSE watchlist.episodes_total END,
           episodes_watched = MAX(watchlist.episodes_watched, excluded.episodes_watched),
           status = excluded.status,
           updated_at = datetime('now')`
      ).run(req.user!.id, malId, cleanTitle, safePoster, resolvedTotal, clampedWatched, nextStatus);
    }

    const item = db
      .prepare('SELECT * FROM watch_progress WHERE user_id = ? AND mal_id = ?')
      .get(req.user!.id, malId) as Record<string, unknown>;
    const episodeEntry = db
      .prepare(
        'SELECT * FROM watch_history WHERE user_id = ? AND mal_id = ? AND episode_number = ?'
      )
      .get(req.user!.id, malId, epNum) as Record<string, unknown>;

    return {
      item: { ...item, completed: Boolean(item.completed) },
      episode_entry: { ...episodeEntry, completed: Boolean(episodeEntry.completed) },
    };
  });

  res.json(saveTx());
});

// DELETE /api/watch/continue/:malId
watchRouter.delete('/continue/:malId', requireAuth, (req: AuthenticatedRequest, res) => {
  const malId = Number(req.params.malId);
  if (!Number.isInteger(malId) || malId <= 0) {
    res.status(400).json({ error: 'Invalid anime ID.' });
    return;
  }

  db.prepare('DELETE FROM watch_progress WHERE user_id = ? AND mal_id = ?').run(req.user!.id, malId);
  res.json({ ok: true });
});

// GET /api/watch/history
watchRouter.get('/history', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM watch_history
       WHERE user_id = ?
       ORDER BY watched_at DESC
       LIMIT 60`
    )
    .all(req.user!.id) as Array<Record<string, unknown>>;

  res.json({
    items: rows.map((row) => ({
      ...row,
      completed: Boolean(row.completed),
    })),
  });
});

// DELETE /api/watch/history/:id
watchRouter.delete('/history/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const historyId = Number(req.params.id);
  if (!Number.isInteger(historyId) || historyId <= 0) {
    res.status(400).json({ error: 'Invalid watch history ID.' });
    return;
  }

  db.prepare('DELETE FROM watch_history WHERE id = ? AND user_id = ?').run(historyId, req.user!.id);
  res.json({ ok: true });
});

// DELETE /api/watch/history
watchRouter.delete('/history', requireAuth, (req: AuthenticatedRequest, res) => {
  db.prepare('DELETE FROM watch_history WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
});

// ==================== ADMIN-ONLY STREAMING SOURCE MANAGEMENT ====================

export interface ValidatedAdminSourceInput {
  anime_id: number;
  anime_title: string;
  episode_number: number;
  source_type: ManagedSourceType;
  embed_url: string;
  provider_name: string;
  official_website_url: string;
  official_url: string;
  region: string;
  availability_status: AvailabilityStatus;
  permission_status: PermissionStatus;
  licensing_notes: string;
  verified_at: string | null;
  enabled: number;
}

export function validateAdminStreamingSourceInput(
  body: Record<string, unknown>
): { ok: true; value: ValidatedAdminSourceInput } | { ok: false; error: string } {
  const animeId = Number(body.animeId ?? body.anime_id);
  if (!Number.isInteger(animeId) || animeId <= 0) {
    return { ok: false, error: 'A valid numeric Anime ID is required.' };
  }

  const rawEp = Number(body.episodeNumber ?? body.episode_number ?? 0);
  if (!Number.isInteger(rawEp) || rawEp < 0 || rawEp > 5000) {
    return {
      ok: false,
      error: 'Episode number must be 0 (series-wide) or an integer between 1 and 5000.',
    };
  }

  const sourceType = String(body.sourceType ?? body.source_type ?? '').trim() as ManagedSourceType;
  if (!VALID_MANAGED_SOURCE_TYPES.has(sourceType)) {
    return {
      ok: false,
      error:
        'Source type must be owned_video, licensed_video, hls_stream, authorized_iframe, official_trailer, or official_provider.',
    };
  }

  const providerName = String(body.providerName ?? body.provider_name ?? '')
    .trim()
    .slice(0, 100);
  if (providerName.length < 2) {
    return { ok: false, error: 'Provider or source name must be at least 2 characters.' };
  }

  const animeTitle = String(body.animeTitle ?? body.anime_title ?? '')
    .trim()
    .slice(0, 200);
  const region =
    String(body.region ?? 'Global')
      .trim()
      .slice(0, 80) || 'Global';

  const rawAvail = String(
    body.availabilityStatus ?? body.availability_status ?? 'available'
  ).trim() as AvailabilityStatus;
  if (!VALID_AVAILABILITY_STATUSES.has(rawAvail)) {
    return { ok: false, error: 'Invalid availability status.' };
  }

  const rawPerm = String(
    body.permissionStatus ?? body.permission_status ?? 'pending'
  ).trim() as PermissionStatus;
  if (!VALID_PERMISSION_STATUSES.has(rawPerm)) {
    return { ok: false, error: 'Permission status must be verified, pending, or revoked.' };
  }

  const rawEmbed = String(body.embedUrl ?? body.embed_url ?? '').trim();
  const rawOfficialUrl = String(body.officialUrl ?? body.official_url ?? '').trim();
  const rawWebsiteUrl = String(body.officialWebsiteUrl ?? body.official_website_url ?? '').trim();

  let canonicalEmbedUrl = '';
  if (sourceType === 'authorized_iframe' || sourceType === 'official_trailer') {
    const validatedIframe = validateAuthorizedIframeUrl(rawEmbed);
    if (!validatedIframe) {
      return {
        ok: false,
        error:
          'Iframe embeds must use an explicitly allowlisted HTTPS domain (YouTube, Vimeo, or Dailymotion). Unauthorized or arbitrary embed domains are rejected.',
      };
    }
    canonicalEmbedUrl = validatedIframe.embed_url;
  } else if (sourceType === 'hls_stream') {
    const validatedHls = validateAuthorizedHlsUrl(rawEmbed);
    if (!validatedHls) {
      return {
        ok: false,
        error: 'HLS streams must use a valid public HTTPS .m3u8 playlist URL.',
      };
    }
    canonicalEmbedUrl = validatedHls.stream_url;
  } else if (sourceType === 'owned_video' || sourceType === 'licensed_video') {
    const validatedStream = validateAuthorizedStreamUrl(rawEmbed);
    if (!validatedStream) {
      return {
        ok: false,
        error:
          'Owned or licensed video playback requires an uploaded ANIMEVERSE video file, a public HTTPS direct video URL (.mp4, .webm, .ogg, .m4v, .mov), or a public HTTPS HLS (.m3u8) stream.',
      };
    }
    canonicalEmbedUrl = validatedStream.stream_url;
  }

  let safeOfficialUrl = '';
  if (rawOfficialUrl) {
    const valid = validateExternalProviderUrl(rawOfficialUrl);
    if (!valid) {
      return {
        ok: false,
        error: 'Official viewing URL must be a valid public HTTPS URL.',
      };
    }
    safeOfficialUrl = valid;
  } else if (sourceType === 'official_provider') {
    return {
      ok: false,
      error: 'An anime-specific official viewing URL (HTTPS) is required for official provider links.',
    };
  }

  let safeWebsiteUrl = '';
  if (rawWebsiteUrl) {
    const valid = validateExternalProviderUrl(rawWebsiteUrl);
    if (!valid) {
      return {
        ok: false,
        error: 'Official provider website URL must be a valid public HTTPS URL.',
      };
    }
    safeWebsiteUrl = valid;
  } else if (safeOfficialUrl) {
    safeWebsiteUrl = extractOriginUrl(safeOfficialUrl);
  }

  const licensingNotes = String(body.licensingNotes ?? body.licensing_notes ?? '')
    .trim()
    .slice(0, 1500);

  const rawVerifiedAt = String(body.verifiedAt ?? body.verified_at ?? '').trim();
  let verifiedAt: string | null = null;
  if (rawVerifiedAt) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(rawVerifiedAt)) {
      return { ok: false, error: 'Verified date must use YYYY-MM-DD format.' };
    }
    verifiedAt = rawVerifiedAt.slice(0, 32);
  } else if (rawPerm === 'verified') {
    verifiedAt = new Date().toISOString().slice(0, 10);
  }

  const enabled = body.enabled === false || body.enabled === 0 ? 0 : 1;

  return {
    ok: true,
    value: {
      anime_id: animeId,
      anime_title: animeTitle,
      episode_number: rawEp,
      source_type: sourceType,
      embed_url: canonicalEmbedUrl,
      provider_name: providerName,
      official_website_url: safeWebsiteUrl,
      official_url: safeOfficialUrl,
      region,
      availability_status: rawAvail,
      permission_status: rawPerm,
      licensing_notes: licensingNotes,
      verified_at: verifiedAt,
      enabled,
    },
  };
}

export const adminWatchRouter = Router();
adminWatchRouter.use(requireAuth, requireAdmin);

// GET /api/admin/streaming-sources — Admin-only listing (includes private licensing notes & unverified drafts)
adminWatchRouter.get('/', (req: AuthenticatedRequest, res) => {
  const animeIdParam = Number(req.query.animeId);
  const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const typeParam = typeof req.query.sourceType === 'string' ? req.query.sourceType.trim() : '';

  const whereParts: string[] = [];
  const params: unknown[] = [];

  if (Number.isInteger(animeIdParam) && animeIdParam > 0) {
    whereParts.push('anime_id = ?');
    params.push(animeIdParam);
  }
  if (VALID_PERMISSION_STATUSES.has(statusParam as PermissionStatus)) {
    whereParts.push('permission_status = ?');
    params.push(statusParam);
  }
  if (VALID_MANAGED_SOURCE_TYPES.has(typeParam as ManagedSourceType)) {
    whereParts.push('source_type = ?');
    params.push(typeParam);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT * FROM streaming_sources
       ${whereSql}
       ORDER BY updated_at DESC, id DESC
       LIMIT 200`
    )
    .all(...params) as AdminSourceRow[];

  res.json({
    sources: rows.map(serializeAdminSource),
    allowedIframeOrigins: CSP_FRAME_SRC_ORIGINS,
  });
});

// POST /api/admin/streaming-sources — Admin creates a new streaming source or official provider link
adminWatchRouter.post('/', (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const validation = validateAdminStreamingSourceInput(body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const v = validation.value;

  // Keep anime_catalog up-to-date if admin supplied anime title/poster
  if (v.anime_title) {
    const safePoster =
      typeof body.poster === 'string' ? validateSafeUrl(body.poster) : '';
    const epCount =
      typeof body.episodeCount === 'number' && Number.isInteger(body.episodeCount) && body.episodeCount >= 0
        ? body.episodeCount
        : 0;
    db.prepare(
      `INSERT INTO anime_catalog (anime_id, title, poster, episode_count, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(anime_id) DO UPDATE SET
         title = excluded.title,
         poster = CASE WHEN excluded.poster != '' THEN excluded.poster ELSE anime_catalog.poster END,
         episode_count = CASE WHEN excluded.episode_count > 0 THEN excluded.episode_count ELSE anime_catalog.episode_count END,
         updated_at = datetime('now')`
    ).run(v.anime_id, v.anime_title, safePoster, epCount);
  }

  const result = db
    .prepare(
      `INSERT INTO streaming_sources (
         anime_id, anime_title, episode_number, source_type, embed_url,
         provider_name, official_website_url, official_url, region,
         availability_status, permission_status, licensing_notes,
         verified_at, enabled, created_by, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      v.anime_id,
      v.anime_title,
      v.episode_number,
      v.source_type,
      v.embed_url,
      v.provider_name,
      v.official_website_url,
      v.official_url,
      v.region,
      v.availability_status,
      v.permission_status,
      v.licensing_notes,
      v.verified_at,
      v.enabled,
      req.user!.id
    );

  const created = db
    .prepare('SELECT * FROM streaming_sources WHERE id = ?')
    .get(result.lastInsertRowid) as AdminSourceRow;

  res.status(201).json({ source: serializeAdminSource(created) });
});

// PUT /api/admin/streaming-sources/:id — Admin edits a streaming source or toggles enabled/verified
adminWatchRouter.put('/:id', (req: AuthenticatedRequest, res) => {
  const sourceId = Number(req.params.id);
  if (!Number.isInteger(sourceId) || sourceId <= 0) {
    res.status(400).json({ error: 'Invalid streaming source ID.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM streaming_sources WHERE id = ?')
    .get(sourceId) as AdminSourceRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Streaming source not found.' });
    return;
  }

  const merged: Record<string, unknown> = {
    animeId: existing.anime_id,
    animeTitle: existing.anime_title,
    episodeNumber: existing.episode_number,
    sourceType: existing.source_type,
    embedUrl: existing.embed_url,
    providerName: existing.provider_name,
    officialWebsiteUrl: existing.official_website_url,
    officialUrl: existing.official_url,
    region: existing.region,
    availabilityStatus: existing.availability_status,
    permissionStatus: existing.permission_status,
    licensingNotes: existing.licensing_notes,
    verifiedAt: existing.verified_at ?? '',
    enabled: Boolean(existing.enabled),
    ...(req.body as Record<string, unknown>),
  };

  const validation = validateAdminStreamingSourceInput(merged);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const v = validation.value;
  db.prepare(
    `UPDATE streaming_sources
     SET anime_id = ?, anime_title = ?, episode_number = ?, source_type = ?,
         embed_url = ?, provider_name = ?, official_website_url = ?, official_url = ?,
         region = ?, availability_status = ?, permission_status = ?, licensing_notes = ?,
         verified_at = ?, enabled = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    v.anime_id,
    v.anime_title,
    v.episode_number,
    v.source_type,
    v.embed_url,
    v.provider_name,
    v.official_website_url,
    v.official_url,
    v.region,
    v.availability_status,
    v.permission_status,
    v.licensing_notes,
    v.verified_at,
    v.enabled,
    sourceId
  );

  const updated = db
    .prepare('SELECT * FROM streaming_sources WHERE id = ?')
    .get(sourceId) as AdminSourceRow;

  res.json({ source: serializeAdminSource(updated) });
});

// Secure multer upload handler for admin-owned video files
const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, VIDEO_UPLOAD_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ext in VIDEO_EXT_TO_MIME ? ext : '.mp4';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: {
    fileSize: MAX_VIDEO_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!(ext in VIDEO_EXT_TO_MIME)) {
      cb(new Error('Unsupported video format. Upload .mp4, .webm, .ogg, .m4v, or .mov files only.'));
      return;
    }
    if (file.mimetype && !ALLOWED_UPLOAD_MIMES.has(file.mimetype.toLowerCase())) {
      cb(new Error('Invalid video MIME type.'));
      return;
    }
    cb(null, true);
  },
});

// POST /api/admin/streaming-sources/upload — Admin uploads an owned video file (MP4/WebM/Ogg)
adminWatchRouter.post(
  '/upload',
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    videoUpload.single('video')(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      const message =
        err instanceof multer.MulterError
          ? err.code === 'LIMIT_FILE_SIZE'
            ? 'Video file exceeds the 250 MB upload limit.'
            : err.message
          : err instanceof Error
            ? err.message
            : 'Video upload failed.';
      res.status(400).json({ error: message });
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please select a video file to upload.' });
      return;
    }

    const safePath = resolveSafeUploadedVideoPath(file.filename);
    const ext = path.extname(file.filename).toLowerCase();
    if (!safePath || !verifyVideoMagicBytes(safePath, ext)) {
      try {
        if (file.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        // Ignore cleanup failure
      }
      res.status(400).json({
        error: 'Uploaded file failed video container signature verification. Upload a valid MP4, WebM, or Ogg video.',
      });
      return;
    }

    const streamUrl = `/api/media/videos/${file.filename}`;
    res.status(201).json({
      streamUrl,
      filename: file.filename,
      sizeBytes: file.size,
      mimeType: VIDEO_EXT_TO_MIME[ext] || 'video/mp4',
    });
  }
);

// DELETE /api/admin/streaming-sources/:id — Admin deletes a streaming source (and cleans up unreferenced uploaded video)
adminWatchRouter.delete('/:id', (req: AuthenticatedRequest, res) => {
  const sourceId = Number(req.params.id);
  if (!Number.isInteger(sourceId) || sourceId <= 0) {
    res.status(400).json({ error: 'Invalid streaming source ID.' });
    return;
  }

  const existing = db
    .prepare('SELECT id, embed_url FROM streaming_sources WHERE id = ?')
    .get(sourceId) as { id: number; embed_url: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Streaming source not found.' });
    return;
  }

  db.prepare('DELETE FROM streaming_sources WHERE id = ?').run(sourceId);

  const match = existing.embed_url.match(UPLOADED_VIDEO_URL_RE);
  if (match) {
    const stillUsed = db
      .prepare('SELECT 1 FROM streaming_sources WHERE embed_url = ? LIMIT 1')
      .get(existing.embed_url);
    if (!stillUsed) {
      const safePath = resolveSafeUploadedVideoPath(match[1]);
      if (safePath && fs.existsSync(safePath)) {
        try {
          fs.unlinkSync(safePath);
        } catch {
          // Non-fatal file cleanup
        }
      }
    }
  }

  res.json({ ok: true });
});

// ==================== SECURE RANGE-STREAMING MEDIA ROUTER ====================
export const mediaRouter = Router();

mediaRouter.get('/videos/:filename', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const filename = String(req.params.filename || '').trim();
  const safePath = resolveSafeUploadedVideoPath(filename);
  if (!safePath) {
    res.status(400).json({ error: 'Invalid media filename.' });
    return;
  }

  if (!fs.existsSync(safePath)) {
    res.status(404).json({ error: 'Video file not found.' });
    return;
  }

  const expectedUrl = `/api/media/videos/${filename}`;
  const isVerifiedPublic = Boolean(
    db
      .prepare(
        `SELECT 1 FROM streaming_sources
         WHERE embed_url = ? AND enabled = 1 AND permission_status = 'verified'
         LIMIT 1`
      )
      .get(expectedUrl)
  );

  if (!isVerifiedPublic && !isAdminUser(req.user)) {
    res.status(403).json({ error: 'This video stream is not currently authorized for public playback.' });
    return;
  }

  const stat = fs.statSync(safePath);
  const fileSize = stat.size;
  const ext = path.extname(filename).toLowerCase();
  const contentType = VIDEO_EXT_TO_MIME[ext] || 'video/mp4';
  const rangeHeader = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'private, max-age=3600');

  if (!rangeHeader) {
    res.setHeader('Content-Length', String(fileSize));
    res.status(200);
    fs.createReadStream(safePath).pipe(res);
    return;
  }

  const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!rangeMatch) {
    res.setHeader('Content-Range', `bytes */${fileSize}`);
    res.status(416).end();
    return;
  }

  const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
  const requestedEnd = rangeMatch[2] ? Number(rangeMatch[2]) : fileSize - 1;
  const end = Math.min(fileSize - 1, requestedEnd);

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    start >= fileSize
  ) {
    res.setHeader('Content-Range', `bytes */${fileSize}`);
    res.status(416).end();
    return;
  }

  const chunkSize = end - start + 1;
  res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
  res.setHeader('Content-Length', String(chunkSize));
  res.status(206);
  fs.createReadStream(safePath, { start, end }).pipe(res);
});

