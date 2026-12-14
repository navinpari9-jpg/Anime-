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
import {
  checkFirebaseStorageAvailability,
  deleteFirebaseStorageObjectIfExists,
  getFirebaseStorageBucketName,
  getFirebaseStorageFileMetadata,
  issueFirebaseStorageSignedReadUrl,
  openFirebaseStorageReadStream,
} from './firebaseAdmin.ts';
import {
  validateAuthorizedHlsUrl,
  validateAuthorizedStreamUrl,
  verifyVideoMagicBytes,
  type PermissionStatus,
} from './watch.ts';

export type EpisodeUploadStatus =
  | 'uploaded'
  | 'awaiting_video'
  | 'failed'
  | 'external_hls'
  | 'external_mp4';

export type EpisodeStorageProvider = 'firebase_storage' | 'local' | 'external';

export interface AnimeEpisodeRow {
  id: number;
  anime_id: number;
  anime_title: string;
  season_number: number;
  episode_number: number;
  episode_title: string;
  storage_path: string;
  storage_provider: EpisodeStorageProvider;
  playback_url: string;
  video_format: string;
  content_type: string;
  duration: number;
  file_size_bytes: number;
  original_filename: string;
  upload_status: EpisodeUploadStatus;
  permission_status: PermissionStatus;
  error_message: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export const EPISODE_STORAGE_ROOT =
  process.env.VERCEL === '1'
    ? path.join('/tmp', 'animeverse-uploads')
    : path.resolve(process.cwd(), 'uploads');
const EPISODE_TEMP_DIR = path.resolve(EPISODE_STORAGE_ROOT, '_tmp');

try {
  if (!fs.existsSync(EPISODE_STORAGE_ROOT)) {
    fs.mkdirSync(EPISODE_STORAGE_ROOT, { recursive: true });
  }
  if (!fs.existsSync(EPISODE_TEMP_DIR)) {
    fs.mkdirSync(EPISODE_TEMP_DIR, { recursive: true });
  }
} catch {
  // Non-fatal on read-only serverless filesystems when uploads are handled externally
}

const MAX_EPISODE_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB

const VIDEO_EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.ogg': 'video/ogg',
};

// First-release strictly supported uploaded episode video formats (MP4 & WebM)
const FIRST_RELEASE_ALLOWED_EXTS = new Set(['.mp4', '.webm']);
const FIRST_RELEASE_ALLOWED_MIMES = new Set(['video/mp4', 'video/webm']);
const ALLOWED_UPLOAD_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'application/octet-stream',
]);

// Canonical Firebase & local storage path:
// anime/{animeId}/seasons/{seasonNumber}/episodes/{episodeNumber}.{mp4|webm}
const SAFE_CANONICAL_EPISODE_STORAGE_PATH_RE =
  /^anime\/[1-9]\d{0,7}\/seasons\/[1-9]\d{0,3}\/episodes\/[1-9]\d{0,4}\.(mp4|webm)$/i;

// Legacy local storage path format (kept for backwards compatibility with previously uploaded files)
const SAFE_LEGACY_EPISODE_STORAGE_PATH_RE =
  /^anime\/[1-9]\d{0,7}\/season-[1-9]\d{0,3}\/episode-[1-9]\d{0,4}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm|ogg|m4v|mov)$/i;

// Safe metadata-only path pattern accepted in CSV imports
const SAFE_CSV_STORAGE_PATH_RE =
  /^(?:gs:\/\/[a-z0-9._-]+\/)?anime\/[A-Za-z0-9._\-\/]{1,240}$/i;

// Auto-generated server-only signing key for short-lived playback URLs (never exposed to clients)
const MEDIA_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export const SHORT_LIVED_PLAYBACK_TTL_SECONDS = 15 * 60; // 15 minutes

function resolveConfiguredStorageBucket(): string {
  return getFirebaseStorageBucketName();
}

export function isValidCanonicalEpisodeStoragePath(
  storagePath: string,
  animeId: number,
  seasonNumber: number,
  episodeNumber: number
): boolean {
  const clean = storagePath.trim().replace(/^\/+/, '');
  if (!SAFE_CANONICAL_EPISODE_STORAGE_PATH_RE.test(clean)) return false;
  const expectedPrefix = `anime/${animeId}/seasons/${seasonNumber}/episodes/${episodeNumber}.`;
  return clean.toLowerCase().startsWith(expectedPrefix.toLowerCase());
}

export function resolveSafeEpisodeStoragePath(storagePath: string): string | null {
  const clean = storagePath.trim().replace(/^\/+/, '');
  if (
    !SAFE_CANONICAL_EPISODE_STORAGE_PATH_RE.test(clean) &&
    !SAFE_LEGACY_EPISODE_STORAGE_PATH_RE.test(clean)
  ) {
    return null;
  }
  const resolved = path.resolve(EPISODE_STORAGE_ROOT, clean);
  if (!resolved.startsWith(EPISODE_STORAGE_ROOT + path.sep)) return null;
  return resolved;
}

