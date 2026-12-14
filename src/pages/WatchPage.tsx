import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  Film,
  Globe,
  Info,
  MessageSquareText,
  Play,
  Radio,
  Search,
  Settings2,
  ShieldCheck,
  Star,
  Tv,
  Upload,
} from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { ErrorBanner } from '../components/Skeletons';
import { WatchPlayer, type ActivePlayerMode } from '../components/WatchPlayer';
import { useAuth } from '../context/AuthContext';
import { getAnimeBannerCandidates, getAnimePoster } from '../lib/assets';
import { api } from '../services/api';
import {
  firebaseVideoStorageService,
  localPreviewStorageService,
  serverVideoStorageService,
  type LocalPreviewRecord,
} from '../services/videoStorageService';
import type {
  AnimeWatchPayload,
  AvailabilityStatus,
  VerifiedEmbeddedSource,
  WatchHistoryEntry,
  WatchSourceType,
} from '../types/anime';

function resolveEmbedUrlForEpisode(
  source: VerifiedEmbeddedSource,
  episodeNumber: number
): string {
  if (source.sourceType === 'youtube_playlist' && source.playlistId) {
    const idx = Math.max(0, episodeNumber - 1);
    return `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(
      source.playlistId
    )}&index=${idx}&rel=0`;
  }
  return source.embedUrl;
}

function getSourceTypeBadge(source: VerifiedEmbeddedSource): string {
  if (source.storageProvider === 'firebase_storage') {
    return 'Permanent · Firebase Cloud';
  }
  if (
    source.storageProvider === 'local' ||
    source.streamUrl.startsWith('/api/media/episodes/') ||
    source.streamUrl.startsWith('/api/media/videos/')
  ) {
    return 'Uploaded Video';
  }
  switch (source.sourceType) {
    case 'owned_video':
      return source.playbackEngine === 'hls_video' ? 'Owned HLS Stream' : 'Owned Video';
    case 'licensed_video':
      return source.playbackEngine === 'hls_video' ? 'Licensed HLS Stream' : 'Licensed Video';
    case 'hls_stream':
      return 'Authorized HLS';
    case 'authorized_iframe':
      return 'Authorized Embed';
    case 'youtube_playlist':
      return 'Official Channel Embed';
    default:
      return 'Verified Episode Stream';
  }
}

function getWatchSourceType(source: VerifiedEmbeddedSource): WatchSourceType {
  switch (source.sourceType) {
    case 'owned_video':
      return 'owned_video';
    case 'licensed_video':
      return 'licensed_video';
    case 'hls_stream':
      return 'hls_stream';
    case 'authorized_iframe':
      return 'authorized_iframe';
    case 'youtube_playlist':
      return 'youtube_playlist';
    default:
      return 'provider';
  }
}

function getAvailabilityMeta(status: AvailabilityStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'available':
      return {
        label: 'Available',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      };
    case 'subscription_required':
      return {
        label: 'Subscription Required',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
      };
    case 'regional_restriction':
      return {
        label: 'Regional Restriction',
        className: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
      };
    case 'coming_soon':
      return {
        label: 'Coming Soon',
        className: 'border-purple-500/40 bg-purple-500/15 text-purple-200',
      };
    case 'unavailable':
      return {
        label: 'Unavailable',
        className: 'border-zinc-700 bg-zinc-800/80 text-zinc-400',
      };
    default:
      return {
        label: 'Official Platform',
        className: 'border-[#333] bg-[#181818] text-[#D4D4D8]',
      };
  }
}

function formatVerifiedDate(raw: string | null | undefined): string {
  if (!raw) return 'Unverified date';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    }
  }
  return trimmed;
}

function formatHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function WatchPage() {
  const { id } = useParams();
  const animeId = Number(id);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, getWatchlistEntry, upsertWatchlist, saveWatchProgress } = useAuth();

  const [payload, setPayload] = useState<AnimeWatchPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [episodeHistory, setEpisodeHistory] = useState<WatchHistoryEntry[]>([]);

  const requestedEp = Number(searchParams.get('ep')) || 0;
  const [selectedEpisodeNumber, setSelectedEpisodeNumber] = useState<number>(
    requestedEp > 0 ? requestedEp : 1
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [episodeFilter, setEpisodeFilter] = useState('');
  const [episodeRangeIndex, setEpisodeRangeIndex] = useState(0);

  const [savingProgress, setSavingProgress] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Short-lived authorized playback access state (for private Firebase Cloud Storage & server-hosted episodes)
  const [playbackAccess, setPlaybackAccess] = useState<{
    episodeId: number;
    playbackUrl: string;
    expiresAt: string;
    playbackEngine: 'html5_video' | 'hls_video';
    storageProvider: 'firebase_storage' | 'local_server';
  } | null>(null);
  const [loadingPlaybackAccess, setLoadingPlaybackAccess] = useState(false);
  const [playbackAccessError, setPlaybackAccessError] = useState<string | null>(null);
  const [playbackRetryTick, setPlaybackRetryTick] = useState(0);
  const [preferLocalPreviewFallback, setPreferLocalPreviewFallback] = useState(false);

  // Stage 1 Temporary Local Previews attached during this browser session (development/testing only)
  const [localPreviewsForAnime, setLocalPreviewsForAnime] = useState<LocalPreviewRecord[]>(() =>
    Number.isInteger(animeId) && animeId > 0
      ? localPreviewStorageService.listRecordsForAnimeSync(animeId)
      : []
  );

  useEffect(() => {
    const sync = () => {
      if (Number.isInteger(animeId) && animeId > 0) {
        setLocalPreviewsForAnime(localPreviewStorageService.listRecordsForAnimeSync(animeId));
      } else {
        setLocalPreviewsForAnime([]);
      }
    };
    sync();
    return localPreviewStorageService.subscribe(sync);
  }, [animeId]);

  const feedbackTimerRef = useRef<number | null>(null);
  const officialSectionRef = useRef<HTMLElement>(null);
  const trailerSectionRef = useRef<HTMLElement>(null);

  const isAdmin = Boolean(user && (user.role === 'admin' || user.role === 'moderator'));

  const notify = useCallback((msg: string) => {
    setFeedback(msg);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const loadWatchData = useCallback(() => {
    if (!Number.isInteger(animeId) || animeId <= 0) {
      setError('Invalid anime identifier.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    api
      .getWatchData(animeId)
      .then((res) => {
        setPayload(res);
        setEpisodeHistory(res.episode_history || []);

        const maxEp = res.episodes.length || 1;
        const urlEp = Number(searchParams.get('ep')) || 0;
        const resumeEp = res.user_progress?.episode_number || 1;
        const initialEp =
          urlEp >= 1 && urlEp <= maxEp
            ? urlEp
            : resumeEp >= 1 && resumeEp <= maxEp
              ? resumeEp
              : 1;
        setSelectedEpisodeNumber(initialEp);
        setEpisodeRangeIndex(Math.floor((initialEp - 1) / 50));
        setSelectedSourceId(null);
        setTrailerOpen(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to load watch page.');
      })
      .finally(() => setLoading(false));
  }, [animeId, user?.id]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    loadWatchData();
  }, [loadWatchData]);

  const selectEpisode = useCallback(
    (epNum: number) => {
      if (!payload) return;
      const clamped = Math.min(payload.episodes.length, Math.max(1, epNum));
      setSelectedEpisodeNumber(clamped);
      setEpisodeRangeIndex(Math.floor((clamped - 1) / 50));
      setSelectedSourceId(null);
      setPreferLocalPreviewFallback(false);
      setSearchParams({ ep: String(clamped) }, { replace: true });
    },
    [payload, setSearchParams]
  );

  const anime = payload?.anime ?? null;
  const episodes = payload?.episodes ?? [];
  const seasons = payload?.seasons ?? [];
  const recommendations = payload?.recommendations ?? [];
  const officialProviders = payload?.official_providers ?? [];
  const trailer = payload?.trailer;

  // Strictly FULL-EPISODE sources only (trailers are completely isolated in `payload.trailer`)
  const allEpisodeSources = useMemo(() => {
    const raw = payload?.verified_episode_sources ?? payload?.verified_embedded_sources ?? [];
    return raw.filter((s) => s.isFullEpisode && s.sourceType !== 'official_trailer');
  }, [payload]);

  const currentEpisode = useMemo(() => {
    return (
      episodes.find((ep) => ep.number === selectedEpisodeNumber) ??
      episodes[0] ?? {
        number: 1,
        title: 'Episode 1',
        description: '',
        thumbnail: '',
        provider_url: null,
        provider_site: null,
        duration_minutes: null,
        is_official_metadata: false,
      }
    );
  }, [episodes, selectedEpisodeNumber]);

  // All verified full-episode sources applicable to the selected episode
  const currentEpisodeSources = useMemo(() => {
    const applicable = allEpisodeSources.filter(
      (s) => s.episodeNumber === currentEpisode.number || s.episodeNumber === 0
    );
    const rank = (s: VerifiedEmbeddedSource) => {
      const isDirectOrHls = s.playbackEngine === 'html5_video' || s.playbackEngine === 'hls_video';
      if (s.episodeNumber === currentEpisode.number && isDirectOrHls) return 1;
      if (s.episodeNumber === currentEpisode.number && s.managedByAdmin) return 2;
      if (s.episodeNumber === 0 && isDirectOrHls) return 3;
      if (s.episodeNumber === 0 && s.managedByAdmin) return 4;
      if (s.isExternalChannelEmbed) return 5;
      return 6;
    };
    return [...applicable].sort((a, b) => rank(a) - rank(b));
  }, [allEpisodeSources, currentEpisode.number]);

  // Auto-select ONLY internal/admin-verified episode streams (HTML5 MP4/WebM/Ogg, HLS, or admin-approved iframe).
  // Never auto-select a YouTube trailer or redirect the user to YouTube when selecting an episode!
  const activeEpisodeSource = useMemo(() => {
    if (currentEpisodeSources.length === 0) return null;
    if (selectedSourceId) {
      const explicit = currentEpisodeSources.find((s) => s.sourceId === selectedSourceId);
      if (explicit) return explicit;
    }
    const primaryInternal = currentEpisodeSources.find((s) => !s.isExternalChannelEmbed);
    return primaryInternal ?? null;
  }, [currentEpisodeSources, selectedSourceId]);

  const activeLocalPreview = useMemo(() => {
    return (
      localPreviewsForAnime.find((rec) => rec.episodeNumber === currentEpisode.number) ?? null
    );
  }, [localPreviewsForAnime, currentEpisode.number]);

  const historyByEpisode = useMemo(() => {
    const map = new Map<number, WatchHistoryEntry>();
    for (const item of episodeHistory) {
      map.set(item.episode_number, item);
    }
    return map;
  }, [episodeHistory]);

  const currentEpisodeHistory = historyByEpisode.get(currentEpisode.number) ?? null;

  // Fetch short-lived (15-min) playback access via VideoStorageService whenever a protected uploaded episode is selected
  const managedEpisodeId =
    activeEpisodeSource?.requiresPlaybackAuth && activeEpisodeSource.managedEpisodeId
      ? activeEpisodeSource.managedEpisodeId
      : null;
  const managedStorageProvider = activeEpisodeSource?.storageProvider ?? 'local';

  useEffect(() => {
    if (!managedEpisodeId || !user) {
      setPlaybackAccess(null);
      setLoadingPlaybackAccess(false);
      setPlaybackAccessError(null);
      return;
    }

    let cancelled = false;
    setLoadingPlaybackAccess(true);
    setPlaybackAccessError(null);

    const storageAdapter =
      managedStorageProvider === 'firebase_storage'
        ? firebaseVideoStorageService
        : serverVideoStorageService;

    storageAdapter
      .getPlaybackUrl({
        episodeId: managedEpisodeId,
        animeId,
        episodeNumber: currentEpisode.number,
      })
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setPlaybackAccess(null);
          setPlaybackAccessError('Unable to authorize playback for this episode right now.');
          return;
        }
        setPlaybackAccess({
          episodeId: managedEpisodeId,
          playbackUrl: res.url,
          expiresAt: res.expiresAt || '',
          playbackEngine: res.playbackEngine,
          storageProvider:
            res.provider === 'firebase_storage' ? 'firebase_storage' : 'local_server',
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPlaybackAccess(null);
        setPlaybackAccessError(
          err instanceof Error
            ? err.message
            : 'Unable to authorize playback for this episode right now.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingPlaybackAccess(false);
      });

    return () => {
      cancelled = true;
    };
  }, [managedEpisodeId, managedStorageProvider, animeId, currentEpisode.number, user?.id, playbackRetryTick]);

  // Build ActivePlayerMode strictly for full-episode playback
  const activePlayerMode: ActivePlayerMode = useMemo(() => {
    // Development fallback: play temporary local preview when no permanent episode source exists
    // OR when the developer explicitly selects the local preview fallback.
    if ((!activeEpisodeSource || preferLocalPreviewFallback) && activeLocalPreview) {
      return {
        kind: 'html5_video',
        url: activeLocalPreview.objectUrl,
        streamFormat: 'mp4',
        label: activeLocalPreview.originalFilename,
        badge: 'Temporary Local Preview',
        sourceType: 'owned_video',
        isTemporaryLocalPreview: true,
        storageTier: 'temporary_local',
      };
    }

    if (!activeEpisodeSource) {
      const hasOptInChannel = currentEpisodeSources.some((s) => s.isExternalChannelEmbed);
      return {
        kind: 'episode_unavailable',
        reason: hasOptInChannel
          ? `No directly hosted MP4 or HLS stream is attached for Episode ${currentEpisode.number} yet. You can select the opt-in official channel embed below, attach an authorized video in Streaming Management, or view external licensed platforms.`
          : `No video is currently attached for Episode ${currentEpisode.number}. ANIMEVERSE plays authorized episode videos or temporary local previews attached in Streaming Management—users are never redirected to YouTube for full episodes.`,
      };
    }

    const badge = getSourceTypeBadge(activeEpisodeSource);
    const watchSourceType = getWatchSourceType(activeEpisodeSource);
    const storageTier =
      activeEpisodeSource.storageProvider === 'firebase_storage'
        ? ('permanent_firebase' as const)
        : ('permanent_server' as const);

    // Private uploaded episode: require Firebase Auth and request short-lived server-verified playback access
    if (activeEpisodeSource.requiresPlaybackAuth && activeEpisodeSource.managedEpisodeId) {
      if (!user) {
        const nextUrl = encodeURIComponent(
          `/watch/${anime?.mal_id ?? animeId}?ep=${currentEpisode.number}`
        );
        return {
          kind: 'auth_required',
          loginUrl: `/login?next=${nextUrl}`,
          providerLabel: activeEpisodeSource.providerName,
        };
      }
      if (loadingPlaybackAccess) {
        return {
          kind: 'loading_access',
          providerLabel: activeEpisodeSource.providerName,
        };
      }
      if (playbackAccessError) {
        return {
          kind: 'access_error',
          message: playbackAccessError,
          onRetry: () => setPlaybackRetryTick((n) => n + 1),
        };
      }
      if (playbackAccess && playbackAccess.episodeId === activeEpisodeSource.managedEpisodeId) {
        return {
          kind: 'html5_video',
          url: playbackAccess.playbackUrl,
          streamFormat: playbackAccess.playbackEngine === 'hls_video' ? 'hls' : 'mp4',
          label: activeEpisodeSource.providerName,
          badge,
          region: activeEpisodeSource.region,
          sourceType: watchSourceType,
          storageTier:
            playbackAccess.storageProvider === 'firebase_storage'
              ? 'permanent_firebase'
              : storageTier,
          accessExpiresAt: playbackAccess.expiresAt,
        };
      }
      return {
        kind: 'loading_access',
        providerLabel: activeEpisodeSource.providerName,
      };
    }

    if (
      activeEpisodeSource.playbackEngine === 'html5_video' ||
      activeEpisodeSource.playbackEngine === 'hls_video'
    ) {
      return {
        kind: 'html5_video',
        url: activeEpisodeSource.streamUrl,
        streamFormat: activeEpisodeSource.playbackEngine === 'hls_video' ? 'hls' : 'mp4',
        label: activeEpisodeSource.providerName,
        badge,
        region: activeEpisodeSource.region,
        sourceType: watchSourceType,
      };
    }

    const embedUrl = resolveEmbedUrlForEpisode(activeEpisodeSource, currentEpisode.number);
    return {
      kind: 'authorized_embed',
      embedUrl,
      watchUrl: activeEpisodeSource.officialUrl || null,
      label: `${activeEpisodeSource.providerName} · Episode ${currentEpisode.number}`,
      badge,
      region: activeEpisodeSource.region,
      sourceType: watchSourceType,
      notice: activeEpisodeSource.isExternalChannelEmbed
        ? 'Playing an opt-in official licensed YouTube channel embed. Regional licensing rules apply.'
        : 'Playing an administrator-verified authorized episode iframe embed.',
    };
  }, [
    activeEpisodeSource,
    activeLocalPreview,
    preferLocalPreviewFallback,
    currentEpisodeSources,
    currentEpisode.number,
    user,
    anime?.mal_id,
    animeId,
    loadingPlaybackAccess,
    playbackAccessError,
    playbackAccess,
  ]);

  const supportsLiveProgress = Boolean(activeEpisodeSource?.supportsProgressTracking);

  const activeSourceMeta = useMemo((): { type: WatchSourceType; label: string } => {
    if (activePlayerMode.kind === 'html5_video') {
      return { type: activePlayerMode.sourceType, label: activePlayerMode.label };
    }
    if (activePlayerMode.kind === 'authorized_embed') {
      return { type: activePlayerMode.sourceType, label: activePlayerMode.label };
    }
    return {
      type: 'provider',
      label:
        currentEpisode.provider_site ||
        officialProviders[0]?.providerName ||
        'External Platform',
    };
  }, [activePlayerMode, currentEpisode.provider_site, officialProviders]);

  const persistProgress = useCallback(
    async (opts: {
      episodeNumber?: number;
      episodeTitle?: string;
      positionSeconds?: number;
      durationSeconds?: number;
      progressPercent: number;
      completed?: boolean;
      sourceType?: WatchSourceType;
      sourceLabel?: string;
      silent?: boolean;
    }) => {
      if (!user || !anime) return;
      const targetEpNum = opts.episodeNumber ?? currentEpisode.number;
      const targetEp = episodes.find((e) => e.number === targetEpNum) ?? currentEpisode;

      if (!opts.silent) setSavingProgress(true);
      try {
        await saveWatchProgress({
          mal_id: anime.mal_id,
          anime_title: anime.title,
          poster_url: getAnimePoster(anime),
          season_label: anime.season
            ? `${anime.season.charAt(0).toUpperCase() + anime.season.slice(1)} ${anime.year || ''}`.trim()
            : anime.type || 'Season 1',
          episode_number: targetEpNum,
          episode_title: opts.episodeTitle ?? targetEp.title,
          episodes_total: anime.episodes || episodes.length || 0,
          position_seconds: opts.positionSeconds ?? 0,
          duration_seconds:
            opts.durationSeconds ??
            (targetEp.duration_minutes ? targetEp.duration_minutes * 60 : 1440),
          progress_percent: opts.progressPercent,
          completed: opts.completed ?? opts.progressPercent >= 95,
          source_type: opts.sourceType ?? activeSourceMeta.type,
          source_label: opts.sourceLabel ?? activeSourceMeta.label,
          sync_watchlist: true,
        });

        setEpisodeHistory((prev) => {
          const nextEntry: WatchHistoryEntry = {
            id: prev.find((i) => i.episode_number === targetEpNum)?.id ?? Date.now(),
            user_id: user.id,
            mal_id: anime.mal_id,
            anime_title: anime.title,
            poster_url: getAnimePoster(anime),
            episode_number: targetEpNum,
            episode_title: opts.episodeTitle ?? targetEp.title,
            position_seconds: opts.positionSeconds ?? 0,
            duration_seconds:
              opts.durationSeconds ??
              (targetEp.duration_minutes ? targetEp.duration_minutes * 60 : 1440),
            progress_percent: opts.completed ? 100 : opts.progressPercent,
            completed: Boolean(opts.completed || opts.progressPercent >= 95),
            source_type: opts.sourceType ?? activeSourceMeta.type,
            source_label: opts.sourceLabel ?? activeSourceMeta.label,
            watched_at: new Date().toISOString(),
          };
          const filtered = prev.filter((i) => i.episode_number !== targetEpNum);
          return [...filtered, nextEntry].sort((a, b) => a.episode_number - b.episode_number);
        });

        if (!opts.silent) {
          notify(
            opts.completed || opts.progressPercent >= 95
              ? `Marked Episode ${targetEpNum} as watched`
              : `Saved progress (${opts.progressPercent}%) for Episode ${targetEpNum}`
          );
        }
      } catch (err) {
        if (!opts.silent) {
          notify(err instanceof Error ? err.message : 'Unable to save watch progress.');
        }
      } finally {
        if (!opts.silent) setSavingProgress(false);
      }
    },
    [user, anime, currentEpisode, episodes, saveWatchProgress, activeSourceMeta, notify]
  );

  const handleWatchlistToggle = async () => {
    if (!anime) return;
    if (!user) {
      navigate(
        `/login?next=${encodeURIComponent(`/watch/${anime.mal_id}?ep=${currentEpisode.number}`)}`
      );
      return;
    }
    const existing = getWatchlistEntry(anime.mal_id);
    try {
      await upsertWatchlist({
        mal_id: anime.mal_id,
        title: anime.title,
        image_url: getAnimePoster(anime),
        episodes_total: anime.episodes || episodes.length || 0,
        episodes_watched: existing?.episodes_watched ?? 0,
        status: existing ? existing.status : 'watching',
        year: anime.year || null,
        genres: (anime.genres || []).map((g) => g.name),
      });
      notify(existing ? `Saved in ${existing.status.replace('_', ' ')}` : 'Added to Currently Watching');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update watchlist.');
    }
  };

  const openPromotionalTrailer = useCallback(() => {
    setTrailerOpen(true);
    window.setTimeout(() => {
      trailerSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, []);

  const scrollToOfficialPlatforms = useCallback(() => {
    officialSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // Episode ranges for long series (chunks of 50)
  const episodeRanges = useMemo(() => {
    const ranges: Array<{ label: string; start: number; end: number }> = [];
    const total = episodes.length;
    for (let start = 1; start <= total; start += 50) {
      const end = Math.min(total, start + 49);
      ranges.push({ label: `${start}–${end}`, start, end });
    }
    return ranges;
  }, [episodes.length]);

  const visibleEpisodes = useMemo(() => {
    const q = episodeFilter.trim().toLowerCase();
    if (q) {
      return episodes.filter(
        (ep) => String(ep.number).includes(q) || ep.title.toLowerCase().includes(q)
      );
    }
    const range = episodeRanges[episodeRangeIndex];
    if (!range) return episodes;
    return episodes.filter((ep) => ep.number >= range.start && ep.number <= range.end);
  }, [episodes, episodeFilter, episodeRanges, episodeRangeIndex]);

  // Badge lookup for which episodes have internal playable streams (MP4/HLS/authorized embed)
  const internalStreamBadgeByEp = useMemo(() => {
    const map = new Map<number, string>();
    const hasSeriesWideInternal = allEpisodeSources.find(
      (s) => s.episodeNumber === 0 && !s.isExternalChannelEmbed
    );
    for (const s of allEpisodeSources) {
      if (s.episodeNumber > 0 && !s.isExternalChannelEmbed) {
        map.set(
          s.episodeNumber,
          s.playbackEngine === 'hls_video'
            ? 'HLS'
            : s.playbackEngine === 'html5_video'
              ? 'MP4'
              : 'Playable'
        );
      }
    }
    for (const preview of localPreviewsForAnime) {
      if (!map.has(preview.episodeNumber)) {
        map.set(preview.episodeNumber, 'Local Preview');
      }
    }
    return {
      get: (epNum: number): string | null => {
        const specific = map.get(epNum);
        if (specific) return specific;
        if (hasSeriesWideInternal) {
          return hasSeriesWideInternal.playbackEngine === 'hls_video'
            ? 'HLS'
            : hasSeriesWideInternal.playbackEngine === 'html5_video'
              ? 'MP4'
              : 'Playable';
        }
        return null;
      },
    };
  }, [allEpisodeSources, localPreviewsForAnime]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10 animate-pulse">
        <div className="h-8 w-56 rounded bg-[#151515]" />
        <div className="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-8 space-y-4">
            <div className="aspect-video w-full rounded-lg bg-[#141414]" />
            <div className="h-16 w-full rounded-lg bg-[#121212]" />
            <div className="h-44 w-full rounded-lg bg-[#111111]" />
          </div>
          <div className="lg:col-span-4 space-y-3">
            <div className="h-12 w-full rounded-lg bg-[#141414]" />
            <div className="h-[460px] w-full rounded-lg bg-[#111111]" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !anime) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <ErrorBanner message={error || 'Anime watch page unavailable.'} onRetry={loadWatchData} />
      </div>
    );
  }

  const savedWatchlist = getWatchlistEntry(anime.mal_id);
  const posterUrl = getAnimePoster(anime);
  const bannerCandidates = getAnimeBannerCandidates(anime);
  const hasPrevEpisode = currentEpisode.number > 1;
  const hasNextEpisode = currentEpisode.number < episodes.length;
  const watchedCount = episodeHistory.filter((h) => h.completed).length;

  return (
    <div className="min-h-screen bg-[#080808] pb-20">
      {/* Top Watch Context Bar */}
      <div className="border-b border-[#1f1f1f] bg-[#0c0c0c]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-10">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to={`/anime/${anime.mal_id}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Anime Details</span>
            </Link>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold text-white sm:text-base">
                {anime.title}
              </p>
              <p className="truncate font-mono text-[11px] text-[#A1A1AA]">
                Episode {currentEpisode.number} of {episodes.length} · {currentEpisode.title}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && (
              <Link
                to={`/admin/streaming/bulk?animeId=${anime.mal_id}`}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#E50914]/50 bg-[#E50914]/12 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#E50914] hover:text-white transition-colors"
              >
                <Upload className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Bulk Upload Episodes</span>
              </Link>
            )}

            <button
              type="button"
              onClick={handleWatchlistToggle}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors cursor-pointer ${
                savedWatchlist
                  ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                  : 'border-[#252525] bg-[#111111] text-[#D4D4D8] hover:border-[#404040] hover:text-white'
              }`}
            >
              {savedWatchlist ? (
                <BookmarkCheck className="h-3.5 w-3.5 text-[#E50914]" />
              ) : (
                <Bookmark className="h-3.5 w-3.5" />
              )}
              <span>{savedWatchlist ? 'In Watchlist' : 'Watchlist'}</span>
            </button>

            <Link
              to={`/ai?title=${encodeURIComponent(anime.title)}`}
              className="hidden sm:inline-flex h-9 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914]/60 hover:text-white transition-colors"
            >
              <MessageSquareText className="h-3.5 w-3.5 text-[#E50914]" />
              <span>Ask AI</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Main Theater Layout */}
      <div className="mx-auto max-w-[1440px] px-4 pt-6 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* LEFT 8 COLS: Large Internal HTML5 Episode Player + Controls + Episode Info + Separate Trailer + External Platforms */}
          <div className="lg:col-span-8 space-y-6">
            {/* Large Internal HTML5 Episode Player */}
            <WatchPlayer
              mode={activePlayerMode}
              animeId={anime.mal_id}
              animeTitle={anime.title}
              episode={currentEpisode}
              posterUrl={posterUrl}
              bannerCandidates={bannerCandidates}
              initialPositionSeconds={
                supportsLiveProgress ? (currentEpisodeHistory?.position_seconds ?? 0) : 0
              }
              officialProviders={officialProviders}
              hasTrailer={Boolean(trailer?.available && trailer.embed_url)}
              canManageSources={isAdmin}
              onProgressTick={
                supportsLiveProgress
                  ? (stats) => {
                      if (!user) return;
                      persistProgress({
                        positionSeconds: stats.positionSeconds,
                        durationSeconds: stats.durationSeconds,
                        progressPercent: stats.progressPercent,
                        completed: stats.completed,
                        silent: true,
                      });
                    }
                  : undefined
              }
              onEpisodeEnded={() => {
                if (user && supportsLiveProgress) {
                  notify(
                    hasNextEpisode
                      ? `Finished Episode ${currentEpisode.number}. Click Next Episode to continue.`
                      : `Completed Episode ${currentEpisode.number}!`
                  );
                }
              }}
              onOpenTrailer={openPromotionalTrailer}
              onJumpToOfficialPlatforms={scrollToOfficialPlatforms}
            />

            {/* Episode Controls, Authorized Source Selector & Continue Watching */}
            <div className="rounded-lg border border-[#252525] bg-[#111111] p-4 space-y-4">
              {/* Row 1: Prev / Next + Watch Progress */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!hasPrevEpisode}
                    onClick={() => selectEpisode(currentEpisode.number - 1)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#080808] px-3.5 text-xs font-medium text-white transition-colors hover:border-[#E50914] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>Previous Episode</span>
                  </button>

                  <button
                    type="button"
                    disabled={!hasNextEpisode}
                    onClick={() => selectEpisode(currentEpisode.number + 1)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#E50914] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#B20710] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <span>Next Episode</span>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>

                {/* Signed-in Continue Watching Controls */}
                {user ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingProgress}
                      onClick={() =>
                        persistProgress({
                          progressPercent: 100,
                          completed: true,
                        })
                      }
                      className={`inline-flex h-10 items-center gap-1.5 rounded-md border px-3.5 text-xs font-medium transition-colors cursor-pointer ${
                        currentEpisodeHistory?.completed
                          ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                          : 'border-[#252525] bg-[#080808] text-[#D4D4D8] hover:border-[#E50914] hover:text-white'
                      }`}
                    >
                      <CheckCircle2 className="h-4 w-4 text-[#E50914]" />
                      <span>
                        {currentEpisodeHistory?.completed
                          ? `Ep ${currentEpisode.number} Watched`
                          : `Mark Ep ${currentEpisode.number} Watched`}
                      </span>
                    </button>

                    {!supportsLiveProgress && (
                      <button
                        type="button"
                        disabled={savingProgress}
                        onClick={() =>
                          persistProgress({
                            progressPercent: Math.min(
                              90,
                              Math.max(25, (currentEpisodeHistory?.progress_percent ?? 0) + 25)
                            ),
                            completed: false,
                          })
                        }
                        className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs font-medium text-[#A1A1AA] hover:border-[#404040] hover:text-white transition-colors cursor-pointer"
                        title="Save episode progress to Continue Watching"
                      >
                        <Clock className="h-3.5 w-3.5" />
                        <span>
                          {currentEpisodeHistory && currentEpisodeHistory.progress_percent > 0
                            ? `Progress: ${currentEpisodeHistory.progress_percent}%`
                            : 'Log Progress'}
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  <Link
                    to={`/login?next=${encodeURIComponent(
                      `/watch/${anime.mal_id}?ep=${currentEpisode.number}`
                    )}`}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#080808] px-3.5 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
                  >
                    <Clock className="h-3.5 w-3.5 text-[#E50914]" />
                    <span>Sign in to save Continue Watching</span>
                  </Link>
                )}
              </div>

              {/* Row 2: Authorized Full-Episode Stream Sources Selector */}
              {currentEpisodeSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[#1f1f1f] pt-3.5">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#71717A] mr-1">
                    Episode Sources:
                  </span>
                  {currentEpisodeSources.map((src) => {
                    const isSelected = activeEpisodeSource?.sourceId === src.sourceId;
                    const isHls = src.playbackEngine === 'hls_video';
                    const isHtml5 = src.playbackEngine === 'html5_video';
                    return (
                      <button
                        key={src.sourceId}
                        type="button"
                        onClick={() => setSelectedSourceId(src.sourceId)}
                        className={`inline-flex h-8 items-center gap-1.5 rounded border px-3 text-xs font-medium transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#E50914] bg-[#E50914] text-white'
                            : 'border-[#252525] bg-[#080808] text-[#D4D4D8] hover:border-[#404040] hover:text-white'
                        }`}
                      >
                        {isHls ? (
                          <Radio className="h-3.5 w-3.5" />
                        ) : isHtml5 ? (
                          <ShieldCheck className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {src.providerName}
                          {isHls ? ' (HLS)' : isHtml5 ? ' (MP4/Video)' : ''}
                          {src.isExternalChannelEmbed ? ' · Opt-In Embed' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Permanent Firebase Cloud Storage Playback Indicator */}
              {activePlayerMode.kind === 'html5_video' &&
                activePlayerMode.storageTier === 'permanent_firebase' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      <span>
                        <strong>Permanent Cloud Upload (Firebase Storage):</strong> Playing via
                        short-lived authorized access. Continue Watching progress saves
                        automatically.
                      </span>
                    </span>
                    {activeLocalPreview && (
                      <button
                        type="button"
                        onClick={() => setPreferLocalPreviewFallback(true)}
                        className="rounded border border-emerald-400/40 bg-black/40 px-2.5 py-1 text-[11px] font-medium text-white hover:border-amber-400 transition-colors cursor-pointer"
                      >
                        Switch to Dev Local Preview
                      </button>
                    )}
                  </div>
                )}

              {/* Offer Dev Local Preview Fallback when Permanent Cloud Access is Unavailable */}
              {activePlayerMode.kind === 'access_error' && activeLocalPreview && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span>
                    A temporary local preview (<code className="text-white">{activeLocalPreview.originalFilename}</code>) is attached for this episode in your browser session.
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreferLocalPreviewFallback(true)}
                    className="rounded border border-amber-400/50 bg-[#E50914] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B20710] transition-colors cursor-pointer"
                  >
                    Play Temporary Local Preview
                  </button>
                </div>
              )}

              {/* Temporary Local Preview Notice + Revoke Control */}
              {activePlayerMode.kind === 'html5_video' &&
                activePlayerMode.isTemporaryLocalPreview &&
                activeLocalPreview && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <span>
                      <strong>Temporary Local Preview (Dev Fallback):</strong> Playing{' '}
                      <code className="text-white">{activeLocalPreview.originalFilename}</code> from
                      this browser session only. Not permanently uploaded to Firebase Cloud Storage.
                    </span>
                    <div className="flex items-center gap-2">
                      {activeEpisodeSource && preferLocalPreviewFallback && (
                        <button
                          type="button"
                          onClick={() => setPreferLocalPreviewFallback(false)}
                          className="rounded border border-emerald-400/50 bg-black/50 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-600 hover:text-white transition-colors cursor-pointer"
                        >
                          Use Permanent Cloud Stream
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setPreferLocalPreviewFallback(false);
                          localPreviewStorageService.deleteVideo({
                            localPreviewKey: activeLocalPreview.key,
                          });
                        }}
                        className="rounded border border-amber-400/50 bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#E50914] hover:bg-[#E50914] transition-colors cursor-pointer"
                      >
                        Revoke Local Preview
                      </button>
                    </div>
                  </div>
                )}

              {/* Honest Progress Tracking Notice */}
              <div className="flex items-start gap-2 rounded-md border border-[#1f1f1f] bg-[#0b0b0b] px-3 py-2 text-[11px] text-[#A1A1AA]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E50914]" />
                <span>
                  {activePlayerMode.kind === 'html5_video' &&
                  activePlayerMode.isTemporaryLocalPreview
                    ? 'Temporary local previews run locally in your browser for development & testing. Permanent playback requires attaching a server-hosted or cloud-stored video.'
                    : supportsLiveProgress
                      ? 'Internal HTML5 playback automatically saves your exact timestamp and syncs Continue Watching.'
                      : activeEpisodeSource
                        ? 'Cross-origin embedded players do not report live playback seconds. Use “Mark Ep Watched” or “Log Progress” to update Continue Watching.'
                        : 'Attach an authorized video or temporary local preview in Admin → Streaming Management to play episodes directly inside ANIMEVERSE.'}
                </span>
              </div>

              {feedback && <p className="text-xs font-medium text-[#E50914]">{feedback}</p>}
            </div>

            {/* Current Episode Details */}
            <section className="rounded-lg border border-[#252525] bg-[#111111] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E50914]">
                    Episode {currentEpisode.number}
                    {currentEpisode.duration_minutes
                      ? ` · ${currentEpisode.duration_minutes} min`
                      : ''}
                    {activeEpisodeSource ? ` · ${getSourceTypeBadge(activeEpisodeSource)}` : ''}
                  </p>
                  <h2 className="mt-1 font-display text-lg font-bold text-white sm:text-xl">
                    {currentEpisode.title}
                  </h2>
                </div>

                {isAdmin && (
                  <Link
                    to={`/admin/streaming?animeId=${anime.mal_id}&ep=${currentEpisode.number}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2a2a2a] bg-[#080808] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors shrink-0"
                  >
                    <Settings2 className="h-3.5 w-3.5 text-[#E50914]" />
                    <span>Configure Ep {currentEpisode.number} Source</span>
                  </Link>
                )}
              </div>

              <p className="mt-3 text-sm leading-relaxed text-[#D4D4D8]">
                {currentEpisode.description ||
                  `Episode ${currentEpisode.number} of ${anime.title}.`}
              </p>
            </section>

            {/* STRICTLY SEPARATE PROMOTIONAL TRAILER (Preview Only — Never Substituted for Episodes) */}
            {trailer?.available && trailer.embed_url && (
              <section
                ref={trailerSectionRef}
                className="overflow-hidden rounded-lg border border-[#252525] bg-[#111111]"
              >
                <button
                  type="button"
                  onClick={() => setTrailerOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left hover:bg-[#161616] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#E50914]/40 bg-[#E50914]/15 text-[#E50914]">
                      <Film className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-sm font-bold text-white sm:text-base">
                          Official Promotional Trailer
                        </h3>
                        <span className="rounded border border-[#333] bg-[#0a0a0a] px-2 py-0.5 font-mono text-[10px] uppercase text-[#A1A1AA]">
                          Preview Only · Not a Full Episode
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#A1A1AA]">
                        Optional promotional preview ({trailer.site || 'Official Video'}). Separate
                        from episode playback above.
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#D4D4D8] shrink-0">
                    <span>{trailerOpen ? 'Hide' : 'Show'}</span>
                    {trailerOpen ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </span>
                </button>

                {trailerOpen && (
                  <div className="border-t border-[#1f1f1f] bg-black p-4">
                    <div className="aspect-video w-full overflow-hidden rounded-md border border-[#252525] bg-black">
                      <iframe
                        src={trailer.embed_url}
                        title={`${anime.title} — Official Promotional Trailer`}
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                        allowFullScreen
                        referrerPolicy="strict-origin-when-cross-origin"
                        className="h-full w-full border-0"
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* SECONDARY: External Official Platforms (Reference Only — Never Auto-Redirects) */}
            <section
              id="official-platforms"
              ref={officialSectionRef}
              className="rounded-lg border border-[#252525] bg-[#111111] p-5"
            >
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#A1A1AA]">
                  External Reference
                </p>
                <h2 className="mt-0.5 font-display text-lg font-bold text-white">
                  External Licensed Platforms
                </h2>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  If an episode is not directly hosted inside ANIMEVERSE, you may optionally visit
                  verified licensed platforms below (opens in a new tab only when clicked).
                </p>
              </div>

              {officialProviders.length > 0 ? (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {officialProviders.map((provider) => {
                    const statusMeta = getAvailabilityMeta(provider.availabilityStatus);
                    const providerLabel = provider.providerName || provider.site;
                    const viewingUrl = provider.officialUrl || provider.url;
                    const websiteUrl = provider.officialWebsiteUrl || viewingUrl;

                    return (
                      <article
                        key={provider.id}
                        className="flex flex-col justify-between gap-3 rounded-md border border-[#252525] bg-[#0b0b0b] p-4 transition-colors hover:border-[#404040]"
                      >
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="font-display text-sm font-bold text-white">
                              {providerLabel}
                            </h3>
                            <span
                              className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[10px] font-medium ${statusMeta.className}`}
                            >
                              {statusMeta.label}
                            </span>
                          </div>

                          <div className="space-y-1 text-xs text-[#A1A1AA]">
                            <div className="flex items-center gap-1.5">
                              <Globe className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />
                              <span>Region: {provider.region || 'Global'}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <CalendarCheck className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />
                              <span>Last verified: {formatVerifiedDate(provider.verifiedAt)}</span>
                            </div>
                            <div className="flex items-center gap-1.5 truncate">
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />
                              <a
                                href={websiteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="truncate text-[#D4D4D8] hover:text-[#E50914] hover:underline"
                              >
                                {formatHostname(websiteUrl)}
                              </a>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-end border-t border-[#1c1c1c] pt-3">
                          <a
                            href={viewingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#333] bg-[#141414] px-3 text-xs font-medium text-white hover:border-[#E50914] hover:text-[#E50914] transition-colors whitespace-nowrap"
                          >
                            <span>Open {providerLabel}</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-4 rounded-md border border-[#222] bg-[#0b0b0b] p-4 text-xs text-[#A1A1AA]">
                  Official viewing information is currently unavailable.
                </div>
              )}
            </section>

            {/* Anime Poster & Synopsis Block */}
            <section className="rounded-lg border border-[#252525] bg-[#111111] p-5">
              <div className="flex flex-col gap-5 sm:flex-row">
                <Link
                  to={`/anime/${anime.mal_id}`}
                  className="block aspect-[2/3] w-28 shrink-0 self-start overflow-hidden rounded-md border border-[#252525] bg-[#181818]"
                >
                  <AnimePoster anime={anime} alt={anime.title} title={anime.title} compact />
                </Link>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#A1A1AA]">
                    {typeof anime.score === 'number' && (
                      <span className="inline-flex items-center gap-1 font-mono font-bold text-white tabular-nums">
                        <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                        {anime.score.toFixed(2)}
                      </span>
                    )}
                    {anime.year && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{anime.year}</span>
                      </>
                    )}
                    {anime.status && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{anime.status}</span>
                      </>
                    )}
                    {anime.duration && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{anime.duration}</span>
                      </>
                    )}
                  </div>

                  <h1 className="mt-2 font-display text-2xl font-bold text-white">{anime.title}</h1>
                  {anime.title_japanese && (
                    <p className="mt-0.5 font-mono text-xs text-[#71717A]">
                      {anime.title_japanese}
                    </p>
                  )}

                  {anime.genres && anime.genres.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#D4D4D8]">
                      {anime.genres.map((g, i) => (
                        <span key={g.mal_id} className="inline-flex items-center gap-2">
                          <Link
                            to={`/discover?genre=${g.mal_id}`}
                            className="hover:text-[#E50914] transition-colors"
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

                  <p className="mt-3 text-sm leading-relaxed text-[#D4D4D8] whitespace-pre-line">
                    {anime.synopsis || 'No synopsis available for this anime yet.'}
                  </p>
                </div>
              </div>
            </section>
          </div>

          {/* RIGHT 4 COLS: Season Selector + Complete Episode List */}
          <aside className="lg:col-span-4 space-y-5">
            {seasons.length > 1 && (
              <div className="rounded-lg border border-[#252525] bg-[#111111] p-4">
                <label
                  htmlFor="season-selector"
                  className="block font-mono text-[11px] uppercase tracking-[0.14em] text-[#E50914]"
                >
                  Season & Franchise
                </label>
                <select
                  id="season-selector"
                  value={anime.mal_id}
                  onChange={(e) => {
                    const nextMalId = Number(e.target.value);
                    if (nextMalId && nextMalId !== anime.mal_id) {
                      navigate(`/watch/${nextMalId}`);
                    }
                  }}
                  className="mt-2 h-11 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                >
                  {seasons.map((s) => (
                    <option key={s.mal_id} value={s.mal_id}>
                      [{s.relation}] {s.title}
                      {s.episodes ? ` (${s.episodes} eps)` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Complete Episode List Panel */}
            <div className="flex flex-col overflow-hidden rounded-lg border border-[#252525] bg-[#111111]">
              <div className="border-b border-[#1f1f1f] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-bold text-white">
                      Episodes ({episodes.length})
                    </h2>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                      <span>
                        {
                          episodes.filter(
                            (ep) =>
                              Boolean(ep.has_playable_video) ||
                              Boolean(internalStreamBadgeByEp.get(ep.number))
                          ).length
                        }{' '}
                        / {episodes.length} playable
                      </span>
                      {user && watchedCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{watchedCount} watched</span>
                        </>
                      )}
                    </div>
                  </div>

                  {episodeRanges.length > 1 && (
                    <select
                      aria-label="Episode range"
                      value={episodeRangeIndex}
                      onChange={(e) => {
                        setEpisodeFilter('');
                        setEpisodeRangeIndex(Number(e.target.value));
                      }}
                      className="h-8 rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                    >
                      {episodeRanges.map((r, idx) => (
                        <option key={r.label} value={idx}>
                          Ep {r.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {episodes.length > 10 && (
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#71717A]" />
                    <input
                      type="text"
                      value={episodeFilter}
                      onChange={(e) => setEpisodeFilter(e.target.value)}
                      placeholder="Filter by episode number or title..."
                      className="h-9 w-full rounded-md border border-[#252525] bg-[#080808] pl-8 pr-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="max-h-[680px] divide-y divide-[#1a1a1a] overflow-y-auto">
                {visibleEpisodes.map((ep) => {
                  const isActive = ep.number === currentEpisode.number;
                  const epHist = historyByEpisode.get(ep.number);
                  const streamBadge = internalStreamBadgeByEp.get(ep.number);

                  return (
                    <button
                      key={ep.number}
                      type="button"
                      onClick={() => selectEpisode(ep.number)}
                      className={`group flex w-full items-center gap-3 p-3 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#E50914]/15 border-l-2 border-l-[#E50914]'
                          : 'hover:bg-[#171717]'
                      }`}
                    >
                      <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded border border-[#252525] bg-[#181818]">
                        {ep.thumbnail ? (
                          <AnimePoster
                            src={ep.thumbnail}
                            alt={`Episode ${ep.number}`}
                            title={`Ep ${ep.number}`}
                            compact
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#141414] font-mono text-sm font-bold text-[#71717A]">
                            EP {ep.number}
                          </div>
                        )}

                        <span className="absolute bottom-1 left-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white tabular-nums">
                          {ep.number}
                        </span>

                        {epHist && epHist.progress_percent > 0 && (
                          <div className="absolute inset-x-0 bottom-0 h-1 bg-black/70">
                            <div
                              className="h-full bg-[#E50914]"
                              style={{ width: `${epHist.progress_percent}%` }}
                            />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p
                            className={`truncate text-xs font-semibold ${
                              isActive
                                ? 'text-white'
                                : 'text-[#E4E4E7] group-hover:text-white'
                            }`}
                          >
                            {ep.title}
                          </p>
                          {epHist?.completed && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[#E50914]" />
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[#A1A1AA]">
                          {streamBadge ? (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                              {ep.upload_status === 'uploaded'
                                ? `UPLOADED · ${(ep.video_format || streamBadge).toUpperCase()}`
                                : ep.upload_status === 'external_hls'
                                  ? 'UPLOADED · HLS'
                                  : ep.upload_status === 'external_mp4'
                                    ? `UPLOADED · ${(ep.video_format || 'MP4').toUpperCase()}`
                                    : `IN-APP · ${streamBadge}`}
                            </span>
                          ) : ep.upload_status === 'awaiting_video' ? (
                            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-medium text-amber-200">
                              Awaiting Video
                            </span>
                          ) : ep.upload_status === 'failed' ? (
                            <span className="rounded border border-[#E50914]/40 bg-[#E50914]/15 px-1.5 py-0.5 text-[9px] font-medium text-[#FCA5A5]">
                              Upload Failed
                            </span>
                          ) : (
                            <span className="text-[#71717A]">No video uploaded</span>
                          )}
                          {ep.duration_minutes && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{ep.duration_minutes} min</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}

                {visibleEpisodes.length === 0 && (
                  <p className="p-6 text-center text-xs text-[#A1A1AA]">
                    No episodes match “{episodeFilter}”.
                  </p>
                )}
              </div>
            </div>
          </aside>
        </div>

        {/* Related Anime Recommendations Rail */}
        {recommendations.length > 0 && (
          <section className="mt-12 border-t border-[#1f1f1f] pt-10">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E50914]">
                  Up Next
                </p>
                <h2 className="mt-1 font-display text-2xl font-bold text-white">
                  Related Anime Recommendations
                </h2>
              </div>
              <Link
                to="/discover"
                className="text-xs font-medium text-[#A1A1AA] hover:text-[#E50914] transition-colors"
              >
                Explore Catalog →
              </Link>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {recommendations.slice(0, 12).map((rec) => (
                <article
                  key={rec.entry.mal_id}
                  className="group flex flex-col overflow-hidden rounded-md border border-[#222] bg-[#111111] transition-colors hover:border-[#E50914]/70"
                >
                  <Link
                    to={`/watch/${rec.entry.mal_id}`}
                    className="relative block aspect-[2/3] w-full overflow-hidden bg-[#181818]"
                  >
                    <AnimePoster
                      anime={rec.entry}
                      alt={rec.entry.title}
                      title={rec.entry.title}
                      compact
                      imgClassName="transition-transform duration-300 group-hover:scale-105"
                    />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E50914] px-3 py-1.5 text-xs font-semibold text-white">
                        <Play className="h-3.5 w-3.5 fill-white" />
                        Watch
                      </span>
                    </div>
                  </Link>
                  <div className="flex flex-1 flex-col justify-between p-2.5">
                    <Link
                      to={`/watch/${rec.entry.mal_id}`}
                      className="line-clamp-2 font-display text-xs font-semibold text-white group-hover:text-[#E50914] transition-colors"
                    >
                      {rec.entry.title}
                    </Link>
                    <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-[#71717A]">
                      {typeof rec.votes === 'number' && rec.votes > 0 ? (
                        <span>{rec.votes} recs</span>
                      ) : (
                        <span>Recommended</span>
                      )}
                      <Link
                        to={`/anime/${rec.entry.mal_id}`}
                        className="text-[#A1A1AA] hover:text-white"
                      >
                        Details
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
