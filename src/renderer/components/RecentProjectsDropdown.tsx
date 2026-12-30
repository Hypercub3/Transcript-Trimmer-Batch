import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, FolderOpen, History, Trash2, X } from 'lucide-react';
import { MAX_RECENT_PROJECTS, RecentProjectEntry } from '@shared/types';
import { normalizeRecentProjectPathKey } from '@shared/recentProjects';

export interface RecentProjectsDropdownProps {
  recentProjects: RecentProjectEntry[];
  currentProjectPath: string | null;
  disabled?: boolean;
  onOpenProject: (filePath: string) => void;
  onRemoveProject: (filePath: string) => void;
  onClearAll: () => void;
}

function getParentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx > 0 ? filePath.slice(0, idx) : '';
}

function formatRecentTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return date.toLocaleString();
  }
}

export const RecentProjectsDropdown: React.FC<RecentProjectsDropdownProps> = ({
  recentProjects,
  currentProjectPath,
  disabled = false,
  onOpenProject,
  onRemoveProject,
  onClearAll,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const handleBlur = () => setOpen(false);

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [open]);

  const items = recentProjects.slice(0, MAX_RECENT_PROJECTS);
  const currentKey = currentProjectPath ? normalizeRecentProjectPathKey(currentProjectPath) : '';

  return (
    <div ref={containerRef} className="recent-dropdown">
      <button
        type="button"
        className={`btn recent-trigger ${open ? 'active' : ''}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Recent Files (${items.length} of ${MAX_RECENT_PROJECTS} most recently opened projects)`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <History size={13} />
        <span>Recent</span>
        <ChevronDown size={12} className={`recent-chevron ${open ? 'open' : ''}`} />
      </button>

      {open && (
        <div className="recent-menu" role="menu" aria-label="Recent Files">
          <div className="recent-menu-header">
            <span>Recent Projects</span>
            <span className="recent-menu-count">
              {items.length} / {MAX_RECENT_PROJECTS}
            </span>
          </div>

          {items.length === 0 ? (
            <div className="recent-menu-empty">
              No recent projects yet. Open or save a <code>.tbatch</code> project to see it here.
            </div>
          ) : (
            <>
              <div className="recent-menu-list">
                {items.map((entry) => {
                  const isCurrent =
                    Boolean(currentKey) &&
                    normalizeRecentProjectPathKey(entry.filePath) === currentKey;
                  const parentDir = getParentDir(entry.filePath);
                  const openedLabel = formatRecentTime(entry.lastOpenedAt);
                  const metaParts: string[] = [];
                  if (typeof entry.fileCount === 'number') {
                    metaParts.push(`${entry.fileCount} file${entry.fileCount === 1 ? '' : 's'}`);
                  }
                  if (openedLabel) {
                    metaParts.push(openedLabel);
                  }

                  return (
                    <div
                      key={entry.filePath}
                      className={`recent-menu-row ${isCurrent ? 'current' : ''}`}
                    >
                      <button
                        type="button"
                        className="recent-menu-item"
                        role="menuitem"
                        title={entry.filePath}
                        onClick={() => {
                          setOpen(false);
                          onOpenProject(entry.filePath);
                        }}
                      >
                        <FolderOpen size={13} className="recent-menu-icon" />
                        <div className="recent-menu-body">
                          <div className="recent-menu-title-row">
                            <span className="recent-menu-name">{entry.projectName}</span>
                            {isCurrent && <span className="recent-current-tag">Open</span>}
                          </div>
                          {parentDir && <div className="recent-menu-path">{parentDir}</div>}
                          {metaParts.length > 0 && (
                            <div className="recent-menu-meta">{metaParts.join(' · ')}</div>
                          )}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="recent-menu-remove"
                        title={`Remove "${entry.projectName}" from Recent Files`}
                        aria-label={`Remove ${entry.projectName} from Recent Files`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveProject(entry.filePath);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="ctx-sep" />
              <button
                type="button"
                className="ctx-item ctx-item-danger"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onClearAll();
                }}
              >
                <Trash2 size={12} />
                <span className="ctx-item-label">Clear Recent Files</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
