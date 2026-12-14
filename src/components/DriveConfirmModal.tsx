import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, ShieldAlert, X } from 'lucide-react';

export interface DriveConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  affectedItem?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning';
  busy?: boolean;
  /** Optional text input for rename confirmations */
  inputLabel?: string;
  inputValue?: string;
  onInputChange?: (next: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Custom modal dialog for mandatory explicit user confirmation before any
 * destructive or mutating Google Drive operation (delete, trash, overwrite, rename).
 */
export function DriveConfirmModal({
  open,
  title,
  description,
  affectedItem,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  busy = false,
  inputLabel,
  inputValue,
  onInputChange,
  onConfirm,
  onCancel,
}: DriveConfirmModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const isDanger = variant === 'danger';
  const confirmDisabled =
    busy || (inputLabel !== undefined && (!inputValue || !inputValue.trim()));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="drive-confirm-title"
      onClick={() => !busy && onCancel()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-lg border border-[#2a2a2a] bg-[#111111] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#242424] px-5 py-4">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md ${
                isDanger
                  ? 'bg-[#E50914]/15 text-[#E50914]'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {isDanger ? (
                <ShieldAlert className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2
                id="drive-confirm-title"
                className="font-display text-base font-bold text-white"
              >
                {title}
              </h2>
              <p className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                Google Drive Action Confirmation
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="flex h-8 w-8 items-center justify-center rounded text-[#A1A1AA] hover:bg-[#1a1a1a] hover:text-white disabled:opacity-40 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <p className="text-sm leading-relaxed text-[#D4D4D8]">{description}</p>

          {affectedItem && (
            <div className="rounded-md border border-[#252525] bg-[#0a0a0a] px-3.5 py-2.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Affected Google Drive Item
              </p>
              <p className="mt-1 break-all font-mono text-xs text-white">{affectedItem}</p>
            </div>
          )}

          {inputLabel !== undefined && onInputChange && (
            <div>
              <label className="block font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                {inputLabel}
              </label>
              <input
                type="text"
                autoFocus
                value={inputValue ?? ''}
                onChange={(e) => onInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !confirmDisabled) {
                    e.preventDefault();
                    onConfirm();
                  }
                }}
                className="mt-1.5 h-10 w-full rounded-md border border-[#2a2a2a] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[#242424] bg-[#0c0c0c] px-5 py-3.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="inline-flex h-9 items-center rounded-md border border-[#2a2a2a] bg-[#141414] px-4 text-xs font-medium text-[#D4D4D8] hover:border-[#404040] hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={onConfirm}
            className={`inline-flex h-9 items-center gap-2 rounded-md px-4 text-xs font-semibold text-white transition-colors disabled:opacity-40 cursor-pointer ${
              isDanger
                ? 'bg-[#E50914] hover:bg-[#B20710]'
                : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
