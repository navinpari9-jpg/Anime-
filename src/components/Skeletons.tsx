export function PosterGridSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="overflow-hidden rounded-lg border border-[#1f1f1f] bg-[#111111] animate-pulse"
        >
          <div className="aspect-[2/3] w-full bg-[#1a1a1a]" />
          <div className="p-3.5 space-y-2.5">
            <div className="h-4 w-4/5 rounded bg-[#1d1d1d]" />
            <div className="h-3 w-3/5 rounded bg-[#181818]" />
            <div className="h-8 w-full rounded bg-[#171717] mt-3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CharacterGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="overflow-hidden rounded-lg border border-[#1f1f1f] bg-[#111111] animate-pulse"
        >
          <div className="aspect-[2/3] w-full bg-[#1a1a1a]" />
          <div className="p-4 space-y-2">
            <div className="h-4 w-3/4 rounded bg-[#1f1f1f]" />
            <div className="h-3 w-1/2 rounded bg-[#191919]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="rounded-lg border border-[#E50914]/40 bg-[#140b0b] p-6 text-center">
      <p className="font-display text-base font-semibold text-white">Something went wrong</p>
      <p className="mt-1.5 text-sm text-[#A1A1AA]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex h-10 items-center justify-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] transition-colors cursor-pointer"
        >
          Try Again
        </button>
      )}
    </div>
  );
}
