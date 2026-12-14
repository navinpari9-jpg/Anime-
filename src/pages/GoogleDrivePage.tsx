import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BookmarkCheck,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Download,
  Edit3,
  ExternalLink,
  File,
  FileJson,
  FileVideo,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Loader2,
  LogOut,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { DriveConfirmModal } from '../components/DriveConfirmModal';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { useAuth } from '../context/AuthContext';
import { firebaseProjectId } from '../lib/firebase';
import { api } from '../services/api';
import {
  clearDriveAccessToken,
  connectGoogleDrive,
  createDriveFolder,
  deleteDriveFile,
  downloadDriveFileBlob,
  downloadDriveFileText,
  DRIVE_FOLDER_MIME,
  DriveAuthRequiredError,
  ensureDriveFolderPath,
  getDriveAccountAbout,
  hasDriveAccessToken,
  listDriveFiles,
  renameDriveFile,
  subscribeDriveAuth,
  uploadFileToDriveResumable,
  type DriveFileItem,
  type DriveUserAbout,
} from '../services/googleDriveService';
import type { WatchlistItem } from '../types/anime';

interface FolderCrumb {
  id: string;
  name: string;
}

type PendingModalAction =
  | { kind: 'rename'; file: DriveFileItem; nextName: string }
  | { kind: 'trash'; file: DriveFileItem }
  | { kind: 'permanent_delete'; file: DriveFileItem }
  | { kind: 'overwrite_backup'; existingFile: DriveFileItem; items: WatchlistItem[]; folderId: string }
  | { kind: 'restore_backup'; backupFile: DriveFileItem };

const BACKUP_FILENAME = 'animeverse-watchlist-backup.json';