export function buildSignedEpisodePlaybackUrl(
  episodeId: number,
  storagePath: string,
  uid: string,
  ttlSeconds = SHORT_LIVED_PLAYBACK_TTL_SECONDS
): { url: string; expiresAt: string; ttlSeconds: number } {
  const safeUid = uid.trim() || 'anon';
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `episode:${episodeId}:uid:${safeUid}:path:${storagePath}:exp:${exp}`;
  const sig = crypto.createHmac('sha256', MEDIA_SIGNING_KEY).update(payload).digest('hex');
  return {
    url: `/api/media/episodes/${episodeId}/stream?uid=${encodeURIComponent(safeUid)}&exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    ttlSeconds,
  };
}

export function verifyEpisodePlaybackSignature(
  episodeId: number,
  storagePath: string,
  uidRaw: string,
  expRaw: string,
  sigRaw: string
): boolean {
  const safeUid = uidRaw.trim();
  if (!safeUid || safeUid.length > 128) {
    return false;
  }
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  if (!/^[a-f0-9]{64}$/i.test(sigRaw)) {
    return false;
  }
  const payload = `episode:${episodeId}:uid:${safeUid}:path:${storagePath}:exp:${exp}`;
  const expected = crypto.createHmac('sha256', MEDIA_SIGNING_KEY).update(payload).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sigRaw, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

function serializeEpisodeRecord(row: AnimeEpisodeRow) {
  const storageProvider: EpisodeStorageProvider =
    row.storage_provider === 'firebase_storage' ||
    row.storage_provider === 'local' ||
    row.storage_provider === 'external'
      ? row.storage_provider
      : row.upload_status === 'external_hls' || row.upload_status === 'external_mp4'
        ? 'external'
        : 'local';

  // Never emit permanent public download URLs for private uploaded episode videos.
  // Playback access is always minted per signed-in user via POST /api/watch/episodes/:id/playback-access.
  const effectivePlaybackUrl =
    row.upload_status === 'external_hls' || row.upload_status === 'external_mp4'
      ? String(row.playback_url || '')
      : '';

  const resolvedContentType =
    String(row.content_type || '').trim() ||
    (row.video_format === 'webm'
      ? 'video/webm'
      : row.video_format === 'mp4'
        ? 'video/mp4'
        : '');

  return {
    id: Number(row.id),
    animeId: Number(row.anime_id),
    animeTitle: String(row.anime_title || ''),
    seasonNumber: Number(row.season_number || 1),
    episodeNumber: Number(row.episode_number),
    episodeTitle: String(row.episode_title || `Episode ${row.episode_number}`),
    storagePath: String(row.storage_path || ''),
    storageProvider,
    playbackUrl: effectivePlaybackUrl,
    videoFormat: String(row.video_format || ''),
    contentType: resolvedContentType,
    duration: Number(row.duration || 0),
    fileSizeBytes: Number(row.file_size_bytes || 0),
    originalFilename: String(row.original_filename || ''),
    uploadStatus: row.upload_status,
    permissionStatus: row.permission_status,
    errorMessage: String(row.error_message || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function cleanupEpisodeFileIfUnreferenced(storagePath: string): void {
  if (!storagePath) return;
  const stillUsed = db
    .prepare('SELECT 1 FROM anime_episodes WHERE storage_path = ? LIMIT 1')
    .get(storagePath);
  if (stillUsed) return;
  const safePath = resolveSafeEpisodeStoragePath(storagePath);
  if (safePath && fs.existsSync(safePath)) {
    try {
      fs.unlinkSync(safePath);
    } catch {
      // Non-fatal cleanup
    }
  }
}

function upsertAnimeCatalogMinimal(animeId: number, animeTitle: string, poster?: string): void {
  if (!animeTitle) return;
  try {
    const safePoster = poster ? validateSafeUrl(poster) : '';
    db.prepare(
      `INSERT INTO anime_catalog (anime_id, title, poster, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(anime_id) DO UPDATE SET
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE anime_catalog.title END,
         poster = CASE WHEN excluded.poster != '' THEN excluded.poster ELSE anime_catalog.poster END,
         updated_at = datetime('now')`
    ).run(animeId, animeTitle.slice(0, 200), safePoster);
  } catch {
    // Non-fatal mirror write
  }
}

// Public projection for Watch Page: returns ONLY verified episode metadata + external HTTPS streams.
// Private uploaded videos (Firebase Cloud Storage & local storage) NEVER expose public/long-lived URLs here;
// clients request short-lived (15 min) playback access via POST /api/watch/episodes/:id/playback-access with a verified Firebase ID token.
export function getAnimeEpisodesForWatch(animeId: number): {
  playableSources: Array<{
    sourceId: string;
    managedEpisodeId: number;
    requiresPlaybackAuth: boolean;
    storageProvider: EpisodeStorageProvider;
    contentType: string;
    animeId: number;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    sourceType: 'owned_video' | 'hls_stream' | 'licensed_video';
    embedUrl: string;
    streamUrl: string;
    providerName: string;
    officialUrl: string;
    region: string;
    permissionStatus: 'verified';
    verifiedAt: string | null;
    playbackEngine: 'html5_video' | 'hls_video';
    videoFormat: string;
    durationSeconds: number;
    isFullEpisode: true;
    isExternalChannelEmbed: false;
    supportsProgressTracking: true;
    managedByAdmin: true;
  }>;
  metadataByEpisode: Map<
    number,
    {
      episodeTitle: string;
      seasonNumber: number;
      durationSeconds: number;
      videoFormat: string;
      uploadStatus: EpisodeUploadStatus;
      isPlayable: boolean;
    }
  >;
  maxEpisodeNumber: number;
} {
  const rows = db
    .prepare(
      `SELECT * FROM anime_episodes
       WHERE anime_id = ?
       ORDER BY season_number ASC, episode_number ASC`
    )
    .all(animeId) as AnimeEpisodeRow[];

  const playableSources: Array<{
    sourceId: string;
    managedEpisodeId: number;
    requiresPlaybackAuth: boolean;
    storageProvider: EpisodeStorageProvider;
    contentType: string;
    animeId: number;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    sourceType: 'owned_video' | 'hls_stream' | 'licensed_video';
    embedUrl: string;
    streamUrl: string;
    providerName: string;
    officialUrl: string;
    region: string;
    permissionStatus: 'verified';
    verifiedAt: string | null;
    playbackEngine: 'html5_video' | 'hls_video';
    videoFormat: string;
    durationSeconds: number;
    isFullEpisode: true;
    isExternalChannelEmbed: false;
    supportsProgressTracking: true;
    managedByAdmin: true;
  }> = [];

  const metadataByEpisode = new Map<
    number,
    {
      episodeTitle: string;
      seasonNumber: number;
      durationSeconds: number;
      videoFormat: string;
      uploadStatus: EpisodeUploadStatus;
      isPlayable: boolean;
    }
  >();

  let maxEpisodeNumber = 0;

  for (const row of rows) {
    if (row.episode_number > maxEpisodeNumber) {
      maxEpisodeNumber = row.episode_number;
    }

    const storageProvider: EpisodeStorageProvider =
      row.storage_provider === 'firebase_storage' ||
      row.storage_provider === 'local' ||
      row.storage_provider === 'external'
        ? row.storage_provider
        : row.upload_status === 'external_hls' || row.upload_status === 'external_mp4'
          ? 'external'
          : 'local';

    let publicStreamUrl = '';
    let isPlayable = false;
    let requiresPlaybackAuth = false;
    let playbackEngine: 'html5_video' | 'hls_video' = 'html5_video';
    let sourceType: 'owned_video' | 'hls_stream' | 'licensed_video' = 'owned_video';
    let providerLabel = 'ANIMEVERSE Episode';
    const contentType =
      row.content_type ||
      (row.video_format === 'webm'
        ? 'video/webm'
        : row.video_format === 'hls'
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp4');

    if (row.permission_status === 'verified') {
      if (row.upload_status === 'uploaded' && row.storage_path) {
        if (storageProvider === 'firebase_storage') {
          if (
            isValidCanonicalEpisodeStoragePath(
              row.storage_path,
              row.anime_id,
              row.season_number,
              row.episode_number
            )
          ) {
            isPlayable = true;
            requiresPlaybackAuth = true;
            playbackEngine = 'html5_video';
            sourceType = 'owned_video';
            providerLabel = `Firebase Cloud Storage (${(row.video_format || 'MP4').toUpperCase()})`;
          }
        } else {
          const safePath = resolveSafeEpisodeStoragePath(row.storage_path);
          if (safePath && fs.existsSync(safePath)) {
            isPlayable = true;
            requiresPlaybackAuth = true;
            playbackEngine = 'html5_video';
            sourceType = 'owned_video';
            providerLabel = `ANIMEVERSE Hosted (${(row.video_format || 'MP4').toUpperCase()})`;
          }
        }
      } else if (row.upload_status === 'external_hls' && row.playback_url) {
        const hls = validateAuthorizedHlsUrl(row.playback_url);
        if (hls) {
          publicStreamUrl = hls.stream_url;
          isPlayable = true;
          requiresPlaybackAuth = false;
          playbackEngine = 'hls_video';
          sourceType = 'hls_stream';
          providerLabel = 'Authorized HLS Stream';
        }
      } else if (row.upload_status === 'external_mp4' && row.playback_url) {
        const stream = validateAuthorizedStreamUrl(row.playback_url);
        if (stream && stream.source_kind === 'direct_video') {
          publicStreamUrl = stream.stream_url;
          isPlayable = true;
          requiresPlaybackAuth = false;
          playbackEngine = 'html5_video';
          sourceType = 'licensed_video';
          providerLabel = `Authorized ${(row.video_format || 'MP4').toUpperCase()} Stream`;
        }
      }
    }

    if (!metadataByEpisode.has(row.episode_number) || isPlayable) {
      metadataByEpisode.set(row.episode_number, {
        episodeTitle: row.episode_title || `Episode ${row.episode_number}`,
        seasonNumber: row.season_number || 1,
        durationSeconds: row.duration || 0,
        videoFormat: row.video_format || '',
        uploadStatus: row.upload_status,
        isPlayable,
      });
    }

    if (isPlayable) {
      playableSources.push({
        sourceId: `episode-${row.id}`,
        managedEpisodeId: Number(row.id),
        requiresPlaybackAuth,
        storageProvider,
        contentType,
        animeId: Number(row.anime_id),
        seasonNumber: Number(row.season_number || 1),
        episodeNumber: Number(row.episode_number),
        episodeTitle: row.episode_title || `Episode ${row.episode_number}`,
        sourceType,
        embedUrl: publicStreamUrl,
        streamUrl: publicStreamUrl,
        providerName: providerLabel,
        officialUrl: '',
        region: 'Global',
        permissionStatus: 'verified',
        verifiedAt: row.updated_at,
        playbackEngine,
        videoFormat: row.video_format || (playbackEngine === 'hls_video' ? 'hls' : 'mp4'),
        durationSeconds: Number(row.duration || 0),
        isFullEpisode: true,
        isExternalChannelEmbed: false,
        supportsProgressTracking: true,
        managedByAdmin: true,
      });
    }
  }

  return { playableSources, metadataByEpisode, maxEpisodeNumber };
}

// ==================== CSV PARSING & VALIDATION ====================
export function parseCsvMatrix(rawCsv: string): string[][] {
  const input = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => v.length > 0)) rows.push(row);
  }
  return rows;
}

export interface ValidatedCsvEpisodeRow {
  rowNumber: number;
  animeId: number | null;
  animeTitle: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string;
  storagePath: string;
  duration: number;
  status: 'valid' | 'duplicate' | 'error';
  errors: string[];
  existsInDb: boolean;
}

export function validateEpisodeMetadataCsv(rawCsv: string): {
  headerError?: string;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  rows: ValidatedCsvEpisodeRow[];
} {
  const matrix = parseCsvMatrix(rawCsv);
  if (matrix.length < 2) {
    return {
      headerError:
        'CSV must contain a header row and at least one episode record (columns: animeId,seasonNumber,episodeNumber,episodeTitle,storagePath).',
      totalRows: 0,
      validCount: 0,
      duplicateCount: 0,
      errorCount: 0,
      rows: [],
    };
  }

  const headers = matrix[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const colIdx = {
    animeId: headers.indexOf('animeid'),
    animeTitle: headers.indexOf('animetitle'),
    seasonNumber: headers.indexOf('seasonnumber'),
    episodeNumber: headers.indexOf('episodenumber'),
    episodeTitle: headers.indexOf('episodetitle'),
    storagePath: headers.indexOf('storagepath'),
    duration: headers.indexOf('duration'),
  };

  const missing: string[] = [];
  if (colIdx.animeId === -1) missing.push('animeId');
  if (colIdx.seasonNumber === -1) missing.push('seasonNumber');
  if (colIdx.episodeNumber === -1) missing.push('episodeNumber');
  if (colIdx.episodeTitle === -1) missing.push('episodeTitle');
  if (colIdx.storagePath === -1) missing.push('storagePath');

  if (missing.length > 0) {
    return {
      headerError: `Missing required CSV column(s): ${missing.join(', ')}. Expected: animeId,seasonNumber,episodeNumber,episodeTitle,storagePath`,
      totalRows: 0,
      validCount: 0,
      duplicateCount: 0,
      errorCount: 0,
      rows: [],
    };
  }

  const seenKeys = new Set<string>();
  const rows: ValidatedCsvEpisodeRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  const checkDbStmt = db.prepare(
    'SELECT id FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
  );

  const dataRows = matrix.slice(1, 501); // cap at 500 rows per import
  dataRows.forEach((cols, idx) => {
    const rowNumber = idx + 2;
    const errors: string[] = [];

    const rawAnimeId = cols[colIdx.animeId] ?? '';
    const rawSeason = cols[colIdx.seasonNumber] ?? '';
    const rawEp = cols[colIdx.episodeNumber] ?? '';
    const rawTitle = (cols[colIdx.episodeTitle] ?? '').trim().slice(0, 200);
    const rawStorage = (cols[colIdx.storagePath] ?? '').trim();
    const rawAnimeTitle =
      colIdx.animeTitle >= 0 ? (cols[colIdx.animeTitle] ?? '').trim().slice(0, 200) : '';
    const rawDuration = colIdx.duration >= 0 ? Number(cols[colIdx.duration] ?? 0) : 0;

    const animeId = Number(rawAnimeId);
    const seasonNumber = Number(rawSeason);
    const episodeNumber = Number(rawEp);

    if (!Number.isInteger(animeId) || animeId <= 0) {
      errors.push('animeId must be a positive integer (Jikan/MAL ID).');
    }
    if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) {
      errors.push('seasonNumber must be an integer between 1 and 100.');
    }
    if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
      errors.push('episodeNumber must be an integer between 1 and 5000.');
    }
    if (!rawTitle) {
      errors.push('episodeTitle is required.');
    }

    if (rawStorage) {
      if (
        rawStorage.includes('..') ||
        rawStorage.includes('\\') ||
        /^(javascript|data|http):/i.test(rawStorage)
      ) {
        errors.push('storagePath contains an unsafe path or disallowed protocol.');
      } else if (!SAFE_CSV_STORAGE_PATH_RE.test(rawStorage)) {
        errors.push(
          'storagePath must use organized format anime/{animeId}/season-{n}/episode-{n}/{file} or gs://{bucket}/anime/...'
        );
      }
    }

    const duration =
      Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.min(86400, Math.floor(rawDuration)) : 0;

    let existsInDb = false;
    let isDuplicateInCsv = false;
    if (errors.length === 0) {
      const key = `${animeId}:${seasonNumber}:${episodeNumber}`;
      if (seenKeys.has(key)) {
        isDuplicateInCsv = true;
        errors.push(`Duplicate entry in CSV for Anime #${animeId} S${seasonNumber}E${episodeNumber}.`);
      } else {
        seenKeys.add(key);
      }
      existsInDb = Boolean(checkDbStmt.get(animeId, seasonNumber, episodeNumber));
    }

    let status: 'valid' | 'duplicate' | 'error' = 'valid';
    if (errors.length > 0) {
      status = 'error';
      errorCount += 1;
    } else if (existsInDb) {
      status = 'duplicate';
      duplicateCount += 1;
    } else {
      validCount += 1;
    }

    rows.push({
      rowNumber,
      animeId: Number.isInteger(animeId) && animeId > 0 ? animeId : null,
      animeTitle: rawAnimeTitle,
      seasonNumber: Number.isInteger(seasonNumber) && seasonNumber > 0 ? seasonNumber : null,
      episodeNumber: Number.isInteger(episodeNumber) && episodeNumber > 0 ? episodeNumber : null,
      episodeTitle: rawTitle,
      storagePath: rawStorage,
      duration,
      status: isDuplicateInCsv ? 'error' : status,
      errors,
      existsInDb,
    });
  });

  return {
    totalRows: rows.length,
    validCount,
    duplicateCount,
    errorCount,
    rows,
  };
}

