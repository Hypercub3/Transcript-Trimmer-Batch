import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FilePenLine, X } from 'lucide-react';
import { BatchFileItem } from '@shared/types';
import { splitFileName, validateRenamedFileName } from '@shared/fileRename';

interface RenameFileModalProps {
  item: BatchFileItem;
  onClose: () => void;
  onRename: (newName: string) => Promise<void>;
}

export const RenameFileModal: React.FC<RenameFileModalProps> = ({
  item,
  onClose,
  onRename,
}) => {
  const { baseName, ext } = useMemo(() => splitFileName(item.fileName), [item.fileName]);
  const [value, setValue] = useState(baseName);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, submitting]);

  const validation = useMemo(
    () => validateRenamedFileName(item.fileName, value),
    [item.fileName, value]
  );

  const errorMessage = submitError ?? (!validation.ok ? validation.error : null);
  const canSubmit = !submitting && validation.ok && !validation.unchanged;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!validation.ok) return;
    if (validation.unchanged) {
      onClose();
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      await onRename(value);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !submitting && onClose()}>
      <div
        className="modal-card"
        style={{ maxWidth: 460 }}
        role="dialog"
        aria-modal="true"
        aria-label="Rename File"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="modal-title">
            <FilePenLine size={16} style={{ color: 'var(--accent)' }} />
            Rename File
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            disabled={submitting}
            onClick={onClose}
            title="Cancel (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Renames the file on disk in its current folder and keeps all cached VAD, transcript, and edit state.
            </div>

            <div className="rename-input-row">
              <input
                ref={inputRef}
                type="text"
                className="text-input rename-text-input"
                value={value}
                disabled={submitting}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="Enter new file name"
                aria-label="New file name"
              />
              {ext && <span className="rename-ext-suffix mono">{ext}</span>}
            </div>

            {errorMessage ? (
              <div className="rename-error-text">{errorMessage}</div>
            ) : (
              <div className="muted-note mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                {item.filePath}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" disabled={submitting} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {submitting ? 'Renaming…' : 'Rename'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