function formatBytes(bytes?: string | number): string {
  const num = typeof bytes === 'string' ? Number(bytes) : bytes ?? 0;
  if (!Number.isFinite(num) || num <= 0) return '—';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function isVideoFile(file: DriveFileItem): boolean {
  const mime = (file.mimeType || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    mime.startsWith('video/') ||
    name.endsWith('.mp4') ||
    name.endsWith('.webm') ||
    name.endsWith('.m4v') ||
    name.endsWith('.mov')
  );
}

export function GoogleDrivePage() {
  const { user, refreshWatchlist } = useAuth();
  const [driveConnected, setDriveConnected] = useState<boolean>(() => hasDriveAccessToken());
  const [connecting, setConnecting] = useState(false);

  const [about, setAbout] = useState<DriveUserAbout | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<FolderCrumb[]>([{ id: 'root', name: 'My Drive' }]);
  const currentFolder = breadcrumbs[breadcrumbs.length - 1];

  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyVideos, setOnlyVideos] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create folder
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  // Direct resumable upload state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadFilename, setUploadFilename] = useState('');

  // Backup / Restore state
  const [backupBusy, setBackupBusy] = useState(false);

  // In-app Google Drive video preview player
  const [activeVideo, setActiveVideo] = useState<{
    file: DriveFileItem;
    objectUrl: string;
  } | null>(null);
  const [loadingVideoId, setLoadingVideoId] = useState<string | null>(null);
  const videoAbortRef = useRef<AbortController | null>(null);

  // Mandatory confirmation modal for all mutating & destructive Drive operations
  const [modalAction, setModalAction] = useState<PendingModalAction | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  useEffect(() => {
    return subscribeDriveAuth(() => {
      const connected = hasDriveAccessToken();
      setDriveConnected(connected);
      if (!connected) {
        setAbout(null);
        setFiles([]);
      }
    });
  }, []);

  // Revoke active video Object URL cleanly on unmount or replacement
  useEffect(() => {
    const currentUrl = activeVideo?.objectUrl;
    return () => {
      if (currentUrl) {
        try {
          URL.revokeObjectURL(currentUrl);
        } catch {
          // Ignore revocation errors
        }
      }
    };
  }, [activeVideo?.objectUrl]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      videoAbortRef.current?.abort();
    };
  }, []);

  const loadDriveData = useCallback(
    async (folderId: string, queryText: string, videosOnly: boolean) => {
      if (!hasDriveAccessToken()) {
        setDriveConnected(false);
        return;
      }
      setLoadingFiles(true);
      setError(null);
      try {
        const [aboutInfo, listRes] = await Promise.all([
          about ? Promise.resolve(about) : getDriveAccountAbout(),
          listDriveFiles({
            folderId: queryText.trim() ? undefined : folderId,
            query: queryText.trim() || undefined,
            onlyVideos: videosOnly,
            pageSize: 50,
          }),
        ]);
        setAbout(aboutInfo);
        setFiles(listRes.files);
      } catch (err) {
        if (err instanceof DriveAuthRequiredError) {
          setDriveConnected(false);
          setError(err.message);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load Google Drive files.');
        }
      } finally {
        setLoadingFiles(false);
      }
    },
    [about]
  );

  useEffect(() => {
    if (!driveConnected) return;
    const timer = setTimeout(() => {
      loadDriveData(currentFolder.id, searchQuery, onlyVideos);
    }, searchQuery.trim() ? 280 : 0);
    return () => clearTimeout(timer);
  }, [driveConnected, currentFolder.id, searchQuery, onlyVideos, loadDriveData]);

  const handleConnectDrive = async () => {
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      await connectGoogleDrive();
      setDriveConnected(true);
      setNotice('Connected to Google Drive. Your OAuth token is held securely in memory for this session.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive connection failed.');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnectDrive = () => {
    uploadAbortRef.current?.abort();
    videoAbortRef.current?.abort();
    setActiveVideo(null);
    clearDriveAccessToken();
    setDriveConnected(false);
    setAbout(null);
    setFiles([]);
    setBreadcrumbs([{ id: 'root', name: 'My Drive' }]);
    setNotice('Disconnected from Google Drive and cleared the in-memory session token.');
  };

  const handleOpenAnimeverseFolder = async () => {
    setError(null);
    setNotice(null);
    try {
      const folderId = await ensureDriveFolderPath(['ANIMEVERSE']);
      setSearchQuery('');
      setBreadcrumbs([
        { id: 'root', name: 'My Drive' },
        { id: folderId, name: 'ANIMEVERSE' },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open ANIMEVERSE folder.');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    setCreatingFolder(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createDriveFolder(
        trimmed,
        currentFolder.id === 'root' ? undefined : currentFolder.id
      );
      setNewFolderName('');
      setNewFolderOpen(false);
      setNotice(`Created folder "${created.name}" in Google Drive.`);
      await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0];
    setError(null);
    setNotice(null);

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploading(true);
    setUploadProgress(0);
    setUploadFilename(file.name);

    try {
      const uploaded = await uploadFileToDriveResumable({
        file,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        parentFolderId: currentFolder.id === 'root' ? undefined : currentFolder.id,
        onProgress: (p) => setUploadProgress(p.percent),
        signal: controller.signal,
      });
      setNotice(`Uploaded "${uploaded.name}" directly to Google Drive.`);
      await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setNotice('Google Drive upload cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Unable to upload file to Google Drive.');
      }
    } finally {
      setUploading(false);
      setUploadProgress(0);
      setUploadFilename('');
      uploadAbortRef.current = null;
    }
  };

  const handlePlayDriveVideo = async (file: DriveFileItem) => {
    videoAbortRef.current?.abort();
    const controller = new AbortController();
    videoAbortRef.current = controller;
    setLoadingVideoId(file.id);
    setError(null);

    try {
      const blob = await downloadDriveFileBlob(file.id, controller.signal);
      const objectUrl = URL.createObjectURL(blob);
      setActiveVideo({ file, objectUrl });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Unable to stream this video from Google Drive.');
      }
    } finally {
      setLoadingVideoId(null);
    }
  };

  const executeBackupWrite = async (
    items: WatchlistItem[],
    folderId: string,
    existingFileId?: string
  ) => {
    const payload = {
      app: 'ANIMEVERSE',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      account: user?.email || about?.emailAddress || '',
      itemCount: items.length,
      items,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    await uploadFileToDriveResumable({
      file: blob,
      fileName: BACKUP_FILENAME,
      mimeType: 'application/json',
      parentFolderId: existingFileId ? undefined : folderId,
      existingFileId,
      appProperties: { animeverseBackup: 'watchlist' },
    });
    setNotice(
      existingFileId
        ? `Updated "${BACKUP_FILENAME}" in Google Drive (${items.length} anime entries).`
        : `Backed up ${items.length} watchlist entries to Google Drive (ANIMEVERSE/${BACKUP_FILENAME}).`
    );
    await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
  };

  const handleBackupWatchlist = async () => {
    if (!user) {
      setError('Sign in to your ANIMEVERSE account to back up your watchlist.');
      return;
    }
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const [wlRes, folderId] = await Promise.all([
        api.getWatchlist(),
        ensureDriveFolderPath(['ANIMEVERSE']),
      ]);
      const items = wlRes.items || [];
      const existing = await listDriveFiles({
        folderId,
        query: BACKUP_FILENAME,
        pageSize: 5,
      });
      const exactExisting = existing.files.find((f) => f.name === BACKUP_FILENAME);
      if (exactExisting) {
        // Mandatory confirmation before overwriting existing Google Drive file
        setModalAction({
          kind: 'overwrite_backup',
          existingFile: exactExisting,
          items,
          folderId,
        });
      } else {
        await executeBackupWrite(items, folderId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to back up watchlist to Google Drive.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRequestRestoreBackup = async () => {
    if (!user) {
      setError('Sign in to your ANIMEVERSE account to restore a watchlist backup.');
      return;
    }
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const folderId = await ensureDriveFolderPath(['ANIMEVERSE']);
      const existing = await listDriveFiles({
        folderId,
        query: BACKUP_FILENAME,
        pageSize: 5,
      });
      const backupFile = existing.files.find((f) => f.name === BACKUP_FILENAME);
      if (!backupFile) {
        setError(`No "${BACKUP_FILENAME}" file was found in your Google Drive ANIMEVERSE folder.`);
        return;
      }
      setModalAction({ kind: 'restore_backup', backupFile });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to locate watchlist backup in Google Drive.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmModal = async () => {
    if (!modalAction) return;
    setModalBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (modalAction.kind === 'rename') {
        const updated = await renameDriveFile(modalAction.file.id, modalAction.nextName);
        setNotice(`Renamed file to "${updated.name}".`);
        await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
      } else if (modalAction.kind === 'trash') {
        await deleteDriveFile(modalAction.file.id, false);
        if (activeVideo?.file.id === modalAction.file.id) {
          setActiveVideo(null);
        }
        setNotice(`Moved "${modalAction.file.name}" to Google Drive Trash.`);
        await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
      } else if (modalAction.kind === 'permanent_delete') {
        await deleteDriveFile(modalAction.file.id, true);
        if (activeVideo?.file.id === modalAction.file.id) {
          setActiveVideo(null);
        }
        setNotice(`Permanently deleted "${modalAction.file.name}" from Google Drive.`);
        await loadDriveData(currentFolder.id, searchQuery, onlyVideos);
      } else if (modalAction.kind === 'overwrite_backup') {
        await executeBackupWrite(
          modalAction.items,
          modalAction.folderId,
          modalAction.existingFile.id
        );
      } else if (modalAction.kind === 'restore_backup') {
        const raw = await downloadDriveFileText(modalAction.backupFile.id);
        const parsed = JSON.parse(raw) as { items?: WatchlistItem[] };
        const items = Array.isArray(parsed.items) ? parsed.items : [];
        let restored = 0;
        for (const item of items) {
          if (!item || typeof item.mal_id !== 'number' || !item.title) continue;
          await api.upsertWatchlist({
            mal_id: item.mal_id,
            title: item.title,
            image_url: item.image_url || '',
            episodes_total: item.episodes_total || 0,
            episodes_watched: item.episodes_watched || 0,
            status: item.status,
            score: item.score || 0,
            is_favorite: Boolean(item.is_favorite),
            year: item.year ?? null,
            genres: Array.isArray(item.genres) ? item.genres : [],
          });
          restored += 1;
        }
        await refreshWatchlist().catch(() => {});
        setNotice(`Restored ${restored} anime entries from "${modalAction.backupFile.name}".`);
      }
      setModalAction(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive operation failed.');
      setModalAction(null);
    } finally {
      setModalBusy(false);
    }
  };

  const quotaUsage = Number(about?.storageQuota?.usage || 0);
  const quotaLimit = Number(about?.storageQuota?.limit || 0);
  const quotaPct = quotaLimit > 0 ? Math.min(100, Math.round((quotaUsage / quotaLimit) * 100)) : 0;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#252525] pb-6">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E50914]">
            Google Workspace · Cloud Media Vault
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-white">
            Google Drive Integration
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#A1A1AA]">
            Browse your Google Drive folders, upload authorized MP4 or WebM episode files directly
            from your browser, stream videos inline, and back up your ANIMEVERSE watchlist.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {driveConnected && (
            <>
              <button
                type="button"
                onClick={handleOpenAnimeverseFolder}
                className="inline-flex h-10 items-center gap-2 rounded-md border border-[#E50914]/50 bg-[#E50914]/12 px-3.5 text-xs font-semibold text-white hover:bg-[#E50914] transition-colors cursor-pointer"
              >
                <Folder className="h-3.5 w-3.5" />
                <span>ANIMEVERSE Folder</span>
              </button>
              <button
                type="button"
                onClick={() => loadDriveData(currentFolder.id, searchQuery, onlyVideos)}
                disabled={loadingFiles}
                className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3.5 text-xs font-medium text-[#D4D4D8] hover:border-[#404040] hover:text-white disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={handleDisconnectDrive}
                className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#111111] px-3.5 text-xs font-medium text-[#A1A1AA] hover:border-[#E50914] hover:text-white transition-colors cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Disconnect Drive</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Global feedback banners */}
      {error && (
        <div className="mt-5 flex items-start gap-2.5 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-4 py-3 text-xs text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E50914]" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="text-[#FCA5A5]/80 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {notice && (
        <div className="mt-5 flex items-start gap-2.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
            className="text-emerald-300/80 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Disconnected State: Official Google Sign-In Gate */}
      {!driveConnected ? (
        <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-lg border border-[#252525] bg-[#111111] p-8">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-[#E50914]/15 text-[#E50914]">
              <Cloud className="h-6 w-6" />
            </div>
            <h2 className="mt-5 font-display text-2xl font-bold text-white">
              Connect Your Google Drive
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#A1A1AA]">
              Authorize ANIMEVERSE with your Google account to manage anime episode files, stream
              authorized MP4/WebM videos directly in your browser, and save portable backups of your
              watchlist.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-4">
              <GoogleSignInButton
                onClick={handleConnectDrive}
                loading={connecting}
                label="Sign in with Google"
              />
              {user && (user.role === 'admin' || user.role === 'moderator') && (
                <Link
                  to="/admin/streaming/bulk"
                  className="inline-flex h-11 items-center gap-2 rounded-md border border-[#2a2a2a] bg-[#0a0a0a] px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white transition-colors"
                >
                  <span>Streaming Admin Console</span>
                  <ChevronRight className="h-4 w-4" />
                </Link>
              )}
            </div>

            <div className="mt-6 flex items-start gap-2.5 rounded-md border border-[#222] bg-[#0a0a0a] p-3.5 text-xs text-[#A1A1AA]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <p className="font-medium text-white">Client-Side &amp; Memory-Only Token Security</p>
                <p className="mt-0.5 text-[11px] leading-relaxed">
                  Google Drive requests run directly between your browser and Google APIs using
                  Firebase project <code className="text-white">{firebaseProjectId}</code>. OAuth
                  access tokens are kept strictly in memory (never written to localStorage) and are
                  cleared automatically when you sign out or refresh.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 grid grid-cols-1 gap-4">
            {[
              {
                icon: Upload,
                title: 'Direct Resumable Uploads',
                body: 'Upload large authorized MP4 and WebM anime episodes straight to Google Drive with live progress — zero serverless file-size limits on Vercel.',
              },
              {
                icon: Film,
                title: 'Inline HTML5 Playback',
                body: 'Stream authorized video files stored in your Google Drive inside ANIMEVERSE with full playback controls and automatic memory cleanup.',
              },
              {
                icon: BookmarkCheck,
                title: 'Watchlist Cloud Backups',
                body: 'Export and restore your ANIMEVERSE watchlist JSON inside your personal ANIMEVERSE Drive folder with explicit overwrite confirmations.',
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.title}
                  className="rounded-lg border border-[#252525] bg-[#111111] p-5"
                >
                  <div className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4 text-[#E50914]" />
                    <h3 className="font-display text-sm font-bold text-white">{card.title}</h3>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#A1A1AA]">{card.body}</p>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {/* Account & Storage Quota + Watchlist Backup Cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-7 rounded-lg border border-[#252525] bg-[#111111] p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  {about?.photoLink ? (
                    <img
                      src={about.photoLink}
                      alt={about.displayName}
                      referrerPolicy="no-referrer"
                      className="h-10 w-10 rounded-full object-cover border border-[#2a2a2a]"
                    />
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#E50914] font-display text-sm font-bold text-white">
                      {(about?.displayName || 'G').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate font-display text-sm font-bold text-white">
                      {about?.displayName || 'Connected Google Drive'}
                    </p>
                    <p className="truncate font-mono text-[11px] text-[#A1A1AA]">
                      {about?.emailAddress || 'Session active in memory'}
                    </p>
                  </div>
                </div>
                <span className="font-mono text-[11px] text-emerald-300">
                  Project: {firebaseProjectId}
                </span>
              </div>

              {quotaLimit > 0 && (
                <div className="mt-4">
                  <div className="flex items-center justify-between font-mono text-[11px] text-[#A1A1AA]">
                    <span className="inline-flex items-center gap-1.5">
                      <HardDrive className="h-3.5 w-3.5 text-[#E50914]" />
                      Google Drive Storage
                    </span>
                    <span className="tabular-nums text-white">
                      {formatBytes(quotaUsage)} / {formatBytes(quotaLimit)} ({quotaPct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#222]">
                    <div
                      className="h-full bg-[#E50914] transition-all"
                      style={{ width: `${quotaPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 rounded-lg border border-[#252525] bg-[#111111] p-5 flex flex-col justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#E50914]">
                  ANIMEVERSE Sync
                </p>
                <h2 className="mt-0.5 font-display text-sm font-bold text-white">
                  Watchlist Cloud Backup
                </h2>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  Save or restore <code className="text-white">{BACKUP_FILENAME}</code> inside your
                  Google Drive <code className="text-white">ANIMEVERSE</code> folder.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={backupBusy || !user}
                  onClick={handleBackupWatchlist}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-3.5 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {backupBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <BookmarkCheck className="h-3.5 w-3.5" />
                  )}
                  <span>Backup Watchlist</span>
                </button>
                <button
                  type="button"
                  disabled={backupBusy || !user}
                  onClick={handleRequestRestoreBackup}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#0a0a0a] px-3.5 text-xs font-medium text-[#D4D4D8] hover:border-[#E50914] hover:text-white disabled:opacity-45 transition-colors cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Restore from Drive</span>
                </button>
              </div>
            </div>
          </div>

          {/* Inline Google Drive Video Player */}
          {activeVideo && (
            <section className="overflow-hidden rounded-lg border border-[#E50914]/50 bg-[#0b0b0b]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242424] bg-[#140c0d] px-4 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileVideo className="h-4 w-4 shrink-0 text-[#E50914]" />
                  <div className="min-w-0">
                    <p className="truncate font-display text-sm font-bold text-white">
                      {activeVideo.file.name}
                    </p>
                    <p className="font-mono text-[11px] text-[#A1A1AA]">
                      Streaming directly from your Google Drive · {formatBytes(activeVideo.file.size)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveVideo(null)}
                  className="inline-flex h-8 items-center gap-1 rounded border border-[#2a2a2a] bg-[#080808] px-3 text-xs text-[#D4D4D8] hover:border-[#E50914] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Close Player</span>
                </button>
              </div>
              <div className="aspect-video w-full bg-black">
                <video
                  key={activeVideo.objectUrl}
                  src={activeVideo.objectUrl}
                  controls
                  autoPlay
                  playsInline
                  className="h-full w-full bg-black object-contain"
                />
              </div>
            </section>
          )}

          {/* File Browser Toolbar */}
          <section className="rounded-lg border border-[#252525] bg-[#111111] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Breadcrumbs */}
              <nav aria-label="Google Drive folder path" className="flex flex-wrap items-center gap-1 text-xs">
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.id}>
                      {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-[#52525B]" />}
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setBreadcrumbs((prev) => prev.slice(0, idx + 1));
                        }}
                        className={`rounded px-2 py-1 font-medium transition-colors cursor-pointer ${
                          isLast
                            ? 'bg-[#1c1c1c] text-white'
                            : 'text-[#A1A1AA] hover:bg-[#191919] hover:text-white'
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  );
                })}
              </nav>

              {/* Upload & New Folder actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setNewFolderOpen((v) => !v)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#0a0a0a] px-3 text-xs font-medium text-[#D4D4D8] hover:border-[#404040] hover:text-white transition-colors cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-[#E50914]" />
                  <span>New Folder</span>
                </button>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#E50914] px-3.5 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload to Folder</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  onChange={(e) => {
                    handleUploadFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </div>
            </div>

            {/* New Folder Inline Form */}
            {newFolderOpen && (
              <form
                onSubmit={handleCreateFolder}
                className="flex flex-wrap items-center gap-2 rounded-md border border-[#252525] bg-[#0a0a0a] p-3"
              >
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="New folder name (e.g. Demon Slayer S01)"
                  className="h-9 flex-1 min-w-[200px] rounded border border-[#2a2a2a] bg-[#080808] px-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={creatingFolder || !newFolderName.trim()}
                  className="inline-flex h-9 items-center gap-1.5 rounded bg-[#E50914] px-3.5 text-xs font-semibold text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
                >
                  {creatingFolder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>Create</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewFolderOpen(false);
                    setNewFolderName('');
                  }}
                  className="inline-flex h-9 items-center rounded border border-[#2a2a2a] px-3 text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            )}

            {/* Active Upload Progress */}
            {uploading && (
              <div className="rounded-md border border-[#E50914]/40 bg-[#140b0c] p-3.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="truncate font-medium text-white">
                    Uploading {uploadFilename}...
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-[#FCA5A5] tabular-nums">{uploadProgress}%</span>
                    <button
                      type="button"
                      onClick={() => uploadAbortRef.current?.abort()}
                      className="rounded border border-[#E50914]/50 px-2 py-0.5 text-[11px] text-[#FCA5A5] hover:bg-[#E50914] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-[#E50914] transition-all"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            {/* Search & Video Filter Row */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search files across Google Drive..."
                  className="h-10 w-full rounded-md border border-[#252525] bg-[#0a0a0a] pl-9 pr-3 text-xs text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div className="inline-flex rounded-md border border-[#252525] bg-[#0a0a0a] p-0.5">
                <button
                  type="button"
                  onClick={() => setOnlyVideos(false)}
                  className={`h-8 rounded px-3 text-xs font-medium transition-colors cursor-pointer ${
                    !onlyVideos ? 'bg-[#E50914] text-white' : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  All Files
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyVideos(true)}
                  className={`h-8 rounded px-3 text-xs font-medium transition-colors cursor-pointer ${
                    onlyVideos ? 'bg-[#E50914] text-white' : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  Videos Only
                </button>
              </div>
            </div>

            {/* File List Table */}
            <div className="overflow-x-auto rounded-md border border-[#222] bg-[#0a0a0a]">
              {loadingFiles ? (
                <div className="flex items-center justify-center gap-2.5 py-14 text-xs text-[#A1A1AA]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#E50914]" />
                  <span>Loading Google Drive files...</span>
                </div>
              ) : files.length === 0 ? (
                <div className="py-14 text-center">
                  <Folder className="mx-auto h-8 w-8 text-[#3f3f46]" />
                  <p className="mt-3 text-sm font-medium text-white">No files in this view</p>
                  <p className="mt-1 text-xs text-[#A1A1AA]">
                    Upload an MP4/WebM video, create a folder, or back up your ANIMEVERSE watchlist.
                  </p>
                </div>
              ) : (
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#202020] bg-[#0f0f0f] font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Size</th>
                      <th className="px-4 py-3">Modified</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a1a1a]">
                    {files.map((file) => {
                      const isFolder = file.mimeType === DRIVE_FOLDER_MIME;
                      const isVideo = !isFolder && isVideoFile(file);
                      const isJson = !isFolder && file.name.toLowerCase().endsWith('.json');
                      return (
                        <tr
                          key={file.id}
                          className="transition-colors hover:bg-[#141414]"
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              {isFolder ? (
                                <Folder className="h-4 w-4 shrink-0 text-[#E50914]" />
                              ) : isVideo ? (
                                <FileVideo className="h-4 w-4 shrink-0 text-emerald-400" />
                              ) : isJson ? (
                                <FileJson className="h-4 w-4 shrink-0 text-amber-300" />
                              ) : (
                                <File className="h-4 w-4 shrink-0 text-[#A1A1AA]" />
                              )}
                              {isFolder ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSearchQuery('');
                                    setBreadcrumbs((prev) => [
                                      ...prev,
                                      { id: file.id, name: file.name },
                                    ]);
                                  }}
                                  className="truncate font-medium text-white hover:text-[#E50914] transition-colors cursor-pointer"
                                >
                                  {file.name}
                                </button>
                              ) : (
                                <span className="truncate font-medium text-white">
                                  {file.name}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[#A1A1AA] tabular-nums">
                            {isFolder ? 'Folder' : formatBytes(file.size)}
                          </td>
                          <td className="px-4 py-3 font-mono text-[#A1A1AA]">
                            {formatDate(file.modifiedTime)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5">
                              {isVideo && (
                                <button
                                  type="button"
                                  disabled={loadingVideoId === file.id}
                                  onClick={() => handlePlayDriveVideo(file)}
                                  className="inline-flex h-7 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500 hover:text-black disabled:opacity-50 transition-colors cursor-pointer"
                                >
                                  {loadingVideoId === file.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Play className="h-3 w-3" />
                                  )}
                                  <span>Play</span>
                                </button>
                              )}
                              {file.webViewLink && (
                                <a
                                  href={file.webViewLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Open in Google Drive"
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#252525] text-[#A1A1AA] hover:border-[#404040] hover:text-white transition-colors"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              )}
                              <button
                                type="button"
                                title="Rename"
                                onClick={() =>
                                  setModalAction({
                                    kind: 'rename',
                                    file,
                                    nextName: file.name,
                                  })
                                }
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#252525] text-[#A1A1AA] hover:border-[#404040] hover:text-white transition-colors cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Move to Google Drive Trash"
                                onClick={() => setModalAction({ kind: 'trash', file })}
                                className="inline-flex h-7 items-center gap-1 rounded border border-[#252525] px-2 text-[11px] text-[#A1A1AA] hover:border-[#E50914] hover:text-[#FCA5A5] transition-colors cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>Trash</span>
                              </button>
                              <button
                                type="button"
                                title="Permanently Delete from Google Drive"
                                onClick={() =>
                                  setModalAction({ kind: 'permanent_delete', file })
                                }
                                className="inline-flex h-7 items-center rounded border border-[#E50914]/35 bg-[#E50914]/10 px-2 text-[11px] text-[#FCA5A5] hover:bg-[#E50914] hover:text-white transition-colors cursor-pointer"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Mandatory Confirmation Modal for ALL Mutating & Destructive Google Drive Actions */}
      <DriveConfirmModal
        open={Boolean(modalAction)}
        busy={modalBusy}
        variant={
          modalAction?.kind === 'permanent_delete' || modalAction?.kind === 'trash'
            ? 'danger'
            : 'warning'
        }
        title={
          modalAction?.kind === 'rename'
            ? 'Confirm Google Drive Rename'
            : modalAction?.kind === 'trash'
              ? 'Move File to Google Drive Trash?'
              : modalAction?.kind === 'permanent_delete'
                ? 'Permanently Delete from Google Drive?'
                : modalAction?.kind === 'overwrite_backup'
                  ? 'Overwrite Existing Watchlist Backup?'
                  : modalAction?.kind === 'restore_backup'
                    ? 'Restore Watchlist from Google Drive?'
                    : 'Confirm Action'
        }
        description={
          modalAction?.kind === 'rename'
            ? 'This will rename the item directly inside your Google Drive account.'
            : modalAction?.kind === 'trash'
              ? 'This item will be moved to your Google Drive Trash. You can recover it from Google Drive Trash until emptied.'
              : modalAction?.kind === 'permanent_delete'
                ? 'This will permanently delete the item from your Google Drive. This action cannot be undone.'
                : modalAction?.kind === 'overwrite_backup'
                  ? `An existing watchlist backup already exists in Google Drive. Confirming will overwrite it with your current ${modalAction.items.length} anime entries.`
                  : modalAction?.kind === 'restore_backup'
                    ? 'This will merge and update your ANIMEVERSE watchlist entries using the backup file saved in your Google Drive.'
                    : ''
        }
        affectedItem={
          modalAction?.kind === 'rename' ||
          modalAction?.kind === 'trash' ||
          modalAction?.kind === 'permanent_delete'
            ? modalAction.file.name
            : modalAction?.kind === 'overwrite_backup'
              ? `ANIMEVERSE/${modalAction.existingFile.name}`
              : modalAction?.kind === 'restore_backup'
                ? `ANIMEVERSE/${modalAction.backupFile.name}`
                : undefined
        }
        inputLabel={modalAction?.kind === 'rename' ? 'New Name' : undefined}
        inputValue={modalAction?.kind === 'rename' ? modalAction.nextName : undefined}
        onInputChange={
          modalAction?.kind === 'rename'
            ? (next) => setModalAction({ ...modalAction, nextName: next })
            : undefined
        }
        confirmLabel={
          modalAction?.kind === 'rename'
            ? 'Confirm Rename'
            : modalAction?.kind === 'trash'
              ? 'Move to Trash'
              : modalAction?.kind === 'permanent_delete'
                ? 'Delete Permanently'
                : modalAction?.kind === 'overwrite_backup'
                  ? 'Overwrite Backup'
                  : modalAction?.kind === 'restore_backup'
                    ? 'Restore Watchlist'
                    : 'Confirm'
        }
        onConfirm={handleConfirmModal}
        onCancel={() => !modalBusy && setModalAction(null)}
      />
    </div>
  );
}