// ==================== ADMIN EPISODES ROUTER ====================
const episodeUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, EPISODE_TEMP_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ext in VIDEO_EXT_TO_MIME ? ext : '.mp4';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: {
    fileSize: MAX_EPISODE_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!FIRST_RELEASE_ALLOWED_EXTS.has(ext)) {
      cb(
        new Error('Unsupported video format. Upload MP4 (.mp4) or WebM (.webm) video files only.')
      );
      return;
    }
    if (file.mimetype && !ALLOWED_UPLOAD_MIMES.has(file.mimetype.toLowerCase())) {
      cb(new Error('Invalid video MIME type. Only video/mp4 and video/webm are supported.'));
      return;
    }
    cb(null, true);
  },
});

const VALID_PERMISSIONS = new Set<PermissionStatus>(['verified', 'pending', 'revoked']);
const VALID_UPLOAD_STATUSES = new Set<EpisodeUploadStatus>([
  'uploaded',
  'awaiting_video',
  'failed',
  'external_hls',
  'external_mp4',
]);

export const adminEpisodesRouter = Router();
adminEpisodesRouter.use(requireAuth, requireAdmin);

// GET /api/admin/episodes/storage-status — Live Firebase Cloud Storage readiness & verification check
adminEpisodesRouter.get('/storage-status', async (req: AuthenticatedRequest, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const firebaseStorage = await checkFirebaseStorageAvailability(forceRefresh);
  res.json({ firebaseStorage });
});

// GET /api/admin/episodes/dashboard — Live Admin Dashboard KPIs & Recent Activity
adminEpisodesRouter.get('/dashboard', async (_req: AuthenticatedRequest, res) => {
  const animeCountRow = db
    .prepare(
      `SELECT COUNT(*) as total FROM (
         SELECT anime_id FROM anime_catalog
         UNION
         SELECT anime_id FROM anime_episodes
       )`
    )
    .get() as { total: number };

  const statsRow = db
    .prepare(
      `SELECT
         COUNT(*) as total_episodes,
         SUM(CASE WHEN upload_status IN ('uploaded', 'external_hls', 'external_mp4') THEN 1 ELSE 0 END) as uploaded_episodes,
         SUM(CASE WHEN permission_status = 'verified' AND upload_status IN ('uploaded', 'external_hls', 'external_mp4') THEN 1 ELSE 0 END) as verified_playable,
         SUM(CASE WHEN upload_status = 'awaiting_video' THEN 1 ELSE 0 END) as awaiting_video,
         SUM(CASE WHEN upload_status = 'failed' THEN 1 ELSE 0 END) as failed_uploads,
         COALESCE(SUM(CASE WHEN upload_status = 'uploaded' THEN file_size_bytes ELSE 0 END), 0) as total_storage_bytes
       FROM anime_episodes`
    )
    .get() as Record<string, number>;

  const recentRows = db
    .prepare(
      `SELECT * FROM anime_episodes
       ORDER BY updated_at DESC, id DESC
       LIMIT 20`
    )
    .all() as AnimeEpisodeRow[];

  const firebaseStorage = await checkFirebaseStorageAvailability(false);

  res.json({
    metrics: {
      totalAnime: Number(animeCountRow?.total || 0),
      totalEpisodeRecords: Number(statsRow?.total_episodes || 0),
      uploadedEpisodes: Number(statsRow?.uploaded_episodes || 0),
      verifiedPlayableEpisodes: Number(statsRow?.verified_playable || 0),
      awaitingVideoEpisodes: Number(statsRow?.awaiting_video || 0),
      failedUploads: Number(statsRow?.failed_uploads || 0),
      totalStorageBytes: Number(statsRow?.total_storage_bytes || 0),
    },
    storageInfo: {
      mode: firebaseStorage.available ? 'firebase_cloud_storage_resumable' : 'local_preview_fallback',
      firebaseStorageBucket: resolveConfiguredStorageBucket(),
      firebaseStorage,
      folderTemplate: 'anime/{animeId}/seasons/{seasonNumber}/episodes/{episodeNumber}.{mp4|webm}',
      maxUploadBytes: MAX_EPISODE_UPLOAD_BYTES,
    },
    recentActivity: recentRows.map((r) => serializeEpisodeRecord(r)),
  });
});

