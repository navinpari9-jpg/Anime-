import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { LogOut, Menu, Search, Settings2, User, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AnimePoster } from './AnimePoster';
import { api } from '../services/api';
import type { JikanAnime } from '../types/anime';

const NAV_LINKS = [
  { to: '/', label: 'Home' },
  { to: '/discover', label: 'Discover' },
  { to: '/characters', label: 'Characters' },
  { to: '/watchlist', label: 'My Watchlist' },
  { to: '/drive', label: 'Google Drive' },
  { to: '/community', label: 'Community' },
  { to: '/ai', label: 'Anime AI' },
];

export function Navbar() {
  const { user, loading: authLoading, logout } = useAuth();
  const isAdmin = Boolean(user && (user.role === 'admin' || user.role === 'moderator'));
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate('/');
  };

  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<JikanAnime[]>([]);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMobileOpen(false);
    setSearchOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 60);
    } else {
      setQuery('');
      setResults([]);
    }
  }, [searchOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      api
        .searchAnime({ q: trimmed, limit: 6, order_by: 'popularity' })
        .then((res) => {
          if (!cancelled) setResults(res.data || []);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, searchOpen]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearchOpen(false);
    navigate(`/discover?q=${encodeURIComponent(trimmed)}`);
  };

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-[#252525] bg-[#080808]/92 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-6 px-4 sm:px-6 lg:px-10">
          {/* Zone 1: Single-line Brand Wordmark */}
          <Link
            to="/"
            className="font-display text-lg font-bold tracking-[0.06em] text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] rounded-sm"
          >
            ANIME<span className="text-[#E50914]">VERSE</span>
          </Link>

          {/* Zone 2: Clean single-line navigation links */}
          <nav
            aria-label="Main navigation"
            className="hidden lg:flex items-center gap-7 text-sm font-medium"
          >
            {NAV_LINKS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `relative py-5 transition-colors whitespace-nowrap shrink-0 ${
                    isActive ? 'text-white' : 'text-[#A1A1AA] hover:text-white'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span>{item.label}</span>
                    {isActive && (
                      <motion.span
                        layoutId="nav-active-underline"
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-x-0 bottom-0 h-[2px] bg-[#E50914]"
                      />
                    )}
                  </>
                )}
              </NavLink>
            ))}
          </nav>

          {/* Zone 3: Search trigger + User Profile / Sign In */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search anime"
              className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-3 text-sm text-[#A1A1AA] transition-colors hover:border-[#3a3a3a] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="h-4 w-4" />
              <span className="hidden sm:inline">Search</span>
              <span className="hidden xl:inline font-mono text-[11px] text-[#71717A] ml-1">
                Ctrl K
              </span>
            </button>

            {authLoading ? (
              <div
                aria-label="Loading account"
                className="h-10 w-24 animate-pulse rounded-md border border-[#252525] bg-[#111111]"
              />
            ) : user ? (
              <div className="flex items-center gap-2">
                {isAdmin && (
                  <Link
                    to="/admin/streaming/bulk"
                    title="Bulk Episode Upload & Streaming Admin"
                    className="hidden xl:inline-flex h-10 items-center gap-1.5 rounded-md border border-[#E50914]/45 bg-[#E50914]/10 px-3 text-xs font-medium text-[#FCA5A5] transition-colors hover:bg-[#E50914] hover:text-white whitespace-nowrap shrink-0"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    <span>Streaming Admin</span>
                  </Link>
                )}
                <Link
                  to="/profile"
                  className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-3 text-sm font-medium text-white transition-colors hover:border-[#E50914]/60 whitespace-nowrap shrink-0"
                >
                  {user.avatar_url ? (
                    <img
                      src={user.avatar_url}
                      alt={user.display_name}
                      referrerPolicy="no-referrer"
                      className="h-6 w-6 rounded-sm object-cover"
                    />
                  ) : (
                    <span className="flex h-6 w-6 items-center justify-center rounded-sm bg-[#E50914] font-display text-xs font-bold text-white">
                      {(user.display_name || user.username || 'A').charAt(0).toUpperCase()}
                    </span>
                  )}
                  <span className="hidden sm:inline max-w-[110px] truncate">{user.display_name}</span>
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Sign out"
                  title="Sign out"
                  className="hidden sm:inline-flex h-10 w-10 items-center justify-center rounded-md border border-[#252525] bg-[#111111] text-[#A1A1AA] transition-colors hover:border-[#E50914]/60 hover:text-white cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <Link
                to="/login"
                className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-4 text-sm font-medium text-white transition-colors hover:bg-[#B20710] whitespace-nowrap shrink-0"
              >
                <User className="h-4 w-4" />
                <span>Sign In</span>
              </Link>
            )}

            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex lg:hidden h-10 w-10 items-center justify-center rounded-md border border-[#252525] bg-[#111111] text-white hover:border-[#3a3a3a] cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Instant Search Overlay */}
      <AnimatePresence>
        {searchOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setSearchOpen(false)}
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/80 px-4 pt-20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl overflow-hidden rounded-lg border border-[#252525] bg-[#111111] shadow-2xl"
            >
              <form onSubmit={handleSearchSubmit} className="flex items-center border-b border-[#252525] px-4">
                <Search className="h-5 w-5 text-[#A1A1AA] shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search anime titles, studios, or classics..."
                  className="h-14 w-full bg-transparent px-3 text-base text-white placeholder-[#71717A] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setSearchOpen(false)}
                  aria-label="Close search"
                  className="flex h-9 w-9 items-center justify-center rounded-md text-[#A1A1AA] hover:bg-[#1a1a1a] hover:text-white cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </form>

              <div className="max-h-[60vh] overflow-y-auto p-3">
                {searching && (
                  <p className="px-3 py-6 text-center text-sm text-[#A1A1AA]">
                    Searching Jikan catalog...
                  </p>
                )}

                {!searching && query.trim().length >= 2 && results.length === 0 && (
                  <div className="px-3 py-8 text-center">
                    <p className="text-sm text-[#A1A1AA]">No anime matched “{query}”.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchOpen(false);
                        navigate(`/discover?q=${encodeURIComponent(query.trim())}`);
                      }}
                      className="mt-3 text-sm font-medium text-[#E50914] hover:underline cursor-pointer"
                    >
                      Open full Discover search
                    </button>
                  </div>
                )}

                {!searching && results.length > 0 && (
                  <div className="divide-y divide-[#1f1f1f]">
                    {results.map((anime) => (
                      <Link
                        key={anime.mal_id}
                        to={`/anime/${anime.mal_id}`}
                        onClick={() => setSearchOpen(false)}
                        className="flex items-center gap-4 p-2.5 rounded-md transition-colors hover:bg-[#191919]"
                      >
                        <div className="aspect-[2/3] w-10 shrink-0 overflow-hidden rounded bg-[#1a1a1a]">
                          <AnimePoster
                            anime={anime}
                            alt={anime.title}
                            title={anime.title}
                            compact
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-display text-sm font-semibold text-white">
                            {anime.title}
                          </p>
                          <p className="mt-0.5 text-xs text-[#A1A1AA] truncate">
                            {anime.year || anime.aired?.string?.slice(0, 4) || 'TBA'}
                            {anime.type ? ` · ${anime.type}` : ''}
                            {anime.score ? ` · ★ ${anime.score.toFixed(1)}` : ''}
                          </p>
                        </div>
                      </Link>
                    ))}
                    <div className="pt-2 text-center">
                      <button
                        type="button"
                        onClick={handleSearchSubmit}
                        className="w-full rounded-md py-2 text-xs font-medium text-[#E50914] hover:bg-[#191919] cursor-pointer"
                      >
                        View all results for “{query}” in Discover
                      </button>
                    </div>
                  </div>
                )}

                {query.trim().length < 2 && (
                  <div className="px-3 py-5 text-xs text-[#A1A1AA] flex flex-wrap items-center justify-between gap-2">
                    <span>Type at least 2 characters to search live anime data.</span>
                    <Link
                      to="/characters"
                      onClick={() => setSearchOpen(false)}
                      className="text-white hover:text-[#E50914] transition-colors"
                    >
                      Or explore Characters →
                    </Link>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden"
          >
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="ml-auto flex h-full w-72 max-w-[85vw] flex-col border-l border-[#252525] bg-[#0c0c0c] p-6"
            >
              <div className="flex items-center justify-between border-b border-[#252525] pb-4">
                <span className="font-display text-base font-bold tracking-[0.06em]">
                  ANIME<span className="text-[#E50914]">VERSE</span>
                </span>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  aria-label="Close menu"
                  className="flex h-10 w-10 items-center justify-center rounded-md text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav className="mt-6 flex flex-col gap-1">
                {[
                  ...NAV_LINKS,
                  ...(isAdmin
                    ? [
                        { to: '/admin/streaming/bulk', label: 'Bulk Episode Upload' },
                        { to: '/admin/streaming', label: 'Streaming Sources' },
                      ]
                    : []),
                  { to: '/about', label: 'About AnimeVerse' },
                ].map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/'}
                    className={({ isActive }) =>
                      `rounded-md px-3 py-3 text-base font-medium transition-colors ${
                        isActive
                          ? 'bg-[#191919] text-white'
                          : 'text-[#A1A1AA] hover:bg-[#141414] hover:text-white'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </nav>

              <div className="mt-auto border-t border-[#252525] pt-5">
                {user ? (
                  <div className="space-y-2.5">
                    <Link
                      to="/profile"
                      className="flex items-center gap-3 rounded-md bg-[#111111] border border-[#252525] p-3"
                    >
                      {user.avatar_url ? (
                        <img
                          src={user.avatar_url}
                          alt={user.display_name}
                          referrerPolicy="no-referrer"
                          className="h-9 w-9 rounded object-cover shrink-0"
                        />
                      ) : (
                        <span className="flex h-9 w-9 items-center justify-center rounded bg-[#E50914] font-display font-bold text-white shrink-0">
                          {(user.display_name || user.username || 'A').charAt(0).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">{user.display_name}</p>
                        <p className="truncate text-xs text-[#A1A1AA]">@{user.username}</p>
                      </div>
                    </Link>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[#252525] bg-[#111111] text-xs font-medium text-[#A1A1AA] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <Link
                      to="/login"
                      className="flex h-11 items-center justify-center rounded-md bg-[#E50914] text-sm font-medium text-white hover:bg-[#B20710]"
                    >
                      Sign In
                    </Link>
                    <Link
                      to="/register"
                      className="flex h-11 items-center justify-center rounded-md border border-[#252525] bg-[#111111] text-sm font-medium text-white hover:border-[#3a3a3a]"
                    >
                      Create Account
                    </Link>
                  </div>
                )}
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
