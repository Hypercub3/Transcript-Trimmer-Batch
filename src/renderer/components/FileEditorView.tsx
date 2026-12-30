import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Keyboard,
  Moon,
  Pencil,
  Save,
  Settings,
  Sun,
} from 'lucide-react';
import {
  AppSettings,
  EditorSavePatch,
  EditorSessionPayload,
  ExportOptions,
  ExportProgress,
  ExportResult,
  ManualOverride,
  OpenRouterSttModel,
  ProjectFileData,
  SingleExportPreferences,
  TimeInterval,
  TranscribeOptions,
  TranscribeProgress,
  TranscriptData,
  TranscriptViewMode,
  VadConfig,
  WordToken,
} from '@shared/types';
import {
  PLAYBACK_RATES,
  computeSkipTargetTime,
  findNextKeptSegmentTime,
  findPreviousKeptSegmentTime,
} from '@shared/shortcuts';
import { splitFileName, validateRenamedFileName } from '@shared/fileRename';
import {
  buildWordCutOverrides,
  computeEffectiveKeptIntervals,
  computeTrimmedDuration,
  editorStatesEqual,
  findNextKeptTime,
  formatClockTime,
  hasCustomEditorEdits,
  stringArraysEqual,
} from '@shared/timelineEngine';
import { WaveformCanvas, WaveformCanvasHandle } from './WaveformCanvas';
import { VadControlsPanel } from './VadControlsPanel';
import { TranscriptWorkspace, TranscriptWorkspaceHandle } from './TranscriptWorkspace';
import { ExportModal } from './ExportModal';
import { ConfirmDialogState, ConfirmModal } from './ConfirmModal';

interface EditSnapshot {
  vadConfig: VadConfig;
  hasCustomVad: boolean;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
}

const MAX_UNDO = 60;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

interface FileEditorViewProps {
  session: EditorSessionPayload;
  queueIndex: number;
  queueTotal: number;
  isQueueFiltered?: boolean;
  batchVadConfig: VadConfig;
  batchTranscribeOptions: TranscribeOptions;
  singleExportPrefs: SingleExportPreferences;
  onSaveSingleExportPrefs: (prefs: SingleExportPreferences) => void;
  settings: AppSettings;
  models: OpenRouterSttModel[];
  modelsLoading: boolean;
  modelsWarning: string | null;
  onRefreshModels: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  isSettingsOpen: boolean;
  isShortcutsOpen: boolean;
  onToggleTheme: () => void;
  onSavePreset: (name: string, config: VadConfig) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onApplyVadToBatch: (config: VadConfig) => Promise<void>;
  onPersistState: (patch: EditorSavePatch) => Promise<void>;
  onRenameFile: (newName: string) => Promise<void>;
  onBackToQueue: () => void;
  onNavigateQueue: (direction: -1 | 1) => void;
  showToast: (
    message: string,
    isError?: boolean,
    action?: { label: string; onClick: () => void }
  ) => void;
}

