import React, { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ARTWORK } from '../lib/assets';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  const { user, loading: authLoading, loginWithEmail, loginWithGoogle } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextPath = searchParams.get('next') || '/';
  const safeNext = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);

  if (!authLoading && user) {
    return <Navigate to={safeNext === '/' ? '/profile' : safeNext} replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim();
    if (!EMAIL_REGEX.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await loginWithEmail(cleanEmail, password);
      navigate(safeNext === '/' ? '/profile' : safeNext, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleSubmitting(true);
    try {
      await loginWithGoogle();
      navigate(safeNext === '/' ? '/profile' : safeNext, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const busy = submitting || googleSubmitting || authLoading;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      <div className="mx-auto grid max-w-5xl grid-cols-1 overflow-hidden rounded-lg border border-[#252525] bg-[#111111] lg:grid-cols-12">
        <div className="relative hidden lg:col-span-6 lg:block">
          <img
            src={ARTWORK.heroCitadel}
            alt="Cinematic anime skyline"
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#080808] via-[#080808]/45 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-8">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
              ANIMEVERSE Member Access
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold text-white">
              Return to your watchlist, reviews, and live community polls.
            </h2>
          </div>
        </div>

        <div className="p-8 sm:p-10 lg:col-span-6">
          <h1 className="font-display text-3xl font-bold text-white">Sign In</h1>
          <p className="mt-2 text-sm text-[#A1A1AA]">
            Access your personal anime library and fan profile with Firebase Authentication.
          </p>

          <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-5">
            <div>
              <label htmlFor="login-email" className="block text-xs font-medium text-[#A1A1AA]">
                Email Address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                disabled={busy}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 h-11 w-full rounded-md border border-[#252525] bg-[#080808] px-3.5 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-[#A1A1AA]">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                disabled={busy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="mt-1.5 h-11 w-full rounded-md border border-[#252525] bg-[#080808] px-3.5 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none disabled:opacity-60"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-md border border-[#E50914]/50 bg-[#1a0c0c] px-3.5 py-2.5 text-xs leading-relaxed text-[#FCA5A5]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[#E50914] text-sm font-medium text-white hover:bg-[#B20710] transition-colors disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Signing in...</span>
                </>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-[#252525]" />
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#71717A]">or</span>
            <div className="h-px flex-1 bg-[#252525]" />
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleGoogleSignIn}
            className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-md border border-[#252525] bg-[#080808] text-sm font-medium text-white hover:border-[#404040] hover:bg-[#161616] transition-colors disabled:opacity-50 cursor-pointer"
          >
            {googleSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-[#E50914]" />
                <span>Connecting Google...</span>
              </>
            ) : (
              <>
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.6-2.5C16.8 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.8 9.1-9.2 0-.6-.1-1.1-.2-1.6H12z"
                  />
                </svg>
                <span>Continue with Google</span>
              </>
            )}
          </button>

          <p className="mt-6 text-center text-sm text-[#A1A1AA]">
            New to ANIMEVERSE?{' '}
            <Link
              to={nextPath !== '/' ? `/register?next=${encodeURIComponent(safeNext)}` : '/register'}
              className="font-medium text-white hover:text-[#E50914]"
            >
              Create an account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