// GET /api/admin/episodes — Filterable list of episode records
adminEpisodesRouter.get('/', (req: AuthenticatedRequest, res) => {
  const animeIdParam = Number(req.query.animeId);
  const seasonParam = Number(req.query.seasonNumber);
  const uploadStatusParam =
    typeof req.query.uploadStatus === 'string' ? req.query.uploadStatus.trim() : '';
  const permParam =
    typeof req.query.permissionStatus === 'string' ? req.query.permissionStatus.trim() : '';
  const queryText = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const whereParts: string[] = [];
  const params: unknown[] = [];

  if (Number.isInteger(animeIdParam) && animeIdParam > 0) {
    whereParts.push('anime_id = ?');
    params.push(animeIdParam);
  }
  if (Number.isInteger(seasonParam) && seasonParam > 0) {
    whereParts.push('season_number = ?');
    params.push(seasonParam);
  }
  if (VALID_UPLOAD_STATUSES.has(uploadStatusParam as EpisodeUploadStatus)) {
    whereParts.push('upload_status = ?');
    params.push(uploadStatusParam);
  }
  if (VALID_PERMISSIONS.has(permParam as PermissionStatus)) {
    whereParts.push('permission_status = ?');
    params.push(permParam);
  }
  if (queryText) {
    whereParts.push('(anime_title LIKE ? OR episode_title LIKE ? OR original_filename LIKE ?)');
    const like = `%${queryText}%`;
    params.push(like, like, like);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT * FROM anime_episodes
       ${whereSql}
       ORDER BY anime_id ASC, season_number ASC, episode_number ASC
       LIMIT 500`
    )
    .all(...params) as AnimeEpisodeRow[];

  res.json({
    episodes: rows.map((r) => serializeEpisodeRecord(r)),
  });
});

// POST /api/admin/episodes/register-upload — Verify & persist episode metadata after Firebase Cloud Storage uploadBytesResumable completes
adminEpisodesRouter.post('/register-upload', async (req: AuthenticatedRequest, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const animeId = Number(body.animeId);
  const seasonNumber = Number(body.seasonNumber || 1);
  const episodeNumber = Number(body.episodeNumber);
  const animeTitle = String(body.animeTitle || '')
    .trim()
    .slice(0, 200);
  const episodeTitle =
    String(body.episodeTitle || '')
      .trim()
      .slice(0, 200) || `Episode ${episodeNumber}`;
  const rawStoragePath = String(body.storagePath || '').trim();
  const storagePath = rawStoragePath.replace(/^\/+/, '');
  const contentType = String(body.contentType || '')
    .trim()
    .toLowerCase();
  const fileSize = Number(body.fileSize ?? body.fileSizeBytes ?? 0);
  const duration =
    Number.isFinite(Number(body.duration)) && Number(body.duration) >= 0
      ? Math.min(86400, Math.floor(Number(body.duration)))
      : 0;
  const originalFilename = path
    .basename(String(body.originalFilename || `${episodeNumber}.mp4`))
    .slice(0, 180);
  const overwrite = body.overwrite === true || body.overwrite === 'true';
  const authorizedToDistribute = body.authorizedToDistribute === true;
  const requestedPerm = String(body.permissionStatus || 'pending').trim() as PermissionStatus;
  const poster = typeof body.poster === 'string' ? body.poster : '';

  if (!Number.isInteger(animeId) || animeId <= 0) {
    res.status(400).json({ error: 'Valid numeric Anime ID is required.' });
    return;
  }
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) {
    res.status(400).json({ error: 'Season number must be between 1 and 100.' });
    return;
  }
  if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
    res.status(400).json({ error: 'Episode number must be between 1 and 5000.' });
    return;
  }
  if (/^(blob:|data:|https?:)/i.test(rawStoragePath)) {
    res.status(400).json({
      error:
        'Temporary browser Object URLs and direct HTTP URLs cannot be registered as Firebase Storage paths.',
    });
    return;
  }
  if (!isValidCanonicalEpisodeStoragePath(storagePath, animeId, seasonNumber, episodeNumber)) {
    res.status(400).json({
      error: `storagePath must match anime/${animeId}/seasons/${seasonNumber}/episodes/${episodeNumber}.{mp4|webm}.`,
    });
    return;
  }
  if (!FIRST_RELEASE_ALLOWED_MIMES.has(contentType)) {
    res.status(400).json({
      error: 'contentType must be video/mp4 or video/webm for the first release.',
    });
    return;
  }
  const pathExt = path.extname(storagePath).toLowerCase();
  if (
    (pathExt === '.mp4' && contentType !== 'video/mp4') ||
    (pathExt === '.webm' && contentType !== 'video/webm')
  ) {
    res.status(400).json({
      error: 'Video file extension does not match declared contentType.',
    });
    return;
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_EPISODE_UPLOAD_BYTES) {
    res.status(400).json({
      error: 'fileSize must be between 1 byte and 250 MB.',
    });
    return;
  }

  // Never register a Firebase Cloud Storage upload when the bucket is not enabled & verified.
  const storageStatus = await checkFirebaseStorageAvailability(false);
  if (!storageStatus.available || !storageStatus.verified) {
    res.status(503).json({
      error: storageStatus.reason,
      code: 'firebase_storage_unavailable',
      statusCode: storageStatus.statusCode,
    });
    return;
  }

  // Server-side verification of the uploaded object's existence, metadata, and upload ownership
  let verifiedFileSize = Math.floor(fileSize);
  let verifiedContentType = contentType;
  try {
    const remoteMeta = await getFirebaseStorageFileMetadata(storagePath);
    if (!remoteMeta) {
      res.status(404).json({
        error:
          'Uploaded video file was not found in Firebase Cloud Storage. Complete the resumable upload before registering metadata.',
        code: 'firebase_object_not_found',
      });
      return;
    }

    if (!FIRST_RELEASE_ALLOWED_MIMES.has(remoteMeta.contentType)) {
      res.status(400).json({
        error: `Uploaded Cloud Storage object has unsupported content type "${remoteMeta.contentType}". Only video/mp4 and video/webm are permitted.`,
      });
      return;
    }

    if (remoteMeta.size <= 0 || remoteMeta.size > MAX_EPISODE_UPLOAD_BYTES) {
      res.status(400).json({
        error: 'Uploaded Cloud Storage object size is invalid or exceeds the 250 MB limit.',
      });
      return;
    }

    // Enforce upload ownership when customMetadata.uploaderUid is present on the object
    const callerUid = req.firebaseUser?.uid || '';
    const objectUploaderUid = remoteMeta.customMetadata.uploaderUid || '';
    if (objectUploaderUid && callerUid && objectUploaderUid !== callerUid) {
      res.status(403).json({
        error: 'Upload ownership verification failed: object uploader UID does not match authenticated administrator.',
        code: 'upload_ownership_mismatch',
      });
      return;
    }

    if (
      remoteMeta.customMetadata.animeId &&
      Number(remoteMeta.customMetadata.animeId) !== animeId
    ) {
      res.status(400).json({
        error: 'Uploaded object metadata animeId does not match the requested episode.',
      });
      return;
    }

    verifiedFileSize = Math.floor(remoteMeta.size);
    verifiedContentType = remoteMeta.contentType;
  } catch {
    res.status(503).json({
      error:
        'Unable to verify uploaded object metadata in Firebase Cloud Storage. Confirm bucket access and backend storage IAM roles.',
      code: 'firebase_storage_verification_failed',
    });
    return;
  }

  // Enforce explicit administrator distribution authorization before publishing!
  const permissionStatus: PermissionStatus =
    authorizedToDistribute && requestedPerm === 'verified'
      ? 'verified'
      : requestedPerm === 'revoked'
        ? 'revoked'
        : 'pending';

  const existing = db
    .prepare(
      'SELECT * FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
    )
    .get(animeId, seasonNumber, episodeNumber) as AnimeEpisodeRow | undefined;

  if (
    existing &&
    !overwrite &&
    existing.upload_status !== 'awaiting_video' &&
    existing.upload_status !== 'failed'
  ) {
    res.status(409).json({
      error: `Duplicate episode: Season ${seasonNumber} Episode ${episodeNumber} already exists. Enable overwrite to replace it.`,
      duplicate: true,
      existingId: existing.id,
    });
    return;
  }

  const videoFormat = verifiedContentType === 'video/webm' ? 'webm' : 'mp4';
  upsertAnimeCatalogMinimal(animeId, animeTitle, poster);

  let savedId: number;
  if (existing) {
    const oldLocalStorage =
      existing.storage_provider === 'local' ? existing.storage_path : '';
    db.prepare(
      `UPDATE anime_episodes
       SET anime_title = CASE WHEN ? != '' THEN ? ELSE anime_title END,
           episode_title = ?,
           storage_path = ?,
           storage_provider = 'firebase_storage',
           playback_url = '',
           video_format = ?,
           content_type = ?,
           duration = CASE WHEN ? > 0 THEN ? ELSE duration END,
           file_size_bytes = ?,
           original_filename = ?,
           upload_status = 'uploaded',
           permission_status = ?,
           error_message = '',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      animeTitle,
      animeTitle,
      episodeTitle,
      storagePath,
      videoFormat,
      verifiedContentType,
      duration,
      duration,
      verifiedFileSize,
      originalFilename,
      permissionStatus,
      existing.id
    );
    savedId = existing.id;
    if (oldLocalStorage && oldLocalStorage !== storagePath) {
      cleanupEpisodeFileIfUnreferenced(oldLocalStorage);
    }
  } else {
    const inserted = db
      .prepare(
        `INSERT INTO anime_episodes (
           anime_id, anime_title, season_number, episode_number, episode_title,
           storage_path, storage_provider, playback_url, video_format, content_type,
           duration, file_size_bytes, original_filename, upload_status, permission_status,
           error_message, created_by, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, 'firebase_storage', '', ?, ?, ?, ?, ?, 'uploaded', ?, '', ?, datetime('now'))`
      )
      .run(
        animeId,
        animeTitle,
        seasonNumber,
        episodeNumber,
        episodeTitle,
        storagePath,
        videoFormat,
        verifiedContentType,
        duration,
        verifiedFileSize,
        originalFilename,
        permissionStatus,
        req.user!.id
      );
    savedId = Number(inserted.lastInsertRowid);
  }

  const savedRow = db
    .prepare('SELECT * FROM anime_episodes WHERE id = ?')
    .get(savedId) as AnimeEpisodeRow;

  res.status(201).json({
    episode: serializeEpisodeRecord(savedRow),
  });
});

