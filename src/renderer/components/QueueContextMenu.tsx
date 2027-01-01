import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronRight,
  Download,
  FilePenLine,
  FileText,
  FolderOpen,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { BatchFileItem, VadPreset } from '@shared/types';
import { vadConfigsEqual } from '@shared/timelineEngine';

export interface QueueContextMenuProps {
  x: number;
  y: number;
  items: BatchFileItem[];
  running: boolean;
  transcriptsOnly?: boolean;
  presets: VadPreset[];
  transcribeEstCost: number | null;
  retranscribeEstCost: number | null;
  onClose: () => void;
  onOpenEditor: (itemId: string) => void;
  onRenameItem: (item: BatchFileItem) => void;
  onRunSelected: (items: BatchFileItem[]) => void;
  onExportSelected: (items: BatchFileItem[]) => void;
  onExportTranscripts: (items: BatchFileItem[]) => void;
  onAnalyzeVadSelected: (items: BatchFileItem[]) => void;
  onTranscribeSelected: (items: BatchFileItem[]) => void;
  onRetranscribeSelected: (items: BatchFileItem[]) => void;
  onApplyFillerCuts: (items: BatchFileItem[]) => void;
  onOpenPhraseCut: (items: BatchFileItem[]) => void;
  onApplyVadPreset: (items: BatchFileItem[], preset: VadPreset) => void;
  onResetVadToBatch: (items: BatchFileItem[]) => void;
  onClearManualOverrides: (items: BatchFileItem[]) => void;
  onResetStatusToQueued: (items: BatchFileItem[]) => void;
  onShowInExplorer: (filePath: string) => void;
  onRemoveItems: (items: BatchFileItem[]) => void;
}

