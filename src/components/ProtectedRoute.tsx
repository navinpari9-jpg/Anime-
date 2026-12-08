import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-[1440px] flex-col items-center justify-center px-4 py-20 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-[#E50914]" />
        <p className="mt-4 font-mono text-xs uppercase tracking-[0.16em] text-[#A1A1AA]">
          Restoring ANIMEVERSE Session
        </p>
      </div>
    );
  }

  if (!user) {
    const nextPath = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${nextPath}`} replace />;
  }

  return <>{children}</>;
}