// POST /api/admin/episodes/upload — Upload authorized episode video into anime/{animeId}/season-{season}/episode-{ep}/
adminEpisodesRouter.post(
  '/upload',
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    episodeUpload.single('video')(req, res, (err: unknown) => {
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
    const cleanupTemp = () => {
      if (file?.path && fs.existsSync(file.path)) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          // Ignore cleanup error
        }
      }
    };

    if (!file) {
      res.status(400).json({ error: 'Please provide an authorized video file to upload.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const animeId = Number(body.animeId);
    const seasonNumber = Number(body.seasonNumber || 1);
    const episodeNumber = Number(body.episodeNumber);
    const animeTitle = String(body.animeTitle || '')
      .trim()
      .slice(0, 200);
    const episodeTitle =
      String(body.episodeTitle || '')
        .trim()
        .slice(0, 200) || `Episode ${episodeNumber}`;
    const duration =
      Number.isFinite(Number(body.duration)) && Number(body.duration) >= 0
        ? Math.min(86400, Math.floor(Number(body.duration)))
        : 0;
    const overwrite = body.overwrite === 'true' || body.overwrite === true;
    const authorizedToDistribute =
      body.authorizedToDistribute === true || body.authorizedToDistribute === 'true';
    const rawPerm = String(body.permissionStatus || 'pending').trim() as PermissionStatus;
    const permissionStatus: PermissionStatus =
      authorizedToDistribute && rawPerm === 'verified'
        ? 'verified'
        : rawPerm === 'revoked'
          ? 'revoked'
          : 'pending';
    const poster = typeof body.poster === 'string' ? body.poster : '';

    if (!Number.isInteger(animeId) || animeId <= 0) {
      cleanupTemp();
      res.status(400).json({ error: 'Valid numeric Anime ID is required.' });
      return;
    }
    if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) {
      cleanupTemp();
      res.status(400).json({ error: 'Season number must be between 1 and 100.' });
      return;
    }
    if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
      cleanupTemp();
      res.status(400).json({ error: 'Episode number must be between 1 and 5000.' });
      return;
    }

    // Check duplicate before moving file
    const existing = db
      .prepare(
        'SELECT * FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
      )
      .get(animeId, seasonNumber, episodeNumber) as AnimeEpisodeRow | undefined;

    if (existing && !overwrite && existing.upload_status !== 'awaiting_video' && existing.upload_status !== 'failed') {
      cleanupTemp();
      res.status(409).json({
        error: `Duplicate episode: Season ${seasonNumber} Episode ${episodeNumber} already has a saved video. Enable overwrite to replace it.`,
        duplicate: true,
        existingId: existing.id,
      });
      return;
    }

    // Verify container magic bytes
    const ext = path.extname(file.filename).toLowerCase();
    if (!FIRST_RELEASE_ALLOWED_EXTS.has(ext) || !verifyVideoMagicBytes(file.path, ext)) {
      cleanupTemp();
      if (existing) {
        db.prepare(
          `UPDATE anime_episodes
           SET upload_status = 'failed', error_message = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run('File failed video container signature verification.', existing.id);
      }
      res.status(400).json({
        error:
          'Uploaded file failed video container verification. Only valid MP4 or WebM video files are accepted.',
      });
      return;
    }

    // Canonical organized path: anime/{animeId}/seasons/{seasonNumber}/episodes/{episodeNumber}.{mp4|webm}
    const cleanExt = ext.replace(/^\./, '').toLowerCase();
    const contentType = cleanExt === 'webm' ? 'video/webm' : 'video/mp4';
    const relativeStoragePath = `anime/${animeId}/seasons/${seasonNumber}/episodes/${episodeNumber}.${cleanExt}`;
    const destPath = resolveSafeEpisodeStoragePath(relativeStoragePath);
    if (!destPath) {
      cleanupTemp();
      res.status(400).json({ error: 'Failed to resolve safe episode storage path.' });
      return;
    }

    try {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.renameSync(file.path, destPath);
    } catch {
      try {
        fs.copyFileSync(file.path, destPath);
        cleanupTemp();
      } catch {
        cleanupTemp();
        res.status(500).json({ error: 'Unable to store uploaded video file.' });
        return;
      }
    }

    const oldStoragePath = existing?.storage_provider === 'local' ? existing.storage_path : '';
    const cleanOrigName = path.basename(file.originalname || file.filename).slice(0, 180);

    upsertAnimeCatalogMinimal(animeId, animeTitle, poster);

    let savedId: number;
    if (existing) {
      db.prepare(
        `UPDATE anime_episodes
         SET anime_title = CASE WHEN ? != '' THEN ? ELSE anime_title END,
             episode_title = ?,
             storage_path = ?,
             storage_provider = 'local',
             playback_url = '',
             video_format = ?,
             content_type = ?,
             duration = CASE WHEN ? > 0 THEN ? ELSE duration END,
             file_size_bytes = ?,
             original_filename = ?,
             upload_status = 'uploaded',
             permission_status = ?,
             error_message = '',
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        animeTitle,
        animeTitle,
        episodeTitle,
        relativeStoragePath,
        cleanExt,
        contentType,
        duration,
        duration,
        file.size,
        cleanOrigName,
        permissionStatus,
        existing.id
      );
      savedId = existing.id;
      if (oldStoragePath && oldStoragePath !== relativeStoragePath) {
        cleanupEpisodeFileIfUnreferenced(oldStoragePath);
      }
    } else {
      const inserted = db
        .prepare(
          `INSERT INTO anime_episodes (
             anime_id, anime_title, season_number, episode_number, episode_title,
             storage_path, storage_provider, playback_url, video_format, content_type,
             duration, file_size_bytes, original_filename, upload_status, permission_status,
             error_message, created_by, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, 'local', '', ?, ?, ?, ?, ?, 'uploaded', ?, '', ?, datetime('now'))`
        )
        .run(
          animeId,
          animeTitle,
          seasonNumber,
          episodeNumber,
          episodeTitle,
          relativeStoragePath,
          cleanExt,
          contentType,
          duration,
          file.size,
          cleanOrigName,
          permissionStatus,
          req.user!.id
        );
      savedId = Number(inserted.lastInsertRowid);
    }

    const savedRow = db
      .prepare('SELECT * FROM anime_episodes WHERE id = ?')
      .get(savedId) as AnimeEpisodeRow;

    res.status(201).json({
      episode: serializeEpisodeRecord(savedRow),
    });
  }
);

// POST /api/admin/episodes/attach-url — Attach an authorized HTTPS HLS (.m3u8) or MP4 URL to an episode
adminEpisodesRouter.post('/attach-url', (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const animeId = Number(body.animeId);
  const seasonNumber = Number(body.seasonNumber || 1);
  const episodeNumber = Number(body.episodeNumber);
  const animeTitle = String(body.animeTitle || '')
    .trim()
    .slice(0, 200);
  const episodeTitle =
    String(body.episodeTitle || '')
      .trim()
      .slice(0, 200) || `Episode ${episodeNumber}`;
  const rawUrl = String(body.playbackUrl || body.url || '').trim();
  const duration =
    Number.isFinite(Number(body.duration)) && Number(body.duration) >= 0
      ? Math.min(86400, Math.floor(Number(body.duration)))
      : 0;
  const overwrite = body.overwrite === true || body.overwrite === 'true';
  const rawPerm = String(body.permissionStatus || 'verified').trim() as PermissionStatus;
  const permissionStatus: PermissionStatus = VALID_PERMISSIONS.has(rawPerm)
    ? rawPerm
    : 'verified';
  const poster = typeof body.poster === 'string' ? body.poster : '';

  if (!Number.isInteger(animeId) || animeId <= 0) {
    res.status(400).json({ error: 'Valid numeric Anime ID is required.' });
    return;
  }
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) {
    res.status(400).json({ error: 'Season number must be between 1 and 100.' });
    return;
  }
  if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
    res.status(400).json({ error: 'Episode number must be between 1 and 5000.' });
    return;
  }

  const hlsValidated = validateAuthorizedHlsUrl(rawUrl);
  const directValidated = !hlsValidated ? validateAuthorizedStreamUrl(rawUrl) : null;
  if (!hlsValidated && (!directValidated || directValidated.source_kind !== 'direct_video')) {
    res.status(400).json({
      error:
        'Playback URL must be a valid public HTTPS HLS (.m3u8) or direct video (.mp4, .webm, .ogg, .m4v, .mov) URL.',
    });
    return;
  }

  const cleanUrl = hlsValidated ? hlsValidated.stream_url : directValidated!.stream_url;
  const uploadStatus: EpisodeUploadStatus = hlsValidated ? 'external_hls' : 'external_mp4';
  const videoFormat = hlsValidated
    ? 'hls'
    : path.extname(new URL(cleanUrl).pathname).replace(/^\./, '').toLowerCase() || 'mp4';

  const existing = db
    .prepare(
      'SELECT * FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
    )
    .get(animeId, seasonNumber, episodeNumber) as AnimeEpisodeRow | undefined;

  if (existing && !overwrite && existing.upload_status !== 'awaiting_video' && existing.upload_status !== 'failed') {
    res.status(409).json({
      error: `Duplicate episode: Season ${seasonNumber} Episode ${episodeNumber} already exists. Enable overwrite to replace it.`,
      duplicate: true,
      existingId: existing.id,
    });
    return;
  }

  upsertAnimeCatalogMinimal(animeId, animeTitle, poster);

  let savedId: number;
  const contentType = hlsValidated
    ? 'application/vnd.apple.mpegurl'
    : videoFormat === 'webm'
      ? 'video/webm'
      : 'video/mp4';

  if (existing) {
    const oldStorage = existing.storage_provider === 'local' ? existing.storage_path : '';
    db.prepare(
      `UPDATE anime_episodes
       SET anime_title = CASE WHEN ? != '' THEN ? ELSE anime_title END,
           episode_title = ?,
           storage_path = '',
           storage_provider = 'external',
           playback_url = ?,
           video_format = ?,
           content_type = ?,
           duration = CASE WHEN ? > 0 THEN ? ELSE duration END,
           file_size_bytes = 0,
           upload_status = ?,
           permission_status = ?,
           error_message = '',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      animeTitle,
      animeTitle,
      episodeTitle,
      cleanUrl,
      videoFormat,
      contentType,
      duration,
      duration,
      uploadStatus,
      permissionStatus,
      existing.id
    );
    savedId = existing.id;
    if (oldStorage) cleanupEpisodeFileIfUnreferenced(oldStorage);
  } else {
    const inserted = db
      .prepare(
        `INSERT INTO anime_episodes (
           anime_id, anime_title, season_number, episode_number, episode_title,
           storage_path, storage_provider, playback_url, video_format, content_type,
           duration, file_size_bytes, original_filename, upload_status, permission_status,
           error_message, created_by, updated_at
         )
         VALUES (?, ?, ?, ?, ?, '', 'external', ?, ?, ?, ?, 0, '', ?, ?, '', ?, datetime('now'))`
      )
      .run(
        animeId,
        animeTitle,
        seasonNumber,
        episodeNumber,
        episodeTitle,
        cleanUrl,
        videoFormat,
        contentType,
        duration,
        uploadStatus,
        permissionStatus,
        req.user!.id
      );
    savedId = Number(inserted.lastInsertRowid);
  }

  const savedRow = db
    .prepare('SELECT * FROM anime_episodes WHERE id = ?')
    .get(savedId) as AnimeEpisodeRow;

  res.status(201).json({ episode: serializeEpisodeRecord(savedRow) });
});

// POST /api/admin/episodes/import-csv/validate — Dry-run CSV validation before saving
adminEpisodesRouter.post('/import-csv/validate', (req: AuthenticatedRequest, res) => {
  const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
  if (!csv.trim()) {
    res.status(400).json({ error: 'CSV content is required.' });
    return;
  }
  if (csv.length > 512 * 1024) {
    res.status(400).json({ error: 'CSV file is too large (max 512 KB).' });
    return;
  }

  const result = validateEpisodeMetadataCsv(csv);
  if (result.headerError) {
    res.status(400).json({ error: result.headerError, ...result });
    return;
  }
  res.json(result);
});

// POST /api/admin/episodes/import-csv/commit — Persist validated CSV metadata with permission_status = 'pending' ALWAYS
adminEpisodesRouter.post('/import-csv/commit', (req: AuthenticatedRequest, res) => {
  const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
  const overwrite = req.body?.overwrite === true;
  if (!csv.trim()) {
    res.status(400).json({ error: 'CSV content is required.' });
    return;
  }

  const validation = validateEpisodeMetadataCsv(csv);
  if (validation.headerError) {
    res.status(400).json({ error: validation.headerError });
    return;
  }

  const eligibleRows = validation.rows.filter(
    (r) => r.status === 'valid' || (overwrite && r.status === 'duplicate')
  );
  if (eligibleRows.length === 0) {
    res.status(400).json({
      error: 'No valid episode rows available to import. Fix validation errors or enable overwrite for duplicates.',
    });
    return;
  }

  const commitTx = db.transaction(() => {
    let imported = 0;
    let updated = 0;

    for (const row of eligibleRows) {
      if (!row.animeId || !row.seasonNumber || !row.episodeNumber) continue;

      // Never treat CSV metadata as proof of streaming permission — ALWAYS set permission_status = 'pending'!
      const safeLocalPath = row.storagePath ? resolveSafeEpisodeStoragePath(row.storagePath) : null;
      const localFileExists = Boolean(safeLocalPath && fs.existsSync(safeLocalPath));
      const uploadStatus: EpisodeUploadStatus = localFileExists ? 'uploaded' : 'awaiting_video';
      const fileSize = localFileExists && safeLocalPath ? fs.statSync(safeLocalPath).size : 0;
      const videoFormat = row.storagePath
        ? path.extname(row.storagePath).replace(/^\./, '').toLowerCase()
        : '';

      if (row.animeTitle) {
        upsertAnimeCatalogMinimal(row.animeId, row.animeTitle);
      }

      const existing = db
        .prepare(
          'SELECT id FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
        )
        .get(row.animeId, row.seasonNumber, row.episodeNumber) as { id: number } | undefined;

      if (existing) {
        if (!overwrite) continue;
        db.prepare(
          `UPDATE anime_episodes
           SET anime_title = CASE WHEN ? != '' THEN ? ELSE anime_title END,
               episode_title = ?,
               storage_path = CASE WHEN ? != '' THEN ? ELSE storage_path END,
               video_format = CASE WHEN ? != '' THEN ? ELSE video_format END,
               duration = CASE WHEN ? > 0 THEN ? ELSE duration END,
               file_size_bytes = CASE WHEN ? > 0 THEN ? ELSE file_size_bytes END,
               upload_status = ?,
               permission_status = 'pending',
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          row.animeTitle,
          row.animeTitle,
          row.episodeTitle,
          row.storagePath,
          row.storagePath,
          videoFormat,
          videoFormat,
          row.duration,
          row.duration,
          fileSize,
          fileSize,
          uploadStatus,
          existing.id
        );
        updated += 1;
      } else {
        db.prepare(
          `INSERT INTO anime_episodes (
             anime_id, anime_title, season_number, episode_number, episode_title,
             storage_path, playback_url, video_format, duration, file_size_bytes,
             original_filename, upload_status, permission_status, error_message,
             created_by, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, '', ?, 'pending', '', ?, datetime('now'))`
        ).run(
          row.animeId,
          row.animeTitle,
          row.seasonNumber,
          row.episodeNumber,
          row.episodeTitle,
          row.storagePath,
          videoFormat,
          row.duration,
          fileSize,
          uploadStatus,
          req.user!.id
        );
        imported += 1;
      }
    }

    return { imported, updated };
  });

  const summary = commitTx();
  res.status(201).json({
    ...summary,
    skippedErrors: validation.errorCount,
    skippedDuplicates: overwrite ? 0 : validation.duplicateCount,
    notice:
      'All CSV-imported episode records are saved with permissionStatus = pending. Streaming permission must be explicitly verified after authorized video upload.',
  });
});

