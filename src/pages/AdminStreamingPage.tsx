import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Eye,
  FileVideo,
  Filter,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { LocalVideoPreviewPlayer } from '../components/LocalVideoPreviewPlayer';
import { useAuth } from '../context/AuthContext';
import { getAnimePoster } from '../lib/assets';
import { api } from '../services/api';
import { validateVideoFileForStorage } from '../services/firebaseStorageService';
import type {
  AdminStreamingSource,
  AvailabilityStatus,
  JikanAnime,
  ManagedSourceType,
  PermissionStatus,
} from '../types/anime';

const SOURCE_TYPES: Array<{ value: ManagedSourceType; label: string; hint: string }> = [
  {
    value: 'owned_video',
    label: 'Owned Video File / MP4 (In-App HTML5 Player)',
    hint: 'Upload your own MP4/WebM/Ogg file directly to ANIMEVERSE or paste an HTTPS MP4/HLS URL you own.',
  },
  {
    value: 'licensed_video',
    label: 'Licensed Video Hosting / MP4 (In-App HTML5 Player)',
    hint: 'Direct HTTPS MP4/WebM/Ogg or HLS (.m3u8) URL supplied by a licensed distributor.',
  },
  {
    value: 'hls_stream',
    label: 'Authorized HLS Stream (.m3u8 Adaptive · In-App Player)',
    hint: 'Public HTTPS .m3u8 HLS playlist stream played inside ANIMEVERSE via HLS.js with quality switching.',
  },
  {
    value: 'authorized_iframe',
    label: 'Authorized Provider Embed (Allowlisted Iframe)',
    hint: 'Allowlisted HTTPS iframe player URL (YouTube, Vimeo, Dailymotion) with explicit provider permission.',
  },
  {
    value: 'official_provider',
    label: 'External Official Platform Link (Reference Only)',
    hint: 'Verified external link to a licensed platform (e.g., Crunchyroll, Netflix, Hulu).',
  },
  {
    value: 'official_trailer',
    label: 'Official Promotional Trailer (Preview Section Only)',
    hint: 'Displayed strictly in the separate Promotional Trailer section, never as a full episode.',
  },
];

const AVAILABILITY_OPTIONS: Array<{ value: AvailabilityStatus; label: string }> = [
  { value: 'available', label: 'Available' },
  { value: 'subscription_required', label: 'Subscription Required' },
  { value: 'regional_restriction', label: 'Regional Restriction' },
  { value: 'coming_soon', label: 'Coming Soon' },
  { value: 'unavailable', label: 'Unavailable' },
];

const PERMISSION_OPTIONS: Array<{ value: PermissionStatus; label: string }> = [
  { value: 'verified', label: 'Verified (Playable when Enabled)' },
  { value: 'pending', label: 'Pending Review (Hidden)' },
  { value: 'revoked', label: 'Revoked (Blocked)' },
];

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface FormState {
  animeId: string;
  animeTitle: string;
  poster: string;
  episodeCount: number;
  episodeNumber: string;
  sourceType: ManagedSourceType;
  embedUrl: string;
  providerName: string;
  officialWebsiteUrl: string;
  officialUrl: string;
  region: string;
  availabilityStatus: AvailabilityStatus;
  permissionStatus: PermissionStatus;
  licensingNotes: string;
  verifiedAt: string;
  enabled: boolean;
}

const INITIAL_FORM: FormState = {
  animeId: '',
  animeTitle: '',
  poster: '',
  episodeCount: 0,
  episodeNumber: '1',
  sourceType: 'owned_video',
  embedUrl: '',
  providerName: '',
  officialWebsiteUrl: '',
  officialUrl: '',
  region: 'Global',
  availabilityStatus: 'available',
  permissionStatus: 'verified',
  licensingNotes: '',
  verifiedAt: todayIsoDate(),
  enabled: true,
};

