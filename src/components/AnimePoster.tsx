import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildImageProxyUrl,
  getAnimeImageCandidates,
  LOCAL_POSTER_FALLBACK,
  normalizeImageUrl,
  type JikanImageCarrier,
} from '../lib/animeImage';

export interface AnimePosterProps {
  anime?: JikanImageCarrier | null;
  src?: string | null;
  candidates?: string[];
  alt: string;
  title?: string;
  subtitle?: string;
  loading?: 'lazy' | 'eager';
  objectPosition?: 'center' | 'top';
  compact?: boolean;
  className?: string;
  imgClassName?: string;
}

export function AnimePoster({
  anime,
  src,
  candidates: explicitCandidates,
  alt,
  title,
  subtitle,
  loading = 'lazy',
  objectPosition = 'center',
  compact = false,
  className = '',
  imgClassName = '',
}: AnimePosterProps) {
  const candidates = useMemo(() => {
    if (explicitCandidates && explicitCandidates.length > 0) {
      return explicitCandidates;
    }
    if (anime) {
      const fromEntity = getAnimeImageCandidates(anime);
      if (fromEntity.length > 0) return fromEntity;
    }
    const normalized = normalizeImageUrl(src);
    if (!normalized) return [];
    const proxied = buildImageProxyUrl(normalized);
    return proxied ? [normalized, proxied] : [normalized];
  }, [anime, src, explicitCandidates]);

  const candidatesKey = candidates.join('|');
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [usingFallback, setUsingFallback] = useState(candidates.length === 0);
  const [isLoaded, setIsLoaded] = useState(false);
  const fallbackHandledRef = useRef(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Reset cleanly whenever the anime entity or API data refreshes
  useEffect(() => {
    setCandidateIndex(0);
    setUsingFallback(candidates.length === 0);
    setIsLoaded(false);
    fallbackHandledRef.current = candidates.length === 0;
  }, [candidatesKey, candidates.length]);

  const activeSrc = usingFallback
    ? LOCAL_POSTER_FALLBACK
    : candidates[candidateIndex] ?? LOCAL_POSTER_FALLBACK;

  // Only mark already-cached images as loaded; never treat lazy unstarted images as errors
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setIsLoaded(true);
    }
  }, [activeSrc]);

  const handleLoad = () => {
    setIsLoaded(true);
  };

  const handleError = () => {
    // Guard against infinite error loops on the local fallback asset
    if (usingFallback || fallbackHandledRef.current) {
      setIsLoaded(true);
      return;
    }

    if (candidateIndex + 1 < candidates.length) {
      setCandidateIndex((prev) => prev + 1);
      return;
    }

    // Switch once to the real local fallback image
    fallbackHandledRef.current = true;
    setUsingFallback(true);
    setIsLoaded(true);
  };

  const positionClass = objectPosition === 'top' ? 'object-top' : 'object-center';
  const fallbackLabel = title || alt || 'ANIMEVERSE';

  return (
    <div
      className={`relative h-full w-full overflow-hidden bg-[#141414] ${className}`.trim()}
    >
      {/* Subtle loading backdrop underneath image — removed immediately when image loads */}
      {!isLoaded && !usingFallback && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 animate-pulse bg-[#181818]"
        />
      )}

      <img
        ref={imgRef}
        src={activeSrc}
        alt={alt}
        loading={loading}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        onError={handleError}
        className={`relative z-[1] block h-full w-full object-cover ${positionClass} ${imgClassName}`.trim()}
      />

      {/* When showing the local fallback on full cards, display the series title cleanly */}
      {usingFallback && !compact && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] bg-gradient-to-t from-[#080808] via-[#080808]/85 to-transparent px-3.5 pb-10 pt-8">
          <p className="font-display text-xs font-semibold leading-snug text-white line-clamp-2">
            {fallbackLabel}
          </p>
          {subtitle && (
            <p className="mt-0.5 font-mono text-[10px] text-[#A1A1AA] truncate">{subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