// POST /api/admin/episodes/metadata — Save episode metadata (awaiting permanent video upload) without faking upload success
adminEpisodesRouter.post('/metadata', (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const animeId = Number(body.animeId);
  const seasonNumber = Number(body.seasonNumber || 1);
  const episodeNumber = Number(body.episodeNumber);
  const animeTitle =
    typeof body.animeTitle === 'string' && body.animeTitle.trim()
      ? body.animeTitle.trim().slice(0, 200)
      : `Anime #${animeId}`;
  const poster = typeof body.poster === 'string' ? body.poster.trim().slice(0, 500) : '';
  const episodeTitle =
    typeof body.episodeTitle === 'string' && body.episodeTitle.trim()
      ? body.episodeTitle.trim().slice(0, 200)
      : `Episode ${episodeNumber}`;
  const overwrite = body.overwrite === true || body.overwrite === 'true';

  if (!Number.isInteger(animeId) || animeId <= 0) {
    res.status(400).json({ error: 'Valid Anime MAL ID is required.' });
    return;
  }
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) {
    res.status(400).json({ error: 'Season number must be between 1 and 100.' });
    return;
  }
  if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
    res.status(400).json({ error: 'Episode number must be between 1 and 5000.' });
    return;
  }

  upsertAnimeCatalogMinimal(animeId, animeTitle, poster);

  const existing = db
    .prepare(
      'SELECT * FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ?'
    )
    .get(animeId, seasonNumber, episodeNumber) as AnimeEpisodeRow | undefined;

  if (existing && !overwrite) {
    res.status(409).json({
      error: `Duplicate episode metadata: Season ${seasonNumber} Episode ${episodeNumber} already exists for Anime #${animeId}.`,
      duplicate: true,
      existingEpisodeId: existing.id,
    });
    return;
  }

  if (existing && overwrite) {
    db.prepare(
      `UPDATE anime_episodes
       SET anime_title = ?, episode_title = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(animeTitle, episodeTitle, existing.id);

    const updated = db
      .prepare('SELECT * FROM anime_episodes WHERE id = ?')
      .get(existing.id) as AnimeEpisodeRow;
    res.json({
      episode: serializeEpisodeRecord(updated),
      notice: 'Episode metadata updated. Permanent video storage is still required before public playback.',
    });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO anime_episodes
         (anime_id, anime_title, season_number, episode_number, episode_title,
          storage_path, playback_url, video_format, content_type, storage_provider,
          duration, file_size_bytes, original_filename, upload_status, permission_status,
          error_message, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', '', '', '', 'local', 0, 0, '', 'awaiting_video', 'pending', '', ?, datetime('now'), datetime('now'))`
    )
    .run(animeId, animeTitle, seasonNumber, episodeNumber, episodeTitle, req.user?.id ?? null);

  const created = db
    .prepare('SELECT * FROM anime_episodes WHERE id = ?')
    .get(info.lastInsertRowid) as AnimeEpisodeRow;

  res.status(201).json({
    episode: serializeEpisodeRecord(created),
    notice:
      'Episode metadata saved with status "Awaiting Video" (no permanent video uploaded yet).',
  });
});

