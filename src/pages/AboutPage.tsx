import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { ARTWORK } from '../lib/assets';

export function AboutPage() {
  return (
    <div className="min-h-screen bg-[#080808]">
      <section className="relative overflow-hidden border-b border-[#252525]">
        <img
          src={ARTWORK.aboutShrine}
          alt="Quiet wooden Japanese shrine veranda overlooking twilight clouds"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-50"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#080808] via-[#080808]/65 to-[#080808]/30" />

        <div className="relative mx-auto max-w-[1440px] px-4 py-24 sm:px-6 lg:px-10">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
            About AnimeVerse
          </p>
          <h1 className="mt-3 max-w-3xl font-display text-4xl font-bold text-white sm:text-5xl text-balance">
            Built for fans who treat anime as cinema, literature, and living culture.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-[#D4D4D8]">
            ANIMEVERSE unites live catalog discovery, iconic character archives, personal watchlist
            tracking, community debate, and spoiler-conscious AI recommendations inside one focused
            editorial platform.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
          <div className="rounded-lg border border-[#252525] bg-[#111111] p-7">
            <h2 className="font-display text-xl font-bold text-white">01. Real Catalog Data</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA]">
              Every rating, studio credit, episode count, poster, synopsis, and character profile is
              fetched live through Jikan API v4 (MyAnimeList) with intelligent server-side caching
              and rate-limit protection—never fabricated.
            </p>
          </div>

          <div className="rounded-lg border border-[#252525] bg-[#111111] p-7">
            <h2 className="font-display text-xl font-bold text-white">02. Respect for Creators</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA]">
              ANIMEVERSE is strictly a discovery, tracking, and community platform. We never host,
              embed, or distribute copyrighted anime episodes and encourage supporting official
              studios and licensed platforms.
            </p>
          </div>

          <div className="rounded-lg border border-[#252525] bg-[#111111] p-7">
            <h2 className="font-display text-xl font-bold text-white">03. Spoiler-Safe AI</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA]">
              ANIME AI runs securely on our server via Gemini so you can ask for genre roadmaps,
              character deep-dives, and next-watch picks without stumbling into late-arc spoilers.
            </p>
          </div>
        </div>

        <div className="mt-12 flex flex-wrap items-center gap-4 border-t border-[#252525] pt-10">
          <Link
            to="/discover"
            className="inline-flex h-11 items-center gap-2 rounded-md bg-[#E50914] px-6 text-sm font-medium text-white hover:bg-[#B20710] transition-colors"
          >
            <span>Explore Catalog</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            to="/community"
            className="inline-flex h-11 items-center rounded-md border border-[#252525] bg-[#111111] px-6 text-sm font-medium text-white hover:border-[#404040] transition-colors"
          >
            Join the Community
          </Link>
        </div>
      </div>
    </div>
  );
}
