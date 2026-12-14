import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Hls from 'hls.js';
import {
  ExternalLink,
  Film,
  Loader2,
  Lock,
  LogIn,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings2,
  ShieldCheck,
  Tv,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimePoster } from './AnimePoster';
import type {
  OfficialStreamingProvider,
  WatchEpisode,
  WatchSourceType,
} from '../types/anime';

export type ActivePlayerMode =
  | {
      kind: 'html5_video';
      url: string;
      streamFormat: 'mp4' | 'hls';
      label: string;
      badge: string;
      region?: string;
      sourceType: WatchSourceType;
      isTemporaryLocalPreview?: boolean;
      storageTier?: 'permanent_firebase' | 'permanent_server' | 'temporary_local';
      accessExpiresAt?: string;
    }
  | {
      kind: 'authorized_embed';
      embedUrl: string;
      watchUrl?: string | null;
      label: string;
      badge: string;
      region?: string;
      sourceType: WatchSourceType;
      notice?: string;
    }
  | {
      kind: 'auth_required';
      loginUrl: string;
      providerLabel: string;
    }
  | {
      kind: 'loading_access';
      providerLabel: string;
    }
  | {
      kind: 'access_error';
      message: string;
      onRetry: () => void;
    }
  | {
      kind: 'episode_unavailable';
      reason: string;
    };

interface WatchPlayerProps {
  mode: ActivePlayerMode;
  animeId: number;
  animeTitle: string;
  episode: WatchEpisode;
  posterUrl: string;
  bannerCandidates: string[];
  initialPositionSeconds?: number;
  officialProviders: OfficialStreamingProvider[];
  hasTrailer?: boolean;
  canManageSources?: boolean;
  onProgressTick?: (stats: {
    positionSeconds: number;
    durationSeconds: number;
    progressPercent: number;
    completed: boolean;
  }) => void;
  onEpisodeEnded?: () => void;
  onOpenTrailer?: () => void;
  onJumpToOfficialPlatforms?: () => void;
}

interface HlsQualityOption {
  index: number;
  label: string;
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function WatchPlayer({
  mode,
  animeId,
  animeTitle,
  episode,
  posterUrl,
  bannerCandidates,
  initialPositionSeconds = 0,
  officialProviders,
  hasTrailer = false,
  canManageSources = false,
  onProgressTick,
  onEpisodeEnded,
  onOpenTrailer,
  onJumpToOfficialPlatforms,
}: WatchPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const lastSavedAtRef = useRef<number>(0);
  const resumedForUrlRef = useRef<string>('');
  const hideTimerRef = useRef<number | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [qualityLevels, setQualityLevels] = useState<HlsQualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1); // -1 = Auto
  const [retryCounter, setRetryCounter] = useState(0);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Reset UI state when source or episode changes
  const activeKey =
    mode.kind === 'html5_video'
      ? `${mode.streamFormat}:${mode.url}:${retryCounter}`
      : mode.kind === 'authorized_embed'
        ? mode.embedUrl
        : mode.kind;