export const FileEditorView: React.FC<FileEditorViewProps> = ({
  session,
  queueIndex,
  queueTotal,
  isQueueFiltered = false,
  batchVadConfig,
  batchTranscribeOptions,
  singleExportPrefs,
  onSaveSingleExportPrefs,
  settings,
  models,
  modelsLoading,
  modelsWarning,
  onRefreshModels,
  onOpenSettings,
  onOpenShortcuts,
  isSettingsOpen,
  isShortcutsOpen,
  onToggleTheme,
  onSavePreset,
  onDeletePreset,
  onApplyVadToBatch,
  onPersistState,
  onRenameFile,
  onBackToQueue,
  onNavigateQueue,
  showToast,
}) => {
  const [hasCustomVad, setHasCustomVad] = useState<boolean>(session.hasCustomVad);
  const [vadConfig, setVadConfig] = useState<VadConfig>(
    session.hasCustomVad && session.customVadConfig
      ? { ...session.customVadConfig }
      : { ...batchVadConfig }
  );
  const [manualOverrides, setManualOverrides] = useState<ManualOverride[]>(
    session.manualOverrides ?? []
  );
  const [wordEdits, setWordEdits] = useState<Record<string, string>>(session.wordEdits ?? {});
  const [transcript, setTranscript] = useState<TranscriptData | null>(session.transcript);
  const [fillerWords, setFillerWords] = useState<string[]>(
    session.fillerWords?.length ? session.fillerWords : settings.defaultFillerWords
  );
  const [transcribeOptions, setTranscribeOptions] = useState<TranscribeOptions>(
    session.transcribeOptions ?? { ...batchTranscribeOptions }
  );
  const [projectPath, setProjectPath] = useState<string | null>(session.projectPath);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSubmittingRef = useRef(false);

  const [undoStack, setUndoStack] = useState<EditSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<EditSnapshot[]>([]);
  const hasPersistedChangesRef = useRef(false);

  const initialEditable = useMemo(
    () => ({
      hasCustomVad: session.hasCustomVad,
      vadConfig:
        session.hasCustomVad && session.customVadConfig
          ? { ...session.customVadConfig }
          : { ...batchVadConfig },
      manualOverrides: [...(session.manualOverrides ?? [])],
      wordEdits: { ...(session.wordEdits ?? {}) },
    }),
    [session]
  );

  const initialFillerWords = useMemo(
    () => (session.fillerWords?.length ? [...session.fillerWords] : [...settings.defaultFillerWords]),
    [session]
  );

  // Transcript UI
  const [viewMode, setViewMode] = useState<TranscriptViewMode>('inline');
  const [selectedWordIds, setSelectedWordIds] = useState<Set<string>>(new Set());
  const [showFillerDrawer, setShowFillerDrawer] = useState(false);
  const [showDeletedWords, setShowDeletedWords] = useState(false);

  // Playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [previewEdited, setPreviewEdited] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  // Waveform toggles
  const [showVadCurve, setShowVadCurve] = useState(true);
  const [rangeSelection, setRangeSelection] = useState<TimeInterval | null>(null);

  // Transcribe / Export modal state
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeProgress, setTranscribeProgress] = useState<TranscribeProgress | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const autoCloseOnCompleteRef = useRef(singleExportPrefs.autoCloseOnComplete ?? true);
  autoCloseOnCompleteRef.current = singleExportPrefs.autoCloseOnComplete ?? true;

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const waveformRef = useRef<WaveformCanvasHandle | null>(null);
  const transcriptRef = useRef<TranscriptWorkspaceHandle | null>(null);
  const vadCommitTimerRef = useRef<number | null>(null);
  const pendingVadStartRef = useRef<{ vadConfig: VadConfig; hasCustomVad: boolean } | null>(null);

  // Clean up any pending VAD undo commit timer on unmount
  useEffect(() => {
    return () => {
      if (vadCommitTimerRef.current) {
        window.clearTimeout(vadCommitTimerRef.current);
        vadCommitTimerRef.current = null;
      }
    };
  }, []);

  // Reset editor state cleanly when switching queue item (Prev / Next)
  useEffect(() => {
    if (vadCommitTimerRef.current) {
      window.clearTimeout(vadCommitTimerRef.current);
      vadCommitTimerRef.current = null;
    }
    pendingVadStartRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
    setCurrentTime(0);
    setHasCustomVad(session.hasCustomVad);
    setVadConfig(
      session.hasCustomVad && session.customVadConfig
        ? { ...session.customVadConfig }
        : { ...batchVadConfig }
    );
    setManualOverrides(session.manualOverrides ?? []);
    setWordEdits(session.wordEdits ?? {});
    setTranscript(session.transcript);
    setFillerWords(session.fillerWords?.length ? session.fillerWords : settings.defaultFillerWords);
    setTranscribeOptions(session.transcribeOptions ?? { ...batchTranscribeOptions });
    setProjectPath(session.projectPath);
    setIsRenaming(false);
    setRenamingBusy(false);
    renameSubmittingRef.current = false;
    setUndoStack([]);
    setRedoStack([]);
    setSelectedWordIds(new Set());
    setRangeSelection(null);
    setConfirmDialog(null);
    setExportResult(null);
    setExportError(null);
    setExportProgress(null);
    hasPersistedChangesRef.current = false;
  }, [session.itemId]);

  // Subscribe to single-file transcribe & export progress streams
  useEffect(() => {
    setProjectPath(session.projectPath);
  }, [session.projectPath]);

  const editableFileName = useMemo(() => {
    if (session.isProject && projectPath) {
      return projectPath.split(/[\\/]/).pop() || session.media.fileName;
    }
    return session.media.fileName;
  }, [session.isProject, projectPath, session.media.fileName]);

  const editableFilePath =
    session.isProject && projectPath ? projectPath : session.sourceFilePath;

  const { ext: editableFileExt } = useMemo(
    () => splitFileName(editableFileName),
    [editableFileName]
  );

  const startRenaming = useCallback(() => {
    if (renamingBusy) return;
    const { baseName } = splitFileName(editableFileName);
    setRenameValue(baseName);
    setIsRenaming(true);
    renameSubmittingRef.current = false;
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [editableFileName, renamingBusy]);

  const cancelRenaming = useCallback(() => {
    renameSubmittingRef.current = false;
    setIsRenaming(false);
    setRenamingBusy(false);
  }, []);

  const commitRenaming = useCallback(
    async (keepOpenOnError: boolean) => {
      if (renameSubmittingRef.current) return;
      const validation = validateRenamedFileName(editableFileName, renameValue);
      if (!validation.ok) {
        showToast(validation.error, true);
        if (keepOpenOnError) {
          requestAnimationFrame(() => {
            renameInputRef.current?.focus();
            renameInputRef.current?.select();
          });
        } else {
          setIsRenaming(false);
        }
        return;
      }
      if (validation.unchanged) {
        setIsRenaming(false);
        return;
      }

      renameSubmittingRef.current = true;
      setRenamingBusy(true);
      try {
        await onRenameFile(renameValue);
        setIsRenaming(false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
        if (keepOpenOnError) {
          requestAnimationFrame(() => {
            renameInputRef.current?.focus();
            renameInputRef.current?.select();
          });
        } else {
          setIsRenaming(false);
        }
      } finally {
        renameSubmittingRef.current = false;
        setRenamingBusy(false);
      }
    },
    [editableFileName, onRenameFile, renameValue, showToast]
  );

  const handleShowInFolder = useCallback(() => {
    window.batchApi.showInFolder(editableFilePath).then((res) => {
      if (!res.opened && res.error) showToast(res.error, true);
    });
  }, [editableFilePath, showToast]);

  useEffect(() => {
    const offT = window.batchApi.onEditorTranscribeProgress((p) => setTranscribeProgress(p));
    const offE = window.batchApi.onEditorExportProgress((p) => setExportProgress(p));
    return () => {
      offT();
      offE();
    };
  }, []);

  const effectiveTranscript: TranscriptData | null = useMemo(() => {
    if (!transcript) return null;
    if (Object.keys(wordEdits).length === 0) return transcript;
    return {
      ...transcript,
      words: transcript.words.map((w) =>
        wordEdits[w.id] !== undefined ? { ...w, editedText: wordEdits[w.id] } : w
      ),
    };
  }, [transcript, wordEdits]);

  const duration = session.media.duration;

  const keptIntervals = useMemo(
    () =>
      computeEffectiveKeptIntervals(
        duration,
        session.vad,
        vadConfig,
        manualOverrides,
        effectiveTranscript?.words ?? []
      ),
    [duration, session.vad, vadConfig, manualOverrides, effectiveTranscript]
  );

  const trimmedDuration = useMemo(
    () => computeTrimmedDuration(keptIntervals, vadConfig.crossfadeMs / 1000),
    [keptIntervals, vadConfig.crossfadeMs]
  );

  const differsFromOpen = useMemo(
    () =>
      !editorStatesEqual(
        { hasCustomVad, vadConfig, manualOverrides, wordEdits },
        initialEditable
      ),
    [hasCustomVad, vadConfig, manualOverrides, wordEdits, initialEditable]
  );

  const fillerWordsChanged = useMemo(
    () => !stringArraysEqual(fillerWords, initialFillerWords),
    [fillerWords, initialFillerWords]
  );

  const transcriptChanged = transcript !== session.transcript;

  const hasAnyCustomEdits = hasCustomEditorEdits({
    hasCustomVad,
    manualOverrides,
    wordEdits,
  });

  const isUnexportedBatchMedia = !session.isProject && !session.hasExportedOutputs;

  const shouldMarkEdited =
    !differsFromOpen && !transcriptChanged
      ? Boolean(session.initialEdited)
      : isUnexportedBatchMedia
        ? hasAnyCustomEdits
        : true;

  const hasSessionChanges = differsFromOpen || fillerWordsChanged || transcriptChanged;

  // Build patch payload for persisting into BatchRunner
  const buildSavePatch = useCallback(
    (markEdited: boolean): EditorSavePatch => ({
      itemId: session.itemId,
      vad: session.vad,
      waveform: session.waveform,
      transcript,
      manualOverrides,
      wordEdits,
      fillerWords,
      transcribeOptions,
      hasCustomVad,
      customVadConfig: hasCustomVad ? { ...vadConfig } : null,
      effectiveVadConfig: { ...vadConfig },
      projectPath,
      markEdited,
    }),
    [
      session.itemId,
      session.vad,
      session.waveform,
      transcript,
      manualOverrides,
      wordEdits,
      fillerWords,
      transcribeOptions,
      hasCustomVad,
      vadConfig,
      projectPath,
    ]
  );

  const latestPatchRef = useRef<EditorSavePatch>(buildSavePatch(shouldMarkEdited));
  latestPatchRef.current = buildSavePatch(shouldMarkEdited);

  // Debounced sync to BatchRunner whenever edits change (including reverting back to baseline/batch)
  useEffect(() => {
    if (!hasSessionChanges && !hasPersistedChangesRef.current) return;
    const t = window.setTimeout(() => {
      hasPersistedChangesRef.current = true;
      onPersistState(buildSavePatch(shouldMarkEdited)).catch(() => {});
    }, 350);
    return () => window.clearTimeout(t);
  }, [hasSessionChanges, shouldMarkEdited, buildSavePatch, onPersistState]);

  const flushAndRun = useCallback(
    async (action: () => void) => {
      if (vadCommitTimerRef.current) {
        window.clearTimeout(vadCommitTimerRef.current);
        vadCommitTimerRef.current = null;
      }
      pendingVadStartRef.current = null;
      if (transcribing) {
        await window.batchApi.cancelEditorTranscribe().catch(() => {});
      }
      if (exporting) {
        await window.batchApi.cancelEditorExport().catch(() => {});
      }
      if (audioRef.current) audioRef.current.pause();
      setIsPlaying(false);
      await onPersistState(latestPatchRef.current).catch(() => {});
      action();
    },
    [exporting, onPersistState, transcribing]
  );

  // Undo / Redo
  const pushUndoSnapshot = useCallback(
    (override?: { vadConfig: VadConfig; hasCustomVad: boolean }) => {
      const snap: EditSnapshot = {
        vadConfig: override ? { ...override.vadConfig } : { ...vadConfig },
        hasCustomVad: override ? override.hasCustomVad : hasCustomVad,
        manualOverrides: [...manualOverrides],
        wordEdits: { ...wordEdits },
      };
      setUndoStack((prev) => [...prev.slice(-(MAX_UNDO - 1)), snap]);
      setRedoStack([]);
    },
    [vadConfig, hasCustomVad, manualOverrides, wordEdits]
  );

  const handleUndo = useCallback(() => {
    if (vadCommitTimerRef.current) {
      window.clearTimeout(vadCommitTimerRef.current);
      vadCommitTimerRef.current = null;
    }
    if (pendingVadStartRef.current) {
      const startSnap = pendingVadStartRef.current;
      pendingVadStartRef.current = null;
      setRedoStack((r) => [
        ...r,
        {
          vadConfig: { ...vadConfig },
          hasCustomVad,
          manualOverrides: [...manualOverrides],
          wordEdits: { ...wordEdits },
        },
      ]);
      setVadConfig(startSnap.vadConfig);
      setHasCustomVad(startSnap.hasCustomVad);
      return;
    }
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setRedoStack((r) => [
        ...r,
        {
          vadConfig: { ...vadConfig },
          hasCustomVad,
          manualOverrides: [...manualOverrides],
          wordEdits: { ...wordEdits },
        },
      ]);
      setVadConfig(last.vadConfig);
      setHasCustomVad(last.hasCustomVad);
      setManualOverrides(last.manualOverrides);
      setWordEdits(last.wordEdits);
      return prev.slice(0, -1);
    });
  }, [vadConfig, hasCustomVad, manualOverrides, wordEdits]);

  const handleRedo = useCallback(() => {
    if (vadCommitTimerRef.current) {
      window.clearTimeout(vadCommitTimerRef.current);
      vadCommitTimerRef.current = null;
    }
    pendingVadStartRef.current = null;
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [
        ...u,
        {
          vadConfig: { ...vadConfig },
          hasCustomVad,
          manualOverrides: [...manualOverrides],
          wordEdits: { ...wordEdits },
        },
      ]);
      setVadConfig(next.vadConfig);
      setHasCustomVad(next.hasCustomVad);
      setManualOverrides(next.manualOverrides);
      setWordEdits(next.wordEdits);
      return prev.slice(0, -1);
    });
  }, [vadConfig, hasCustomVad, manualOverrides, wordEdits]);

  // Changing VAD inside the editor pins a per-file Custom VAD override!
  const handleVadConfigChange = useCallback(
    (next: VadConfig) => {
      if (!pendingVadStartRef.current) {
        pendingVadStartRef.current = { vadConfig: { ...vadConfig }, hasCustomVad };
      }
      setVadConfig(next);
      setHasCustomVad(true);
      if (vadCommitTimerRef.current) {
        window.clearTimeout(vadCommitTimerRef.current);
      }
      vadCommitTimerRef.current = window.setTimeout(() => {
        if (pendingVadStartRef.current) {
          pushUndoSnapshot(pendingVadStartRef.current);
          pendingVadStartRef.current = null;
        }
      }, 400);
    },
    [vadConfig, hasCustomVad, pushUndoSnapshot]
  );

  const handleResetToBatchVad = useCallback(() => {
    if (vadCommitTimerRef.current) {
      window.clearTimeout(vadCommitTimerRef.current);
      vadCommitTimerRef.current = null;
    }
    if (pendingVadStartRef.current) {
      const startSnap = pendingVadStartRef.current;
      pendingVadStartRef.current = null;
      setUndoStack((prev) => [
        ...prev.slice(-(MAX_UNDO - 2)),
        {
          vadConfig: { ...startSnap.vadConfig },
          hasCustomVad: startSnap.hasCustomVad,
          manualOverrides: [...manualOverrides],
          wordEdits: { ...wordEdits },
        },
        {
          vadConfig: { ...vadConfig },
          hasCustomVad,
          manualOverrides: [...manualOverrides],
          wordEdits: { ...wordEdits },
        },
      ]);
      setRedoStack([]);
    } else {
      pushUndoSnapshot();
    }
    setHasCustomVad(false);
    setVadConfig({ ...batchVadConfig });
    showToast('Reset to inherit Batch default VAD settings.');
  }, [batchVadConfig, hasCustomVad, manualOverrides, pushUndoSnapshot, showToast, vadConfig, wordEdits]);

  const handleApplyToBatchVad = useCallback(
    async (cfg: VadConfig) => {
      if (vadCommitTimerRef.current) {
        window.clearTimeout(vadCommitTimerRef.current);
        vadCommitTimerRef.current = null;
      }
      pendingVadStartRef.current = null;
      await onApplyVadToBatch({ ...cfg });
      setHasCustomVad(false);
      setVadConfig({ ...cfg });
      const nextDiffers = !editorStatesEqual(
        { hasCustomVad: false, vadConfig: cfg, manualOverrides, wordEdits },
        initialEditable
      );
      const nextHasCustom = hasCustomEditorEdits({
        hasCustomVad: false,
        manualOverrides,
        wordEdits,
      });
      const nextMarkEdited =
        !nextDiffers && !transcriptChanged
          ? Boolean(session.initialEdited)
          : isUnexportedBatchMedia
            ? nextHasCustom
            : true;
      hasPersistedChangesRef.current = true;
      await onPersistState({
        ...buildSavePatch(nextMarkEdited),
        hasCustomVad: false,
        customVadConfig: null,
        effectiveVadConfig: { ...cfg },
        markEdited: nextMarkEdited,
      });
      showToast('Applied VAD settings to Batch default (all inheriting files updated).');
    },
    [
      buildSavePatch,
      initialEditable,
      isUnexportedBatchMedia,
      manualOverrides,
      onApplyVadToBatch,
      onPersistState,
      session.initialEdited,
      showToast,
      transcriptChanged,
      wordEdits,
    ]
  );

  // Manual timeline overrides
  const appendOverrides = useCallback(
    (newOverrides: ManualOverride[]) => {
      if (newOverrides.length === 0) return;
      pushUndoSnapshot();
      setManualOverrides((prev) => [...prev, ...newOverrides]);
    },
    [pushUndoSnapshot]
  );

  const handleCutWords = useCallback(
    (targetWords: WordToken[], reason: 'word' | 'search' | 'filler' = 'word') => {
      if (targetWords.length === 0) return;
      const groups = buildWordCutOverrides(
        targetWords,
        effectiveTranscript?.words ?? [],
        duration,
        reason,
        () => makeId('cut')
      );
      appendOverrides(groups);
    },
    [appendOverrides, duration, effectiveTranscript]
  );

  const handleKeepWords = useCallback(
    (targetWords: WordToken[]) => {
      if (targetWords.length === 0) return;
      const sorted = [...targetWords].sort((a, b) => a.start - b.start);
      appendOverrides([
        {
          id: makeId('keep'),
          start: Math.max(0, sorted[0].start - 0.02),
          end: Math.min(duration, sorted[sorted.length - 1].end + 0.02),
          action: 'keep',
          reason: 'word',
        },
      ]);
    },
    [appendOverrides, duration]
  );

  const handleToggleGap = useCallback(
    (start: number, end: number, currentlyCut: boolean) => {
      appendOverrides([
        {
          id: makeId('gap'),
          start,
          end,
          action: currentlyCut ? 'keep' : 'cut',
          reason: 'gap',
        },
      ]);
    },
    [appendOverrides]
  );

  const handleEdgeAdjust = useCallback(
    (oldTime: number, newTime: number, side: 'start' | 'end') => {
      const start = Math.min(oldTime, newTime);
      const end = Math.max(oldTime, newTime);
      if (end - start < 0.005) return;
      const isExpand =
        (side === 'start' && newTime < oldTime) || (side === 'end' && newTime > oldTime);
      appendOverrides([
        {
          id: makeId('edge'),
          start,
          end,
          action: isExpand ? 'keep' : 'cut',
          reason: 'waveform',
        },
      ]);
    },
    [appendOverrides]
  );

  const handleApplyRangeOverride = useCallback(
    (start: number, end: number, action: 'cut' | 'keep') => {
      if (end - start < 0.01) return;
      appendOverrides([{ id: makeId('range'), start, end, action, reason: 'waveform' }]);
    },
    [appendOverrides]
  );

  const handleEditWordText = useCallback(
    (wordId: string, newText: string) => {
      const origWord = transcript?.words.find((w) => w.id === wordId);
      const currentText = wordEdits[wordId] ?? origWord?.text;
      if (newText === currentText) return;
      pushUndoSnapshot();
      setWordEdits((prev) => {
        if (origWord && newText === origWord.text) {
          const next = { ...prev };
          delete next[wordId];
          return next;
        }
        return { ...prev, [wordId]: newText };
      });
    },
    [pushUndoSnapshot, transcript, wordEdits]
  );

  const handleClearOverrides = useCallback(() => {
    pushUndoSnapshot();
    setManualOverrides([]);
  }, [pushUndoSnapshot]);

  // Transcription via OpenRouter inside the editor
  const executeTranscribe = useCallback(async () => {
    const isRetranscribe = Boolean(transcript && transcript.words.length > 0);
    const nextOverrides = isRetranscribe
      ? manualOverrides.filter((o) => o.reason !== 'filler')
      : manualOverrides;

    setTranscribing(true);
    setTranscribeProgress({
      stage: 'chunking',
      chunkIndex: 1,
      totalChunks: 1,
      percent: 2,
      message: isRetranscribe
        ? 'Re-transcribing via OpenRouter...'
        : 'Starting OpenRouter transcription...',
    });

    try {
      const sttKeptIntervals = transcribeOptions.trimSilenceBeforeTranscribe
        ? computeEffectiveKeptIntervals(duration, session.vad, vadConfig, nextOverrides, [])
        : undefined;
      const result = await window.batchApi.transcribeInEditor({
        filePath: session.sourceFilePath,
        duration,
        vad: session.vad,
        options: transcribeOptions,
        keptIntervals: sttKeptIntervals,
      });
      setTranscript(result);
      setWordEdits({});
      setSelectedWordIds(new Set());
      if (isRetranscribe && nextOverrides.length !== manualOverrides.length) {
        setManualOverrides(nextOverrides);
      }
      if (isRetranscribe) {
        setUndoStack((prev) => prev.map((s) => ({ ...s, wordEdits: {} })));
        setRedoStack((prev) => prev.map((s) => ({ ...s, wordEdits: {} })));
      }
      const nextHasCustom = hasCustomEditorEdits({
        hasCustomVad,
        manualOverrides: nextOverrides,
        wordEdits: {},
      });
      const nextMarkEdited = isUnexportedBatchMedia ? nextHasCustom : true;
      hasPersistedChangesRef.current = true;
      await onPersistState({
        ...buildSavePatch(nextMarkEdited),
        transcript: result,
        manualOverrides: nextOverrides,
        wordEdits: {},
        markEdited: nextMarkEdited,
      });
      showToast(
        `${isRetranscribe ? 'Re-transcribed' : 'Transcribed'} ${result.words.length} words (cached for batch export).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/cancel/i.test(msg) || (err instanceof Error && err.name === 'AbortError')) {
        showToast('Transcription cancelled.');
      } else {
        showToast(msg, true);
      }
    } finally {
      setTranscribing(false);
      setTranscribeProgress(null);
    }
  }, [
    transcript,
    session.sourceFilePath,
    session.vad,
    duration,
    hasCustomVad,
    vadConfig,
    manualOverrides,
    transcribeOptions,
    isUnexportedBatchMedia,
    onPersistState,
    buildSavePatch,
    showToast,
  ]);

  const handleStartTranscribe = useCallback(() => {
    if (transcribing) return;
    if (transcript && transcript.words.length > 0) {
      const selectedModel = models.find((m) => m.id === transcribeOptions.model);
      const modelLabel = selectedModel?.name ?? transcribeOptions.model;
      const ratePerMin = selectedModel?.pricingPerMinuteUsd ?? null;
      const estCostText =
        ratePerMin !== null && duration > 0
          ? ` (~$${((duration / 60) * ratePerMin).toFixed(2)} est.)`
          : '';
      const wordEditCount = Object.keys(wordEdits).length;
      const fillerCutCount = manualOverrides.filter(
        (o) => o.action === 'cut' && o.reason === 'filler'
      ).length;
      const details: string[] = [];
      if (wordEditCount > 0) {
        details.push(`${wordEditCount} word typo fix${wordEditCount === 1 ? '' : 'es'}`);
      }
      if (fillerCutCount > 0) {
        details.push(`${fillerCutCount} auto-cut filler${fillerCutCount === 1 ? '' : 's'}`);
      }
      setConfirmDialog({
        title: 'Re-transcribe This File?',
        message:
          `Re-transcribe "${session.media.fileName}" using ${modelLabel}${estCostText}? ` +
          `The current transcript` +
          (details.length > 0 ? ` (including ${details.join(' and ')})` : '') +
          ` will be replaced. Silero VAD settings and manual timeline cuts are preserved.`,
        confirmLabel: 'Re-transcribe',
        onConfirm: () => executeTranscribe(),
      });
      return;
    }
    void executeTranscribe();
  }, [
    transcribing,
    transcript,
    models,
    transcribeOptions.model,
    duration,
    wordEdits,
    manualOverrides,
    session.media.fileName,
    executeTranscribe,
  ]);

  const handleCancelTranscribe = useCallback(() => {
    window.batchApi.cancelEditorTranscribe().catch(() => {});
  }, []);

  // Save .ttrim project directly from editor
  const handleSaveProject = useCallback(async () => {
    let targetPath = projectPath;
    if (!targetPath) {
      const baseName = session.media.fileName.replace(/\.[^.]+$/, '');
      targetPath = await window.batchApi.saveProjectDialog(baseName);
      if (!targetPath) return;
    }

    const data: ProjectFileData = {
      version: 1,
      savedAt: new Date().toISOString(),
      sourceFilePath: session.sourceFilePath,
      sourceFileName: session.media.fileName,
      vadConfig,
      manualOverrides,
      vadAnalysis: session.vad,
      waveform: session.waveform,
      transcript: effectiveTranscript,
      fillerWords,
      transcribeOptions,
    };

    try {
      await window.batchApi.saveProject(targetPath, data);
      setProjectPath(targetPath);
      await onPersistState({
        ...buildSavePatch(shouldMarkEdited),
        projectPath: targetPath,
      });
      showToast(`Saved project to ${targetPath.split(/[\\/]/).pop()}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [
    projectPath,
    session.media.fileName,
    session.sourceFilePath,
    session.vad,
    session.waveform,
    vadConfig,
    manualOverrides,
    effectiveTranscript,
    fillerWords,
    transcribeOptions,
    onPersistState,
    buildSavePatch,
    shouldMarkEdited,
    showToast,
  ]);

  // Single-file export directly from editor
  const handleStartExport = useCallback(
    async (opts: Omit<ExportOptions, 'outputPath'>) => {
      const baseName = `${session.media.fileName.replace(/\.[^.]+$/, '')}_trimmed`;
      const outPath = await window.batchApi.chooseExportPath(baseName, opts.format);
      if (!outPath) return;

      setExporting(true);
      setExportError(null);
      setExportResult(null);
      setExportProgress({ percent: 1, message: 'Starting FFmpeg export...' });

      try {
        const res = await window.batchApi.runSingleExport({
          inputPath: session.sourceFilePath,
          keptIntervals,
          options: { ...opts, outputPath: outPath },
          transcript: effectiveTranscript,
        });
        if (autoCloseOnCompleteRef.current) {
          setShowExportModal(false);
          const exportedFileName = res.audioPath.split(/[\\/]/).pop() || res.audioPath;
          const transcriptNote =
            res.transcriptPaths.length > 0
              ? ` + ${res.transcriptPaths.length} transcript${res.transcriptPaths.length === 1 ? '' : 's'}`
              : '';
          showToast(
            `Exported ${exportedFileName} (${formatClockTime(res.trimmedDuration)})${transcriptNote}.`,
            false,
            {
              label: 'Show in Explorer',
              onClick: () => {
                window.batchApi.showInFolder(res.audioPath).then((openRes) => {
                  if (!openRes.opened && openRes.error) showToast(openRes.error, true);
                });
              },
            }
          );
        } else {
          setExportResult(res);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/cancel/i.test(msg) || (err instanceof Error && err.name === 'AbortError')) {
          setExportError(null);
          showToast('Export cancelled.');
        } else {
          setExportError(msg);
        }
      } finally {
        setExporting(false);
        setExportProgress(null);
      }
    },
    [session.media.fileName, session.sourceFilePath, keptIntervals, effectiveTranscript, showToast]
  );

  const handleCancelExport = useCallback(() => {
    window.batchApi.cancelEditorExport().catch(() => {});
  }, []);

  // Playback engine (60fps skip-cuts)
  const keptRef = useRef(keptIntervals);
  keptRef.current = keptIntervals;
  const previewEditedRef = useRef(previewEdited);
  previewEditedRef.current = previewEdited;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = playbackRate;
    audio.volume = volume;
    audio.muted = isMuted;
  }, [playbackRate, volume, isMuted, session.itemId]);

  const lastPreviewSeekRef = useRef<{ target: number; atMs: number } | null>(null);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        let t = audio.currentTime;
        if (previewEditedRef.current) {
          const kept = keptRef.current;
          if (kept.length === 0) {
            audio.pause();
            setIsPlaying(false);
            return;
          }
          // Look ahead by ~1 animation frame so we jump before overshooting into cut audio
          const lookahead = Math.min(0.03, 0.018 * Math.max(1, audio.playbackRate));
          const nextKept = findNextKeptTime(t, kept);
          const upcomingKept = nextKept === t ? findNextKeptTime(t + lookahead, kept) : nextKept;
          if (upcomingKept === null) {
            audio.pause();
            setIsPlaying(false);
            return;
          }
          const target = nextKept !== t ? nextKept : upcomingKept > t + lookahead + 0.005 ? upcomingKept : null;
          if (target !== null && target > t + 0.004) {
            const now = performance.now();
            const recentSameSeek =
              lastPreviewSeekRef.current !== null &&
              Math.abs(lastPreviewSeekRef.current.target - target) < 0.005 &&
              now - lastPreviewSeekRef.current.atMs < 80;
            if (!recentSameSeek) {
              lastPreviewSeekRef.current = { target, atMs: now };
              audio.currentTime = target;
              t = target;
            }
          }
        }
        setCurrentTime(t);
        rafId = requestAnimationFrame(tick);
      }
    };
    if (isPlaying) {
      lastPreviewSeekRef.current = null;
      rafId = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      if (previewEdited) {
        if (keptIntervals.length === 0) {
          return;
        }
        const nextKept = findNextKeptTime(audio.currentTime, keptIntervals);
        if (nextKept === null) {
          const firstKept = keptIntervals[0].start;
          audio.currentTime = firstKept;
          setCurrentTime(firstKept);
        } else if (nextKept > audio.currentTime + 0.005) {
          audio.currentTime = nextKept;
          setCurrentTime(nextKept);
        }
      }
      audio.play().catch((err) => showToast(`Playback failed: ${err.message}`, true));
      setIsPlaying(true);
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [previewEdited, keptIntervals, showToast]);

  const handleSeek = useCallback(
    (timeSec: number) => {
      const audio = audioRef.current;
      const clamped = Math.max(0, Math.min(duration, timeSec));
      if (audio) audio.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration]
  );

  const handleSkip = useCallback(
    (deltaSec: number) => {
      const baseTime = audioRef.current ? audioRef.current.currentTime : currentTime;
      const target = computeSkipTargetTime(
        baseTime,
        deltaSec,
        duration,
        keptIntervals,
        previewEdited,
        isPlaying
      );
      handleSeek(target);
    },
    [currentTime, duration, keptIntervals, previewEdited, isPlaying, handleSeek]
  );

  const handleVolumeChange = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(vol * 100) / 100));
    setVolume(clamped);
    if (clamped > 0) setIsMuted(false);
  }, []);

  const handleStepPlaybackRate = useCallback((direction: -1 | 1) => {
    setPlaybackRate((prev) => {
      let idx = PLAYBACK_RATES.findIndex((r) => r >= prev - 0.001);
      if (idx === -1) idx = PLAYBACK_RATES.length - 1;
      const nextIdx = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, idx + direction));
      return PLAYBACK_RATES[nextIdx];
    });
  }, []);

  // Native Electron menu actions while editor is open
  useEffect(() => {
    const isActiveElementTextEntry = (): boolean => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      if (el.isContentEditable) return true;
      if (el.tagName === 'TEXTAREA') return true;
      if (el.tagName === 'INPUT') {
        const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return t !== 'checkbox' && t !== 'radio' && t !== 'button' && t !== 'submit' && t !== 'range';
      }
      return false;
    };

    return window.batchApi.onMenuAction((action) => {
      switch (action) {
        case 'rename-file':
          if (!isSettingsOpen && !isShortcutsOpen && !showExportModal && !confirmDialog) {
            startRenaming();
          }
          break;
        case 'show-in-folder':
          handleShowInFolder();
          break;
        case 'save-project':
          handleSaveProject();
          break;
        case 'export':
          setExportResult(null);
          setExportError(null);
          setShowExportModal(true);
          break;
        case 'undo':
          if (!isSettingsOpen && !isShortcutsOpen && !showExportModal && !isActiveElementTextEntry()) {
            handleUndo();
          }
          break;
        case 'redo':
          if (!isSettingsOpen && !isShortcutsOpen && !showExportModal && !isActiveElementTextEntry()) {
            handleRedo();
          }
          break;
        case 'find':
          if (!isSettingsOpen && !isShortcutsOpen && !showExportModal) {
            searchInputRef.current?.focus();
          }
          break;
        case 'transcribe':
          if (!transcribing) {
            if (!settings.hasApiKey) onOpenSettings();
            else handleStartTranscribe();
          }
          break;
        case 'view-inline':
          setViewMode('inline');
          break;
        case 'view-clean':
          setViewMode('clean');
          break;
        case 'view-diff':
          setViewMode('diff');
          break;
      }
    });
  }, [
    handleSaveProject,
    handleUndo,
    handleRedo,
    transcribing,
    settings.hasApiKey,
    onOpenSettings,
    handleStartTranscribe,
    isSettingsOpen,
    isShortcutsOpen,
    confirmDialog,
    showExportModal,
    startRenaming,
    handleShowInFolder,
  ]);

  // Complete keyboard shortcuts parity with single-file Transcript Trimmer
  useEffect(() => {
    const isTextEntryElement = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      if (el.isContentEditable) return true;
      if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
      if (el.tagName === 'INPUT') {
        const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return t !== 'checkbox' && t !== 'radio' && t !== 'button' && t !== 'submit' && t !== 'range';
      }
      return false;
    };

    const isRangeInput = (el: HTMLElement | null): boolean =>
      Boolean(el && el.tagName === 'INPUT' && (el as HTMLInputElement).type.toLowerCase() === 'range');

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const hasCtrlOrMeta = e.ctrlKey || e.metaKey;

      if (isSettingsOpen || isShortcutsOpen || confirmDialog) return;

      if (e.key === 'Escape') {
        if (isRenaming) {
          if (!renamingBusy) {
            e.preventDefault();
            cancelRenaming();
          }
          return;
        }
        if (showExportModal) {
          if (!exporting) {
            e.preventDefault();
            setShowExportModal(false);
          }
          return;
        }
        if (target && target === searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.blur();
          return;
        }
        if (selectedWordIds.size > 0 || rangeSelection) {
          e.preventDefault();
          setSelectedWordIds(new Set());
          setRangeSelection(null);
          return;
        }
        if (showFillerDrawer) {
          e.preventDefault();
          setShowFillerDrawer(false);
          return;
        }
        return;
      }

      if (showExportModal) return;

      const inTextEntry = isTextEntryElement(target);

      if (hasCtrlOrMeta && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'f' && !e.shiftKey) {
          e.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          return;
        }
        if (!inTextEntry) {
          if (lower === 'z' && e.shiftKey) {
            e.preventDefault();
            handleRedo();
            return;
          }
          if (lower === 'z' && !e.shiftKey) {
            e.preventDefault();
            handleUndo();
            return;
          }
          if (lower === 'y' && !e.shiftKey) {
            e.preventDefault();
            handleRedo();
            return;
          }
        }
      }

      if (inTextEntry) return;

      if (
        isRangeInput(target) &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'Home' ||
          e.key === 'End')
      ) {
        return;
      }

      if (!hasCtrlOrMeta && !e.altKey && e.key === '?') {
        e.preventDefault();
        onOpenShortcuts();
        return;
      }

      if (hasCtrlOrMeta) return;
      const keyLower = e.key.toLowerCase();

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) handleSkip(-15);
        else if (e.altKey) handleSkip(-0.5);
        else handleSkip(-5);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) handleSkip(15);
        else if (e.altKey) handleSkip(0.5);
        else handleSkip(5);
        return;
      }

      if (e.altKey) {
        if (e.key === 'PageUp' && queueIndex > 0) {
          e.preventDefault();
          void flushAndRun(() => onNavigateQueue(-1));
        } else if (e.key === 'PageDown' && queueIndex < queueTotal - 1) {
          e.preventDefault();
          void flushAndRun(() => onNavigateQueue(1));
        }
        return;
      }

      if (keyLower === 'j' && !e.shiftKey) {
        e.preventDefault();
        handleSkip(-5);
        return;
      }
      if (keyLower === 'k' && !e.shiftKey) {
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (keyLower === 'l' && !e.shiftKey) {
        e.preventDefault();
        handleSkip(5);
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        const baseTime = audioRef.current ? audioRef.current.currentTime : currentTime;
        handleSeek(findPreviousKeptSegmentTime(baseTime, keptIntervals));
        return;
      }
      if (e.key === ']') {
        e.preventDefault();
        const baseTime = audioRef.current ? audioRef.current.currentTime : currentTime;
        handleSeek(findNextKeptSegmentTime(baseTime, keptIntervals, duration));
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        handleSeek(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        handleSeek(duration);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (keyLower === 'p' && !e.shiftKey) {
        e.preventDefault();
        setPreviewEdited((v) => !v);
        return;
      }
      if (e.key === ',' || e.key === '<') {
        e.preventDefault();
        handleStepPlaybackRate(-1);
        return;
      }
      if (e.key === '.' || e.key === '>') {
        e.preventDefault();
        handleStepPlaybackRate(1);
        return;
      }
      if (keyLower === 'm' && !e.shiftKey) {
        e.preventDefault();
        setIsMuted((v) => !v);
        return;
      }
      if (e.key === 'ArrowUp' && !e.shiftKey) {
        e.preventDefault();
        handleVolumeChange((isMuted ? 0 : volume) + 0.1);
        return;
      }
      if (e.key === 'ArrowDown' && !e.shiftKey) {
        e.preventDefault();
        handleVolumeChange((isMuted ? 0 : volume) - 0.1);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedWordIds.size > 0 && effectiveTranscript) {
          e.preventDefault();
          const wordsToCut = effectiveTranscript.words.filter((w) => selectedWordIds.has(w.id));
          handleCutWords(wordsToCut, 'word');
          setSelectedWordIds(new Set());
          return;
        }
        if (rangeSelection && rangeSelection.end - rangeSelection.start > 0.02) {
          e.preventDefault();
          handleApplyRangeOverride(rangeSelection.start, rangeSelection.end, 'cut');
          setRangeSelection(null);
          return;
        }
      }
      if (keyLower === 'r' && !e.shiftKey) {
        if (selectedWordIds.size > 0 && effectiveTranscript) {
          e.preventDefault();
          const wordsToKeep = effectiveTranscript.words.filter((w) => selectedWordIds.has(w.id));
          handleKeepWords(wordsToKeep);
          setSelectedWordIds(new Set());
          return;
        }
        if (rangeSelection && rangeSelection.end - rangeSelection.start > 0.02) {
          e.preventDefault();
          handleApplyRangeOverride(rangeSelection.start, rangeSelection.end, 'keep');
          setRangeSelection(null);
          return;
        }
      }
      if (e.key === 'F2' && !e.altKey) {
        if (e.shiftKey) {
          e.preventDefault();
          startRenaming();
          return;
        }
        e.preventDefault();
        if (!transcriptRef.current?.editSelectedWord()) {
          startRenaming();
        }
        return;
      }
      if (keyLower === 'd' && !e.shiftKey) {
        e.preventDefault();
        setShowDeletedWords((v) => !v);
        return;
      }
      if (keyLower === 'f' && !e.shiftKey) {
        e.preventDefault();
        setShowFillerDrawer((v) => !v);
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        waveformRef.current?.zoomIn();
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        waveformRef.current?.zoomOut();
        return;
      }
      if (e.key === '0' && !e.shiftKey) {
        e.preventDefault();
        waveformRef.current?.resetZoom();
        return;
      }
      if (keyLower === 'v' && !e.shiftKey) {
        e.preventDefault();
        setShowVadCurve((v) => !v);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    duration,
    currentTime,
    keptIntervals,
    volume,
    isMuted,
    selectedWordIds,
    rangeSelection,
    effectiveTranscript,
    isSettingsOpen,
    isShortcutsOpen,
    isRenaming,
    renamingBusy,
    confirmDialog,
    showExportModal,
    exporting,
    showFillerDrawer,
    cancelRenaming,
    startRenaming,
    handleTogglePlay,
    handleCutWords,
    handleKeepWords,
    handleApplyRangeOverride,
    handleSkip,
    handleSeek,
    handleVolumeChange,
    handleStepPlaybackRate,
    handleUndo,
    handleRedo,
    onOpenShortcuts,
    queueIndex,
    queueTotal,
    flushAndRun,
    onNavigateQueue,
  ]);

  const savedPercent =
    duration > 0 ? Math.max(0, Math.round(((duration - trimmedDuration) / duration) * 100)) : 0;

  return (
    <div className="app-shell">
      <audio
        ref={audioRef}
        src={session.media.playbackUrl}
        preload="auto"
        onEnded={() => setIsPlaying(false)}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      {/* Editor Top Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <button
            className="btn btn-primary"
            onClick={() => flushAndRun(onBackToQueue)}
            title="Return to Batch Queue (edits are saved automatically)"
          >
            <ArrowLeft size={14} />
            <span>Back to Queue</span>
          </button>

          <div className="queue-nav-group">
            <button
              className="btn btn-icon"
              disabled={queueIndex <= 0}
              title="Previous file in queue (Alt+PageUp)"
              onClick={() => flushAndRun(() => onNavigateQueue(-1))}
            >
              <ChevronLeft size={15} />
            </button>
            <span
              className="queue-pos-label mono"
              title={
                isQueueFiltered
                  ? 'Navigating filtered queue items (clear filter in Queue view to step through all files)'
                  : 'Position in current queue sort order'
              }
            >
              {queueIndex + 1} / {queueTotal}
              {isQueueFiltered ? ' (filtered)' : ''}
            </span>
            <button
              className="btn btn-icon"
              disabled={queueIndex >= queueTotal - 1}
              title="Next file in queue (Alt+PageDown)"
              onClick={() => flushAndRun(() => onNavigateQueue(1))}
            >
              <ChevronRight size={15} />
            </button>
          </div>

          <button className="btn" onClick={handleSaveProject} title="Save .ttrim project (Ctrl+S)">
            <Save size={13} />
            <span>Save .ttrim</span>
          </button>
        </div>

        <div className="topbar-center">
          <div
            className={`file-pill ${isRenaming ? 'file-pill-editing' : ''}`}
            title={isRenaming ? undefined : editableFilePath}
          >
            {isRenaming ? (
              <div className="file-pill-rename-wrap">
                <div className="file-pill-input-sizer" data-value={renameValue || ' '}>
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="file-pill-input"
                    value={renameValue}
                    disabled={renamingBusy}
                    aria-label="Rename file"
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void commitRenaming(true);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!renamingBusy) cancelRenaming();
                      }
                    }}
                    onBlur={() => {
                      if (!renamingBusy) void commitRenaming(false);
                    }}
                  />
                </div>
                {editableFileExt && (
                  <span className="file-pill-ext mono">{editableFileExt}</span>
                )}
              </div>
            ) : (
              <>
                <span className="file-pill-name">{editableFileName}</span>
                <button
                  type="button"
                  className="file-pill-edit-btn"
                  onClick={startRenaming}
                  title="Rename file (Shift+F2)"
                  aria-label="Rename file"
                >
                  <Pencil size={12} />
                </button>
                <span className="badge">{session.media.codec.toUpperCase()}</span>
                {hasCustomVad && <span className="badge badge-accent">Custom VAD</span>}
                {shouldMarkEdited && <span className="badge badge-warning">Edited</span>}
              </>
            )}
          </div>

          <div className="savings-pill">
            {formatClockTime(duration)} → {formatClockTime(trimmedDuration)} (-{savedPercent}%)
          </div>
        </div>

        <div className="topbar-right">
          <button
            className="btn btn-primary"
            onClick={() => {
              setExportResult(null);
              setExportError(null);
              setShowExportModal(true);
            }}
            title="Export this single file now (Ctrl+E)"
          >
            <Download size={13} />
            <span>Export File</span>
          </button>

          <button
            className="btn btn-icon"
            title="Keyboard Shortcuts (? or Ctrl+/)"
            onClick={onOpenShortcuts}
          >
            <Keyboard size={14} />
          </button>

          <button className="btn btn-icon" title="Toggle Theme" onClick={onToggleTheme}>
            {settings.theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>

          <button className="btn" onClick={onOpenSettings} title="Settings (Ctrl+,)">
            <Settings size={14} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {/* Main Editor Body */}
      <main className="workspace-body">
        <WaveformCanvas
          ref={waveformRef}
          waveform={session.waveform}
          vad={session.vad}
          vadConfig={vadConfig}
          keptIntervals={keptIntervals}
          duration={duration}
          currentTime={currentTime}
          isPlaying={isPlaying}
          previewEdited={previewEdited}
          playbackRate={playbackRate}
          volume={volume}
          isMuted={isMuted}
          showVadCurve={showVadCurve}
          rangeSelection={rangeSelection}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onSkip={handleSkip}
          onTogglePreviewEdited={setPreviewEdited}
          onPlaybackRateChange={setPlaybackRate}
          onVolumeChange={handleVolumeChange}
          onToggleMute={() => setIsMuted((v) => !v)}
          onToggleVadCurve={() => setShowVadCurve((v) => !v)}
          onRangeSelectionChange={setRangeSelection}
          onEdgeAdjust={handleEdgeAdjust}
          onApplyRangeOverride={handleApplyRangeOverride}
        />

        <div className="editor-split">
          <VadControlsPanel
            config={vadConfig}
            customPresets={settings.customPresets}
            hasTranscript={Boolean(effectiveTranscript && effectiveTranscript.words.length > 0)}
            keptSegmentCount={keptIntervals.length}
            originalDuration={duration}
            trimmedDuration={trimmedDuration}
            manualOverrideCount={manualOverrides.length}
            hasCustomVad={hasCustomVad}
            onChange={handleVadConfigChange}
            onResetToBatchVad={handleResetToBatchVad}
            onApplyToBatchVad={handleApplyToBatchVad}
            onSavePreset={onSavePreset}
            onDeletePreset={onDeletePreset}
            onClearOverrides={handleClearOverrides}
          />

          <TranscriptWorkspace
            ref={transcriptRef}
            sessionKey={session.itemId}
            transcript={effectiveTranscript}
            keptIntervals={keptIntervals}
            duration={duration}
            currentTime={currentTime}
            isPlaying={isPlaying}
            viewMode={viewMode}
            models={models}
            modelsLoading={modelsLoading}
            modelsWarning={modelsWarning}
            hasApiKey={settings.hasApiKey}
            transcribeOptions={transcribeOptions}
            transcribing={transcribing}
            transcribeProgress={transcribeProgress}
            fillerWords={fillerWords}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            searchInputRef={searchInputRef}
            selectedWordIds={selectedWordIds}
            showFillerDrawer={showFillerDrawer}
            showDeletedWords={showDeletedWords}
            onSelectWords={setSelectedWordIds}
            onToggleFillerDrawer={() => setShowFillerDrawer((v) => !v)}
            onToggleShowDeletedWords={() => setShowDeletedWords((v) => !v)}
            onViewModeChange={setViewMode}
            onTranscribeOptionsChange={setTranscribeOptions}
            onRefreshModels={onRefreshModels}
            onStartTranscribe={handleStartTranscribe}
            onCancelTranscribe={handleCancelTranscribe}
            onOpenSettings={onOpenSettings}
            onSeek={handleSeek}
            onCutWords={handleCutWords}
            onKeepWords={handleKeepWords}
            onToggleGap={handleToggleGap}
            onEditWordText={handleEditWordText}
            onFillerWordsChange={(next) => {
              setFillerWords(next);
            }}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
        </div>
      </main>

      {showExportModal && (
        <ExportModal
          fileName={session.media.fileName}
          initialPreferences={singleExportPrefs}
          defaultCrossfadeMs={vadConfig.crossfadeMs}
          hasTranscript={Boolean(effectiveTranscript && effectiveTranscript.words.length > 0)}
          keptIntervals={keptIntervals}
          exporting={exporting}
          progress={exportProgress}
          result={exportResult}
          error={exportError}
          onClose={() => setShowExportModal(false)}
          onPreferencesChange={onSaveSingleExportPrefs}
          onStartExport={handleStartExport}
          onCancelExport={handleCancelExport}
          onShowInFolder={(p) => {
            window.batchApi.showInFolder(p).then((res) => {
              if (!res.opened && res.error) showToast(res.error, true);
            });
          }}
        />
      )}
      {confirmDialog && (
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      )}
    </div>
  );
};
