import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { Navbar } from './components/Navbar';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthProvider } from './context/AuthContext';
import { AboutPage } from './pages/AboutPage';
import { AdminBulkUploadPage } from './pages/AdminBulkUploadPage';
import { AdminStreamingPage } from './pages/AdminStreamingPage';
import { AnimeAIPage } from './pages/AnimeAIPage';
import { AnimeDetailsPage } from './pages/AnimeDetailsPage';
import { CharacterDetailsPage } from './pages/CharacterDetailsPage';
import { CharactersPage } from './pages/CharactersPage';
import { CommunityPage } from './pages/CommunityPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { GoogleDrivePage } from './pages/GoogleDrivePage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { ProfilePage } from './pages/ProfilePage';
import { RegisterPage } from './pages/RegisterPage';
import { WatchlistPage } from './pages/WatchlistPage';
import { WatchPage } from './pages/WatchPage';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <BrowserRouter>
          <ScrollToTop />
          <div className="flex min-h-screen flex-col bg-[#080808] text-white">
            <Navbar />
            <main className="flex-1">
              <ErrorBoundary>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/discover" element={<DiscoverPage />} />
                  <Route path="/anime/:id" element={<AnimeDetailsPage />} />
                  <Route path="/watch/:id" element={<WatchPage />} />
                  <Route
                    path="/admin/streaming"
                    element={
                      <ProtectedRoute>
                        <AdminStreamingPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/admin/streaming/bulk"
                    element={
                      <ProtectedRoute>
                        <AdminBulkUploadPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/characters" element={<CharactersPage />} />
                  <Route path="/characters/:id" element={<CharacterDetailsPage />} />
                  <Route
                    path="/watchlist"
                    element={
                      <ProtectedRoute>
                        <WatchlistPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/community" element={<CommunityPage />} />
                  <Route
                    path="/profile"
                    element={
                      <ProtectedRoute>
                        <ProfilePage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/profile/:username" element={<ProfilePage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/drive" element={<GoogleDrivePage />} />
                  <Route path="/ai" element={<AnimeAIPage />} />
                  <Route path="/about" element={<AboutPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </ErrorBoundary>
            </main>
            <Footer />
          </div>
        </BrowserRouter>
      </AuthProvider>
    </MotionConfig>
  );
}