export const QueueContextMenu: React.FC<QueueContextMenuProps> = ({
  x,
  y,
  items,
  running,
  transcriptsOnly = false,
  presets,
  transcribeEstCost,
  retranscribeEstCost,
  onClose,
  onOpenEditor,
  onRenameItem,
  onRunSelected,
  onExportSelected,
  onExportTranscripts,
  onAnalyzeVadSelected,
  onTranscribeSelected,
  onRetranscribeSelected,
  onApplyFillerCuts,
  onOpenPhraseCut,
  onApplyVadPreset,
  onResetVadToBatch,
  onClearManualOverrides,
  onResetStatusToQueued,
  onShowInExplorer,
  onRemoveItems,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [showPresetSubmenu, setShowPresetSubmenu] = useState(false);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const clampedLeft = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
    const clampedTop = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
    setPos({ left: clampedLeft, top: clampedTop });
    setSubmenuFlipLeft(clampedLeft + rect.width + 210 > window.innerWidth - pad);
  }, [x, y, items.length]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [onClose]);

  if (items.length === 0) return null;

  const isSingle = items.length === 1;
  const singleItem = isSingle ? items[0] : null;
  const count = items.length;
  const countSuffix = isSingle ? '' : ` (${count})`;

  const pendingCount = items.filter(
    (i) => i.status === 'queued' || i.status === 'failed' || i.status === 'cancelled'
  ).length;
  const isRerun = pendingCount === 0;
  const unanalyzedVadCount = items.filter((i) => !i.cachedVad).length;
  const transcribedCount = items.filter((i) => i.hasTranscript).length;
  const untranscribedCount = items.filter((i) => !i.hasTranscript).length;
  const customVadCount = items.filter((i) => i.hasCustomVad).length;
  const itemsWithOverridesCount = items.filter((i) => i.manualOverrideCount > 0).length;
  const totalOverridesCount = items.reduce((acc, i) => acc + i.manualOverrideCount, 0);
  const nonQueuedCount = items.filter((i) => i.status !== 'queued').length;
  const removableCount = items.filter((i) => i.status !== 'running').length;

  const invoke = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {!isSingle && (
        <div className="ctx-header">
          {count} files selected
        </div>
      )}

      {isSingle && singleItem && (
        <>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            disabled={running}
            onClick={() => invoke(() => onOpenEditor(singleItem.id))}
          >
            <Pencil size={13} />
            <span className="ctx-item-label">Open in Editor</span>
            <span className="ctx-shortcut">Enter</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            disabled={running || singleItem.status === 'running'}
            onClick={() => invoke(() => onRenameItem(singleItem))}
          >
            <FilePenLine size={13} />
            <span className="ctx-item-label">Rename File…</span>
            <span className="ctx-shortcut">F2</span>
          </button>
          <div className="ctx-sep" />
        </>
      )}

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        disabled={running}
        onClick={() => invoke(() => onRunSelected(items))}
      >
        <Play size={13} />
        <span className="ctx-item-label">
          {isRerun
            ? isSingle
              ? transcriptsOnly
                ? 'Re-export Transcript'
                : 'Re-run File'
              : transcriptsOnly
                ? `Re-export Transcripts (${count})`
                : `Re-run Selected (${count})`
            : isSingle
              ? transcriptsOnly
                ? 'Run / Export Transcript'
                : 'Run / Export File'
              : transcriptsOnly
                ? `Run / Export Transcripts (${count})`
                : `Run / Export Selected (${count})`}
        </span>
      </button>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        disabled={running}
        onClick={() => invoke(() => onExportSelected(items))}
      >
        <Download size={13} />
        <span className="ctx-item-label">
          Export Selected{countSuffix}…
        </span>
      </button>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        disabled={running}
        onClick={() => invoke(() => onAnalyzeVadSelected(items))}
      >
        <Activity size={13} />
        <span className="ctx-item-label">
          {unanalyzedVadCount === 0
            ? `Refresh VAD Preview${countSuffix}`
            : isSingle
              ? 'Analyze VAD Preview'
              : `Analyze VAD Preview (${unanalyzedVadCount})`}
        </span>
      </button>

      {untranscribedCount > 0 && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={running}
          onClick={() => invoke(() => onTranscribeSelected(items))}
        >
          <Sparkles size={13} />
          <span className="ctx-item-label">
            {isSingle
              ? 'Transcribe File'
              : `Transcribe Selected (${untranscribedCount})`}
          </span>
          {transcribeEstCost !== null && (
            <span className="ctx-shortcut">~${transcribeEstCost.toFixed(2)}</span>
          )}
        </button>
      )}

      {transcribedCount > 0 && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={running}
          onClick={() => invoke(() => onRetranscribeSelected(items))}
        >
          <RefreshCw size={13} />
          <span className="ctx-item-label">
            {isSingle
              ? 'Re-transcribe File'
              : untranscribedCount > 0
                ? `Re-transcribe All Selected (${count})`
                : `Re-transcribe Selected (${count})`}
          </span>
          {retranscribeEstCost !== null && (
            <span className="ctx-shortcut">~${retranscribeEstCost.toFixed(2)}</span>
          )}
        </button>
      )}

      {transcribedCount > 0 && (
        <>
          <div className="ctx-sep" />
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            disabled={running}
            onClick={() => invoke(() => onExportTranscripts(items))}
          >
            <FileText size={13} />
            <span className="ctx-item-label">
              Export Transcript{transcribedCount > 1 ? `s (${transcribedCount})` : ''}…
            </span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            disabled={running}
            onClick={() => invoke(() => onApplyFillerCuts(items))}
          >
            <Scissors size={13} />
            <span className="ctx-item-label">
              Cut Filler Words{transcribedCount > 1 ? ` (${transcribedCount})` : ''}
            </span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            disabled={running}
            onClick={() => invoke(() => onOpenPhraseCut(items))}
          >
            <Scissors size={13} />
            <span className="ctx-item-label">
              Find &amp; Cut Phrase…{transcribedCount > 1 ? ` (${transcribedCount})` : ''}
            </span>
          </button>
        </>
      )}

      <div className="ctx-sep" />

      <div
        className="ctx-submenu-wrap"
        onMouseEnter={() => !running && setShowPresetSubmenu(true)}
        onMouseLeave={() => setShowPresetSubmenu(false)}
      >
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={showPresetSubmenu}
          disabled={running}
          onClick={() => setShowPresetSubmenu((v) => !v)}
        >
          <SlidersHorizontal size={13} />
          <span className="ctx-item-label">Apply VAD Preset{countSuffix}</span>
          <ChevronRight size={13} className="ctx-submenu-arrow" />
        </button>

        {showPresetSubmenu && !running && (
          <div
            className={`ctx-menu ctx-submenu ${submenuFlipLeft ? 'flip-left' : ''}`}
            role="menu"
          >
            {presets.map((preset) => {
              const allMatch = items.every(
                (i) => i.hasCustomVad && i.customVadConfig && vadConfigsEqual(i.customVadConfig, preset.config)
              );
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() => invoke(() => onApplyVadPreset(items, preset))}
                >
                  <span className="ctx-check-slot">{allMatch ? <Check size={12} /> : null}</span>
                  <span className="ctx-item-label">{preset.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {customVadCount > 0 && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={running}
          onClick={() => invoke(() => onResetVadToBatch(items))}
        >
          <RotateCcw size={13} />
          <span className="ctx-item-label">
            Reset Custom VAD to Batch{customVadCount > 1 ? ` (${customVadCount})` : ''}
          </span>
        </button>
      )}

      {itemsWithOverridesCount > 0 && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={running}
          onClick={() => invoke(() => onClearManualOverrides(items))}
        >
          <RotateCcw size={13} />
          <span className="ctx-item-label">
            Clear Manual Overrides
            {isSingle
              ? ` (${totalOverridesCount})`
              : ` (${itemsWithOverridesCount})`}
          </span>
        </button>
      )}

      {nonQueuedCount > 0 && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={running}
          onClick={() => invoke(() => onResetStatusToQueued(items))}
        >
          <RotateCcw size={13} />
          <span className="ctx-item-label">
            Reset Status to Queued{count > 1 ? ` (${nonQueuedCount})` : ''}
          </span>
        </button>
      )}

      {isSingle && singleItem && (
        <>
          <div className="ctx-sep" />
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(() => onShowInExplorer(singleItem.filePath))}
          >
            <FolderOpen size={13} />
            <span className="ctx-item-label">Show Source in Explorer</span>
          </button>
          {singleItem.outputs.length > 0 && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onShowInExplorer(singleItem.outputs[0]))}
            >
              <FolderOpen size={13} />
              <span className="ctx-item-label">Show Output in Explorer</span>
            </button>
          )}
        </>
      )}

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item ctx-item-danger"
        role="menuitem"
        disabled={running || removableCount === 0}
        onClick={() => invoke(() => onRemoveItems(items))}
      >
        <Trash2 size={13} />
        <span className="ctx-item-label">
          Remove from Queue{countSuffix}
        </span>
        <span className="ctx-shortcut">Del</span>
      </button>
    </div>
  );
};