export function AdminStreamingPage() {
  const { user, loading: authLoading } = useAuth();
  const [searchParams] = useSearchParams();
  const initialAnimeId = searchParams.get('animeId') || '';
  const initialEp = searchParams.get('ep') || '1';

  const isAdmin = Boolean(user && (user.role === 'admin' || user.role === 'moderator'));

  const [sources, setSources] = useState<AdminStreamingSource[]>([]);
  const [allowedOrigins, setAllowedOrigins] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters
  const [filterAnimeId, setFilterAnimeId] = useState(initialAnimeId);
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterType, setFilterType] = useState<string>('');

  // Form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>({
    ...INITIAL_FORM,
    animeId: initialAnimeId,
    episodeNumber: /^\d+$/.test(initialEp) ? initialEp : '1',
  });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Video file upload state
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadedFileMeta, setUploadedFileMeta] = useState<{
    filename: string;
    sizeBytes: number;
  } | null>(null);
  const [localPreviewFile, setLocalPreviewFile] = useState<File | null>(null);

  // Catalog search picker
  const [animeQuery, setAnimeQuery] = useState('');
  const [animeMatches, setAnimeMatches] = useState<JikanAnime[]>([]);
  const [searchingAnime, setSearchingAnime] = useState(false);

  const loadSources = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setLoadError(null);
    try {
      const parsedId = Number(filterAnimeId);
      const res = await api.getAdminStreamingSources({
        animeId: Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined,
        status: filterStatus || undefined,
        sourceType: filterType || undefined,
      });
      setSources(res.sources || []);
      setAllowedOrigins(res.allowedIframeOrigins || []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load streaming sources.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, filterAnimeId, filterStatus, filterType]);

  useEffect(() => {
    if (isAdmin) {
      loadSources();
    } else if (!authLoading) {
      setLoading(false);
    }
  }, [isAdmin, authLoading, loadSources]);

  // If navigated with ?animeId=..., prefill anime title/poster from catalog
  useEffect(() => {
    const numId = Number(initialAnimeId);
    if (!isAdmin || !Number.isInteger(numId) || numId <= 0) return;
    let cancelled = false;
    api
      .getAnimeDetails(numId)
      .then((res) => {
        const found = res.anime;
        if (cancelled || !found) return;
        setForm((prev) =>
          prev.animeId === String(numId) && !prev.animeTitle
            ? {
                ...prev,
                animeTitle: found.title,
                poster: getAnimePoster(found),
                episodeCount: found.episodes || 0,
              }
            : prev
        );
      })
      .catch(() => {
        // Ignore prefill errors
      });
    return () => {
      cancelled = true;
    };
  }, [initialAnimeId, isAdmin]);

  // Debounced anime catalog search
  useEffect(() => {
    const q = animeQuery.trim();
    if (q.length < 2) {
      setAnimeMatches([]);
      setSearchingAnime(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearchingAnime(true);
      api
        .searchAnime({ q, limit: 5, order_by: 'popularity' })
        .then((res) => {
          if (!cancelled) setAnimeMatches(res.data || []);
        })
        .catch(() => {
          if (!cancelled) setAnimeMatches([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingAnime(false);
        });
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [animeQuery]);

  const resetForm = () => {
    setEditingId(null);
    setForm({ ...INITIAL_FORM, verifiedAt: todayIsoDate() });
    setUploadedFileMeta(null);
    setUploadProgress(0);
    setFormError(null);
  };

  const handleSelectCatalogAnime = (anime: JikanAnime) => {
    setForm((prev) => ({
      ...prev,
      animeId: String(anime.mal_id),
      animeTitle: anime.title,
      poster: getAnimePoster(anime),
      episodeCount: anime.episodes || 0,
    }));
    setAnimeQuery('');
    setAnimeMatches([]);
  };

  const handleVideoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFormError(null);
    setFormSuccess(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const uploaded = await api.uploadAdminVideoFile(file, (pct) => setUploadProgress(pct));
      setUploadedFileMeta({ filename: uploaded.filename, sizeBytes: uploaded.sizeBytes });
      setForm((prev) => ({
        ...prev,
        sourceType:
          prev.sourceType === 'licensed_video' ? 'licensed_video' : 'owned_video',
        embedUrl: uploaded.streamUrl,
        providerName: prev.providerName.trim() || 'ANIMEVERSE Hosted Video',
        availabilityStatus: 'available',
      }));
      setFormSuccess(
        `Uploaded ${file.name} (${formatBytes(uploaded.sizeBytes)}). Review details and click Add Streaming Source to publish.`
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Video file upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleEdit = (source: AdminStreamingSource) => {
    setEditingId(source.id);
    setUploadedFileMeta(null);
    setForm({
      animeId: String(source.animeId),
      animeTitle: source.animeTitle || '',
      poster: '',
      episodeCount: 0,
      episodeNumber: String(source.episodeNumber),
      sourceType: source.sourceType,
      embedUrl: source.embedUrl || '',
      providerName: source.providerName || '',
      officialWebsiteUrl: source.officialWebsiteUrl || '',
      officialUrl: source.officialUrl || '',
      region: source.region || 'Global',
      availabilityStatus: source.availabilityStatus,
      permissionStatus: source.permissionStatus,
      licensingNotes: source.licensingNotes || '',
      verifiedAt: source.verifiedAt ? source.verifiedAt.slice(0, 10) : todayIsoDate(),
      enabled: source.enabled,
    });
    setFormError(null);
    setFormSuccess(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const parsedAnimeId = Number(form.animeId);
    const parsedEp = Number(form.episodeNumber || '0');
    if (!Number.isInteger(parsedAnimeId) || parsedAnimeId <= 0) {
      setFormError('Please provide a valid positive Anime MAL ID.');
      return;
    }
    if (!Number.isInteger(parsedEp) || parsedEp < 0) {
      setFormError('Episode number must be 0 (series-wide) or a positive integer.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        animeId: parsedAnimeId,
        animeTitle: form.animeTitle.trim() || undefined,
        poster: form.poster || undefined,
        episodeCount: form.episodeCount || undefined,
        episodeNumber: parsedEp,
        sourceType: form.sourceType,
        embedUrl: form.embedUrl.trim(),
        providerName: form.providerName.trim(),
        officialWebsiteUrl: form.officialWebsiteUrl.trim(),
        officialUrl: form.officialUrl.trim(),
        region: form.region.trim() || 'Global',
        availabilityStatus: form.availabilityStatus,
        permissionStatus: form.permissionStatus,
        licensingNotes: form.licensingNotes.trim(),
        verifiedAt: form.verifiedAt || undefined,
        enabled: form.enabled,
      };

      if (editingId !== null) {
        await api.updateAdminStreamingSource(editingId, payload);
        setFormSuccess(`Updated streaming source #${editingId}.`);
      } else {
        await api.createAdminStreamingSource(payload);
        setFormSuccess(
          `Saved episode source for Anime #${parsedAnimeId}${parsedEp > 0 ? ` · Episode ${parsedEp}` : ''}.`
        );
      }
      resetForm();
      await loadSources();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save streaming source.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickToggle = async (
    source: AdminStreamingSource,
    patch: Partial<{ enabled: boolean; permissionStatus: PermissionStatus }>
  ) => {
    try {
      await api.updateAdminStreamingSource(source.id, patch);
      await loadSources();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to update streaming source.');
    }
  };

  const handleDelete = async (source: AdminStreamingSource) => {
    try {
      await api.deleteAdminStreamingSource(source.id);
      if (editingId === source.id) resetForm();
      await loadSources();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to delete streaming source.');
    }
  };

  if (authLoading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <div className="h-44 animate-pulse rounded-lg bg-[#111111]" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <div className="rounded-lg border border-[#E50914]/40 bg-[#111111] p-10">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-[#E50914]/15 text-[#E50914]">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-2xl font-bold text-white">
            Administrator Access Required
          </h1>
          <p className="mt-2 text-sm text-[#A1A1AA]">
            Uploading episode videos and managing authorized streaming sources is restricted to
            authorized ANIMEVERSE administrators. All permissions are strictly enforced on the
            server.
          </p>
          <div className="mt-7 flex justify-center gap-3">
            <Link
              to="/"
              className="inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710]"
            >
              Return Home
            </Link>
            <Link
              to="/discover"
              className="inline-flex h-10 items-center rounded-md border border-[#252525] bg-[#080808] px-5 text-sm font-medium text-white hover:border-[#404040]"
            >
              Browse Catalog
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const requiresStreamUrl = form.sourceType !== 'official_provider';
  const supportsFileUpload =
    form.sourceType === 'owned_video' || form.sourceType === 'licensed_video';
  const isHlsType = form.sourceType === 'hls_stream';
  const isIframeType =
    form.sourceType === 'authorized_iframe' || form.sourceType === 'official_trailer';

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#252525] pb-6">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
            Admin Console · Internal Episode Streaming
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-white">
            Streaming Source Management
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#A1A1AA]">
            Upload your own MP4/WebM/Ogg episode files or attach licensed MP4, HLS (.m3u8), and
            authorized provider embed URLs to play full episodes directly inside the ANIMEVERSE
            Watch page. Only <strong className="text-white">Verified</strong> &amp;{' '}
            <strong className="text-white">Enabled</strong> sources are playable.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={
              filterAnimeId
                ? `/admin/streaming/bulk?animeId=${encodeURIComponent(filterAnimeId)}`
                : '/admin/streaming/bulk'
            }
            className="inline-flex h-10 items-center gap-2 rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-4 text-xs font-semibold text-white hover:bg-[#E50914] transition-colors"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Bulk Episode Upload &amp; Dashboard</span>
          </Link>
          <button
            type="button"
            onClick={loadSources}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh List</span>
          </button>
        </div>
      </div>

      {/* Main Two-Column Grid */}
      <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* LEFT 5 COLS: Upload & Add / Edit Source Form */}
        <section className="lg:col-span-5">
          <div className="rounded-lg border border-[#252525] bg-[#111111] p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-white">
                {editingId !== null ? `Edit Source #${editingId}` : 'Add Authorized Episode Source'}
              </h2>
              {editingId !== null && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="inline-flex items-center gap-1 text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Cancel Edit</span>
                </button>
              )}
            </div>

            {/* Quick Anime Catalog Search Picker */}
            <div className="mt-4">
              <label className="block text-xs font-medium text-[#A1A1AA]">
                Find Anime from Catalog (optional)
              </label>
              <div className="relative mt-1.5">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
                <input
                  type="text"
                  value={animeQuery}
                  onChange={(e) => setAnimeQuery(e.target.value)}
                  placeholder="Search anime to auto-fill MAL ID & title..."
                  className="h-10 w-full rounded-md border border-[#252525] bg-[#080808] pl-9 pr-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>
              {searchingAnime && (
                <p className="mt-1.5 text-[11px] text-[#71717A]">Searching catalog...</p>
              )}
              {animeMatches.length > 0 && (
                <div className="mt-2 divide-y divide-[#1f1f1f] overflow-hidden rounded-md border border-[#252525] bg-[#0a0a0a]">
                  {animeMatches.map((a) => (
                    <button
                      key={a.mal_id}
                      type="button"
                      onClick={() => handleSelectCatalogAnime(a)}
                      className="flex w-full items-center gap-3 p-2 text-left hover:bg-[#161616] cursor-pointer"
                    >
                      <div className="h-10 w-7 shrink-0 overflow-hidden rounded bg-[#181818]">
                        <AnimePoster anime={a} alt={a.title} title={a.title} compact />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-white">{a.title}</p>
                        <p className="font-mono text-[10px] text-[#A1A1AA]">
                          MAL #{a.mal_id} · {a.year || 'TBA'}
                          {a.episodes ? ` · ${a.episodes} eps` : ''}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Anime MAL ID *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={form.animeId}
                    onChange={(e) => setForm((f) => ({ ...f, animeId: e.target.value }))}
                    placeholder="e.g. 52991"
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Episode # (0 = Series)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={form.episodeNumber}
                    onChange={(e) => setForm((f) => ({ ...f, episodeNumber: e.target.value }))}
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Anime Title</label>
                <input
                  type="text"
                  value={form.animeTitle}
                  onChange={(e) => setForm((f) => ({ ...f, animeTitle: e.target.value }))}
                  placeholder="e.g. Frieren: Beyond Journey's End"
                  className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Source Type *</label>
                <select
                  value={form.sourceType}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, sourceType: e.target.value as ManagedSourceType }))
                  }
                  className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                >
                  {SOURCE_TYPES.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[#71717A]">
                  {SOURCE_TYPES.find((o) => o.value === form.sourceType)?.hint}
                </p>
              </div>

              {/* Direct Owned Video Upload Dropzone */}
              {supportsFileUpload && (
                <div className="rounded-md border border-dashed border-[#333] bg-[#0a0a0a] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-white">
                      <FileVideo className="h-4 w-4 text-[#E50914]" />
                      <span>Upload Owned Video File (MP4 / WebM / Ogg)</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#71717A]">Max 250 MB</span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#A1A1AA]">
                    Uploaded files are validated and streamed inside ANIMEVERSE with HTTP byte-range
                    seeking. Or paste a licensed HTTPS MP4/HLS URL below.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <label className="inline-flex h-9 items-center gap-2 rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-3.5 text-xs font-medium text-white hover:bg-[#E50914] transition-colors cursor-pointer">
                      <Upload className="h-3.5 w-3.5" />
                      <span>{uploading ? `Uploading ${uploadProgress}%...` : 'Upload to Server'}</span>
                      <input
                        type="file"
                        accept=".mp4,.webm,.ogg,.m4v,.mov,video/mp4,video/webm,video/ogg,video/quicktime"
                        disabled={uploading}
                        onChange={handleVideoFileUpload}
                        className="sr-only"
                      />
                    </label>
                    <label className="inline-flex h-9 items-center gap-2 rounded-md border border-[#303030] bg-[#111111] px-3.5 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer">
                      <Eye className="h-3.5 w-3.5 text-[#E50914]" />
                      <span>Local Preview (Temporary)</span>
                      <input
                        type="file"
                        accept=".mp4,.webm,video/mp4,video/webm"
                        onChange={(e) => {
                          const picked = e.target.files?.[0];
                          e.target.value = '';
                          if (!picked) return;
                          const check = validateVideoFileForStorage(picked);
                          if (!check.ok) {
                            setFormError(check.error);
                            return;
                          }
                          setFormError(null);
                          setLocalPreviewFile(picked);
                        }}
                        className="sr-only"
                      />
                    </label>
                    {uploadedFileMeta && (
                      <span className="font-mono text-[11px] text-emerald-300 truncate">
                        Ready ({formatBytes(uploadedFileMeta.sizeBytes)})
                      </span>
                    )}
                  </div>
                  {localPreviewFile && (
                    <div className="mt-4">
                      <LocalVideoPreviewPlayer
                        file={localPreviewFile}
                        fileName={localPreviewFile.name}
                        fileSizeBytes={localPreviewFile.size}
                        contentType={localPreviewFile.type || 'video/mp4'}
                        episodeLabel={
                          form.episodeNumber && form.episodeNumber !== '0'
                            ? `Episode ${form.episodeNumber}`
                            : undefined
                        }
                        episodeTitle={form.animeTitle || undefined}
                        onClose={() => setLocalPreviewFile(null)}
                      />
                    </div>
                  )}
                  {uploading && (
                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#1f1f1f]">
                      <div
                        className="h-full bg-[#E50914] transition-all duration-150"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">
                  Provider / Source Name *
                </label>
                <input
                  type="text"
                  required
                  value={form.providerName}
                  onChange={(e) => setForm((f) => ({ ...f, providerName: e.target.value }))}
                  placeholder="e.g. Owned 1080p MP4, Licensed HLS CDN, Crunchyroll"
                  className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                />
              </div>

              {requiresStreamUrl && (
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    {isHlsType
                      ? 'Authorized HTTPS HLS Playlist URL (.m3u8) *'
                      : isIframeType
                        ? 'Authorized Embed URL *'
                        : 'Video Stream URL (Uploaded Path, HTTPS MP4, or HTTPS .m3u8) *'}
                  </label>
                  <input
                    type="text"
                    required={requiresStreamUrl}
                    value={form.embedUrl}
                    onChange={(e) => setForm((f) => ({ ...f, embedUrl: e.target.value }))}
                    placeholder={
                      isHlsType
                        ? 'https://cdn.example.com/episode-1/master.m3u8'
                        : isIframeType
                          ? 'https://www.youtube-nocookie.com/embed/...'
                          : '/api/media/videos/... or https://cdn.example.com/episode-1.mp4'
                    }
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-[#71717A]">
                    {isHlsType
                      ? 'Must be a public HTTPS .m3u8 stream with browser CORS enabled.'
                      : isIframeType
                        ? `Allowlisted iframe hosts: ${
                            allowedOrigins.length > 0
                              ? allowedOrigins.join(', ')
                              : 'youtube-nocookie.com, youtube.com, player.vimeo.com, dailymotion.com'
                          }`
                        : 'Accepts uploaded ANIMEVERSE video paths, public HTTPS MP4/WebM/Ogg files, or public HTTPS .m3u8 HLS streams.'}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Official Website URL
                  </label>
                  <input
                    type="url"
                    value={form.officialWebsiteUrl}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, officialWebsiteUrl: e.target.value }))
                    }
                    placeholder="https://example.com"
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Official Viewing URL {form.sourceType === 'official_provider' ? '*' : ''}
                  </label>
                  <input
                    type="url"
                    required={form.sourceType === 'official_provider'}
                    value={form.officialUrl}
                    onChange={(e) => setForm((f) => ({ ...f, officialUrl: e.target.value }))}
                    placeholder="https://example.com/series/..."
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Country / Region
                  </label>
                  <input
                    type="text"
                    value={form.region}
                    onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))}
                    placeholder="e.g. Global, US/CA/UK"
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Availability Status
                  </label>
                  <select
                    value={form.availabilityStatus}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        availabilityStatus: e.target.value as AvailabilityStatus,
                      }))
                    }
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                  >
                    {AVAILABILITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Permission Status *
                  </label>
                  <select
                    value={form.permissionStatus}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        permissionStatus: e.target.value as PermissionStatus,
                      }))
                    }
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                  >
                    {PERMISSION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Last Verified Date
                  </label>
                  <input
                    type="date"
                    value={form.verifiedAt}
                    onChange={(e) => setForm((f) => ({ ...f, verifiedAt: e.target.value }))}
                    className="mt-1 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#A1A1AA]">
                  <Lock className="h-3.5 w-3.5 text-[#E50914]" />
                  <span>Licensing Notes (Admin-Only Private — Never Exposed Publicly)</span>
                </label>
                <textarea
                  rows={2}
                  value={form.licensingNotes}
                  onChange={(e) => setForm((f) => ({ ...f, licensingNotes: e.target.value }))}
                  placeholder="Ownership proof, license ID, or distributor authorization reference..."
                  className="mt-1 w-full rounded-md border border-[#252525] bg-[#080808] p-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2.5 text-xs text-[#D4D4D8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                  className="h-4 w-4 accent-[#E50914]"
                />
                <span>Enabled (playable inside Watch page when Permission Status is Verified)</span>
              </label>

              {formError && (
                <div className="flex items-start gap-2 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-3 py-2.5 text-xs text-[#FCA5A5]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {formSuccess && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{formSuccess}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || uploading}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[#E50914] text-sm font-semibold text-white hover:bg-[#B20710] transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Validating & Saving...'
                    : editingId !== null
                      ? 'Save Source Changes'
                      : 'Add Streaming Source'}
                </span>
              </button>
            </form>
          </div>
        </section>

        {/* RIGHT 7 COLS: Managed Sources Directory */}
        <section className="lg:col-span-7 space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#252525] bg-[#111111] p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#A1A1AA]">
              <Filter className="h-3.5 w-3.5 text-[#E50914]" />
              <span>Filter:</span>
            </div>
            <input
              type="number"
              min={1}
              value={filterAnimeId}
              onChange={(e) => setFilterAnimeId(e.target.value)}
              placeholder="Anime MAL ID"
              className="h-9 w-36 rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
            />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              aria-label="Filter by permission status"
              className="h-9 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
            >
              <option value="">All Permissions</option>
              <option value="verified">Verified</option>
              <option value="pending">Pending</option>
              <option value="revoked">Revoked</option>
            </select>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              aria-label="Filter by source type"
              className="h-9 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
            >
              <option value="">All Types</option>
              {SOURCE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>

            {(filterAnimeId || filterStatus || filterType) && (
              <button
                type="button"
                onClick={() => {
                  setFilterAnimeId('');
                  setFilterStatus('');
                  setFilterType('');
                }}
                className="ml-auto text-xs text-[#E50914] hover:underline cursor-pointer"
              >
                Clear Filters
              </button>
            )}
          </div>

          {loadError && (
            <div className="rounded-md border border-[#E50914]/50 bg-[#1a0d0d] p-4 text-xs text-[#FCA5A5]">
              {loadError}
            </div>
          )}

          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((k) => (
                <div key={k} className="h-32 animate-pulse rounded-lg bg-[#111111]" />
              ))}
            </div>
          ) : sources.length === 0 ? (
            <div className="rounded-lg border border-[#252525] bg-[#111111] p-10 text-center">
              <ShieldCheck className="mx-auto h-8 w-8 text-[#71717A]" />
              <p className="mt-3 font-display text-base font-semibold text-white">
                No episode streaming sources configured yet
              </p>
              <p className="mt-1 text-xs text-[#A1A1AA]">
                Upload your own MP4/WebM/Ogg episode video or attach a licensed MP4 / HLS (.m3u8)
                URL using the form to enable direct in-app playback on the Watch page.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sources.map((src) => {
                const isPublic = src.enabled && src.permissionStatus === 'verified';
                return (
                  <article
                    key={src.id}
                    className="rounded-lg border border-[#252525] bg-[#111111] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[10px] text-[#71717A]">#{src.id}</span>
                          <span className="font-display text-sm font-bold text-white">
                            {src.providerName}
                          </span>
                          <span className="rounded border border-[#333] bg-[#0b0b0b] px-2 py-0.5 font-mono text-[10px] text-[#D4D4D8]">
                            {src.sourceType}
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
                              src.permissionStatus === 'verified'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : src.permissionStatus === 'pending'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                  : 'border-[#E50914]/50 bg-[#E50914]/15 text-[#FCA5A5]'
                            }`}
                          >
                            {src.permissionStatus}
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                              isPublic
                                ? 'bg-[#E50914]/20 text-[#FCA5A5]'
                                : 'bg-zinc-800 text-zinc-400'
                            }`}
                          >
                            {isPublic ? 'Playable on Watch Page' : 'Hidden'}
                          </span>
                        </div>

                        <p className="mt-1 text-xs text-[#D4D4D8]">
                          Anime #{src.animeId}
                          {src.animeTitle ? ` · ${src.animeTitle}` : ''} ·{' '}
                          {src.episodeNumber === 0
                            ? 'Series-wide'
                            : `Episode ${src.episodeNumber}`}{' '}
                          · Region: {src.region} · {src.availabilityStatus.replace(/_/g, ' ')}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <Link
                          to={`/watch/${src.animeId}${
                            src.episodeNumber > 0 ? `?ep=${src.episodeNumber}` : ''
                          }`}
                          className="inline-flex h-8 items-center gap-1 rounded border border-[#252525] bg-[#080808] px-2.5 text-[11px] text-[#D4D4D8] hover:border-[#E50914] hover:text-white"
                        >
                          <span>Watch</span>
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleEdit(src)}
                          aria-label={`Edit source ${src.id}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-white cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(src)}
                          aria-label={`Delete source ${src.id}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#E50914] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1 font-mono text-[11px] text-[#A1A1AA] break-all">
                      {src.embedUrl && <p>Stream/Embed: {src.embedUrl}</p>}
                      {src.officialUrl && <p>External URL: {src.officialUrl}</p>}
                      {src.verifiedAt && <p>Verified Date: {src.verifiedAt.slice(0, 10)}</p>}
                    </div>

                    {src.licensingNotes && (
                      <div className="flex items-start gap-2 rounded border border-[#232323] bg-[#0b0b0b] px-3 py-2 text-[11px] text-[#A1A1AA]">
                        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E50914]" />
                        <span>
                          <strong className="text-[#D4D4D8]">Private Licensing Note:</strong>{' '}
                          {src.licensingNotes}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 border-t border-[#1d1d1d] pt-2.5">
                      <button
                        type="button"
                        onClick={() => handleQuickToggle(src, { enabled: !src.enabled })}
                        className="h-7 rounded border border-[#2a2a2a] bg-[#080808] px-2.5 text-[11px] font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white cursor-pointer"
                      >
                        {src.enabled ? 'Disable' : 'Enable'}
                      </button>
                      {src.permissionStatus !== 'verified' ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleQuickToggle(src, { permissionStatus: 'verified' })
                          }
                          className="h-7 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          Mark Verified
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            handleQuickToggle(src, { permissionStatus: 'revoked' })
                          }
                          className="h-7 rounded border border-[#E50914]/40 bg-[#E50914]/10 px-2.5 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#E50914]/20 cursor-pointer"
                        >
                          Revoke Permission
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
