import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Check,
  CheckSquare,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Eye,
  FilePenLine,
  FileText,
  FolderOpen,
  Highlighter,
  Maximize2,
  Pause,
  Pencil,
  Play,
  PlusCircle,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Sparkles,
  Strikethrough,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { TimeInterval, TranscriptViewMode, WordToken } from '@shared/types';
import { formatClockTime } from '@shared/timelineEngine';

export type EditorContextMenuTarget =
  | {
      kind: 'transcript-word';
      words: WordToken[];
      selectionSpan: TimeInterval;
      overlappingOverrideCount: number;
      hasKeptWord: boolean;
      hasCutWord: boolean;
      editedWords: WordToken[];
      matchingUncutWords: WordToken[];
      matchingLabel: string;
      fillerPhraseCandidate: string | null;
    }
  | {
      kind: 'transcript-gap';
      start: number;
      end: number;
      duration: number;
      isCut: boolean;
    }
  | {
      kind: 'waveform';
      timeSec: number;
      duration: number;
      insideRangeSelection: boolean;
      keptSegment: TimeInterval | null;
      cutSegment: TimeInterval | null;
    }
  | {
      kind: 'transcript-area';
    }
  | {
      kind: 'general';
    };

export interface EditorContextMenuProps {
  x: number;
  y: number;
  fileName: string;
  target: EditorContextMenuTarget;
  isPlaying: boolean;
  previewEdited: boolean;
  showVadCurve: boolean;
  viewMode: TranscriptViewMode;
  showDeletedWords: boolean;
  showFillerDrawer: boolean;
  hasTranscript: boolean;
  activeFillerCount: number;
  transcribing: boolean;
  hasApiKey: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectedWordCount: number;
  selectedTextSpan: TimeInterval | null;
  selectedTextOverrideCount: number;
  rangeSelection: TimeInterval | null;
  onClose: () => void;
  onTogglePlay: () => void;
  onPlayFrom: (timeSec: number) => void;
  onSeek: (timeSec: number) => void;
  onTogglePreviewEdited: () => void;
  onToggleVadCurve: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onZoomToRange: (start: number, end: number) => void;
  onSetRangeBound: (bound: 'start' | 'end', timeSec: number) => void;
  onSelectAllWords: () => void;
  onSelectEntireTimeline: () => void;
  onCutWords: (words: WordToken[], reason?: 'word' | 'search' | 'filler') => void;
  onKeepWords: (words: WordToken[]) => void;
  onEditWordTypo: () => void;
  onRevertWordTypos: (wordIds: string[]) => void;
  onAddFillerPhraseAndCut: (phrase: string) => void;
  onCutAllFillers: () => void;
  onCopyWords: (words: WordToken[]) => void;
  onCopySelected: () => void;
  onCopyFullTranscript: () => void;
  onCopyOriginalTranscript: () => void;
  onExportWords: (words: WordToken[]) => void;
  onClearWordSelection: () => void;
  onToggleGap: (start: number, end: number, currentlyCut: boolean) => void;
  onApplyRangeOverride: (start: number, end: number, action: 'cut' | 'keep') => void;
  onCopyRange: (start: number, end: number) => void;
  onExportRange: (start: number, end: number) => void;
  onClearRangeSelection: () => void;
  onClearManualOverridesInSpan: (span: TimeInterval) => void;
  onViewModeChange: (mode: TranscriptViewMode) => void;
  onToggleShowDeletedWords: () => void;
  onToggleFillerDrawer: () => void;
  onFocusSearch: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSaveProject: () => void;
  onExportFile: (transcriptOnly?: boolean) => void;
  onTranscribe: () => void;
  onRenameFile: () => void;
  onShowInFolder: () => void;
}

