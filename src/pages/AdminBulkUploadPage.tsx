import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileVideo,
  Filter,
  FolderTree,
  HardDrive,
  Layers,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { LocalVideoPreviewPlayer } from '../components/LocalVideoPreviewPlayer';
import { useAuth } from '../context/AuthContext';
import { getAnimePoster } from '../lib/assets';
import { getVideoExtension, parseEpisodeFilename } from '../lib/episodeParser';
import { firebaseStorageBucket } from '../lib/firebase';
import { api } from '../services/api';
import {
  buildEpisodeStoragePath,
  validateVideoFileForStorage,
  type SupportedFirstReleaseVideoExt,
  type SupportedFirstReleaseVideoMime,
} from '../services/firebaseStorageService';
import {
  connectGoogleDrive,
  hasDriveAccessToken,
  subscribeDriveAuth,
} from '../services/googleDriveService';
import {
  DEFAULT_VIDEO_STORAGE_PROVIDER,
  firebaseVideoStorageService,
  getVideoStorageService,
  localPreviewStorageService,
  type LocalPreviewRecord,
  type VideoStorageProviderId,
} from '../services/videoStorageService';
import type {
  AdminEpisodeDashboardPayload,
  AnimeEpisodeRecord,
  CsvValidationPayload,
  EpisodeUploadStatus,
  FirebaseStorageAvailability,
  JikanAnime,
  PermissionStatus,
} from '../types/anime';

type WorkspaceTab = 'upload' | 'csv' | 'manage';
type QueueItemStatus =
  | 'queued'
  | 'uploading'
  | 'paused'
  | 'preview_attached'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

interface QueuedFileItem {
  localId: string;
  file: File;
  contentType: SupportedFirstReleaseVideoMime;
  ext: SupportedFirstReleaseVideoExt;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  patternMatched: string | null;
  progress: number;
  bytesTransferred: number;
  status: QueueItemStatus;
  error?: string;
  savedEpisode?: AnimeEpisodeRecord;
  localPreviewKey?: string;
}

