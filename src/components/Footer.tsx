import { Link } from 'react-router-dom';

export function Footer() {
  return (
    <footer className="mt-24 border-t border-[#252525] bg-[#080808]">
      <div className="mx-auto max-w-[1440px] px-4 py-14 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-4">
          <div className="md:col-span-2">
            <Link
              to="/"
              className="font-display text-xl font-bold tracking-[0.06em] text-white"
            >
              ANIME<span className="text-[#E50914]">VERSE</span>
            </Link>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-[#A1A1AA]">
              A cinematic discovery catalog, character archive, personal watchlist tracker, and fan
              community powered by live Jikan / MyAnimeList metadata and ANIME AI.
            </p>
            <p className="mt-4 text-xs text-[#71717A]">
              ANIMEVERSE is an informational and community platform and does not host or stream
              copyrighted episodes.
            </p>
          </div>

          <div>
            <h3 className="font-display text-sm font-semibold text-white">Explore</h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[#A1A1AA]">
              <li>
                <Link to="/discover" className="hover:text-white transition-colors">
                  Discover Anime
                </Link>
              </li>
              <li>
                <Link to="/characters" className="hover:text-white transition-colors">
                  Character Universe
                </Link>
              </li>
              <li>
                <Link to="/watchlist" className="hover:text-white transition-colors">
                  My Watchlist
                </Link>
              </li>
              <li>
                <Link to="/community" className="hover:text-white transition-colors">
                  Fan Community
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="font-display text-sm font-semibold text-white">Platform</h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[#A1A1AA]">
              <li>
                <Link to="/ai" className="hover:text-white transition-colors">
                  ANIME AI Assistant
                </Link>
              </li>
              <li>
                <Link to="/about" className="hover:text-white transition-colors">
                  About AnimeVerse
                </Link>
              </li>
              <li>
                <Link to="/profile" className="hover:text-white transition-colors">
                  User Profile
                </Link>
              </li>
              <li>
                <Link to="/register" className="hover:text-white transition-colors">
                  Join Community
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-3 border-t border-[#1c1c1c] pt-6 text-xs text-[#71717A] sm:flex-row sm:items-center">
          <p>© {new Date().getFullYear()} ANIMEVERSE. All rights reserved.</p>
          <p>Live anime catalog data provided via Jikan API v4 (MyAnimeList).</p>
        </div>
      </div>
    </footer>
  );
}
