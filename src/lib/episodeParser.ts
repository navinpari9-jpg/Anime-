export interface ParsedEpisodeFilename {
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string;
  videoFormat: string;
  detectedPattern: string | null;
}

const SUPPORTED_VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'ogg', 'ogv', 'm4v', 'mov']);

function cleanTitleSegment(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[._-]+/g, ' ')
    .replace(/\b(1080p|720p|480p|2160p|4k|x264|x265|hevc|h\s*264|h\s*265|aac|flac|web\s*dl|webrip|bluray|bdrip|remux|subbed|dubbed|multi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSupportedVideoFilename(filename: string): boolean {
  const parts = filename.trim().split('.');
  if (parts.length < 2) return false;
  const ext = parts[parts.length - 1].toLowerCase();
  return SUPPORTED_VIDEO_EXTENSIONS.has(ext);
}

export function getVideoExtension(filename: string): string {
  const parts = filename.trim().split('.');
  if (parts.length < 2) return 'mp4';
  return parts[parts.length - 1].toLowerCase();
}

/**
 * Automatically extracts Season number, Episode number, and optional Episode title
 * from common anime/video filenames such as:
 * - Demon-Slayer-S01E01.mp4
 * - Demon_Slayer_S02E14_Final_Battle.webm
 * - Frieren - 1x05.mp4
 * - Attack.on.Titan.Season.3.Episode.07.mp4
 * - Jujutsu_Kaisen_Ep04.mp4
 * - Episode 12 - The Turning Point.mp4
 * - 03.mp4
 */
export function parseEpisodeFilename(
  filename: string,
  defaultSeason = 1,
  fallbackEpisodeNumber = 1
): ParsedEpisodeFilename {
  const trimmed = filename.trim();
  const ext = getVideoExtension(trimmed);
  const baseName = trimmed.replace(/\.[^.]+$/, '');

  // Pattern 1: S01E02 / s1e12 / S01.E02 / S01_E02 / S01-E02 / Season.3.Episode.07
  const sxeMatch = baseName.match(/(?:^|[\s._\-\[(])s(?:eason)?[\s._\-]*(\d{1,2})[\s._\-]*e(?:p(?:isode)?)?[\s._\-]*(\d{1,4})(?:$|[\s._\-\])](.*))?/i);
  if (sxeMatch) {
    const season = Math.max(1, parseInt(sxeMatch[1], 10));
    const episode = Math.max(1, parseInt(sxeMatch[2], 10));
    const trailing = cleanTitleSegment(sxeMatch[3] || '');
    return {
      seasonNumber: season,
      episodeNumber: episode,
      episodeTitle: trailing || `Episode ${episode}`,
      videoFormat: ext,
      detectedPattern: `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`,
    };
  }

  // Pattern 2: 1x05 / 02x14
  const xMatch = baseName.match(/(?:^|[\s._\-\[(])(\d{1,2})x(\d{1,4})(?:$|[\s._\-\])](.*))?/i);
  if (xMatch) {
    const season = Math.max(1, parseInt(xMatch[1], 10));
    const episode = Math.max(1, parseInt(xMatch[2], 10));
    const trailing = cleanTitleSegment(xMatch[3] || '');
    return {
      seasonNumber: season,
      episodeNumber: episode,
      episodeTitle: trailing || `Episode ${episode}`,
      videoFormat: ext,
      detectedPattern: `${season}x${String(episode).padStart(2, '0')}`,
    };
  }

  // Pattern 3: Episode 04 / Ep04 / Ep. 4 / E04
  const epMatch = baseName.match(/(?:^|[\s._\-\[(])(?:episode|ep\.?|e)\s*[\s._\-]*(\d{1,4})(?:$|[\s._\-\])](.*))?/i);
  if (epMatch) {
    const episode = Math.max(1, parseInt(epMatch[1], 10));
    const trailing = cleanTitleSegment(epMatch[2] || '');
    return {
      seasonNumber: defaultSeason,
      episodeNumber: episode,
      episodeTitle: trailing || `Episode ${episode}`,
      videoFormat: ext,
      detectedPattern: `Ep ${episode}`,
    };
  }

  // Pattern 4: Trailing/standalone number like "Demon Slayer - 03" or "03"
  const numMatch = baseName.match(/(?:^|[\s._\-])(\d{1,4})(?:\s*[\-_]\s*(.*))?$/);
  if (numMatch) {
    const parsedNum = parseInt(numMatch[1], 10);
    // Avoid misidentifying resolutions like 720 or 1080 or years like 2024 as episode numbers
    if (parsedNum >= 1 && parsedNum <= 500 && parsedNum !== 480 && parsedNum !== 720) {
      const trailing = cleanTitleSegment(numMatch[2] || '');
      return {
        seasonNumber: defaultSeason,
        episodeNumber: parsedNum,
        episodeTitle: trailing || `Episode ${parsedNum}`,
        videoFormat: ext,
        detectedPattern: `#${parsedNum}`,
      };
    }
  }

  return {
    seasonNumber: defaultSeason,
    episodeNumber: fallbackEpisodeNumber,
    episodeTitle: `Episode ${fallbackEpisodeNumber}`,
    videoFormat: ext,
    detectedPattern: null,
  };
}