interface BulkUrlRow {
  localId: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  playbackUrl: string;
  status: 'idle' | 'saving' | 'succeeded' | 'failed';
  error?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatCode(season: number, ep: number): string {
  return `S${String(season).padStart(2, '0')}E${String(ep).padStart(2, '0')}`;
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getUploadStatusBadge(status: EpisodeUploadStatus): { label: string; className: string } {
  switch (status) {
    case 'uploaded':
      return {
        label: 'Uploaded File',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      };
    case 'external_hls':
      return {
        label: 'Authorized HLS',
        className: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
      };
    case 'external_mp4':
      return {
        label: 'Authorized MP4',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      };
    case 'awaiting_video':
      return {
        label: 'Awaiting Video',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'border-[#E50914]/50 bg-[#E50914]/15 text-[#FCA5A5]',
      };
  }
}

export function AdminBulkUploadPage() {
  const { user, loading: authLoading } = useAuth();
  const [searchParams] = useSearchParams();
  const initialAnimeIdParam = searchParams.get('animeId') || '';

  const isAdmin = Boolean(user && (user.role === 'admin' || user.role === 'moderator'));

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('upload');

  // Dashboard metrics, live Firebase Storage availability & recent activity
  const [dashboard, setDashboard] = useState<AdminEpisodeDashboardPayload | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [firebaseStorageStatus, setFirebaseStorageStatus] =
    useState<FirebaseStorageAvailability | null>(null);
  const [checkingFirebaseStorage, setCheckingFirebaseStorage] = useState(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(() => hasDriveAccessToken());
  const [connectingDrive, setConnectingDrive] = useState(false);

  // Selected Anime + Default Season for Bulk Upload
  const [selectedAnime, setSelectedAnime] = useState<{
    mal_id: number;
    title: string;
    poster: string;
    episodes: number | null;
    year: number | null;
  } | null>(null);
  const [manualAnimeId, setManualAnimeId] = useState(initialAnimeIdParam);
  const [defaultSeason, setDefaultSeason] = useState<number>(1);
  const [defaultPermission, setDefaultPermission] = useState<PermissionStatus>('verified');
  const [uploadStorageTarget, setUploadStorageTarget] = useState<VideoStorageProviderId>(
    DEFAULT_VIDEO_STORAGE_PROVIDER
  );
  const [authorizedToDistribute, setAuthorizedToDistribute] = useState<boolean>(false);
  const [overwriteDuplicates, setOverwriteDuplicates] = useState<boolean>(false);
  const [saveMetadataWithLocalPreview, setSaveMetadataWithLocalPreview] = useState<boolean>(true);

  // Quick single-episode metadata form (no video upload required)
  const [quickEpNumber, setQuickEpNumber] = useState<number>(1);
  const [quickEpTitle, setQuickEpTitle] = useState<string>('');
  const [savingQuickMeta, setSavingQuickMeta] = useState<boolean>(false);
  const [quickMetaFeedback, setQuickMetaFeedback] = useState<string | null>(null);
  const [quickMetaError, setQuickMetaError] = useState<string | null>(null);

  // Active Temporary Local Video Preview Player state
  const [activePreviewTarget, setActivePreviewTarget] = useState<
    | {
        kind: 'queue_file';
        localId: string;
        file: File;
        fileName: string;
        fileSizeBytes: number;
        contentType: string;
        episodeLabel: string;
        episodeTitle: string;
      }
    | {
        kind: 'attached_preview';
        record: LocalPreviewRecord;
      }
    | null
  >(null);

  // Live list of temporary local preview attachments held by LocalPreviewVideoStorageService
  const [localPreviews, setLocalPreviews] = useState<LocalPreviewRecord[]>(() =>
    localPreviewStorageService.listAllRecordsSync()
  );
  const [editingPreviewKey, setEditingPreviewKey] = useState<string | null>(null);
  const [previewEditDraft, setPreviewEditDraft] = useState<{
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
  }>({ seasonNumber: 1, episodeNumber: 1, episodeTitle: '' });

  // Catalog search picker
  const [animeQuery, setAnimeQuery] = useState('');
  const [animeMatches, setAnimeMatches] = useState<JikanAnime[]>([]);
  const [searchingAnime, setSearchingAnime] = useState(false);

  // Existing episodes in DB for the selected anime (used for live duplicate detection)
  const [selectedAnimeDbEpisodes, setSelectedAnimeDbEpisodes] = useState<AnimeEpisodeRecord[]>([]);

  // Bulk file upload queue
  const [queue, setQueue] = useState<QueuedFileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isBatchUploading, setIsBatchUploading] = useState(false);
  const [uploadBanner, setUploadBanner] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadControllersRef = useRef<
    Map<string, { pause?: () => boolean; resume?: () => boolean; cancel: () => void }>
  >(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Subscribe to live changes in LocalPreviewVideoStorageService & Google Drive auth
  useEffect(() => {
    const unsubPreview = localPreviewStorageService.subscribe(() => {
      const nextList = localPreviewStorageService.listAllRecordsSync();
      setLocalPreviews(nextList);
      setActivePreviewTarget((prev) => {
        if (prev?.kind === 'attached_preview') {
          const updated = nextList.find((r) => r.key === prev.record.key);
          return updated ? { kind: 'attached_preview', record: updated } : null;
        }
        return prev;
      });
    });
    const unsubDrive = subscribeDriveAuth(() => {
      setDriveConnected(hasDriveAccessToken());
    });
    return () => {
      unsubPreview();
      unsubDrive();
    };
  }, []);

  const handleConnectGoogleDrive = async () => {
    setConnectingDrive(true);
    setUploadError(null);
    try {
      await connectGoogleDrive();
      setDriveConnected(true);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to connect to Google Drive.'
      );
    } finally {
      setConnectingDrive(false);
    }
  };

  // Bulk HLS / MP4 URL attacher
  const [urlRows, setUrlRows] = useState<BulkUrlRow[]>([
    {
      localId: 'url-init-1',
      seasonNumber: 1,
      episodeNumber: 1,
      episodeTitle: 'Episode 1',
      playbackUrl: '',
      status: 'idle',
    },
  ]);
  const [bulkUrlPaste, setBulkUrlPaste] = useState('');
  const [attachingUrls, setAttachingUrls] = useState(false);
  const [urlFeedback, setUrlFeedback] = useState<string | null>(null);

  // Bulk CSV Import
  const [csvText, setCsvText] = useState('');
  const [csvOverwrite, setCsvOverwrite] = useState(false);
  const [validatingCsv, setValidatingCsv] = useState(false);
  const [committingCsv, setCommittingCsv] = useState(false);
  const [csvValidation, setCsvValidation] = useState<CsvValidationPayload | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvSuccess, setCsvSuccess] = useState<string | null>(null);

  // Managed Episodes Table
  const [managedEpisodes, setManagedEpisodes] = useState<AnimeEpisodeRecord[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [filterAnimeId, setFilterAnimeId] = useState(initialAnimeIdParam);
  const [filterSeason, setFilterSeason] = useState('');
  const [filterUploadStatus, setFilterUploadStatus] = useState('');
  const [filterPermStatus, setFilterPermStatus] = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [editingEpisodeId, setEditingEpisodeId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    permissionStatus: PermissionStatus;
  }>({ seasonNumber: 1, episodeNumber: 1, episodeTitle: '', permissionStatus: 'verified' });
  const [manageNotice, setManageNotice] = useState<string | null>(null);
  const [manageError, setManageError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingDashboard(true);
    setDashboardError(null);
    try {
      const data = await api.getAdminEpisodesDashboard();
      setDashboard(data);
      if (data.storageInfo?.firebaseStorage) {
        setFirebaseStorageStatus(data.storageInfo.firebaseStorage);
      }
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
    } finally {
      setLoadingDashboard(false);
    }
  }, [isAdmin]);

  const handleRecheckFirebaseStorage = useCallback(async () => {
    if (!isAdmin) return;
    setCheckingFirebaseStorage(true);
    try {
      const status = await firebaseVideoStorageService.checkAvailability(true);
      setFirebaseStorageStatus(status);
    } catch (err) {
      setFirebaseStorageStatus({
        configured: Boolean(firebaseStorageBucket),
        available: false,
        verified: false,
        projectId: 'knitted-insight-mq6d2',
        bucketName: firebaseStorageBucket,
        statusCode: 'unreachable',
        reason:
          err instanceof Error
            ? err.message
            : 'Unable to verify Firebase Cloud Storage availability right now.',
        checkedAt: new Date().toISOString(),
        requirements: [],
      });
    } finally {
      setCheckingFirebaseStorage(false);
    }
  }, [isAdmin]);

  const firebaseStorageReady = Boolean(
    firebaseStorageStatus?.available && firebaseStorageStatus?.verified
  );

  const loadManagedEpisodes = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingEpisodes(true);
    setManageError(null);
    try {
      const parsedAnime = Number(filterAnimeId);
      const parsedSeason = Number(filterSeason);
      const res = await api.getAdminEpisodes({
        animeId: Number.isInteger(parsedAnime) && parsedAnime > 0 ? parsedAnime : undefined,
        seasonNumber: Number.isInteger(parsedSeason) && parsedSeason > 0 ? parsedSeason : undefined,
        uploadStatus: filterUploadStatus || undefined,
        permissionStatus: filterPermStatus || undefined,
        q: filterSearch.trim() || undefined,
      });
      setManagedEpisodes(res.episodes || []);
    } catch (err) {
      setManageError(err instanceof Error ? err.message : 'Unable to load episode records.');
    } finally {
      setLoadingEpisodes(false);
    }
  }, [isAdmin, filterAnimeId, filterSeason, filterUploadStatus, filterPermStatus, filterSearch]);

  const loadSelectedAnimeEpisodes = useCallback(
    async (animeId: number) => {
      if (!isAdmin || !animeId) {
        setSelectedAnimeDbEpisodes([]);
        return;
      }
      try {
        const res = await api.getAdminEpisodes({ animeId });
        setSelectedAnimeDbEpisodes(res.episodes || []);
      } catch {
        setSelectedAnimeDbEpisodes([]);
      }
    },
    [isAdmin]
  );

  useEffect(() => {
    if (isAdmin) {
      loadDashboard();
      loadManagedEpisodes();
    } else if (!authLoading) {
      setLoadingDashboard(false);
    }
  }, [isAdmin, authLoading, loadDashboard, loadManagedEpisodes]);

  // Prefill anime if ?animeId= is provided
  useEffect(() => {
    const numId = Number(initialAnimeIdParam);
    if (!isAdmin || !Number.isInteger(numId) || numId <= 0) return;
    let cancelled = false;
    api
      .getAnimeDetails(numId)
      .then((res) => {
        if (cancelled || !res.anime) return;
        setSelectedAnime({
          mal_id: res.anime.mal_id,
          title: res.anime.title,
          poster: getAnimePoster(res.anime),
          episodes: res.anime.episodes ?? null,
          year: res.anime.year ?? null,
        });
        setManualAnimeId(String(res.anime.mal_id));
      })
      .catch(() => {
        // Fallback to manual ID only
      });
    return () => {
      cancelled = true;
    };
  }, [initialAnimeIdParam, isAdmin]);

  // Keep existing DB episodes for selected anime synced for live duplicate warnings
  const effectiveAnimeId = selectedAnime?.mal_id ?? (Number(manualAnimeId) > 0 ? Number(manualAnimeId) : 0);
  useEffect(() => {
    if (effectiveAnimeId > 0) {
      loadSelectedAnimeEpisodes(effectiveAnimeId);
    } else {
      setSelectedAnimeDbEpisodes([]);
    }
  }, [effectiveAnimeId, loadSelectedAnimeEpisodes]);

  // Debounced Jikan catalog search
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
        .searchAnime({ q, limit: 6, order_by: 'popularity' })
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

  // Cleanup active upload controllers on unmount
  useEffect(() => {
    const controllers = uploadControllersRef.current;
    return () => {
      controllers.forEach((ctrl) => ctrl.cancel());
      controllers.clear();
    };
  }, []);

  const handleSelectCatalogAnime = (anime: JikanAnime) => {
    setSelectedAnime({
      mal_id: anime.mal_id,
      title: anime.title,
      poster: getAnimePoster(anime),
      episodes: anime.episodes ?? null,
      year: anime.year ?? null,
    });
    setManualAnimeId(String(anime.mal_id));
    setAnimeQuery('');
    setAnimeMatches([]);
  };

  // Duplicate detection maps for the file queue
  const dbEpisodeKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const ep of selectedAnimeDbEpisodes) {
      if (ep.uploadStatus === 'uploaded' || ep.uploadStatus === 'external_hls' || ep.uploadStatus === 'external_mp4') {
        set.add(`${ep.seasonNumber}:${ep.episodeNumber}`);
      }
    }
    return set;
  }, [selectedAnimeDbEpisodes]);

  const queueDuplicateKeys = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of queue) {
      if (item.status === 'succeeded') continue;
      const k = `${item.seasonNumber}:${item.episodeNumber}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const dupes = new Set<string>();
    counts.forEach((c, k) => {
      if (c > 1) dupes.add(k);
    });
    return dupes;
  }, [queue]);

  const addFilesToQueue = useCallback(
    (incomingFiles: FileList | File[]) => {
      setUploadError(null);
      setUploadBanner(null);
      const list = Array.from(incomingFiles);
      if (list.length === 0) return;

      const rejected: string[] = [];
      const nextItems: QueuedFileItem[] = [];

      // Compute next fallback episode number cleanly
      let nextFallbackEp =
        queue.reduce((max, q) => Math.max(max, q.episodeNumber), 0) + 1;

      for (const file of list) {
        const validation = validateVideoFileForStorage(file);
        if (!validation.ok) {
          rejected.push(validation.error);
          continue;
        }
        const parsed = parseEpisodeFilename(file.name, defaultSeason, nextFallbackEp);
        const resolvedSeason = parsed.seasonNumber ?? defaultSeason;
        const resolvedEpisode = parsed.episodeNumber ?? nextFallbackEp;
        nextFallbackEp = Math.max(nextFallbackEp + 1, resolvedEpisode + 1);

        nextItems.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
          file,
          contentType: validation.contentType,
          ext: validation.ext,
          seasonNumber: resolvedSeason,
          episodeNumber: resolvedEpisode,
          episodeTitle: parsed.episodeTitle,
          patternMatched: parsed.detectedPattern,
          progress: 0,
          bytesTransferred: 0,
          status: 'queued',
        });
      }

      if (rejected.length > 0) {
        setUploadError(`Skipped ${rejected.length} invalid file(s): ${rejected.join('; ')}`);
      }
      if (nextItems.length > 0) {
        setQueue((prev) =>
          [...prev, ...nextItems].sort((a, b) =>
            a.seasonNumber !== b.seasonNumber
              ? a.seasonNumber - b.seasonNumber
              : a.episodeNumber - b.episodeNumber
          )
        );
      }
    },
    [defaultSeason, queue]
  );

  const updateQueueItem = (
    localId: string,
    patch: Partial<Pick<QueuedFileItem, 'seasonNumber' | 'episodeNumber' | 'episodeTitle'>>
  ) => {
    setQueue((prev) =>
      prev.map((item) =>
        item.localId === localId
          ? {
              ...item,
              ...patch,
              status: item.status === 'failed' || item.status === 'cancelled' ? 'queued' : item.status,
              error: undefined,
            }
          : item
      )
    );
  };

  const removeQueueItem = (localId: string) => {
    const ctrl = uploadControllersRef.current.get(localId);
    if (ctrl) {
      ctrl.cancel();
      uploadControllersRef.current.delete(localId);
    }
    setActivePreviewTarget((prev) =>
      prev?.kind === 'queue_file' && prev.localId === localId ? null : prev
    );
    setQueue((prev) => prev.filter((item) => item.localId !== localId));
  };

  const pauseQueueItem = (localId: string) => {
    const ctrl = uploadControllersRef.current.get(localId);
    if (ctrl?.pause && ctrl.pause()) {
      setQueue((prev) =>
        prev.map((q) => (q.localId === localId ? { ...q, status: 'paused' } : q))
      );
    }
  };

  const resumeQueueItem = (localId: string) => {
    const ctrl = uploadControllersRef.current.get(localId);
    if (ctrl?.resume && ctrl.resume()) {
      setQueue((prev) =>
        prev.map((q) => (q.localId === localId ? { ...q, status: 'uploading' } : q))
      );
    }
  };

  const cancelQueueItem = (localId: string) => {
    const ctrl = uploadControllersRef.current.get(localId);
    if (ctrl) {
      ctrl.cancel();
      uploadControllersRef.current.delete(localId);
    }
  };

  const handleSaveQuickMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickMetaError(null);
    setQuickMetaFeedback(null);

    if (!effectiveAnimeId) {
      setQuickMetaError('Select an anime from the Jikan catalog or enter a valid Anime MAL ID first.');
      return;
    }

    setSavingQuickMeta(true);
    try {
      const res = await api.saveAdminEpisodeMetadata({
        animeId: effectiveAnimeId,
        animeTitle: selectedAnime?.title || '',
        poster: selectedAnime?.poster || '',
        seasonNumber: defaultSeason,
        episodeNumber: quickEpNumber,
        episodeTitle: quickEpTitle.trim() || `Episode ${quickEpNumber}`,
        overwrite: overwriteDuplicates,
      });
      setQuickMetaFeedback(res.notice);
      setQuickEpNumber((n) => n + 1);
      setQuickEpTitle('');
      await Promise.all([
        loadDashboard(),
        loadManagedEpisodes(),
        loadSelectedAnimeEpisodes(effectiveAnimeId),
      ]);
    } catch (err) {
      setQuickMetaError(err instanceof Error ? err.message : 'Unable to save episode metadata.');
    } finally {
      setSavingQuickMeta(false);
    }
  };

  const handleSaveLocalPreviewEdit = (key: string) => {
    setUploadError(null);
    try {
      localPreviewStorageService.updateMetadataSync(key, previewEditDraft);
      setEditingPreviewKey(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to update preview metadata.');
    }
  };

  const handleRemoveLocalPreview = async (key: string) => {
    await localPreviewStorageService.deleteVideo({ localPreviewKey: key });
    setQueue((prev) =>
      prev.map((q) =>
        q.localPreviewKey === key
          ? { ...q, status: 'queued', progress: 0, localPreviewKey: undefined }
          : q
      )
    );
  };

  const uploadSingleQueueItem = useCallback(
    async (item: QueuedFileItem): Promise<boolean> => {
      if (!effectiveAnimeId) {
        setUploadError('Please select an anime from the catalog (or enter a valid MAL ID) first.');
        return false;
      }

      if (uploadStorageTarget === 'firebase_storage' && !firebaseStorageReady) {
        const unavailableReason =
          firebaseStorageStatus?.reason ||
          'Firebase Cloud Storage bucket is not yet enabled or verified. Switch to Local Preview or Google Drive.';
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? { ...q, status: 'failed', error: unavailableReason }
              : q
          )
        );
        return false;
      }

      if (uploadStorageTarget === 'google_drive' && !hasDriveAccessToken()) {
        const driveReason =
          'Connect your Google Drive account using "Sign in with Google" before uploading to Google Drive.';
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? { ...q, status: 'failed', error: driveReason }
              : q
          )
        );
        return false;
      }

      const key = `${item.seasonNumber}:${item.episodeNumber}`;
      if (
        uploadStorageTarget !== 'local_preview' &&
        uploadStorageTarget !== 'google_drive' &&
        !overwriteDuplicates &&
        dbEpisodeKeySet.has(key)
      ) {
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: 'failed',
                  error: `Duplicate episode: ${formatCode(item.seasonNumber, item.episodeNumber)} already exists in database. Enable overwrite to replace it.`,
                }
              : q
          )
        );
        return false;
      }

      const effectivePerm: PermissionStatus =
        authorizedToDistribute && defaultPermission === 'verified' ? 'verified' : 'pending';
      const storageService = getVideoStorageService(uploadStorageTarget);

      setQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId
            ? { ...q, status: 'uploading', progress: 0, bytesTransferred: 0, error: undefined }
            : q
        )
      );

      try {
        const result = await storageService.uploadVideo({
          file: item.file,
          animeId: effectiveAnimeId,
          animeTitle: selectedAnime?.title || '',
          poster: selectedAnime?.poster || '',
          seasonNumber: item.seasonNumber,
          episodeNumber: item.episodeNumber,
          episodeTitle: item.episodeTitle.trim() || `Episode ${item.episodeNumber}`,
          overwrite: overwriteDuplicates,
          authorizedToDistribute,
          permissionStatus: effectivePerm,
          onControllerReady: (ctrl) => {
            uploadControllersRef.current.set(item.localId, ctrl);
          },
          onProgress: (snap) => {
            setQueue((prev) =>
              prev.map((q) => {
                if (q.localId !== item.localId) return q;
                return {
                  ...q,
                  progress: snap.percent,
                  bytesTransferred: snap.bytesTransferred,
                  status:
                    snap.state === 'paused'
                      ? 'paused'
                      : snap.state === 'running'
                        ? 'uploading'
                        : q.status,
                };
              })
            );
          },
        });

        uploadControllersRef.current.delete(item.localId);

        // Stage 1 Local Video Preview: optionally persist episode metadata as Awaiting Video (never fake uploaded!)
        let savedMetadataRecord: AnimeEpisodeRecord | undefined = result.savedEpisode;
        if (result.isTemporary && saveMetadataWithLocalPreview) {
          try {
            const metaRes = await api.saveAdminEpisodeMetadata({
              animeId: effectiveAnimeId,
              animeTitle: selectedAnime?.title || '',
              poster: selectedAnime?.poster || '',
              seasonNumber: item.seasonNumber,
              episodeNumber: item.episodeNumber,
              episodeTitle: item.episodeTitle.trim() || `Episode ${item.episodeNumber}`,
              overwrite: true,
            });
            savedMetadataRecord = metaRes.episode;
          } catch {
            // Local preview still attaches cleanly even if metadata already exists
          }
        }

        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: result.isTemporary ? 'preview_attached' : 'succeeded',
                  progress: 100,
                  bytesTransferred: item.file.size,
                  savedEpisode: savedMetadataRecord,
                  localPreviewKey: result.isTemporary ? result.id : undefined,
                  error: undefined,
                }
              : q
          )
        );
        return true;
      } catch (err) {
        uploadControllersRef.current.delete(item.localId);
        const errCode =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        const isCancelled =
          errCode === 'storage/canceled' ||
          (err instanceof DOMException && err.name === 'AbortError');
        const message = isCancelled
          ? 'Action cancelled by admin.'
          : err instanceof Error
            ? err.message
            : 'Operation failed.';
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: isCancelled ? 'cancelled' : 'failed',
                  error: message,
                }
              : q
          )
        );
        return false;
      }
    },
    [
      effectiveAnimeId,
      selectedAnime,
      overwriteDuplicates,
      defaultPermission,
      authorizedToDistribute,
      uploadStorageTarget,
      saveMetadataWithLocalPreview,
      dbEpisodeKeySet,
      firebaseStorageReady,
      firebaseStorageStatus,
    ]
  );

  const runBatchUpload = async (onlyFailed = false) => {
    setUploadError(null);
    setUploadBanner(null);

    if (!effectiveAnimeId) {
      setUploadError(
        'Please select an anime from the Jikan catalog or enter a valid Anime MAL ID before proceeding.'
      );
      return;
    }

    if (uploadStorageTarget === 'firebase_storage' && !firebaseStorageReady) {
      setUploadError(
        firebaseStorageStatus?.reason ||
          'Firebase Cloud Storage is currently unavailable because the bucket is not enabled and verified. Switch to Google Drive or Local Preview.'
      );
      return;
    }

    if (uploadStorageTarget === 'google_drive' && !hasDriveAccessToken()) {
      setUploadError(
        'Connect your Google Drive account using "Sign in with Google" before uploading to Google Drive.'
      );
      return;
    }

    if (queueDuplicateKeys.size > 0 && !overwriteDuplicates) {
      setUploadError(
        'Duplicate season/episode numbers detected in your queue. Edit episode numbers so each file maps cleanly.'
      );
      return;
    }

    const targets = queue.filter((item) =>
      onlyFailed
        ? item.status === 'failed' || item.status === 'cancelled'
        : item.status === 'queued' || item.status === 'failed' || item.status === 'cancelled'
    );

    if (targets.length === 0) {
      setUploadBanner('No queued or failed episode files to process.');
      return;
    }

    setIsBatchUploading(true);
    let succeededCount = 0;
    let failedCount = 0;

    for (const item of targets) {
      const ok = await uploadSingleQueueItem(item);
      if (ok) succeededCount += 1;
      else failedCount += 1;
    }

    setIsBatchUploading(false);

    if (uploadStorageTarget === 'local_preview') {
      setUploadBanner(
        `Attached ${succeededCount} temporary local preview(s) for browser testing only (NOT permanently uploaded to cloud storage).${
          saveMetadataWithLocalPreview
            ? ' Episode metadata saved as Awaiting Video.'
            : ''
        }${failedCount > 0 ? ` ${failedCount} failed.` : ''}`
      );
    } else if (uploadStorageTarget === 'google_drive') {
      setUploadBanner(
        `Uploaded ${succeededCount} episode video(s) directly to your Google Drive (ANIMEVERSE/Episodes/Anime ${effectiveAnimeId}/).${
          failedCount > 0 ? ` ${failedCount} failed or cancelled.` : ''
        }`
      );
    } else {
      setUploadBanner(
        `Batch finished: ${succeededCount} uploaded & saved${
          failedCount > 0 ? `, ${failedCount} failed or cancelled (you can retry them below).` : '.'
        }${
          succeededCount > 0 && !authorizedToDistribute
            ? ' Saved as Pending until distribution rights are confirmed.'
            : ''
        }`
      );
    }

    await Promise.all([
      loadDashboard(),
      loadManagedEpisodes(),
      loadSelectedAnimeEpisodes(effectiveAnimeId),
    ]);
  };

  const cancelAllActiveUploads = () => {
    uploadControllersRef.current.forEach((ctrl) => ctrl.cancel());
    uploadControllersRef.current.clear();
  };

  // Bulk HLS / MP4 URL attachment handlers
  const handleAddUrlRow = () => {
    const nextEp = urlRows.reduce((m, r) => Math.max(m, r.episodeNumber), 0) + 1;
    setUrlRows((prev) => [
      ...prev,
      {
        localId: `url-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        seasonNumber: defaultSeason,
        episodeNumber: nextEp,
        episodeTitle: `Episode ${nextEp}`,
        playbackUrl: '',
        status: 'idle',
      },
    ]);
  };

  const handleParseBulkUrlPaste = () => {
    const lines = bulkUrlPaste
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const parsedRows: BulkUrlRow[] = lines.map((line, index) => {
      // Supports either "ep|title|https://..." or plain "https://..."
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 3 && /^\d+$/.test(parts[0])) {
        const epNum = Number(parts[0]);
        return {
          localId: `url-p-${Date.now()}-${index}`,
          seasonNumber: defaultSeason,
          episodeNumber: epNum,
          episodeTitle: parts[1] || `Episode ${epNum}`,
          playbackUrl: parts.slice(2).join('|'),
          status: 'idle',
        };
      }
      const epNum = index + 1;
      return {
        localId: `url-p-${Date.now()}-${index}`,
        seasonNumber: defaultSeason,
        episodeNumber: epNum,
        episodeTitle: `Episode ${epNum}`,
        playbackUrl: line,
        status: 'idle',
      };
    });

    setUrlRows(parsedRows);
    setBulkUrlPaste('');
  };

  const handleAttachAllUrls = async () => {
    setUrlFeedback(null);
    if (!effectiveAnimeId) {
      setUrlFeedback('Select an anime from the catalog (or enter a MAL ID) first.');
      return;
    }

    const targets = urlRows.filter((r) => r.playbackUrl.trim().length > 0 && r.status !== 'succeeded');
    if (targets.length === 0) {
      setUrlFeedback('Enter at least one authorized HTTPS HLS (.m3u8) or MP4 URL.');
      return;
    }

    setAttachingUrls(true);
    let okCount = 0;
    let failCount = 0;

    for (const row of targets) {
      setUrlRows((prev) =>
        prev.map((r) => (r.localId === row.localId ? { ...r, status: 'saving', error: undefined } : r))
      );
      try {
        await api.attachAdminEpisodeUrl({
          animeId: effectiveAnimeId,
          animeTitle: selectedAnime?.title || '',
          poster: selectedAnime?.poster || '',
          seasonNumber: row.seasonNumber,
          episodeNumber: row.episodeNumber,
          episodeTitle: row.episodeTitle.trim() || `Episode ${row.episodeNumber}`,
          playbackUrl: row.playbackUrl.trim(),
          overwrite: overwriteDuplicates,
          permissionStatus: defaultPermission,
        });
        okCount += 1;
        setUrlRows((prev) =>
          prev.map((r) => (r.localId === row.localId ? { ...r, status: 'succeeded' } : r))
        );
      } catch (err) {
        failCount += 1;
        setUrlRows((prev) =>
          prev.map((r) =>
            r.localId === row.localId
              ? { ...r, status: 'failed', error: err instanceof Error ? err.message : 'Failed to attach URL.' }
              : r
          )
        );
      }
    }

    setAttachingUrls(false);
    setUrlFeedback(
      `Attached ${okCount} authorized stream URL(s)${failCount > 0 ? `, ${failCount} failed.` : '.'}`
    );
    await Promise.all([
      loadDashboard(),
      loadManagedEpisodes(),
      loadSelectedAnimeEpisodes(effectiveAnimeId),
    ]);
  };

  // CSV Handlers
  const handleCsvFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvError(null);
    setCsvSuccess(null);
    setCsvValidation(null);
    const text = await file.text();
    setCsvText(text);
    e.target.value = '';
  };

  const handleLoadSampleCsv = () => {
    const targetId = effectiveAnimeId || 38000;
    const sample = [
      'animeId,seasonNumber,episodeNumber,episodeTitle,storagePath',
      `${targetId},1,1,Cruelty,anime/${targetId}/seasons/1/episodes/1.mp4`,
      `${targetId},1,2,Trainer Sakonji Urokodaki,anime/${targetId}/seasons/1/episodes/2.mp4`,
      `${targetId},1,3,Sabito and Makomo,anime/${targetId}/seasons/1/episodes/3.mp4`,
    ].join('\n');
    setCsvText(sample);
    setCsvValidation(null);
    setCsvError(null);
    setCsvSuccess(null);
  };

  const handleValidateCsv = async () => {
    setCsvError(null);
    setCsvSuccess(null);
    setCsvValidation(null);
    if (!csvText.trim()) {
      setCsvError('Paste CSV metadata or upload a .csv file first.');
      return;
    }
    setValidatingCsv(true);
    try {
      const result = await api.validateEpisodeCsv(csvText);
      setCsvValidation(result);
    } catch (err) {
      setCsvError(err instanceof Error ? err.message : 'CSV validation failed.');
    } finally {
      setValidatingCsv(false);
    }
  };

  const handleCommitCsv = async () => {
    setCsvError(null);
    setCsvSuccess(null);
    setCommittingCsv(true);
    try {
      const res = await api.commitEpisodeCsv(csvText, csvOverwrite);
      setCsvSuccess(
        `Imported ${res.imported} new episode record(s)${
          res.updated > 0 ? `, updated ${res.updated}` : ''
        }. ${res.notice}`
      );
      setCsvValidation(null);
      await Promise.all([
        loadDashboard(),
        loadManagedEpisodes(),
        effectiveAnimeId ? loadSelectedAnimeEpisodes(effectiveAnimeId) : Promise.resolve(),
      ]);
    } catch (err) {
      setCsvError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setCommittingCsv(false);
    }
  };

  // Managed Episodes inline editing & status updates
  const startEditEpisode = (ep: AnimeEpisodeRecord) => {
    setEditingEpisodeId(ep.id);
    setEditDraft({
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      episodeTitle: ep.episodeTitle,
      permissionStatus: ep.permissionStatus,
    });
    setManageError(null);
    setManageNotice(null);
  };

  const saveEditEpisode = async (id: number) => {
    setManageError(null);
    setManageNotice(null);
    try {
      await api.updateAdminEpisode(id, editDraft);
      setEditingEpisodeId(null);
      setManageNotice(`Updated episode record #${id}.`);
      await Promise.all([loadDashboard(), loadManagedEpisodes()]);
    } catch (err) {
      setManageError(err instanceof Error ? err.message : 'Unable to update episode.');
    }
  };

  const handleQuickPermission = async (ep: AnimeEpisodeRecord, nextPerm: PermissionStatus) => {
    setManageError(null);
    setManageNotice(null);
    try {
      await api.updateAdminEpisode(ep.id, { permissionStatus: nextPerm });
      setManageNotice(
        `Updated ${formatCode(ep.seasonNumber, ep.episodeNumber)} permission to ${nextPerm}.`
      );
      await Promise.all([loadDashboard(), loadManagedEpisodes()]);
    } catch (err) {
      setManageError(err instanceof Error ? err.message : 'Unable to update permission.');
    }
  };

  const handleDeleteEpisode = async (ep: AnimeEpisodeRecord) => {
    setManageError(null);
    setManageNotice(null);
    try {
      await api.deleteAdminEpisode(ep.id);
      setManageNotice(`Deleted ${formatCode(ep.seasonNumber, ep.episodeNumber)} (${ep.episodeTitle}).`);
      await Promise.all([
        loadDashboard(),
        loadManagedEpisodes(),
        effectiveAnimeId ? loadSelectedAnimeEpisodes(effectiveAnimeId) : Promise.resolve(),
      ]);
    } catch (err) {
      setManageError(err instanceof Error ? err.message : 'Unable to delete episode.');
    }
  };

  // Queue summary stats
  const queueSummary = useMemo(() => {
    let queued = 0;
    let uploading = 0;
    let previewAttached = 0;
    let succeeded = 0;
    let failed = 0;
    let totalBytes = 0;
    for (const item of queue) {
      totalBytes += item.file.size;
      if (item.status === 'queued') queued += 1;
      else if (item.status === 'uploading' || item.status === 'paused') uploading += 1;
      else if (item.status === 'preview_attached') previewAttached += 1;
      else if (item.status === 'succeeded') succeeded += 1;
      else failed += 1;
    }
    return { queued, uploading, previewAttached, succeeded, failed, totalBytes };
  }, [queue]);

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
            Bulk episode uploads, organized media storage, and CSV imports are restricted to
            authorized ANIMEVERSE administrators. All permissions are strictly verified on the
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

  const metrics = dashboard?.metrics;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
      {/* Top Admin Console Header + Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#252525] pb-6">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
            Admin · Streaming Management · Bulk Episode Upload
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-white">
            Bulk Anime Episode Management
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#A1A1AA]">
            Upload multiple authorized episode videos at once, auto-parse season and episode numbers
            from filenames, attach authorized HLS (.m3u8) streams, or import episode metadata via CSV.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/admin/streaming/bulk"
            className="inline-flex h-10 items-center gap-2 rounded-md border border-[#E50914] bg-[#E50914] px-4 text-xs font-semibold text-white"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Bulk Episodes &amp; Dashboard</span>
          </Link>
          <Link
            to="/admin/streaming"
            className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
          >
            <Radio className="h-3.5 w-3.5" />
            <span>Single Sources &amp; Official Platforms</span>
          </Link>
          <Link
            to="/drive"
            className="inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
          >
            <Cloud className="h-3.5 w-3.5 text-[#E50914]" />
            <span>Google Drive Vault</span>
          </Link>
          <button
            type="button"
            onClick={() => {
              loadDashboard();
              loadManagedEpisodes();
            }}
            className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3.5 text-xs font-medium text-[#D4D4D8] hover:border-[#404040] hover:text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Admin Dashboard KPI Grid */}
      <section aria-label="Episode storage dashboard" className="mt-6">
        {dashboardError && (
          <div className="mb-4 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] p-3 text-xs text-[#FCA5A5]">
            {dashboardError}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
          {[
            {
              label: 'Total Anime',
              value: loadingDashboard ? '—' : String(metrics?.totalAnime ?? 0),
              icon: Database,
              accent: 'text-white',
            },
            {
              label: 'Episode Records',
              value: loadingDashboard ? '—' : String(metrics?.totalEpisodeRecords ?? 0),
              icon: Layers,
              accent: 'text-white',
            },
            {
              label: 'Uploaded Episodes',
              value: loadingDashboard ? '—' : String(metrics?.uploadedEpisodes ?? 0),
              icon: FileVideo,
              accent: 'text-emerald-300',
            },
            {
              label: 'Verified Playable',
              value: loadingDashboard ? '—' : String(metrics?.verifiedPlayableEpisodes ?? 0),
              icon: ShieldCheck,
              accent: 'text-emerald-400',
            },
            {
              label: 'Awaiting Video',
              value: loadingDashboard ? '—' : String(metrics?.awaitingVideoEpisodes ?? 0),
              icon: Clock,
              accent: 'text-amber-300',
            },
            {
              label: 'Failed Uploads',
              value: loadingDashboard ? '—' : String(metrics?.failedUploads ?? 0),
              icon: AlertTriangle,
              accent: metrics && metrics.failedUploads > 0 ? 'text-[#FCA5A5]' : 'text-[#A1A1AA]',
            },
            {
              label: 'Storage Usage',
              value: loadingDashboard ? '—' : formatBytes(metrics?.totalStorageBytes ?? 0),
              icon: HardDrive,
              accent: 'text-white',
            },
          ].map((stat) => {
            const Icon = stat.icon;
            return (
              <div
                key={stat.label}
                className="rounded-lg border border-[#252525] bg-[#111111] p-4"
              >
                <div className="flex items-center justify-between gap-2 text-[#71717A]">
                  <span className="font-mono text-[10px] uppercase tracking-wider">
                    {stat.label}
                  </span>
                  <Icon className="h-3.5 w-3.5 text-[#E50914]" />
                </div>
                <p className={`mt-2 font-display text-2xl font-bold tabular-nums ${stat.accent}`}>
                  {stat.value}
                </p>
              </div>
            );
          })}
        </div>

        {/* Organized Storage Path & Security Bar */}
        {dashboard?.storageInfo && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1f1f1f] bg-[#0c0c0c] px-4 py-2.5 text-[11px] text-[#A1A1AA]">
            <div className="flex flex-wrap items-center gap-2 font-mono">
              <FolderTree className="h-3.5 w-3.5 text-[#E50914] shrink-0" />
              <span className="text-[#D4D4D8]">Storage Layout:</span>
              <code className="rounded bg-[#161616] px-2 py-0.5 text-white">
                {dashboard.storageInfo.folderTemplate}
              </code>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[10px]">
              <span>Short-Lived Authorized Playback (15m TTL)</span>
              <span aria-hidden="true">·</span>
              <span>MP4 &amp; WebM · Max {formatBytes(dashboard.storageInfo.maxUploadBytes)}</span>
              {(dashboard.storageInfo.firebaseStorageBucket || firebaseStorageBucket) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#D4D4D8]">
                    Firebase Bucket: {dashboard.storageInfo.firebaseStorageBucket || firebaseStorageBucket}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                      firebaseStorageReady
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {firebaseStorageReady ? 'Verified Ready' : 'Unavailable'}
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Workspace Sub-Tabs */}
      <div className="mt-8 flex flex-wrap items-center gap-2 border-b border-[#252525] pb-3">
        {[
          { id: 'upload' as const, label: 'Bulk Episode Upload & HLS', icon: Upload },
          { id: 'csv' as const, label: 'Bulk CSV Metadata Import', icon: FileSpreadsheet },
          {
            id: 'manage' as const,
            label: `Managed Episodes & Activity (${metrics?.totalEpisodeRecords ?? managedEpisodes.length})`,
            icon: Activity,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex h-10 items-center gap-2 rounded-md border px-4 text-xs font-semibold transition-colors cursor-pointer ${
                active
                  ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                  : 'border-[#252525] bg-[#111111] text-[#A1A1AA] hover:border-[#404040] hover:text-white'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#E50914]' : ''}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ==================== TAB 1: BULK UPLOAD & HLS ==================== */}
      {activeTab === 'upload' && (
        <div className="mt-6 space-y-6">
          {/* Step 1: Anime & Season Selection */}
          <section className="rounded-lg border border-[#252525] bg-[#111111] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E50914]">
                  Step 1 · Target Anime &amp; Season
                </p>
                <h2 className="mt-0.5 font-display text-lg font-bold text-white">
                  Select Anime from Jikan Catalog
                </h2>
              </div>
              {effectiveAnimeId > 0 && (
                <Link
                  to={`/watch/${effectiveAnimeId}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2a2a2a] bg-[#080808] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
                >
                  <span>Open Watch Page</span>
                  <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Jikan Search Box */}
              <div className="lg:col-span-5 relative">
                <label className="block text-xs font-medium text-[#A1A1AA]">
                  Search Jikan Catalog
                </label>
                <div className="relative mt-1.5">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
                  <input
                    type="text"
                    value={animeQuery}
                    onChange={(e) => setAnimeQuery(e.target.value)}
                    placeholder="e.g. Demon Slayer, Jujutsu Kaisen, Frieren..."
                    className="h-10 w-full rounded-md border border-[#252525] bg-[#080808] pl-9 pr-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                {searchingAnime && (
                  <p className="mt-1.5 text-[11px] text-[#71717A]">Searching Jikan catalog...</p>
                )}
                {animeMatches.length > 0 && (
                  <div className="mt-2 divide-y divide-[#1f1f1f] overflow-hidden rounded-md border border-[#252525] bg-[#0a0a0a] shadow-xl">
                    {animeMatches.map((a) => (
                      <button
                        key={a.mal_id}
                        type="button"
                        onClick={() => handleSelectCatalogAnime(a)}
                        className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-[#171717] cursor-pointer"
                      >
                        <div className="h-11 w-8 shrink-0 overflow-hidden rounded bg-[#181818]">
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

              {/* Manual MAL ID + Season + Permission */}
              <div className="lg:col-span-7 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Anime MAL ID *
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={manualAnimeId}
                    onChange={(e) => {
                      setManualAnimeId(e.target.value);
                      if (selectedAnime && String(selectedAnime.mal_id) !== e.target.value) {
                        setSelectedAnime(null);
                      }
                    }}
                    placeholder="e.g. 38000"
                    className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Default Season
                  </label>
                  <select
                    value={defaultSeason}
                    onChange={(e) => setDefaultSeason(Number(e.target.value))}
                    className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  >
                    {Array.from({ length: 20 }, (_, i) => i + 1).map((s) => (
                      <option key={s} value={s}>
                        Season {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Upload Permission Status
                  </label>
                  <select
                    value={defaultPermission}
                    onChange={(e) => setDefaultPermission(e.target.value as PermissionStatus)}
                    className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white focus:border-[#E50914] focus:outline-none"
                  >
                    <option value="verified">Verified (Playable Immediately)</option>
                    <option value="pending">Pending Review (Private)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Selected Anime Summary Pill */}
            {selectedAnime && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#252525] bg-[#0a0a0a] p-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-12 w-9 shrink-0 overflow-hidden rounded bg-[#181818]">
                    <AnimePoster
                      src={selectedAnime.poster}
                      alt={selectedAnime.title}
                      title={selectedAnime.title}
                      compact
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate font-display text-sm font-bold text-white">
                      {selectedAnime.title}
                    </p>
                    <p className="font-mono text-[11px] text-[#A1A1AA]">
                      MAL #{selectedAnime.mal_id}
                      {selectedAnime.episodes ? ` · ${selectedAnime.episodes} catalog episodes` : ''}
                      {selectedAnimeDbEpisodes.length > 0
                        ? ` · ${selectedAnimeDbEpisodes.length} episode record(s) saved in ANIMEVERSE`
                        : ' · No episodes uploaded yet'}
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwriteDuplicates}
                    onChange={(e) => setOverwriteDuplicates(e.target.checked)}
                    className="h-4 w-4 accent-[#E50914]"
                  />
                  <span>Overwrite existing episode videos on duplicate</span>
                </label>
              </div>
            )}

            {!selectedAnime && effectiveAnimeId > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#252525] bg-[#0a0a0a] px-3 py-2.5 text-xs text-[#D4D4D8]">
                <span className="font-mono">
                  Target Anime MAL #{effectiveAnimeId} · {selectedAnimeDbEpisodes.length} existing episode record(s)
                </span>
                <label className="inline-flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwriteDuplicates}
                    onChange={(e) => setOverwriteDuplicates(e.target.checked)}
                    className="h-4 w-4 accent-[#E50914]"
                  />
                  <span>Overwrite existing episode videos on duplicate</span>
                </label>
              </div>
            )}
            {/* Quick Single-Episode Metadata Entry (No Cloud Storage Required) */}
            <form
              onSubmit={handleSaveQuickMetadata}
              className="mt-4 rounded-md border border-[#222] bg-[#0a0a0a] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                  Quick Add Episode Metadata (Saved as Awaiting Permanent Video)
                </p>
                <span className="font-mono text-[10px] text-[#71717A]">
                  Season {defaultSeason} · No cloud storage required
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <div className="sm:col-span-2">
                  <label className="block font-mono text-[10px] text-[#71717A]">Episode #</label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    value={quickEpNumber}
                    onChange={(e) => setQuickEpNumber(Math.max(1, Number(e.target.value) || 1))}
                    className="mt-1 h-9 w-full rounded border border-[#252525] bg-[#080808] px-2.5 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-7">
                  <label className="block font-mono text-[10px] text-[#71717A]">
                    Episode Title
                  </label>
                  <input
                    type="text"
                    value={quickEpTitle}
                    onChange={(e) => setQuickEpTitle(e.target.value)}
                    placeholder={`e.g. Episode ${quickEpNumber} title`}
                    className="mt-1 h-9 w-full rounded border border-[#252525] bg-[#080808] px-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="submit"
                    disabled={savingQuickMeta || !effectiveAnimeId}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded border border-[#E50914]/60 bg-[#E50914]/15 px-3 text-xs font-semibold text-white hover:bg-[#E50914] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{savingQuickMeta ? 'Saving...' : 'Save Metadata'}</span>
                  </button>
                </div>
              </div>
              {quickMetaError && (
                <p className="mt-2 text-[11px] text-[#FCA5A5]">{quickMetaError}</p>
              )}
              {quickMetaFeedback && (
                <p className="mt-2 text-[11px] text-amber-200">{quickMetaFeedback}</p>
              )}
            </form>
          </section>

          {/* Active Temporary Local Video Preview Player */}
          {activePreviewTarget && (
            <section aria-label="Temporary local video preview">
              {activePreviewTarget.kind === 'queue_file' ? (
                <LocalVideoPreviewPlayer
                  file={activePreviewTarget.file}
                  fileName={activePreviewTarget.fileName}
                  fileSizeBytes={activePreviewTarget.fileSizeBytes}
                  contentType={activePreviewTarget.contentType}
                  episodeLabel={activePreviewTarget.episodeLabel}
                  episodeTitle={activePreviewTarget.episodeTitle}
                  onClose={() => setActivePreviewTarget(null)}
                />
              ) : (
                <LocalVideoPreviewPlayer
                  managedObjectUrl={activePreviewTarget.record.objectUrl}
                  fileName={activePreviewTarget.record.originalFilename}
                  fileSizeBytes={activePreviewTarget.record.fileSizeBytes}
                  contentType={activePreviewTarget.record.contentType}
                  episodeLabel={formatCode(
                    activePreviewTarget.record.seasonNumber,
                    activePreviewTarget.record.episodeNumber
                  )}
                  episodeTitle={activePreviewTarget.record.episodeTitle}
                  onClose={() => setActivePreviewTarget(null)}
                  onRevokePreview={() => handleRemoveLocalPreview(activePreviewTarget.record.key)}
                />
              )}
            </section>
          )}

          {/* Step 2: Multi-File Video Selection, Temporary Local Preview & Provider-Independent Storage */}
          <section className="rounded-lg border border-[#252525] bg-[#111111] p-5 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E50914]">
                  Step 2 · Episode Video Files &amp; Local Preview (VideoStorageService)
                </p>
                <h2 className="mt-0.5 font-display text-lg font-bold text-white">
                  Select Multiple Episode Videos (MP4 / WebM)
                </h2>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  Stage 1 defaults to <strong className="text-white">Temporary Local Preview</strong>{' '}
                  — test HTML5 playback right now with zero cloud storage or paid billing required.
                  Filenames like <code className="text-white">Demon-Slayer-S01E01.mp4</code>{' '}
                  auto-map season and episode numbers.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isBatchUploading}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-3.5 text-xs font-semibold text-white hover:bg-[#E50914] transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Select MP4 / WebM Files</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".mp4,.webm,video/mp4,video/webm"
                  onChange={(e) => {
                    if (e.target.files) addFilesToQueue(e.target.files);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </div>
            </div>

            {/* Provider-Independent VideoStorageService Mode Selector */}
            <div className="space-y-3 rounded-md border border-[#222] bg-[#0a0a0a] p-4">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
                <div className="lg:col-span-7 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                      Storage Destination (VideoStorageService)
                    </p>
                    <button
                      type="button"
                      onClick={handleRecheckFirebaseStorage}
                      disabled={checkingFirebaseStorage}
                      className="inline-flex h-7 items-center gap-1.5 rounded border border-[#2a2a2a] bg-[#111111] px-2.5 font-mono text-[10px] text-[#D4D4D8] hover:border-[#E50914] hover:text-white disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${checkingFirebaseStorage ? 'animate-spin text-[#E50914]' : ''}`}
                      />
                      <span>
                        {checkingFirebaseStorage ? 'Checking Bucket...' : 'Verify Firebase Bucket'}
                      </span>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isBatchUploading}
                      onClick={() => {
                        setUploadStorageTarget('local_preview');
                        setUploadError(null);
                      }}
                      className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        uploadStorageTarget === 'local_preview'
                          ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                          : 'border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <MonitorPlay className="h-3.5 w-3.5 text-[#E50914]" />
                      <span>Local Preview</span>
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] uppercase text-amber-200">
                        Temporary
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBatchUploading}
                      onClick={() => {
                        setUploadStorageTarget('firebase_storage');
                        setUploadError(null);
                      }}
                      className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        uploadStorageTarget === 'firebase_storage'
                          ? firebaseStorageReady
                            ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                            : 'border-amber-500/60 bg-amber-500/10 text-amber-100'
                          : 'border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <Cloud
                        className={`h-3.5 w-3.5 ${firebaseStorageReady ? 'text-emerald-400' : 'text-amber-300'}`}
                      />
                      <span>Firebase Cloud Storage</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                          firebaseStorageReady
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-200'
                        }`}
                      >
                        {loadingDashboard && !firebaseStorageStatus
                          ? 'Checking...'
                          : firebaseStorageReady
                            ? 'Verified'
                            : 'Unavailable'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBatchUploading}
                      onClick={() => {
                        setUploadStorageTarget('google_drive');
                        setUploadError(null);
                      }}
                      className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        uploadStorageTarget === 'google_drive'
                          ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                          : 'border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <Cloud
                        className={`h-3.5 w-3.5 ${driveConnected ? 'text-emerald-400' : 'text-[#E50914]'}`}
                      />
                      <span>Google Drive</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                          driveConnected
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-[#262626] text-[#D4D4D8]'
                        }`}
                      >
                        {driveConnected ? 'Connected' : 'Sign In'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBatchUploading}
                      onClick={() => {
                        setUploadStorageTarget('local_server');
                        setUploadError(null);
                      }}
                      className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        uploadStorageTarget === 'local_server'
                          ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                          : 'border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <HardDrive className="h-3.5 w-3.5 text-[#E50914]" />
                      <span>Self-Hosted Server</span>
                    </button>
                  </div>
                  <p className="font-mono text-[10px] text-[#71717A]">
                    {uploadStorageTarget === 'local_preview'
                      ? 'Development fallback: creates temporary browser Object URLs (revoked on remove/reload). Never claims files are permanently uploaded.'
                      : uploadStorageTarget === 'google_drive'
                        ? 'Uploads MP4/WebM directly from your browser into Google Drive (ANIMEVERSE/Episodes/Anime {id}/Season {n}/). 100% Vercel-friendly with no serverless payload cap.'
                        : uploadStorageTarget === 'local_server'
                          ? 'Uploads directly to ANIMEVERSE backend storage with 15-minute signed HTTP 206 byte-range playback.'
                          : firebaseStorageReady
                            ? `Permanent Cloud Storage verified on ${firebaseStorageStatus?.bucketName || firebaseStorageBucket}. Resumable MP4/WebM uploads store canonical paths with short-lived playback access.`
                            : `Firebase Cloud Storage (${firebaseStorageStatus?.bucketName || firebaseStorageBucket || 'unconfigured'}) is unavailable until the bucket is enabled and verified.`}
                  </p>
                </div>

                <div className="lg:col-span-5 flex flex-col justify-center rounded-md border border-[#242424] bg-[#0f0f0f] p-3">
                  {uploadStorageTarget === 'local_preview' ? (
                    <label className="flex items-start gap-2.5 text-xs text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={saveMetadataWithLocalPreview}
                        onChange={(e) => setSaveMetadataWithLocalPreview(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[#E50914] shrink-0"
                      />
                      <span>
                        <strong className="font-semibold">
                          Also Save Episode Metadata (Awaiting Video)
                        </strong>
                        <span className="mt-0.5 block text-[11px] text-[#A1A1AA]">
                          Persists season, episode number, and title to SQLite with status{' '}
                          <code className="text-amber-300">awaiting_video</code> while the local
                          video stays strictly a temporary browser preview.
                        </span>
                      </span>
                    </label>
                  ) : (
                    <label className="flex items-start gap-2.5 text-xs text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={authorizedToDistribute}
                        onChange={(e) => setAuthorizedToDistribute(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[#E50914] shrink-0"
                      />
                      <span>
                        <strong className="font-semibold">
                          Distribution Authorization Confirmation
                        </strong>
                        <span className="mt-0.5 block text-[11px] text-[#A1A1AA]">
                          I confirm I own or have explicit legal authorization to distribute these
                          episode videos on ANIMEVERSE. When unchecked, uploads are saved privately
                          as <code className="text-amber-300">pending</code>.
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              </div>

              {/* Google Drive Sign-In Prompt when Google Drive target selected and not yet connected */}
              {uploadStorageTarget === 'google_drive' && !driveConnected && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-[#E50914]/40 bg-[#140c0d] p-4 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-white">
                      Connect Google Drive to Enable Direct Episode Uploads
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#D4D4D8]">
                      Sign in with Google to authorize resumable uploads directly into your{' '}
                      <code className="text-white">ANIMEVERSE/Episodes</code> Drive folder.
                    </p>
                  </div>
                  <GoogleSignInButton
                    onClick={handleConnectGoogleDrive}
                    loading={connectingDrive}
                    label="Sign in with Google"
                  />
                </div>
              )}

              {/* Honest Firebase Storage Unavailable Status Banner */}
              {uploadStorageTarget === 'firebase_storage' && !firebaseStorageReady && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-100 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                      <div>
                        <p className="font-semibold text-white">
                          Firebase Cloud Storage Unavailable — Uploads Disabled Until Bucket Is Verified
                        </p>
                        <p className="mt-0.5 text-[11px] text-amber-200/90">
                          {firebaseStorageStatus?.reason ||
                            `Cloud Storage bucket "${firebaseStorageBucket || 'knitted-insight-mq6d2.firebasestorage.app'}" is not enabled on this project yet.`}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setUploadStorageTarget('google_drive');
                        setUploadError(null);
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded border border-[#E50914]/60 bg-[#E50914]/15 px-3 text-[11px] font-semibold text-white hover:bg-[#E50914] transition-colors cursor-pointer"
                    >
                      <Cloud className="h-3.5 w-3.5" />
                      <span>Use Google Drive Instead</span>
                    </button>
                  </div>
                  {firebaseStorageStatus?.requirements && firebaseStorageStatus.requirements.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5 font-mono text-[10px] text-amber-200/80">
                      {firebaseStorageStatus.requirements.map((reqText, idx) => (
                        <li key={idx}>{reqText}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Drag & Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) {
                  addFilesToQueue(e.dataTransfer.files);
                }
              }}
              onClick={() => !isBatchUploading && fileInputRef.current?.click()}
              className={`rounded-lg border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
                isDragging
                  ? 'border-[#E50914] bg-[#E50914]/10'
                  : 'border-[#2d2d2d] bg-[#0a0a0a] hover:border-[#444]'
              }`}
            >
              <Upload className="mx-auto h-8 w-8 text-[#E50914]" />
              <p className="mt-3 font-display text-sm font-bold text-white">
                Drag &amp; drop multiple authorized MP4 or WebM episode files here
              </p>
              <p className="mt-1 text-xs text-[#A1A1AA]">
                First release supports MP4 (video/mp4) and WebM (video/webm) up to 250 MB per file
              </p>
            </div>

            {uploadError && (
              <div className="flex items-start gap-2 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-3.5 py-2.5 text-xs text-[#FCA5A5]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{uploadError}</span>
              </div>
            )}

            {uploadBanner && (
              <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{uploadBanner}</span>
              </div>
            )}

            {/* Queue Table & Batch Actions */}
            {queue.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#222] bg-[#0b0b0b] px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-[#D4D4D8]">
                    <span>Files: {queue.length}</span>
                    <span>Total: {formatBytes(queueSummary.totalBytes)}</span>
                    {queueSummary.previewAttached > 0 && (
                      <span className="text-amber-300">
                        Temp Previews: {queueSummary.previewAttached}
                      </span>
                    )}
                    {queueSummary.succeeded > 0 && (
                      <span className="text-emerald-300">Uploaded: {queueSummary.succeeded}</span>
                    )}
                    {queueSummary.failed > 0 && (
                      <span className="text-[#FCA5A5]">Failed/Cancelled: {queueSummary.failed}</span>
                    )}
                    <span className="text-[#A1A1AA]">Queued: {queueSummary.queued}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isBatchUploading ? (
                      <button
                        type="button"
                        onClick={cancelAllActiveUploads}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#E50914] bg-[#E50914]/15 px-3.5 text-xs font-semibold text-[#FCA5A5] hover:bg-[#E50914] hover:text-white cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Cancel Active Upload</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => runBatchUpload(false)}
                          disabled={
                            queueSummary.queued + queueSummary.failed === 0 ||
                            (uploadStorageTarget === 'firebase_storage' && !firebaseStorageReady) ||
                            (uploadStorageTarget === 'google_drive' && !driveConnected)
                          }
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-4 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-40 cursor-pointer"
                        >
                          {uploadStorageTarget === 'local_preview' ? (
                            <MonitorPlay className="h-3.5 w-3.5" />
                          ) : (
                            <Upload className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {uploadStorageTarget === 'local_preview'
                              ? 'Attach All as Temporary Local Previews'
                              : uploadStorageTarget === 'firebase_storage' && !firebaseStorageReady
                                ? 'Firebase Storage Unavailable'
                                : uploadStorageTarget === 'google_drive' && !driveConnected
                                  ? 'Connect Google Drive First'
                                  : uploadStorageTarget === 'google_drive'
                                    ? 'Upload All to Google Drive'
                                    : 'Upload All Queued'}
                          </span>
                        </button>
                        {queueSummary.failed > 0 && (
                          <button
                            type="button"
                            onClick={() => runBatchUpload(true)}
                            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 text-xs font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Retry Failed ({queueSummary.failed})</span>
                          </button>
                        )}
                        {queueSummary.succeeded + queueSummary.previewAttached > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setQueue((prev) =>
                                prev.filter(
                                  (q) =>
                                    q.status !== 'succeeded' && q.status !== 'preview_attached'
                                )
                              )
                            }
                            className="inline-flex h-9 items-center gap-1 rounded-md border border-[#252525] bg-[#111111] px-3 text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                          >
                            Clear Completed
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto rounded-md border border-[#252525]">
                  <table className="w-full min-w-[860px] text-left text-xs">
                    <thead className="border-b border-[#252525] bg-[#0b0b0b] font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                      <tr>
                        <th className="px-3 py-2.5">File &amp; Format</th>
                        <th className="px-3 py-2.5 w-20">Season</th>
                        <th className="px-3 py-2.5 w-24">Episode #</th>
                        <th className="px-3 py-2.5">Episode Title</th>
                        <th className="px-3 py-2.5 w-52">Attachment Status</th>
                        <th className="px-3 py-2.5 w-40 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1c1c1c] bg-[#0f0f0f]">
                      {queue.map((item) => {
                        const key = `${item.seasonNumber}:${item.episodeNumber}`;
                        const isQueueDupe =
                          item.status !== 'succeeded' &&
                          item.status !== 'preview_attached' &&
                          queueDuplicateKeys.has(key);
                        const isDbDupe =
                          item.status !== 'succeeded' &&
                          item.status !== 'preview_attached' &&
                          dbEpisodeKeySet.has(key);
                        const locked =
                          item.status === 'uploading' ||
                          item.status === 'paused' ||
                          item.status === 'succeeded' ||
                          item.status === 'preview_attached';
                        const previewStoragePath = effectiveAnimeId
                          ? buildEpisodeStoragePath(
                              effectiveAnimeId,
                              item.seasonNumber,
                              item.episodeNumber,
                              item.ext
                            )
                          : `anime/{animeId}/seasons/${item.seasonNumber}/episodes/${item.episodeNumber}.${item.ext}`;
                        const canPauseResume = Boolean(
                          uploadControllersRef.current.get(item.localId)?.pause
                        );

                        return (
                          <tr key={item.localId} className="align-top">
                            <td className="px-3 py-3">
                              <p
                                className="max-w-[240px] truncate font-medium text-white"
                                title={item.file.name}
                              >
                                {item.file.name}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#A1A1AA]">
                                <span>{formatBytes(item.file.size)}</span>
                                <span>·</span>
                                <span className="uppercase">
                                  {getVideoExtension(item.file.name) || item.ext}
                                </span>
                                <span>·</span>
                                <span>{item.contentType}</span>
                                {item.patternMatched && (
                                  <>
                                    <span>·</span>
                                    <span className="text-emerald-400">
                                      Auto: {item.patternMatched}
                                    </span>
                                  </>
                                )}
                              </div>
                              {isQueueDupe && (
                                <p className="mt-1 font-mono text-[10px] text-[#FCA5A5]">
                                  Duplicate in queue ({formatCode(item.seasonNumber, item.episodeNumber)})
                                </p>
                              )}
                              {!isQueueDupe && isDbDupe && (
                                <p className="mt-1 font-mono text-[10px] text-amber-300">
                                  {overwriteDuplicates
                                    ? `Will replace saved ${formatCode(item.seasonNumber, item.episodeNumber)}`
                                    : `Already exists in DB (${formatCode(item.seasonNumber, item.episodeNumber)})`}
                                </p>
                              )}
                            </td>

                            <td className="px-3 py-3">
                              <input
                                type="number"
                                min={1}
                                max={100}
                                disabled={locked}
                                value={item.seasonNumber}
                                onChange={(e) =>
                                  updateQueueItem(item.localId, {
                                    seasonNumber: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                aria-label="Season number"
                                className="h-8 w-16 rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none disabled:opacity-50"
                              />
                            </td>

                            <td className="px-3 py-3">
                              <input
                                type="number"
                                min={1}
                                max={5000}
                                disabled={locked}
                                value={item.episodeNumber}
                                onChange={(e) =>
                                  updateQueueItem(item.localId, {
                                    episodeNumber: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                aria-label="Episode number"
                                className="h-8 w-20 rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none disabled:opacity-50"
                              />
                            </td>

                            <td className="px-3 py-3">
                              <input
                                type="text"
                                disabled={locked}
                                value={item.episodeTitle}
                                onChange={(e) =>
                                  updateQueueItem(item.localId, { episodeTitle: e.target.value })
                                }
                                placeholder={`Episode ${item.episodeNumber}`}
                                className="h-8 w-full min-w-[180px] rounded border border-[#252525] bg-[#080808] px-2.5 text-xs text-white focus:border-[#E50914] focus:outline-none disabled:opacity-50"
                              />
                              <p className="mt-1 truncate font-mono text-[10px] text-[#71717A]">
                                {item.savedEpisode?.storagePath
                                  ? `Stored: ${item.savedEpisode.storagePath}`
                                  : `Path: ${previewStoragePath}`}
                              </p>
                            </td>

                            <td className="px-3 py-3">
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between font-mono text-[10px]">
                                  <span
                                    className={
                                      item.status === 'succeeded'
                                        ? 'text-emerald-300'
                                        : item.status === 'preview_attached'
                                          ? 'text-amber-300'
                                          : item.status === 'paused'
                                            ? 'text-amber-300'
                                            : item.status === 'failed' || item.status === 'cancelled'
                                              ? 'text-[#FCA5A5]'
                                              : item.status === 'uploading'
                                                ? 'text-white'
                                                : 'text-[#A1A1AA]'
                                    }
                                  >
                                    {item.status === 'uploading'
                                      ? `Processing ${item.progress}%`
                                      : item.status === 'paused'
                                        ? `Paused (${item.progress}%)`
                                        : item.status === 'preview_attached'
                                          ? 'Temporary Local Preview'
                                          : item.status === 'succeeded'
                                            ? 'Uploaded & Saved'
                                            : item.status === 'cancelled'
                                              ? 'Cancelled'
                                              : item.status === 'failed'
                                                ? 'Failed'
                                                : 'Ready'}
                                  </span>
                                  {(item.status === 'uploading' || item.status === 'paused') && (
                                    <span className="text-[#A1A1AA]">
                                      {formatBytes(item.bytesTransferred)}
                                    </span>
                                  )}
                                </div>

                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1f1f1f]">
                                  <div
                                    className={`h-full transition-all duration-150 ${
                                      item.status === 'succeeded'
                                        ? 'bg-emerald-500'
                                        : item.status === 'preview_attached' ||
                                            item.status === 'paused'
                                          ? 'bg-amber-400'
                                          : 'bg-[#E50914]'
                                    }`}
                                    style={{
                                      width: `${
                                        item.status === 'succeeded' ||
                                        item.status === 'preview_attached'
                                          ? 100
                                          : item.progress
                                      }%`,
                                    }}
                                  />
                                </div>

                                {item.status === 'preview_attached' && (
                                  <p className="text-[10px] text-amber-200/90 leading-snug">
                                    Browser preview only (not permanently uploaded)
                                  </p>
                                )}

                                {item.error && (
                                  <p className="text-[10px] text-[#FCA5A5] leading-snug">
                                    {item.error}
                                  </p>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-3 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setActivePreviewTarget({
                                      kind: 'queue_file',
                                      localId: item.localId,
                                      file: item.file,
                                      fileName: item.file.name,
                                      fileSizeBytes: item.file.size,
                                      contentType: item.contentType,
                                      episodeLabel: formatCode(
                                        item.seasonNumber,
                                        item.episodeNumber
                                      ),
                                      episodeTitle:
                                        item.episodeTitle.trim() ||
                                        `Episode ${item.episodeNumber}`,
                                    })
                                  }
                                  title="Preview local video in HTML5 player (temporary)"
                                  className="inline-flex h-7 items-center gap-1 rounded border border-[#303030] bg-[#080808] px-2 text-[10px] font-medium text-white hover:border-[#E50914] cursor-pointer"
                                >
                                  <Eye className="h-3 w-3 text-[#E50914]" />
                                  <span>Preview</span>
                                </button>
                                {item.status === 'uploading' && canPauseResume && (
                                  <button
                                    type="button"
                                    onClick={() => pauseQueueItem(item.localId)}
                                    title="Pause upload"
                                    className="inline-flex h-7 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                  >
                                    <Pause className="h-3 w-3" />
                                    <span>Pause</span>
                                  </button>
                                )}
                                {item.status === 'paused' && canPauseResume && (
                                  <button
                                    type="button"
                                    onClick={() => resumeQueueItem(item.localId)}
                                    title="Resume upload"
                                    className="inline-flex h-7 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                                  >
                                    <Play className="h-3 w-3" />
                                    <span>Resume</span>
                                  </button>
                                )}
                                {(item.status === 'uploading' || item.status === 'paused') && (
                                  <button
                                    type="button"
                                    onClick={() => cancelQueueItem(item.localId)}
                                    title="Cancel upload"
                                    className="inline-flex h-7 items-center gap-1 rounded border border-[#E50914]/50 bg-[#E50914]/15 px-2 text-[10px] font-medium text-[#FCA5A5] hover:bg-[#E50914] hover:text-white cursor-pointer"
                                  >
                                    <X className="h-3 w-3" />
                                    <span>Cancel</span>
                                  </button>
                                )}
                                {(item.status === 'failed' || item.status === 'cancelled') && (
                                  <button
                                    type="button"
                                    disabled={isBatchUploading}
                                    onClick={async () => {
                                      await uploadSingleQueueItem(item);
                                      await Promise.all([
                                        loadDashboard(),
                                        loadManagedEpisodes(),
                                        effectiveAnimeId
                                          ? loadSelectedAnimeEpisodes(effectiveAnimeId)
                                          : Promise.resolve(),
                                      ]);
                                    }}
                                    title="Retry"
                                    className="inline-flex h-7 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    <span>Retry</span>
                                  </button>
                                )}
                                {item.status !== 'uploading' && item.status !== 'paused' && (
                                  <button
                                    type="button"
                                    onClick={() => removeQueueItem(item.localId)}
                                    aria-label={`Remove ${item.file.name}`}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#E50914] cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Active Temporary Local Previews Directory (Current Browser Session Only) */}
            {localPreviews.length > 0 && (
              <div className="rounded-md border border-amber-500/35 bg-[#0e0c09] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                      Temporary Local Video Previews ({localPreviews.length}) · Current Session Only
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#A1A1AA]">
                      These local MP4/WebM files are loaded via temporary browser Object URLs for
                      testing inside the Admin previewer and Watch page. They are NOT permanently
                      uploaded and are automatically revoked on remove or page reload.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      localPreviewStorageService.revokeAll();
                      setActivePreviewTarget((prev) =>
                        prev?.kind === 'attached_preview' ? null : prev
                      );
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#E50914]/50 bg-[#E50914]/15 px-3 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#E50914] hover:text-white cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Revoke All Previews</span>
                  </button>
                </div>

                <div className="divide-y divide-[#1f1c16] rounded border border-[#26221b] bg-[#0a0907]">
                  {localPreviews.map((rec) => {
                    const isEditingThis = editingPreviewKey === rec.key;
                    return (
                      <div key={rec.key} className="p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white truncate">
                              <span className="font-mono text-amber-300 mr-2">
                                {formatCode(rec.seasonNumber, rec.episodeNumber)}
                              </span>
                              {rec.episodeTitle}
                            </p>
                            <p className="mt-0.5 font-mono text-[10px] text-[#A1A1AA] truncate">
                              Anime #{rec.animeId} ({rec.animeTitle}) · {rec.originalFilename} ·{' '}
                              {formatBytes(rec.fileSizeBytes)} · Temporary Preview Only
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setActivePreviewTarget({ kind: 'attached_preview', record: rec })
                              }
                              className="inline-flex h-7 items-center gap-1 rounded border border-[#303030] bg-[#111111] px-2.5 text-[10px] font-medium text-white hover:border-[#E50914] cursor-pointer"
                            >
                              <Eye className="h-3 w-3 text-[#E50914]" />
                              <span>Preview</span>
                            </button>
                            <Link
                              to={`/watch/${rec.animeId}?ep=${rec.episodeNumber}`}
                              className="inline-flex h-7 items-center gap-1 rounded border border-[#E50914]/50 bg-[#E50914]/15 px-2.5 text-[10px] font-medium text-white hover:bg-[#E50914]"
                            >
                              <Play className="h-3 w-3" />
                              <span>Test on Watch Page</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditingThis) {
                                  setEditingPreviewKey(null);
                                } else {
                                  setEditingPreviewKey(rec.key);
                                  setPreviewEditDraft({
                                    seasonNumber: rec.seasonNumber,
                                    episodeNumber: rec.episodeNumber,
                                    episodeTitle: rec.episodeTitle,
                                  });
                                }
                              }}
                              aria-label={`Edit preview ${rec.key}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:border-[#E50914] hover:text-white cursor-pointer"
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveLocalPreview(rec.key)}
                              aria-label={`Remove and revoke preview ${rec.key}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#E50914] cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {isEditingThis && (
                          <div className="grid grid-cols-1 gap-2 rounded border border-[#2a2a2a] bg-[#080808] p-2.5 sm:grid-cols-12">
                            <div className="sm:col-span-2">
                              <label className="block font-mono text-[10px] text-[#71717A]">
                                Season
                              </label>
                              <input
                                type="number"
                                min={1}
                                value={previewEditDraft.seasonNumber}
                                onChange={(e) =>
                                  setPreviewEditDraft((d) => ({
                                    ...d,
                                    seasonNumber: Math.max(1, Number(e.target.value) || 1),
                                  }))
                                }
                                className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#111111] px-2 font-mono text-xs text-white"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block font-mono text-[10px] text-[#71717A]">
                                Episode
                              </label>
                              <input
                                type="number"
                                min={1}
                                value={previewEditDraft.episodeNumber}
                                onChange={(e) =>
                                  setPreviewEditDraft((d) => ({
                                    ...d,
                                    episodeNumber: Math.max(1, Number(e.target.value) || 1),
                                  }))
                                }
                                className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#111111] px-2 font-mono text-xs text-white"
                              />
                            </div>
                            <div className="sm:col-span-5">
                              <label className="block font-mono text-[10px] text-[#71717A]">
                                Title
                              </label>
                              <input
                                type="text"
                                value={previewEditDraft.episodeTitle}
                                onChange={(e) =>
                                  setPreviewEditDraft((d) => ({
                                    ...d,
                                    episodeTitle: e.target.value,
                                  }))
                                }
                                className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#111111] px-2.5 text-xs text-white"
                              />
                            </div>
                            <div className="sm:col-span-3 flex items-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleSaveLocalPreviewEdit(rec.key)}
                                className="h-8 flex-1 rounded bg-[#E50914] px-2.5 text-xs font-semibold text-white hover:bg-[#B20710] cursor-pointer"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingPreviewKey(null)}
                                className="h-8 rounded border border-[#252525] bg-[#111111] px-2.5 text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Step 3: Bulk Authorized HLS (.m3u8) / MP4 Source URLs */}
          <section className="rounded-lg border border-[#252525] bg-[#111111] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E50914]">
                  Optional · Authorized Streaming URLs
                </p>
                <h2 className="mt-0.5 font-display text-lg font-bold text-white">
                  Bulk Attach Authorized HLS (.m3u8) or MP4 URLs
                </h2>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  Attach multiple authorized HTTPS <code className="text-white">.m3u8</code> HLS
                  playlists or direct <code className="text-white">.mp4/.webm</code> URLs for the
                  selected anime &amp; season.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddUrlRow}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Episode Row</span>
              </button>
            </div>

            {/* Quick multi-line paste helper */}
            <div className="rounded-md border border-[#222] bg-[#0a0a0a] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-[#A1A1AA]">
                  Quick Paste Multiple URLs (one URL per line, or <code className="text-white">episode|title|https://...m3u8</code>)
                </label>
                <button
                  type="button"
                  onClick={handleParseBulkUrlPaste}
                  disabled={!bulkUrlPaste.trim()}
                  className="rounded border border-[#2d2d2d] bg-[#141414] px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#E50914] disabled:opacity-40 cursor-pointer"
                >
                  Parse Into Rows
                </button>
              </div>
              <textarea
                rows={2}
                value={bulkUrlPaste}
                onChange={(e) => setBulkUrlPaste(e.target.value)}
                placeholder={'1|Cruelty|https://cdn.example.com/anime/s01e01/master.m3u8\n2|Trainer Sakonji|https://cdn.example.com/anime/s01e02/master.m3u8'}
                className="mt-2 w-full rounded border border-[#252525] bg-[#080808] p-2.5 font-mono text-[11px] text-white placeholder-[#52525B] focus:border-[#E50914] focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              {urlRows.map((row) => (
                <div
                  key={row.localId}
                  className="grid grid-cols-1 gap-2 rounded-md border border-[#222] bg-[#0b0b0b] p-3 sm:grid-cols-12 sm:items-center"
                >
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={row.seasonNumber}
                      onChange={(e) =>
                        setUrlRows((prev) =>
                          prev.map((r) =>
                            r.localId === row.localId
                              ? { ...r, seasonNumber: Math.max(1, Number(e.target.value) || 1) }
                              : r
                          )
                        )
                      }
                      aria-label="Season"
                      title="Season number"
                      className="h-9 w-full rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      min={1}
                      max={5000}
                      value={row.episodeNumber}
                      onChange={(e) =>
                        setUrlRows((prev) =>
                          prev.map((r) =>
                            r.localId === row.localId
                              ? { ...r, episodeNumber: Math.max(1, Number(e.target.value) || 1) }
                              : r
                          )
                        )
                      }
                      aria-label="Episode number"
                      title="Episode number"
                      className="h-9 w-full rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      type="text"
                      value={row.episodeTitle}
                      onChange={(e) =>
                        setUrlRows((prev) =>
                          prev.map((r) =>
                            r.localId === row.localId ? { ...r, episodeTitle: e.target.value } : r
                          )
                        )
                      }
                      placeholder={`Episode ${row.episodeNumber}`}
                      className="h-9 w-full rounded border border-[#252525] bg-[#080808] px-2.5 text-xs text-white focus:border-[#E50914] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <input
                      type="url"
                      value={row.playbackUrl}
                      onChange={(e) =>
                        setUrlRows((prev) =>
                          prev.map((r) =>
                            r.localId === row.localId
                              ? { ...r, playbackUrl: e.target.value, status: 'idle', error: undefined }
                              : r
                          )
                        )
                      }
                      placeholder="https://cdn.example.com/episode-1/master.m3u8 or .mp4"
                      className="h-9 w-full rounded border border-[#252525] bg-[#080808] px-2.5 font-mono text-xs text-white focus:border-[#E50914] focus:outline-none"
                    />
                    {row.error && <p className="mt-1 text-[10px] text-[#FCA5A5]">{row.error}</p>}
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-end gap-2">
                    {row.status === 'succeeded' && (
                      <span className="font-mono text-[10px] text-emerald-300">Saved</span>
                    )}
                    {row.status === 'saving' && (
                      <span className="font-mono text-[10px] text-[#A1A1AA]">Saving...</span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setUrlRows((prev) =>
                          prev.length > 1 ? prev.filter((r) => r.localId !== row.localId) : prev
                        )
                      }
                      aria-label="Remove URL row"
                      className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#E50914] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {urlFeedback && (
              <p className="text-xs font-medium text-[#D4D4D8]">{urlFeedback}</p>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={attachingUrls}
                onClick={handleAttachAllUrls}
                className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-5 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
              >
                <Radio className="h-3.5 w-3.5" />
                <span>{attachingUrls ? 'Attaching URLs...' : 'Save Authorized Stream URLs'}</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 2: BULK CSV METADATA IMPORT ==================== */}
      {activeTab === 'csv' && (
        <section className="mt-6 rounded-lg border border-[#252525] bg-[#111111] p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E50914]">
                Bulk Metadata Workflow
              </p>
              <h2 className="mt-0.5 font-display text-xl font-bold text-white">
                Import Episode Metadata CSV
              </h2>
              <p className="mt-1 max-w-2xl text-xs text-[#A1A1AA]">
                Required columns:{' '}
                <code className="text-white">
                  animeId,seasonNumber,episodeNumber,episodeTitle,storagePath
                </code>{' '}
                (optional: <code className="text-white">animeTitle,duration</code>). Validate every
                row first to inspect duplicates or formatting errors before committing to the
                database.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleLoadSampleCsv}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#252525] bg-[#080808] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[#E50914]" />
                <span>Load Sample CSV</span>
              </button>
              <label className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-3 text-xs font-semibold text-white hover:bg-[#E50914] transition-colors cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                <span>Upload .CSV File</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileSelect}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>
              <strong>Security Guarantee:</strong> CSV metadata is never treated as proof of
              streaming rights. Every imported row is saved with{' '}
              <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-white">
                permissionStatus = pending
              </code>{' '}
              and remains private until an authorized video file is uploaded and explicitly verified
              by an administrator.
            </span>
          </div>

          <textarea
            rows={8}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setCsvValidation(null);
            }}
            placeholder={
              'animeId,seasonNumber,episodeNumber,episodeTitle,storagePath\n38000,1,1,Cruelty,anime/38000/season-1/episode-1/episode-1.mp4'
            }
            className="w-full rounded-md border border-[#252525] bg-[#080808] p-3.5 font-mono text-xs text-white placeholder-[#52525B] focus:border-[#E50914] focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
              <input
                type="checkbox"
                checked={csvOverwrite}
                onChange={(e) => setCsvOverwrite(e.target.checked)}
                className="h-4 w-4 accent-[#E50914]"
              />
              <span>Overwrite existing episode metadata records on duplicate (resets to pending)</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={validatingCsv || !csvText.trim()}
                onClick={handleValidateCsv}
                className="inline-flex h-10 items-center gap-2 rounded-md border border-[#2a2a2a] bg-[#080808] px-4 text-xs font-semibold text-white hover:border-[#E50914] disabled:opacity-40 cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4 text-[#E50914]" />
                <span>{validatingCsv ? 'Validating...' : 'Validate CSV (Dry Run)'}</span>
              </button>

              {csvValidation &&
                (csvValidation.validCount > 0 ||
                  (csvOverwrite && csvValidation.duplicateCount > 0)) && (
                  <button
                    type="button"
                    disabled={committingCsv}
                    onClick={handleCommitCsv}
                    className="inline-flex h-10 items-center gap-2 rounded-md bg-[#E50914] px-5 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="h-4 w-4" />
                    <span>
                      {committingCsv
                        ? 'Importing...'
                        : `Import ${
                            csvValidation.validCount +
                            (csvOverwrite ? csvValidation.duplicateCount : 0)
                          } Row(s) as Pending`}
                    </span>
                  </button>
                )}
            </div>
          </div>

          {csvError && (
            <div className="flex items-start gap-2 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-3.5 py-2.5 text-xs text-[#FCA5A5]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{csvError}</span>
            </div>
          )}

          {csvSuccess && (
            <div className="flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{csvSuccess}</span>
            </div>
          )}

          {/* CSV Validation Preview Table */}
          {csvValidation && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-4 rounded-md border border-[#222] bg-[#0b0b0b] px-4 py-2.5 font-mono text-xs">
                <span className="text-white">Total Rows: {csvValidation.totalRows}</span>
                <span className="text-emerald-300">Valid: {csvValidation.validCount}</span>
                <span className="text-amber-300">
                  Existing Duplicates: {csvValidation.duplicateCount}
                </span>
                <span className="text-[#FCA5A5]">Errors: {csvValidation.errorCount}</span>
              </div>

              <div className="max-h-[420px] overflow-auto rounded-md border border-[#252525]">
                <table className="w-full min-w-[760px] text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#252525] bg-[#0b0b0b] font-mono text-[10px] uppercase text-[#71717A]">
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Anime ID</th>
                      <th className="px-3 py-2">Episode</th>
                      <th className="px-3 py-2">Title</th>
                      <th className="px-3 py-2">Storage Path / Validation Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1c1c1c] bg-[#0f0f0f]">
                    {csvValidation.rows.map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="px-3 py-2.5 font-mono text-[#71717A]">#{r.rowNumber}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
                              r.status === 'valid'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : r.status === 'duplicate'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                  : 'border-[#E50914]/50 bg-[#E50914]/15 text-[#FCA5A5]'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-white">
                          {r.animeId ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#D4D4D8]">
                          {r.seasonNumber && r.episodeNumber
                            ? formatCode(r.seasonNumber, r.episodeNumber)
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-white">{r.episodeTitle || '—'}</td>
                        <td className="px-3 py-2.5">
                          {r.storagePath && (
                            <p className="font-mono text-[10px] text-[#A1A1AA] break-all">
                              {r.storagePath}
                            </p>
                          )}
                          {r.errors.length > 0 && (
                            <p className="mt-0.5 text-[11px] text-[#FCA5A5]">
                              {r.errors.join(' ')}
                            </p>
                          )}
                          {r.status === 'duplicate' && r.errors.length === 0 && (
                            <p className="mt-0.5 text-[11px] text-amber-300">
                              Already exists in anime_episodes (enable overwrite to update).
                            </p>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* ==================== TAB 3: MANAGED EPISODES & RECENT ACTIVITY ==================== */}
      {activeTab === 'manage' && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left 8 Cols: Filterable Episodes Directory */}
          <section className="lg:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#252525] bg-[#111111] p-4">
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
                className="h-9 w-32 rounded-md border border-[#252525] bg-[#080808] px-2.5 font-mono text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
              />
              <input
                type="number"
                min={1}
                value={filterSeason}
                onChange={(e) => setFilterSeason(e.target.value)}
                placeholder="Season #"
                className="h-9 w-24 rounded-md border border-[#252525] bg-[#080808] px-2.5 font-mono text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
              />
              <select
                value={filterUploadStatus}
                onChange={(e) => setFilterUploadStatus(e.target.value)}
                aria-label="Filter by upload status"
                className="h-9 rounded-md border border-[#252525] bg-[#080808] px-2.5 text-xs text-white focus:border-[#E50914] focus:outline-none"
              >
                <option value="">All Upload States</option>
                <option value="uploaded">Uploaded Files</option>
                <option value="external_hls">Authorized HLS</option>
                <option value="external_mp4">Authorized MP4</option>
                <option value="awaiting_video">Awaiting Video</option>
                <option value="failed">Failed Uploads</option>
              </select>
              <select
                value={filterPermStatus}
                onChange={(e) => setFilterPermStatus(e.target.value)}
                aria-label="Filter by permission status"
                className="h-9 rounded-md border border-[#252525] bg-[#080808] px-2.5 text-xs text-white focus:border-[#E50914] focus:outline-none"
              >
                <option value="">All Permissions</option>
                <option value="verified">Verified</option>
                <option value="pending">Pending</option>
                <option value="revoked">Revoked</option>
              </select>
              <input
                type="text"
                value={filterSearch}
                onChange={(e) => setFilterSearch(e.target.value)}
                placeholder="Search title..."
                className="h-9 flex-1 min-w-[140px] rounded-md border border-[#252525] bg-[#080808] px-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
              />
            </div>

            {manageError && (
              <div className="rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-3.5 py-2.5 text-xs text-[#FCA5A5]">
                {manageError}
              </div>
            )}
            {manageNotice && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
                {manageNotice}
              </div>
            )}

            {loadingEpisodes ? (
              <div className="space-y-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-24 animate-pulse rounded-lg bg-[#111111]" />
                ))}
              </div>
            ) : managedEpisodes.length === 0 ? (
              <div className="rounded-lg border border-[#252525] bg-[#111111] p-10 text-center">
                <FileVideo className="mx-auto h-8 w-8 text-[#71717A]" />
                <p className="mt-3 font-display text-base font-semibold text-white">
                  No episode records match these filters
                </p>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  Use Bulk Episode Upload or CSV Metadata Import to add episodes for any anime in
                  the Jikan catalog.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {managedEpisodes.map((ep) => {
                  const statusBadge = getUploadStatusBadge(ep.uploadStatus);
                  const isEditing = editingEpisodeId === ep.id;

                  return (
                    <article
                      key={ep.id}
                      className="rounded-lg border border-[#252525] bg-[#111111] p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-[#E50914]/20 px-2 py-0.5 font-mono text-[10px] font-bold text-[#FCA5A5]">
                              {formatCode(ep.seasonNumber, ep.episodeNumber)}
                            </span>
                            <span className="font-display text-sm font-bold text-white">
                              {ep.episodeTitle}
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 font-mono text-[10px] ${statusBadge.className}`}
                            >
                              {statusBadge.label}
                              {ep.videoFormat ? ` · ${ep.videoFormat.toUpperCase()}` : ''}
                            </span>
                            <span className="rounded border border-[#2c2c2c] bg-[#0c0c0c] px-2 py-0.5 font-mono text-[10px] text-[#D4D4D8]">
                              {ep.storageProvider === 'firebase_storage'
                                ? 'Firebase Storage'
                                : ep.storageProvider === 'external'
                                  ? 'External Stream'
                                  : 'Server Storage'}
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
                                ep.permissionStatus === 'verified'
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : ep.permissionStatus === 'pending'
                                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                    : 'border-[#E50914]/50 bg-[#E50914]/15 text-[#FCA5A5]'
                              }`}
                            >
                              {ep.permissionStatus}
                            </span>
                          </div>

                          <p className="mt-1 text-xs text-[#A1A1AA]">
                            Anime #{ep.animeId}
                            {ep.animeTitle ? ` · ${ep.animeTitle}` : ''}
                            {ep.contentType ? ` · ${ep.contentType}` : ''}
                            {ep.fileSizeBytes > 0 ? ` · ${formatBytes(ep.fileSizeBytes)}` : ''}
                            {' · '}Updated {formatDateTime(ep.updatedAt)}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <Link
                            to={`/watch/${ep.animeId}?ep=${ep.episodeNumber}`}
                            className="inline-flex h-8 items-center gap-1 rounded border border-[#252525] bg-[#080808] px-2.5 text-[11px] text-[#D4D4D8] hover:border-[#E50914] hover:text-white"
                          >
                            <span>Watch</span>
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                          <button
                            type="button"
                            onClick={() =>
                              isEditing ? setEditingEpisodeId(null) : startEditEpisode(ep)
                            }
                            aria-label={`Edit episode ${ep.id}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-white cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteEpisode(ep)}
                            aria-label={`Delete episode ${ep.id}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#252525] bg-[#080808] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#E50914] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="grid grid-cols-1 gap-2.5 rounded-md border border-[#2a2a2a] bg-[#0a0a0a] p-3 sm:grid-cols-12">
                          <div className="sm:col-span-2">
                            <label className="block font-mono text-[10px] text-[#71717A]">
                              Season
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={editDraft.seasonNumber}
                              onChange={(e) =>
                                setEditDraft((d) => ({
                                  ...d,
                                  seasonNumber: Math.max(1, Number(e.target.value) || 1),
                                }))
                              }
                              className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block font-mono text-[10px] text-[#71717A]">
                              Episode
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={editDraft.episodeNumber}
                              onChange={(e) =>
                                setEditDraft((d) => ({
                                  ...d,
                                  episodeNumber: Math.max(1, Number(e.target.value) || 1),
                                }))
                              }
                              className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#080808] px-2 font-mono text-xs text-white"
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <label className="block font-mono text-[10px] text-[#71717A]">
                              Episode Title
                            </label>
                            <input
                              type="text"
                              value={editDraft.episodeTitle}
                              onChange={(e) =>
                                setEditDraft((d) => ({ ...d, episodeTitle: e.target.value }))
                              }
                              className="mt-1 h-8 w-full rounded border border-[#252525] bg-[#080808] px-2.5 text-xs text-white"
                            />
                          </div>
                          <div className="sm:col-span-3 flex items-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => saveEditEpisode(ep.id)}
                              className="h-8 flex-1 rounded bg-[#E50914] px-3 text-xs font-semibold text-white hover:bg-[#B20710] cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingEpisodeId(null)}
                              className="h-8 rounded border border-[#252525] bg-[#111111] px-2.5 text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-1 font-mono text-[10px] text-[#71717A] break-all">
                            {ep.storagePath && <p>Storage Path: {ep.storagePath}</p>}
                            {ep.playbackUrl && ep.uploadStatus !== 'uploaded' && (
                              <p>Stream URL: {ep.playbackUrl}</p>
                            )}
                            {ep.errorMessage && (
                              <p className="text-[#FCA5A5]">Error: {ep.errorMessage}</p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 border-t border-[#1c1c1c] pt-2.5">
                            {ep.permissionStatus !== 'verified' ? (
                              <button
                                type="button"
                                onClick={() => handleQuickPermission(ep, 'verified')}
                                className="h-7 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                              >
                                Verify &amp; Publish to Watch Page
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleQuickPermission(ep, 'revoked')}
                                className="h-7 rounded border border-[#E50914]/40 bg-[#E50914]/10 px-2.5 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#E50914]/20 cursor-pointer"
                              >
                                Revoke Playback
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right 4 Cols: Recent Upload Activity */}
          <aside className="lg:col-span-4">
            <div className="rounded-lg border border-[#252525] bg-[#111111] p-5">
              <div className="flex items-center gap-2 border-b border-[#1f1f1f] pb-3">
                <Activity className="h-4 w-4 text-[#E50914]" />
                <h2 className="font-display text-base font-bold text-white">
                  Recent Upload Activity
                </h2>
              </div>

              {!dashboard || dashboard.recentActivity.length === 0 ? (
                <p className="py-8 text-center text-xs text-[#71717A]">
                  No recent episode upload activity yet.
                </p>
              ) : (
                <div className="mt-3 divide-y divide-[#1a1a1a]">
                  {dashboard.recentActivity.slice(0, 12).map((act) => {
                    const badge = getUploadStatusBadge(act.uploadStatus);
                    return (
                      <div key={act.id} className="py-3 first:pt-1 last:pb-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-white">
                            {act.animeTitle || `Anime #${act.animeId}`} ·{' '}
                            {formatCode(act.seasonNumber, act.episodeNumber)}
                          </span>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[#A1A1AA]">
                          {act.episodeTitle}
                        </p>
                        <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[#71717A]">
                          <span>
                            {act.permissionStatus.toUpperCase()}
                            {act.fileSizeBytes > 0 ? ` · ${formatBytes(act.fileSizeBytes)}` : ''}
                          </span>
                          <span>{formatDateTime(act.updatedAt)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