export const EditorContextMenu: React.FC<EditorContextMenuProps> = ({
  x,
  y,
  fileName,
  target,
  isPlaying,
  previewEdited,
  showVadCurve,
  viewMode,
  showDeletedWords,
  showFillerDrawer,
  hasTranscript,
  activeFillerCount,
  transcribing,
  hasApiKey,
  canUndo,
  canRedo,
  selectedWordCount,
  selectedTextSpan,
  selectedTextOverrideCount,
  rangeSelection,
  onClose,
  onTogglePlay,
  onPlayFrom,
  onSeek,
  onTogglePreviewEdited,
  onToggleVadCurve,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onZoomToRange,
  onSetRangeBound,
  onSelectAllWords,
  onSelectEntireTimeline,
  onCutWords,
  onKeepWords,
  onEditWordTypo,
  onRevertWordTypos,
  onAddFillerPhraseAndCut,
  onCutAllFillers,
  onCopyWords,
  onCopySelected,
  onCopyFullTranscript,
  onCopyOriginalTranscript,
  onExportWords,
  onClearWordSelection,
  onToggleGap,
  onApplyRangeOverride,
  onCopyRange,
  onExportRange,
  onClearRangeSelection,
  onClearManualOverridesInSpan,
  onViewModeChange,
  onToggleShowDeletedWords,
  onToggleFillerDrawer,
  onFocusSearch,
  onUndo,
  onRedo,
  onSaveProject,
  onExportFile,
  onTranscribe,
  onRenameFile,
  onShowInFolder,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSubmenu, setOpenSubmenu] = useState<'view' | 'zoom' | 'file' | null>(null);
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
  }, [x, y, target]);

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

  const invoke = (fn: () => void) => {
    onClose();
    fn();
  };

  const hasValidRange = Boolean(
    rangeSelection && rangeSelection.end - rangeSelection.start > 0.02
  );

  const renderUndoRedo = () => (
    <>
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        disabled={!canUndo}
        onClick={() => invoke(onUndo)}
      >
        <Undo2 size={13} />
        <span className="ctx-item-label">Undo</span>
        <span className="ctx-shortcut">Ctrl+Z</span>
      </button>
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        disabled={!canRedo}
        onClick={() => invoke(onRedo)}
      >
        <Redo2 size={13} />
        <span className="ctx-item-label">Redo</span>
        <span className="ctx-shortcut">Ctrl+Y</span>
      </button>
    </>
  );

  const renderTranscriptViewSubmenu = () => (
    <div
      className="ctx-submenu-wrap"
      onMouseEnter={() => setOpenSubmenu('view')}
      onMouseLeave={() => setOpenSubmenu((cur) => (cur === 'view' ? null : cur))}
    >
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={openSubmenu === 'view'}
        onClick={() => setOpenSubmenu((cur) => (cur === 'view' ? null : 'view'))}
      >
        <Columns2 size={13} />
        <span className="ctx-item-label">Transcript View</span>
        <ChevronRight size={13} className="ctx-submenu-arrow" />
      </button>

      {openSubmenu === 'view' && (
        <div
          className={`ctx-menu ctx-submenu ${submenuFlipLeft ? 'flip-left' : ''}`}
          role="menu"
        >
          {(
            [
              ['inline', 'Inline / Markup', 'Ctrl+1'],
              ['clean', 'Clean Edited', 'Ctrl+2'],
              ['diff', 'Side-by-Side Diff', 'Ctrl+3'],
            ] as const
          ).map(([mode, label, shortcut]) => (
            <button
              key={mode}
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onViewModeChange(mode))}
            >
              <span className="ctx-check-slot">
                {viewMode === mode ? <Check size={12} /> : null}
              </span>
              <span className="ctx-item-label">{label}</span>
              <span className="ctx-shortcut">{shortcut}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const renderWaveformViewZoomSubmenu = (fitTarget?: TimeInterval | null) => (
    <div
      className="ctx-submenu-wrap"
      onMouseEnter={() => setOpenSubmenu('zoom')}
      onMouseLeave={() => setOpenSubmenu((cur) => (cur === 'zoom' ? null : cur))}
    >
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={openSubmenu === 'zoom'}
        onClick={() => setOpenSubmenu((cur) => (cur === 'zoom' ? null : 'zoom'))}
      >
        <ZoomIn size={13} />
        <span className="ctx-item-label">View &amp; Zoom</span>
        <ChevronRight size={13} className="ctx-submenu-arrow" />
      </button>

      {openSubmenu === 'zoom' && (
        <div
          className={`ctx-menu ctx-submenu ${submenuFlipLeft ? 'flip-left' : ''}`}
          role="menu"
        >
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onTogglePreviewEdited)}
          >
            <span className="ctx-check-slot">{previewEdited ? <Check size={12} /> : null}</span>
            <span className="ctx-item-label">Preview Edited Playback</span>
            <span className="ctx-shortcut">P</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onToggleVadCurve)}
          >
            <Eye size={13} />
            <span className="ctx-item-label">
              {showVadCurve ? 'Hide Silero VAD Curve' : 'Show Silero VAD Curve'}
            </span>
            <span className="ctx-shortcut">V</span>
          </button>
          <div className="ctx-sep" />
          {fitTarget && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onZoomToRange(fitTarget.start, fitTarget.end))}
            >
              <Maximize2 size={13} />
              <span className="ctx-item-label">Zoom to Selection / Segment</span>
            </button>
          )}
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onZoomIn)}
          >
            <ZoomIn size={13} />
            <span className="ctx-item-label">Zoom In</span>
            <span className="ctx-shortcut">+</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onZoomOut)}
          >
            <ZoomOut size={13} />
            <span className="ctx-item-label">Zoom Out</span>
            <span className="ctx-shortcut">-</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onResetZoom)}
          >
            <RotateCcw size={13} />
            <span className="ctx-item-label">Reset Zoom (1x)</span>
            <span className="ctx-shortcut">0</span>
          </button>
        </div>
      )}
    </div>
  );

  const renderSecondaryFileItems = () => (
    <>
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => invoke(onSaveProject)}
      >
        <Save size={13} />
        <span className="ctx-item-label">Save .ttrim Project</span>
        <span className="ctx-shortcut">Ctrl+S</span>
      </button>
      {hasApiKey && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          disabled={transcribing}
          onClick={() => invoke(onTranscribe)}
        >
          {hasTranscript ? <RefreshCw size={13} /> : <Sparkles size={13} />}
          <span className="ctx-item-label">
            {hasTranscript ? 'Re-transcribe File' : 'Transcribe File'}
          </span>
          <span className="ctx-shortcut">Ctrl+T</span>
        </button>
      )}
      <div className="ctx-sep" />
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => invoke(onRenameFile)}
      >
        <FilePenLine size={13} />
        <span className="ctx-item-label">Rename File…</span>
        <span className="ctx-shortcut">Shift+F2</span>
      </button>
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => invoke(onShowInFolder)}
      >
        <FolderOpen size={13} />
        <span className="ctx-item-label">Show File in Explorer</span>
        <span className="ctx-shortcut">Ctrl+Shift+E</span>
      </button>
    </>
  );

  const renderFileActionsSubmenu = () => (
    <div
      className="ctx-submenu-wrap"
      onMouseEnter={() => setOpenSubmenu('file')}
      onMouseLeave={() => setOpenSubmenu((cur) => (cur === 'file' ? null : cur))}
    >
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={openSubmenu === 'file'}
        onClick={() => setOpenSubmenu((cur) => (cur === 'file' ? null : 'file'))}
      >
        <FolderOpen size={13} />
        <span className="ctx-item-label">File Actions</span>
        <ChevronRight size={13} className="ctx-submenu-arrow" />
      </button>

      {openSubmenu === 'file' && (
        <div
          className={`ctx-menu ctx-submenu ${submenuFlipLeft ? 'flip-left' : ''}`}
          role="menu"
        >
          {renderSecondaryFileItems()}
        </div>
      )}
    </div>
  );

  const renderExportActions = () => (
    <>
      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => invoke(() => onExportFile(false))}
      >
        <Download size={13} />
        <span className="ctx-item-label">Export File…</span>
        <span className="ctx-shortcut">Ctrl+E</span>
      </button>
      {hasTranscript && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={() => invoke(() => onExportFile(true))}
        >
          <FileText size={13} />
          <span className="ctx-item-label">Export Transcripts Only…</span>
        </button>
      )}
    </>
  );

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {target.kind === 'transcript-word' && (() => {
        const {
          words,
          selectionSpan,
          overlappingOverrideCount,
          hasKeptWord,
          hasCutWord,
          editedWords,
          matchingUncutWords,
          matchingLabel,
          fillerPhraseCandidate,
        } = target;
        const isSingle = words.length === 1;
        const firstWord = words[0];
        const lastWord = words[words.length - 1];
        const singleDisplay = firstWord ? (firstWord.editedText ?? firstWord.text).trim() : '';
        const truncatedWord =
          singleDisplay.length > 22 ? `${singleDisplay.slice(0, 21)}…` : singleDisplay;
        const truncatedOrig =
          firstWord && firstWord.text.length > 18
            ? `${firstWord.text.slice(0, 17)}…`
            : firstWord?.text ?? '';
        const truncatedFiller =
          fillerPhraseCandidate && fillerPhraseCandidate.length > 20
            ? `${fillerPhraseCandidate.slice(0, 19)}…`
            : fillerPhraseCandidate ?? '';
        const headerText = isSingle
          ? `"${truncatedWord}" · ${formatClockTime(firstWord.start)}`
          : `${words.length} words · ${formatClockTime(firstWord.start)}–${formatClockTime(lastWord.end)}`;

        return (
          <>
            <div className="ctx-header">{headerText}</div>

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onPlayFrom(firstWord.start))}
            >
              <Play size={13} />
              <span className="ctx-item-label">Play from Here</span>
            </button>

            <div className="ctx-sep" />

            {hasKeptWord && (
              <button
                type="button"
                className="ctx-item ctx-item-danger"
                role="menuitem"
                onClick={() =>
                  invoke(() => {
                    onCutWords(words, 'word');
                    onClearWordSelection();
                  })
                }
              >
                <Scissors size={13} />
                <span className="ctx-item-label">
                  {isSingle ? 'Cut Word' : `Cut Selected (${words.length})`}
                </span>
                <span className="ctx-shortcut">Del</span>
              </button>
            )}

            {hasCutWord && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() =>
                  invoke(() => {
                    onKeepWords(words);
                    onClearWordSelection();
                  })
                }
              >
                <Check size={13} />
                <span className="ctx-item-label">
                  {isSingle ? 'Restore / Keep Word' : `Keep Selected (${words.length})`}
                </span>
                <span className="ctx-shortcut">R</span>
              </button>
            )}

            {overlappingOverrideCount > 0 && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() =>
                  invoke(() => {
                    onClearManualOverridesInSpan(selectionSpan);
                    onClearWordSelection();
                  })
                }
              >
                <RotateCcw size={13} />
                <span className="ctx-item-label">
                  Clear Manual Overrides
                  {overlappingOverrideCount > 1 ? ` (${overlappingOverrideCount})` : ''}
                </span>
              </button>
            )}

            {isSingle && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onEditWordTypo)}
              >
                <Pencil size={13} />
                <span className="ctx-item-label">Edit Word Spelling…</span>
                <span className="ctx-shortcut">F2</span>
              </button>
            )}

            {editedWords.length > 0 && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() =>
                  invoke(() => onRevertWordTypos(editedWords.map((w) => w.id)))
                }
              >
                <RotateCcw size={13} />
                <span className="ctx-item-label">
                  {isSingle
                    ? `Revert Typo to "${truncatedOrig}"`
                    : `Revert ${editedWords.length} Spelling Edit${editedWords.length === 1 ? '' : 's'}`}
                </span>
              </button>
            )}

            {isSingle && matchingUncutWords.length > 1 && matchingLabel && (
              <button
                type="button"
                className="ctx-item ctx-item-danger"
                role="menuitem"
                onClick={() =>
                  invoke(() => {
                    onCutWords(matchingUncutWords, 'search');
                    onClearWordSelection();
                  })
                }
              >
                <Scissors size={13} />
                <span className="ctx-item-label">
                  Cut All &ldquo;{matchingLabel}&rdquo; ({matchingUncutWords.length})
                </span>
              </button>
            )}

            {fillerPhraseCandidate && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() =>
                  invoke(() => {
                    onAddFillerPhraseAndCut(fillerPhraseCandidate);
                    onClearWordSelection();
                  })
                }
              >
                <PlusCircle size={13} />
                <span className="ctx-item-label">
                  Add &ldquo;{truncatedFiller}&rdquo; to Filler Words
                </span>
              </button>
            )}

            <div className="ctx-sep" />

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onCopyWords(words))}
            >
              <Copy size={13} />
              <span className="ctx-item-label">
                {isSingle ? 'Copy Word' : `Copy Selected (${words.length})`}
              </span>
              <span className="ctx-shortcut">Ctrl+C</span>
            </button>

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(onSelectAllWords)}
            >
              <CheckSquare size={13} />
              <span className="ctx-item-label">Select All Words</span>
              <span className="ctx-shortcut">Ctrl+A</span>
            </button>

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onZoomToRange(firstWord.start, lastWord.end))}
            >
              <Maximize2 size={13} />
              <span className="ctx-item-label">Zoom Waveform to Selection</span>
            </button>

            {!isSingle && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onClearWordSelection)}
              >
                <X size={13} />
                <span className="ctx-item-label">Clear Selection</span>
                <span className="ctx-shortcut">Esc</span>
              </button>
            )}

            <div className="ctx-sep" />

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onExportWords(words))}
            >
              <Download size={13} />
              <span className="ctx-item-label">Export Selection…</span>
              <span className="ctx-shortcut">Ctrl+Alt+E</span>
            </button>

            {renderExportActions()}

            <div className="ctx-sep" />
            {renderUndoRedo()}
          </>
        );
      })()}

      {target.kind === 'transcript-gap' && (
        <>
          <div className="ctx-header">
            Pause · {target.duration.toFixed(1)}s ({target.isCut ? 'Cut' : 'Kept'})
          </div>

          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(() => onPlayFrom(target.start))}
          >
            <Play size={13} />
            <span className="ctx-item-label">Play from Pause</span>
          </button>

          <button
            type="button"
            className={`ctx-item ${target.isCut ? '' : 'ctx-item-danger'}`}
            role="menuitem"
            onClick={() =>
              invoke(() => onToggleGap(target.start, target.end, target.isCut))
            }
          >
            {target.isCut ? <Check size={13} /> : <Scissors size={13} />}
            <span className="ctx-item-label">
              {target.isCut ? 'Restore Pause (Keep)' : 'Trim Pause (Cut)'}
            </span>
          </button>

          {hasTranscript && (
            <>
              <div className="ctx-sep" />
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onSelectAllWords)}
              >
                <CheckSquare size={13} />
                <span className="ctx-item-label">Select All Words</span>
                <span className="ctx-shortcut">Ctrl+A</span>
              </button>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onCopyFullTranscript)}
              >
                <Copy size={13} />
                <span className="ctx-item-label">Copy Edited Transcript</span>
              </button>
            </>
          )}

          <div className="ctx-sep" />
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(() => onExportFile(false))}
          >
            <Download size={13} />
            <span className="ctx-item-label">Export File…</span>
            <span className="ctx-shortcut">Ctrl+E</span>
          </button>
          {hasTranscript && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(() => onExportFile(true))}
            >
              <FileText size={13} />
              <span className="ctx-item-label">Export Transcripts Only…</span>
            </button>
          )}

          <div className="ctx-sep" />
          {renderUndoRedo()}
        </>
      )}

      {target.kind === 'waveform' && (() => {
        const useRange = hasValidRange && target.insideRangeSelection && rangeSelection;
        const zoomTarget = useRange
          ? rangeSelection
          : target.keptSegment ?? target.cutSegment ?? null;
        const canSetStart = target.duration - target.timeSec > 0.02;
        const canSetEnd = target.timeSec > 0.02;
        const headerText = useRange
          ? `Range · ${formatClockTime(rangeSelection.start)}–${formatClockTime(rangeSelection.end)}`
          : target.keptSegment
            ? `Kept Segment · ${formatClockTime(target.keptSegment.start)}–${formatClockTime(target.keptSegment.end)}`
            : target.cutSegment
              ? `Cut Region · ${formatClockTime(target.cutSegment.start)}–${formatClockTime(target.cutSegment.end)}`
              : `Waveform · ${formatClockTime(target.timeSec)}`;

        return (
          <>
            <div className="ctx-header">{headerText}</div>

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() =>
                invoke(() => onPlayFrom(useRange ? rangeSelection.start : target.timeSec))
              }
            >
              <Play size={13} />
              <span className="ctx-item-label">
                {useRange ? 'Play Selected Range' : `Play from ${formatClockTime(target.timeSec)}`}
              </span>
            </button>

            {!useRange && (
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(() => onSeek(target.timeSec))}
              >
                <ChevronRight size={13} />
                <span className="ctx-item-label">Move Playhead Here</span>
              </button>
            )}

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              disabled={!canSetStart}
              onClick={() => invoke(() => onSetRangeBound('start', target.timeSec))}
            >
              <ArrowRightToLine size={13} />
              <span className="ctx-item-label">
                Set Range Start ({formatClockTime(target.timeSec)})
              </span>
            </button>

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              disabled={!canSetEnd}
              onClick={() => invoke(() => onSetRangeBound('end', target.timeSec))}
            >
              <ArrowLeftToLine size={13} />
              <span className="ctx-item-label">
                Set Range End ({formatClockTime(target.timeSec)})
              </span>
            </button>

            <div className="ctx-sep" />

            {useRange ? (
              <>
                <button
                  type="button"
                  className="ctx-item ctx-item-danger"
                  role="menuitem"
                  onClick={() =>
                    invoke(() => {
                      onApplyRangeOverride(rangeSelection.start, rangeSelection.end, 'cut');
                      onClearRangeSelection();
                    })
                  }
                >
                  <Scissors size={13} />
                  <span className="ctx-item-label">Cut Selected Range</span>
                  <span className="ctx-shortcut">Del</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() => {
                      onApplyRangeOverride(rangeSelection.start, rangeSelection.end, 'keep');
                      onClearRangeSelection();
                    })
                  }
                >
                  <Check size={13} />
                  <span className="ctx-item-label">Keep Selected Range</span>
                  <span className="ctx-shortcut">R</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() => onCopyRange(rangeSelection.start, rangeSelection.end))
                  }
                >
                  <Copy size={13} />
                  <span className="ctx-item-label">Copy Range</span>
                  <span className="ctx-shortcut">Ctrl+C</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() => onZoomToRange(rangeSelection.start, rangeSelection.end))
                  }
                >
                  <Maximize2 size={13} />
                  <span className="ctx-item-label">Zoom to Selected Range</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() => onExportRange(rangeSelection.start, rangeSelection.end))
                  }
                >
                  <Download size={13} />
                  <span className="ctx-item-label">Export Selected Range…</span>
                  <span className="ctx-shortcut">Ctrl+Alt+E</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() => invoke(onClearRangeSelection)}
                >
                  <X size={13} />
                  <span className="ctx-item-label">Clear Range Selection</span>
                  <span className="ctx-shortcut">Esc</span>
                </button>
              </>
            ) : target.keptSegment ? (
              <>
                <button
                  type="button"
                  className="ctx-item ctx-item-danger"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onApplyRangeOverride(
                        target.keptSegment!.start,
                        target.keptSegment!.end,
                        'cut'
                      )
                    )
                  }
                >
                  <Scissors size={13} />
                  <span className="ctx-item-label">Cut This Segment</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onCopyRange(target.keptSegment!.start, target.keptSegment!.end)
                    )
                  }
                >
                  <Copy size={13} />
                  <span className="ctx-item-label">Copy Segment</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onZoomToRange(target.keptSegment!.start, target.keptSegment!.end)
                    )
                  }
                >
                  <Maximize2 size={13} />
                  <span className="ctx-item-label">Zoom to This Segment</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onExportRange(target.keptSegment!.start, target.keptSegment!.end)
                    )
                  }
                >
                  <Download size={13} />
                  <span className="ctx-item-label">Export This Segment…</span>
                </button>
              </>
            ) : target.cutSegment ? (
              <>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onApplyRangeOverride(
                        target.cutSegment!.start,
                        target.cutSegment!.end,
                        'keep'
                      )
                    )
                  }
                >
                  <Check size={13} />
                  <span className="ctx-item-label">Restore This Cut Region</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  role="menuitem"
                  onClick={() =>
                    invoke(() =>
                      onZoomToRange(target.cutSegment!.start, target.cutSegment!.end)
                    )
                  }
                >
                  <Maximize2 size={13} />
                  <span className="ctx-item-label">Zoom to This Cut Region</span>
                </button>
              </>
            ) : null}

            <div className="ctx-sep" />

            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(onSelectEntireTimeline)}
            >
              <CheckSquare size={13} />
              <span className="ctx-item-label">Select Entire Timeline</span>
              {!hasTranscript && <span className="ctx-shortcut">Ctrl+A</span>}
            </button>

            {renderExportActions()}

            <div className="ctx-sep" />

            {renderWaveformViewZoomSubmenu(zoomTarget)}

            <div className="ctx-sep" />
            {renderUndoRedo()}
          </>
        );
      })()}

      {(target.kind === 'transcript-area' || target.kind === 'general') && (
        <>
          <div className="ctx-header">
            {target.kind === 'transcript-area' ? `Transcript · ${fileName}` : fileName}
          </div>

          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(onTogglePlay)}
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span className="ctx-item-label">{isPlaying ? 'Pause' : 'Play'}</span>
            <span className="ctx-shortcut">Space</span>
          </button>

          <div className="ctx-sep" />

          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => invoke(hasTranscript ? onSelectAllWords : onSelectEntireTimeline)}
          >
            <CheckSquare size={13} />
            <span className="ctx-item-label">
              {hasTranscript ? 'Select All Words' : 'Select Entire Timeline'}
            </span>
            <span className="ctx-shortcut">Ctrl+A</span>
          </button>

          {(selectedWordCount > 0 || hasValidRange) && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => invoke(onCopySelected)}
            >
              <Copy size={13} />
              <span className="ctx-item-label">
                {selectedWordCount > 0
                  ? `Copy Selected (${selectedWordCount})`
                  : 'Copy Selected Range'}
              </span>
              <span className="ctx-shortcut">Ctrl+C</span>
            </button>
          )}

          {selectedTextSpan && selectedTextOverrideCount > 0 && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() =>
                invoke(() => {
                  onClearManualOverridesInSpan(selectedTextSpan);
                  onClearWordSelection();
                })
              }
            >
              <RotateCcw size={13} />
              <span className="ctx-item-label">
                Clear Manual Overrides
                {selectedTextOverrideCount > 1 ? ` (${selectedTextOverrideCount})` : ''}
              </span>
            </button>
          )}

          {hasTranscript && (
            <>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onCopyFullTranscript)}
              >
                <Copy size={13} />
                <span className="ctx-item-label">Copy Edited Transcript</span>
              </button>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onCopyOriginalTranscript)}
              >
                <Copy size={13} />
                <span className="ctx-item-label">Copy Original (Uncut) Transcript</span>
              </button>
            </>
          )}

          {hasTranscript && target.kind === 'transcript-area' && (
            <>
              <div className="ctx-sep" />
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onFocusSearch)}
              >
                <Search size={13} />
                <span className="ctx-item-label">Find in Transcript…</span>
                <span className="ctx-shortcut">Ctrl+F</span>
              </button>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onToggleShowDeletedWords)}
              >
                <Strikethrough size={13} />
                <span className="ctx-item-label">
                  {showDeletedWords ? 'Hide Cut Words' : 'Show Cut Words'}
                </span>
                <span className="ctx-shortcut">D</span>
              </button>
              {activeFillerCount > 0 && (
                <button
                  type="button"
                  className="ctx-item ctx-item-danger"
                  role="menuitem"
                  onClick={() => invoke(onCutAllFillers)}
                >
                  <Scissors size={13} />
                  <span className="ctx-item-label">
                    Cut All Filler Words ({activeFillerCount})
                  </span>
                </button>
              )}
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => invoke(onToggleFillerDrawer)}
              >
                <Highlighter size={13} />
                <span className="ctx-item-label">
                  {showFillerDrawer ? 'Hide Filler Words' : 'Filler Words Drawer'}
                </span>
                <span className="ctx-shortcut">F</span>
              </button>
              {renderTranscriptViewSubmenu()}
            </>
          )}

          {hasTranscript && target.kind === 'general' && activeFillerCount > 0 && (
            <>
              <div className="ctx-sep" />
              <button
                type="button"
                className="ctx-item ctx-item-danger"
                role="menuitem"
                onClick={() => invoke(onCutAllFillers)}
              >
                <Scissors size={13} />
                <span className="ctx-item-label">
                  Cut All Filler Words ({activeFillerCount})
                </span>
              </button>
            </>
          )}

          <div className="ctx-sep" />
          {renderUndoRedo()}

          <div className="ctx-sep" />
          {renderExportActions()}
          {target.kind === 'transcript-area' ? (
            renderFileActionsSubmenu()
          ) : (
            renderSecondaryFileItems()
          )}
        </>
      )}
    </div>
  );
};