  useEffect(() => {
    setVideoError(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setIframeLoaded(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedPct(0);
    setQualityLevels([]);
    setSelectedQuality(-1);
    resumedForUrlRef.current = '';
  }, [activeKey, episode.number]);

  // Attach MP4 or HLS (.m3u8) source to the HTML5 <video> element
  useEffect(() => {
    if (mode.kind !== 'html5_video') return;
    const vid = videoRef.current;
    if (!vid) return;

    // Clean up any prior HLS instance
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const url = mode.url;
    const isHls = mode.streamFormat === 'hls' || /\.m3u8(\?|$)/i.test(url);

    if (!isHls) {
      vid.src = url;
      vid.load();
      return () => {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      };
    }

    // HLS playback: prefer hls.js for adaptive bitrate + quality selector, fallback to native Safari HLS
    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 60,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const levels: HlsQualityOption[] = data.levels
          .map((lvl, idx) => ({
            index: idx,
            label: lvl.height ? `${lvl.height}p` : `${Math.round((lvl.bitrate || 0) / 1000)} kbps`,
          }))
          .sort((a, b) => {
            const ah = parseInt(a.label, 10) || 0;
            const bh = parseInt(b.label, 10) || 0;
            return bh - ah;
          });
        setQualityLevels(levels);
        setSelectedQuality(-1);
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setIsPlaying(false);
          setIsBuffering(false);
          setVideoError(
            'This authorized HLS stream could not be played. Verify the .m3u8 stream URL is reachable and permits browser playback (CORS).'
          );
          hls.destroy();
          hlsRef.current = null;
        }
      });

      hls.loadSource(url);
      hls.attachMedia(vid);

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    if (vid.canPlayType('application/vnd.apple.mpegurl')) {
      vid.src = url;
      vid.load();
      return () => {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      };
    }

    setVideoError('Your browser does not support HLS (.m3u8) video playback.');
  }, [
    mode.kind === 'html5_video' ? mode.url : '',
    mode.kind === 'html5_video' ? mode.streamFormat : '',
    mode.kind,
    retryCounter,
  ]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      }
    } catch {
      // Fullscreen may be blocked by browser policy
    }
  }, []);

  const revealControlsTemporarily = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setControlsVisible(false);
      }
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  const emitProgress = useCallback(
    (force = false, completedOverride = false) => {
      const vid = videoRef.current;
      if (!vid || !onProgressTick) return;
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
      const pos = Number.isFinite(vid.currentTime) && vid.currentTime >= 0 ? vid.currentTime : 0;
      if (dur <= 0 && !completedOverride) return;

      const now = Date.now();
      if (!force && now - lastSavedAtRef.current < 5000) return;
      lastSavedAtRef.current = now;

      const pct = completedOverride
        ? 100
        : dur > 0
          ? Math.min(100, Math.round((pos / dur) * 100))
          : 0;
      onProgressTick({
        positionSeconds: Math.floor(pos),
        durationSeconds: Math.floor(dur),
        progressPercent: pct,
        completed: completedOverride || pct >= 95,
      });
    },
    [onProgressTick]
  );

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {
        setVideoError(
          'Playback could not start. Click play again or verify the authorized video source supports browser playback.'
        );
      });
    } else {
      vid.pause();
    }
  }, []);

  const seekBy = useCallback(
    (delta: number) => {
      const vid = videoRef.current;
      if (!vid || !Number.isFinite(vid.duration)) return;
      vid.currentTime = Math.min(vid.duration, Math.max(0, vid.currentTime + delta));
      setCurrentTime(vid.currentTime);
      revealControlsTemporarily();
    },
    [revealControlsTemporarily]
  );

  const toggleMute = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = !vid.muted;
    setIsMuted(vid.muted);
  }, []);

  const handleVolumeChange = (next: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    const clamped = Math.min(1, Math.max(0, next));
    vid.volume = clamped;
    vid.muted = clamped === 0;
    setVolume(clamped);
    setIsMuted(clamped === 0);
  };

  const handleRateChange = (rate: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = rate;
    setPlaybackRate(rate);
  };

  const handleQualityChange = (levelIndex: number) => {
    setSelectedQuality(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
  };

  const handlePictureInPicture = async () => {
    const vid = videoRef.current;
    if (!vid || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await vid.requestPictureInPicture();
      }
    } catch {
      // Ignore unsupported PiP
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (mode.kind !== 'html5_video') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') {
      return;
    }
    const key = e.key.toLowerCase();
    if (key === ' ' || key === 'k') {
      e.preventDefault();
      togglePlay();
    } else if (key === 'j' || key === 'arrowleft') {
      e.preventDefault();
      seekBy(-10);
    } else if (key === 'l' || key === 'arrowright') {
      e.preventDefault();
      seekBy(10);
    } else if (key === 'm') {
      e.preventDefault();
      toggleMute();
    } else if (key === 'f') {
      e.preventDefault();
      toggleFullscreen();
    }
  };

  // PRIMARY: Large Internal HTML5 Video Player (Uploaded MP4 / Licensed MP4 / WebM / Ogg / HLS .m3u8)
  if (mode.kind === 'html5_video') {
    const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

    return (
      <div
        ref={containerRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onMouseMove={revealControlsTemporarily}
        onMouseLeave={() => {
          if (isPlaying) setControlsVisible(false);
        }}
        className="group relative aspect-video w-full overflow-hidden rounded-lg border border-[#252525] bg-black shadow-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
      >
        <video
          ref={videoRef}
          poster={episode.thumbnail || posterUrl || undefined}
          playsInline
          preload="metadata"
          onClick={togglePlay}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onPlaying={() => {
            setIsBuffering(false);
            setIsPlaying(true);
            setVideoError(null);
            revealControlsTemporarily();
          }}
          onLoadedMetadata={(e) => {
            const vid = e.currentTarget;
            vid.playbackRate = playbackRate;
            vid.volume = volume;
            vid.muted = isMuted;
            setDuration(Number.isFinite(vid.duration) ? vid.duration : 0);
            if (
              initialPositionSeconds > 3 &&
              resumedForUrlRef.current !== mode.url &&
              Number.isFinite(vid.duration) &&
              initialPositionSeconds < vid.duration - 10
            ) {
              vid.currentTime = initialPositionSeconds;
              setCurrentTime(initialPositionSeconds);
              resumedForUrlRef.current = mode.url;
            }
          }}
          onTimeUpdate={(e) => {
            const vid = e.currentTarget;
            setCurrentTime(vid.currentTime);
            if (vid.buffered.length > 0 && vid.duration > 0) {
              const end = vid.buffered.end(vid.buffered.length - 1);
              setBufferedPct(Math.min(100, (end / vid.duration) * 100));
            }
            emitProgress(false, false);
          }}
          onPause={() => {
            setIsPlaying(false);
            setControlsVisible(true);
            emitProgress(true, false);
          }}
          onEnded={() => {
            setIsPlaying(false);
            setControlsVisible(true);
            emitProgress(true, true);
            onEpisodeEnded?.();
          }}
          onError={() => {
            // Let hls.js handle HLS errors when attached
            if (hlsRef.current) return;
            setIsPlaying(false);
            setIsBuffering(false);
            setVideoError(
              'This authorized video stream failed to load. Confirm the MP4/WebM/HLS source is reachable and permits browser playback.'
            );
          }}
          className="h-full w-full bg-black object-contain cursor-pointer"
        />

        {/* Top Episode & Authorized Source Overlay */}
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-3 bg-gradient-to-b from-black/90 via-black/45 to-transparent px-4 py-3 transition-opacity duration-200 ${
            controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="flex items-center gap-2 text-xs min-w-0">
            <span
              className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                mode.isTemporaryLocalPreview || mode.storageTier === 'temporary_local'
                  ? 'border border-amber-400/60 bg-amber-500/20 text-amber-200'
                  : mode.storageTier === 'permanent_firebase'
                    ? 'border border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                    : 'bg-[#E50914] text-white'
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              {mode.badge}
            </span>
            <span className="truncate font-medium text-white">
              Ep {episode.number}: {episode.title}
            </span>
          </div>
          <span className="hidden sm:inline font-mono text-[11px] text-[#A1A1AA] shrink-0">
            {mode.label}
            {mode.isTemporaryLocalPreview || mode.storageTier === 'temporary_local'
              ? ' · Temporary Dev Fallback (Not Uploaded)'
              : mode.storageTier === 'permanent_firebase'
                ? ' · Permanent Cloud Storage · Authorized Access'
                : ''}
            {mode.streamFormat === 'hls' ? ' · HLS' : ''}
            {mode.region ? ` · ${mode.region}` : ''}
          </span>
        </div>

        {/* Buffering Spinner */}
        {isBuffering && !videoError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
            <Loader2 className="h-10 w-10 animate-spin text-[#E50914]" />
          </div>
        )}

        {/* Center Play Trigger when paused */}
        {!isPlaying && !isBuffering && !videoError && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label={`Play Episode ${episode.number}`}
            className="absolute inset-0 m-auto flex h-16 w-16 sm:h-20 sm:w-20 items-center justify-center rounded-full bg-[#E50914]/92 text-white shadow-2xl transition-transform hover:scale-105 hover:bg-[#E50914] cursor-pointer"
          >
            <Play className="h-7 w-7 sm:h-9 sm:w-9 fill-white translate-x-0.5" />
          </button>
        )}

        {/* Playback Error State */}
        {videoError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/92 p-6 text-center">
            <Film className="h-9 w-9 text-[#E50914]" />
            <p className="mt-3 max-w-md text-sm font-medium text-white">{videoError}</p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setVideoError(null);
                  setRetryCounter((c) => c + 1);
                }}
                className="inline-flex h-9 items-center rounded-md bg-[#E50914] px-4 text-xs font-semibold text-white hover:bg-[#B20710] cursor-pointer"
              >
                Retry Playback
              </button>
              {canManageSources && (
                <Link
                  to={`/admin/streaming?animeId=${animeId}&ep=${episode.number}`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#333] bg-[#141414] px-4 text-xs font-medium text-white hover:border-[#E50914]"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>Check Source Settings</span>
                </Link>
              )}
            </div>
          </div>
        )}

        {/* Custom Crimson Bottom Controls */}
        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 sm:px-4 pb-3 pt-8 transition-opacity duration-200 ${
            controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          {/* Scrubber */}
          <div className="relative mb-3 flex items-center">
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/20">
              <div
                className="absolute inset-y-0 left-0 bg-white/30"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 bg-[#E50914]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              aria-label="Seek episode timeline"
              min={0}
              max={duration || 100}
              step={0.5}
              value={currentTime}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (videoRef.current) {
                  videoRef.current.currentTime = next;
                }
                setCurrentTime(next);
              }}
              onMouseUp={() => emitProgress(true, false)}
              onTouchEnd={() => emitProgress(true, false)}
              className="absolute inset-0 h-5 w-full cursor-pointer opacity-0"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-white">
            <div className="flex items-center gap-1 sm:gap-2.5">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-white" />}
              </button>

              <button
                type="button"
                onClick={() => seekBy(-10)}
                aria-label="Rewind 10 seconds"
                className="flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => seekBy(10)}
                aria-label="Forward 10 seconds"
                className="flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
              >
                <RotateCw className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                  className="flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="hidden w-16 accent-[#E50914] sm:block cursor-pointer"
                />
              </div>

              <span className="font-mono text-[11px] sm:text-xs text-white/90 tabular-nums">
                {formatClock(currentTime)} / {formatClock(duration)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {qualityLevels.length > 0 && (
                <select
                  aria-label="Stream quality"
                  value={selectedQuality}
                  onChange={(e) => handleQualityChange(Number(e.target.value))}
                  className="h-7 rounded border border-white/15 bg-black/75 px-1.5 font-mono text-[11px] text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                >
                  <option value={-1}>Auto</option>
                  {qualityLevels.map((lvl) => (
                    <option key={lvl.index} value={lvl.index}>
                      {lvl.label}
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Playback speed"
                value={playbackRate}
                onChange={(e) => handleRateChange(Number(e.target.value))}
                className="h-7 rounded border border-white/15 bg-black/75 px-1.5 font-mono text-[11px] text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                  <option key={r} value={r}>
                    {r}x
                  </option>
                ))}
              </select>

              {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
                <button
                  type="button"
                  onClick={handlePictureInPicture}
                  aria-label="Picture in Picture"
                  className="hidden sm:flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
                >
                  <PictureInPicture2 className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                className="flex h-8 w-8 items-center justify-center rounded hover:bg-white/15 cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // AUTHORIZED FULL-EPISODE IFRAME EMBED (Admin-approved or Opt-in Licensed Channel)
  if (mode.kind === 'authorized_embed') {
    return (
      <div
        ref={containerRef}
        className="overflow-hidden rounded-lg border border-[#252525] bg-[#0a0a0a]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1f1f1f] bg-[#111111] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded bg-[#E50914] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-white shrink-0">
              <ShieldCheck className="h-3 w-3" />
              {mode.badge}
            </span>
            <span className="truncate text-xs font-medium text-white">{mode.label}</span>
            {mode.region && (
              <span className="hidden sm:inline font-mono text-[10px] text-[#A1A1AA]">
                · {mode.region}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {mode.watchUrl && (
              <a
                href={mode.watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded border border-[#2a2a2a] bg-[#080808] px-2.5 text-[11px] font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
              >
                <span>Provider Link</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen player'}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2a2a2a] bg-[#080808] px-2.5 text-[11px] font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3 w-3" />
              ) : (
                <Maximize2 className="h-3 w-3" />
              )}
              <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
            </button>
          </div>
        </div>

        <div className="relative aspect-video w-full bg-black">
          {!iframeLoaded && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0a0a0a]">
              <Loader2 className="h-8 w-8 animate-spin text-[#E50914]" />
              <span className="font-mono text-[11px] text-[#A1A1AA]">
                Loading authorized episode embed...
              </span>
            </div>
          )}
          <iframe
            key={mode.embedUrl}
            src={mode.embedUrl}
            title={`${animeTitle} — ${mode.label}`}
            onLoad={() => setIframeLoaded(true)}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="h-full w-full border-0"
          />
        </div>

        {mode.notice && (
          <div className="border-t border-[#1f1f1f] bg-[#0f0f0f] px-4 py-2.5 text-xs text-[#A1A1AA]">
            {mode.notice}
          </div>
        )}
      </div>
    );
  }

  // AUTHORIZING SHORT-LIVED PLAYBACK ACCESS
  if (mode.kind === 'loading_access') {
    return (
      <div
        ref={containerRef}
        className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-lg border border-[#252525] bg-[#0b0b0b] p-6 text-center"
      >
        <Loader2 className="h-10 w-10 animate-spin text-[#E50914]" />
        <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
          Authorizing Secure Stream
        </p>
        <p className="mt-1.5 text-sm font-medium text-white">
          Verifying playback access for Episode {episode.number}...
        </p>
        <p className="mt-1 font-mono text-[11px] text-[#71717A]">{mode.providerLabel}</p>
      </div>
    );
  }

  // AUTHENTICATION REQUIRED FOR PRIVATE AUTHORIZED EPISODE STREAM
  if (mode.kind === 'auth_required') {
    return (
      <div
        ref={containerRef}
        className="relative aspect-video w-full overflow-hidden rounded-lg border border-[#252525] bg-[#0d0d0d]"
      >
        <div className="absolute inset-0">
          <AnimePoster
            candidates={bannerCandidates}
            alt={animeTitle}
            title={animeTitle}
            loading="eager"
            imgClassName="opacity-22 blur-[2px] scale-105"
          />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080808] via-[#080808]/88 to-[#080808]/65"
        />

        <div className="relative z-10 flex h-full flex-col items-center justify-center p-5 text-center sm:p-10">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#E50914]/40 bg-[#E50914]/15 text-[#E50914]">
            <Lock className="h-6 w-6" />
          </div>
          <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
            Sign In Required · {mode.providerLabel}
          </p>
          <h2 className="mt-1.5 font-display text-lg font-bold text-white sm:text-2xl text-balance">
            Episode {episode.number}: {episode.title}
          </h2>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-[#D4D4D8] sm:text-sm">
            This authorized episode stream is protected with short-lived server-verified playback
            access. Sign in to your ANIMEVERSE account to stream directly inside the player and sync
            Continue Watching.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <Link
              to={mode.loginUrl}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-5 text-xs font-semibold text-white hover:bg-[#B20710] transition-colors"
            >
              <LogIn className="h-4 w-4" />
              <span>Sign In to Watch Episode {episode.number}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // PLAYBACK ACCESS ERROR (e.g. Firebase Storage IAM not yet enabled or temporary network failure)
  if (mode.kind === 'access_error') {
    return (
      <div
        ref={containerRef}
        className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-lg border border-[#E50914]/40 bg-[#0d0d0d] p-6 text-center sm:p-10"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#E50914]/40 bg-[#E50914]/15 text-[#E50914]">
          <Film className="h-6 w-6" />
        </div>
        <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
          Playback Authorization Unavailable
        </p>
        <h2 className="mt-1.5 font-display text-lg font-bold text-white sm:text-xl">
          Episode {episode.number}: {episode.title}
        </h2>
        <p className="mt-2 max-w-xl text-xs leading-relaxed text-[#FCA5A5] sm:text-sm">
          {mode.message}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={mode.onRetry}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-4 text-xs font-semibold text-white hover:bg-[#B20710] transition-colors cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Retry Playback Authorization</span>
          </button>
          {canManageSources && (
            <Link
              to={`/admin/streaming/bulk?animeId=${animeId}`}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-[#333] bg-[#141414] px-4 text-xs font-medium text-white hover:border-[#E50914]"
            >
              <Settings2 className="h-4 w-4" />
              <span>Manage Episodes</span>
            </Link>
          )}
        </div>
      </div>
    );
  }

  // HONEST EPISODE UNAVAILABLE STATE — NEVER pretends a trailer is an episode or auto-redirects!
  return (
    <div
      ref={containerRef}
      className="relative aspect-video w-full overflow-hidden rounded-lg border border-[#252525] bg-[#0d0d0d]"
    >
      <div className="absolute inset-0">
        <AnimePoster
          candidates={bannerCandidates}
          alt={animeTitle}
          title={animeTitle}
          loading="eager"
          imgClassName="opacity-22 blur-[2px] scale-105"
        />
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080808] via-[#080808]/88 to-[#080808]/65"
      />

      <div className="relative z-10 flex h-full flex-col items-center justify-center p-5 text-center sm:p-10">
        <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#E50914]/40 bg-[#E50914]/15 text-[#E50914]">
          <Film className="h-6 w-6" />
        </div>

        <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
          Full Episode Video Unavailable
        </p>
        <h2 className="mt-1.5 font-display text-lg font-bold text-white sm:text-2xl text-balance">
          Episode {episode.number}: {episode.title}
        </h2>
        <p className="mt-2 max-w-xl text-xs leading-relaxed text-[#D4D4D8] sm:text-sm">
          {mode.reason}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {canManageSources && (
            <Link
              to={`/admin/streaming/bulk?animeId=${animeId}`}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-4 text-xs font-semibold text-white hover:bg-[#B20710] transition-colors"
            >
              <Upload className="h-4 w-4" />
              <span>Manage or Preview Ep {episode.number} Video</span>
            </Link>
          )}

          {hasTrailer && onOpenTrailer && (
            <button
              type="button"
              onClick={onOpenTrailer}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-white/20 bg-black/75 px-4 text-xs font-medium text-white hover:border-[#E50914] transition-colors cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 text-[#E50914]" />
              <span>Watch Promotional Trailer</span>
            </button>
          )}

          {officialProviders.length > 0 && onJumpToOfficialPlatforms && (
            <button
              type="button"
              onClick={onJumpToOfficialPlatforms}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-white/20 bg-black/75 px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
            >
              <Tv className="h-3.5 w-3.5" />
              <span>View External Licensed Platforms ({officialProviders.length})</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