// PUT /api/admin/episodes/:id — Update episode metadata, season/episode number, or permission status
adminEpisodesRouter.put('/:id', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid episode record ID.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM anime_episodes WHERE id = ?')
    .get(id) as AnimeEpisodeRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Episode record not found.' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const nextSeason =
    body.seasonNumber !== undefined ? Number(body.seasonNumber) : existing.season_number;
  const nextEpNum =
    body.episodeNumber !== undefined ? Number(body.episodeNumber) : existing.episode_number;
  const nextTitle =
    typeof body.episodeTitle === 'string' && body.episodeTitle.trim()
      ? body.episodeTitle.trim().slice(0, 200)
      : existing.episode_title;
  const nextDuration =
    body.duration !== undefined && Number.isFinite(Number(body.duration)) && Number(body.duration) >= 0
      ? Math.min(86400, Math.floor(Number(body.duration)))
      : existing.duration;
  const nextPerm =
    typeof body.permissionStatus === 'string' && VALID_PERMISSIONS.has(body.permissionStatus as PermissionStatus)
      ? (body.permissionStatus as PermissionStatus)
      : existing.permission_status;

  if (!Number.isInteger(nextSeason) || nextSeason < 1 || nextSeason > 100) {
    res.status(400).json({ error: 'Season number must be between 1 and 100.' });
    return;
  }
  if (!Number.isInteger(nextEpNum) || nextEpNum < 1 || nextEpNum > 5000) {
    res.status(400).json({ error: 'Episode number must be between 1 and 5000.' });
    return;
  }

  // Prevent verifying an episode that has no actual uploaded or external authorized video
  if (
    nextPerm === 'verified' &&
    existing.upload_status !== 'uploaded' &&
    existing.upload_status !== 'external_hls' &&
    existing.upload_status !== 'external_mp4'
  ) {
    res.status(400).json({
      error: 'Cannot mark an episode as verified until an authorized video file or HLS/MP4 URL is attached.',
    });
    return;
  }

  // Prevent duplicate collision if season/episode changed
  if (nextSeason !== existing.season_number || nextEpNum !== existing.episode_number) {
    const conflict = db
      .prepare(
        'SELECT id FROM anime_episodes WHERE anime_id = ? AND season_number = ? AND episode_number = ? AND id != ?'
      )
      .get(existing.anime_id, nextSeason, nextEpNum, id);
    if (conflict) {
      res.status(409).json({
        error: `Season ${nextSeason} Episode ${nextEpNum} already exists for this anime.`,
      });
      return;
    }
  }

  db.prepare(
    `UPDATE anime_episodes
     SET season_number = ?, episode_number = ?, episode_title = ?, duration = ?,
         permission_status = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextSeason, nextEpNum, nextTitle, nextDuration, nextPerm, id);

  const updated = db
    .prepare('SELECT * FROM anime_episodes WHERE id = ?')
    .get(id) as AnimeEpisodeRow;

  res.json({ episode: serializeEpisodeRecord(updated) });
});

// DELETE /api/admin/episodes/:id — Delete episode record and safely remove stored media
adminEpisodesRouter.delete('/:id', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid episode record ID.' });
    return;
  }

  const existing = db
    .prepare('SELECT id, storage_path, storage_provider FROM anime_episodes WHERE id = ?')
    .get(id) as
    | { id: number; storage_path: string; storage_provider: EpisodeStorageProvider }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Episode record not found.' });
    return;
  }

  db.prepare('DELETE FROM anime_episodes WHERE id = ?').run(id);
  if (existing.storage_path) {
    if (existing.storage_provider === 'firebase_storage') {
      await deleteFirebaseStorageObjectIfExists(existing.storage_path);
    } else {
      cleanupEpisodeFileIfUnreferenced(existing.storage_path);
    }
  }

  res.json({ ok: true });
});

// ==================== SECURE SHORT-LIVED PLAYBACK ACCESS ROUTER (/api/watch/episodes) ====================
export const episodePlaybackRouter = Router();

// POST /api/watch/episodes/:id/playback-access
// Verifies Firebase ID token (requireAuth), verifies episode permission_status, and issues short-lived (15 min) playback access.
episodePlaybackRouter.post(
  '/:id/playback-access',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const episodeId = Number(req.params.id);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ error: 'Invalid episode ID.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM anime_episodes WHERE id = ?')
      .get(episodeId) as AnimeEpisodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Episode record not found.' });
      return;
    }

    const callerIsAdmin = isAdminUser(req.user);
    if (row.permission_status !== 'verified' && !callerIsAdmin) {
      res.status(403).json({
        error:
          'This episode has not been authorized for distribution yet. Playback is restricted until an administrator verifies distribution rights.',
        code: 'episode_not_verified',
      });
      return;
    }

    const callerUid = req.firebaseUser?.uid || `user-${req.user!.id}`;
    const storageProvider: EpisodeStorageProvider =
      row.storage_provider === 'firebase_storage' ||
      row.storage_provider === 'local' ||
      row.storage_provider === 'external'
        ? row.storage_provider
        : row.upload_status === 'external_hls' || row.upload_status === 'external_mp4'
          ? 'external'
          : 'local';

    const contentType =
      row.content_type ||
      (row.video_format === 'webm'
        ? 'video/webm'
        : row.video_format === 'hls'
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp4');

    // 1. Firebase Cloud Storage private episode
    if (row.upload_status === 'uploaded' && storageProvider === 'firebase_storage') {
      if (
        !isValidCanonicalEpisodeStoragePath(
          row.storage_path,
          row.anime_id,
          row.season_number,
          row.episode_number
        )
      ) {
        res.status(400).json({ error: 'Invalid Firebase Cloud Storage episode path.' });
        return;
      }

      // First try short-lived V4 signed URL via Firebase Admin SDK
      try {
        const signed = await issueFirebaseStorageSignedReadUrl(
          row.storage_path,
          SHORT_LIVED_PLAYBACK_TTL_SECONDS
        );
        res.json({
          episodeId: row.id,
          playbackUrl: signed.url,
          expiresAt: signed.expiresAt,
          ttlSeconds: SHORT_LIVED_PLAYBACK_TTL_SECONDS,
          contentType,
          videoFormat: row.video_format || 'mp4',
          playbackEngine: 'html5_video',
          storageProvider: 'firebase_storage',
          providerName: `Firebase Cloud Storage (${(row.video_format || 'MP4').toUpperCase()})`,
        });
        return;
      } catch (signedUrlErr) {
        // Fallback: if runtime ADC can read Cloud Storage objects directly (roles/storage.objectViewer)
        // without signBlob permission, issue a 15-min UID-bound HMAC signed Range-streaming URL on our backend.
        try {
          const meta = await getFirebaseStorageFileMetadata(row.storage_path);
          if (!meta) {
            res.status(404).json({
              error: 'Episode video object was not found in Firebase Cloud Storage.',
              code: 'firebase_object_not_found',
            });
            return;
          }
          const signedStream = buildSignedEpisodePlaybackUrl(
            row.id,
            row.storage_path,
            callerUid,
            SHORT_LIVED_PLAYBACK_TTL_SECONDS
          );
          res.json({
            episodeId: row.id,
            playbackUrl: signedStream.url,
            expiresAt: signedStream.expiresAt,
            ttlSeconds: signedStream.ttlSeconds,
            contentType: meta.contentType || contentType,
            videoFormat: row.video_format || 'mp4',
            playbackEngine: 'html5_video',
            storageProvider: 'firebase_storage',
            providerName: `Firebase Cloud Storage (${(row.video_format || 'MP4').toUpperCase()})`,
          });
          return;
        } catch {
          res.status(503).json({
            error:
              'Firebase Cloud Storage playback is currently unavailable. Enable Cloud Storage for project knitted-insight-mq6d2 and grant Storage Object Viewer (plus Service Account Token Creator for V4 signed URLs) to the backend service account.',
            code: 'firebase_storage_iam_required',
          });
          return;
        }
      }
    }

    // 2. Local server-hosted private episode (15-min UID-bound HMAC signed Range-streaming URL)
    if (row.upload_status === 'uploaded' && storageProvider === 'local') {
      const safePath = resolveSafeEpisodeStoragePath(row.storage_path);
      if (!safePath || !fs.existsSync(safePath)) {
        res.status(404).json({ error: 'Episode video file is unavailable on storage.' });
        return;
      }
      const signedStream = buildSignedEpisodePlaybackUrl(
        row.id,
        row.storage_path,
        callerUid,
        SHORT_LIVED_PLAYBACK_TTL_SECONDS
      );
      res.json({
        episodeId: row.id,
        playbackUrl: signedStream.url,
        expiresAt: signedStream.expiresAt,
        ttlSeconds: signedStream.ttlSeconds,
        contentType,
        videoFormat: row.video_format || 'mp4',
        playbackEngine: 'html5_video',
        storageProvider: 'local',
        providerName: `ANIMEVERSE Hosted (${(row.video_format || 'MP4').toUpperCase()})`,
      });
      return;
    }

    // 3. Verified external HTTPS HLS / MP4
    if (row.upload_status === 'external_hls' && row.playback_url) {
      const hls = validateAuthorizedHlsUrl(row.playback_url);
      if (!hls) {
        res.status(400).json({ error: 'Invalid authorized HLS URL.' });
        return;
      }
      res.json({
        episodeId: row.id,
        playbackUrl: hls.stream_url,
        expiresAt: new Date(Date.now() + SHORT_LIVED_PLAYBACK_TTL_SECONDS * 1000).toISOString(),
        ttlSeconds: SHORT_LIVED_PLAYBACK_TTL_SECONDS,
        contentType: 'application/vnd.apple.mpegurl',
        videoFormat: 'hls',
        playbackEngine: 'hls_video',
        storageProvider: 'external',
        providerName: 'Authorized HLS Stream',
      });
      return;
    }

    if (row.upload_status === 'external_mp4' && row.playback_url) {
      const stream = validateAuthorizedStreamUrl(row.playback_url);
      if (!stream || stream.source_kind !== 'direct_video') {
        res.status(400).json({ error: 'Invalid authorized MP4/WebM URL.' });
        return;
      }
      res.json({
        episodeId: row.id,
        playbackUrl: stream.stream_url,
        expiresAt: new Date(Date.now() + SHORT_LIVED_PLAYBACK_TTL_SECONDS * 1000).toISOString(),
        ttlSeconds: SHORT_LIVED_PLAYBACK_TTL_SECONDS,
        contentType,
        videoFormat: row.video_format || 'mp4',
        playbackEngine: 'html5_video',
        storageProvider: 'external',
        providerName: `Authorized ${(row.video_format || 'MP4').toUpperCase()} Stream`,
      });
      return;
    }

    res.status(404).json({ error: 'No playable video file is attached to this episode yet.' });
  }
);

// ==================== SIGNED RANGE-STREAMING EPISODE MEDIA ROUTER (/api/media/episodes) ====================
export const episodeMediaRouter = Router();

function parseByteRange(
  rangeHeader: string | undefined,
  fileSize: number
): { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'invalid' } {
  if (!rangeHeader) return { kind: 'full' };
  const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!rangeMatch) return { kind: 'invalid' };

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
    return { kind: 'invalid' };
  }
  return { kind: 'partial', start, end };
}

episodeMediaRouter.get(
  '/:id/stream',
  optionalAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const episodeId = Number(req.params.id);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ error: 'Invalid episode media ID.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM anime_episodes WHERE id = ?')
      .get(episodeId) as AnimeEpisodeRow | undefined;

    if (!row || row.upload_status !== 'uploaded' || !row.storage_path) {
      res.status(404).json({ error: 'Episode video file not found.' });
      return;
    }

    // Strictly enforce authorization: private video files are NEVER publicly accessible without a valid short-lived UID-bound signed URL & verified status (or admin role)
    const callerIsAdmin = isAdminUser(req.user);
    const uidParam = typeof req.query.uid === 'string' ? req.query.uid : '';
    const expParam = typeof req.query.exp === 'string' ? req.query.exp : '';
    const sigParam = typeof req.query.sig === 'string' ? req.query.sig : '';

    const hasValidSignedAccess =
      row.permission_status === 'verified' &&
      verifyEpisodePlaybackSignature(row.id, row.storage_path, uidParam, expParam, sigParam);

    if (!callerIsAdmin && !hasValidSignedAccess) {
      res.status(403).json({
        error:
          'Authorization required. This video stream is private or its short-lived playback token has expired.',
      });
      return;
    }

    const storageProvider: EpisodeStorageProvider =
      row.storage_provider === 'firebase_storage' ? 'firebase_storage' : 'local';

    // A. Stream from Firebase Cloud Storage with full HTTP 206 Partial Content seeking
    if (storageProvider === 'firebase_storage') {
      try {
        const meta = await getFirebaseStorageFileMetadata(row.storage_path);
        if (!meta || meta.size <= 0) {
          res.status(404).json({ error: 'Episode video file not found in Firebase Storage.' });
          return;
        }
        const fileSize = meta.size;
        const contentType = row.content_type || meta.contentType || 'video/mp4';
        const parsedRange = parseByteRange(req.headers.range, fileSize);

        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'private, max-age=300');

        if (parsedRange.kind === 'invalid') {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.status(416).end();
          return;
        }

        if (parsedRange.kind === 'full') {
          res.setHeader('Content-Length', String(fileSize));
          res.status(200);
          openFirebaseStorageReadStream(row.storage_path).pipe(res);
          return;
        }

        const chunkSize = parsedRange.end - parsedRange.start + 1;
        res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`);
        res.setHeader('Content-Length', String(chunkSize));
        res.status(206);
        openFirebaseStorageReadStream(row.storage_path, {
          start: parsedRange.start,
          end: parsedRange.end,
        }).pipe(res);
        return;
      } catch {
        res.status(503).json({
          error: 'Unable to stream episode from Firebase Cloud Storage.',
        });
        return;
      }
    }

    // B. Stream from local organized storage with full HTTP 206 Partial Content seeking
    const safePath = resolveSafeEpisodeStoragePath(row.storage_path);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Episode video file is unavailable on storage.' });
      return;
    }

    const stat = fs.statSync(safePath);
    const fileSize = stat.size;
    const ext = path.extname(safePath).toLowerCase();
    const contentType = row.content_type || VIDEO_EXT_TO_MIME[ext] || 'video/mp4';
    const parsedRange = parseByteRange(req.headers.range, fileSize);

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'private, max-age=300');

    if (parsedRange.kind === 'invalid') {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.status(416).end();
      return;
    }

    if (parsedRange.kind === 'full') {
      res.setHeader('Content-Length', String(fileSize));
      res.status(200);
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    const chunkSize = parsedRange.end - parsedRange.start + 1;
    res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`);
    res.setHeader('Content-Length', String(chunkSize));
    res.status(206);
    fs.createReadStream(safePath, { start: parsedRange.start, end: parsedRange.end }).pipe(res);
  }
);
