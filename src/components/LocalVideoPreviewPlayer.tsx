import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  Film,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

export interface LocalVideoPreviewPlayerProps {
  /** Raw local File selected from disk — this component creates and automatically revokes its Object URL. */
  file?: File | null;
  /** Pre-created temporary Object URL managed by LocalPreviewVideoStorageService (not revoked on close unless revoked by service). */
  managedObjectUrl?: string | null;
  fileName: string;
  fileSizeBytes?: number;
  contentType?: string;
  episodeLabel?: string;
  episodeTitle?: string;
  onClose?: () => void;
  onRevokePreview?: () => void;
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

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * HTML5 Local Video Preview Player (Development & Testing Only).
 * - Creates and revokes browser Object URLs cleanly when a File is provided.
 * - Supports play, pause, seeking, volume, playback speed, and fullscreen.
 * - Explicitly labels all local previews as temporary and NOT permanently stored.
 */
export function LocalVideoPreviewPlayer({
  file,
  managedObjectUrl,
  fileName,
  fileSizeBytes,
  contentType,
  episodeLabel,
  episodeTitle,
  onClose,
  onRevokePreview,
}: LocalVideoPreviewPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [ownedObjectUrl, setOwnedObjectUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [resolution, setResolution] = useState<string>('');
  const [videoError, setVideoError] = useState<string | null>(null);

  // Create and automatically revoke Object URL whenever a raw File prop changes or component unmounts
  useEffect(() => {
    if (!file) {
      setOwnedObjectUrl(null);
      return;
    }

    const url = URL.createObjectURL(file);
    setOwnedObjectUrl(url);

    return () => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revocation errors
      }
    };
  }, [file]);

  const activeSrc = managedObjectUrl || ownedObjectUrl || '';

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setResolution('');
    setVideoError(null);
  }, [activeSrc]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {
        setVideoError('Browser could not play this local video codec. Try an H.264 MP4 or VP8/VP9 WebM file.');
      });
    } else {
      vid.pause();
    }
  }, []);

  const seekBy = useCallback((delta: number) => {
    const vid = videoRef.current;
    if (!vid || !Number.isFinite(vid.duration)) return;
    vid.currentTime = Math.min(vid.duration, Math.max(0, vid.currentTime + delta));
    setCurrentTime(vid.currentTime);
  }, []);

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

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="overflow-hidden rounded-lg border border-[#E50914]/45 bg-[#0c0c0c]">
      {/* Honest Temporary Preview Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242424] bg-[#140c0d] px-4 py-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Eye className="mt-0.5 h-4 w-4 shrink-0 text-[#E50914]" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-semibold text-white">
                Temporary Local Video Preview
              </span>
              <span aria-hidden="true" className="text-[#71717A]">
                ·
              </span>
              <span className="font-mono text-[11px] text-amber-300">
                Development &amp; Testing Only — Not Permanently Uploaded
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-[#A1A1AA]">
              {episodeLabel ? `${episodeLabel} ` : ''}
              {episodeTitle ? `${episodeTitle} · ` : ''}
              {fileName}
              {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
              {contentType ? ` · ${contentType}` : ''}
              {resolution ? ` · ${resolution}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onRevokePreview && (
            <button
              type="button"
              onClick={onRevokePreview}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-[#E50914]/50 bg-[#E50914]/15 px-3 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#E50914] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Remove &amp; Revoke URL</span>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close local video preview"
              className="inline-flex h-8 items-center gap-1 rounded border border-[#2a2a2a] bg-[#080808] px-2.5 text-[11px] font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>Close Preview</span>
            </button>
          )}
        </div>
      </div>

      {/* HTML5 Video Viewport */}
      <div
        ref={containerRef}
        className="relative aspect-video w-full bg-black"
      >
        {activeSrc ? (
          <video
            ref={videoRef}
            key={activeSrc}
            src={activeSrc}
            playsInline
            preload="metadata"
            onClick={togglePlay}
            onLoadedMetadata={(e) => {
              const vid = e.currentTarget;
              vid.volume = volume;
              vid.muted = isMuted;
              vid.playbackRate = playbackRate;
              setDuration(Number.isFinite(vid.duration) ? vid.duration : 0);
              if (vid.videoWidth && vid.videoHeight) {
                setResolution(`${vid.videoWidth}×${vid.videoHeight}`);
              }
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onPlaying={() => {
              setIsPlaying(true);
              setVideoError(null);
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onError={() => {
              setIsPlaying(false);
              setVideoError(
                'Unable to decode this local video in your browser. Verify it is a valid MP4 (H.264/AAC) or WebM (VP8/VP9) file.'
              );
            }}
            className="h-full w-full bg-black object-contain cursor-pointer"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-[#A1A1AA]">
            <Film className="h-8 w-8 text-[#71717A]" />
            <p className="mt-2 text-xs">No local video file selected for preview.</p>
          </div>
        )}

        {/* Center Play Trigger when paused */}
        {activeSrc && !isPlaying && !videoError && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Play local preview"
            className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#E50914]/90 text-white shadow-2xl transition-transform hover:scale-105 hover:bg-[#E50914] cursor-pointer"
          >
            <Play className="h-7 w-7 fill-white translate-x-0.5" />
          </button>
        )}

        {/* Decode Error State */}
        {videoError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center">
            <AlertTriangle className="h-8 w-8 text-[#E50914]" />
            <p className="mt-3 max-w-md text-xs text-[#FCA5A5]">{videoError}</p>
          </div>
        )}

        {/* Bottom HTML5 Controls Bar */}
        {activeSrc && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-4 pb-3 pt-7">
            {/* Seek Scrubber */}
            <div className="relative mb-2.5 flex items-center">
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                <div
                  className="absolute inset-y-0 left-0 bg-[#E50914]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <input
                type="range"
                aria-label="Seek local preview timeline"
                min={0}
                max={duration || 100}
                step={0.25}
                value={currentTime}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (videoRef.current) videoRef.current.currentTime = next;
                  setCurrentTime(next);
                }}
                className="absolute inset-0 h-5 w-full cursor-pointer opacity-0"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-white">
              <div className="flex items-center gap-1.5">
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
                  aria-label="Preview volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="hidden w-16 accent-[#E50914] sm:block cursor-pointer"
                />
                <span className="ml-1 font-mono text-[11px] text-white/90 tabular-nums">
                  {formatClock(currentTime)} / {formatClock(duration)}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label="Preview playback speed"
                  value={playbackRate}
                  onChange={(e) => handleRateChange(Number(e.target.value))}
                  className="h-7 rounded border border-white/15 bg-black/80 px-1.5 font-mono text-[11px] text-white focus:border-[#E50914] focus:outline-none cursor-pointer"
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <option key={r} value={r}>
                      {r}x
                    </option>
                  ))}
                </select>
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
        )}
      </div>

      {/* Footer Lifecycle Disclosure */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1e1e1e] bg-[#0a0a0a] px-4 py-2 text-[11px] text-[#A1A1AA]">
        <span>
          Plays directly from your local device via a temporary browser Object URL. Automatically
          revoked when closed, removed, or when the browser tab reloads.
        </span>
      </div>
    </div>
  );
}
