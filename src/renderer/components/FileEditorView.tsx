import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Keyboard,
  Moon,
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
import {
  computeEffectiveKeptIntervals,
  computeTrimmedDuration,
  findNextKeptTime,
  formatClockTime,
} from '@shared/timelineEngine';
import { WaveformCanvas, WaveformCanvasHandle } from './WaveformCanvas';
import { VadControlsPanel } from './VadControlsPanel';
import { TranscriptWorkspace, TranscriptWorkspaceHandle } from './TranscriptWorkspace';
import { ExportModal } from './ExportModal';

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
  onBackToQueue: () => void;
  onNavigateQueue: (direction: -1 | 1) => void;
  showToast: (message: string, isError?: boolean) => void;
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

  const [undoStack, setUndoStack] = useState<EditSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<EditSnapshot[]>([]);
  const [dirty, setDirty] = useState(false);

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
  const [showExportModal, setShowExportModal] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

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
    setUndoStack([]);
    setRedoStack([]);
    setSelectedWordIds(new Set());
    setRangeSelection(null);
    setExportResult(null);
    setExportError(null);
    setExportProgress(null);
    setDirty(false);
  }, [session.itemId]);

  // Subscribe to single-file transcribe & export progress streams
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

  const latestPatchRef = useRef<EditorSavePatch>(buildSavePatch(false));
  latestPatchRef.current = buildSavePatch(dirty);

  // Debounced sync to BatchRunner whenever user makes edits
  useEffect(() => {
    if (!dirty) return;
    const t = window.setTimeout(() => {
      onPersistState(buildSavePatch(true)).catch(() => {});
    }, 350);
    return () => window.clearTimeout(t);
  }, [dirty, buildSavePatch, onPersistState]);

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
      setDirty(true);
    },
    [vadConfig, hasCustomVad, manualOverrides, wordEdits]
  );

  const handleUndo = useCallback(() => {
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
      setDirty(true);
      return prev.slice(0, -1);
    });
  }, [vadConfig, hasCustomVad, manualOverrides, wordEdits]);

  const handleRedo = useCallback(() => {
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
      setDirty(true);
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
      setDirty(true);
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
    pushUndoSnapshot();
    setHasCustomVad(false);
    setVadConfig({ ...batchVadConfig });
    setDirty(true);
    showToast('Reset to inherit Batch default VAD settings.');
  }, [batchVadConfig, pushUndoSnapshot, showToast]);

  const handleApplyToBatchVad = useCallback(
    async (cfg: VadConfig) => {
      await onApplyVadToBatch({ ...cfg });
      setHasCustomVad(false);
      setVadConfig({ ...cfg });
      await onPersistState({
        ...buildSavePatch(dirty),
        hasCustomVad: false,
        customVadConfig: null,
        effectiveVadConfig: { ...cfg },
      });
      showToast('Applied VAD settings to Batch default (all inheriting files updated).');
    },
    [buildSavePatch, dirty, onApplyVadToBatch, onPersistState, showToast]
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
      const sorted = [...targetWords].sort((a, b) => a.start - b.start);
      const groups: ManualOverride[] = [];
      let curStart = sorted[0].start;
      let curEnd = sorted[0].end;

      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].start - curEnd <= 0.35 && reason === 'word') {
          curEnd = Math.max(curEnd, sorted[i].end);
        } else {
          groups.push({
            id: makeId('cut'),
            start: Math.max(0, curStart - 0.015),
            end: Math.min(duration, curEnd + 0.015),
            action: 'cut',
            reason,
          });
          curStart = sorted[i].start;
          curEnd = sorted[i].end;
        }
      }
      groups.push({
        id: makeId('cut'),
        start: Math.max(0, curStart - 0.015),
        end: Math.min(duration, curEnd + 0.015),
        action: 'cut',
        reason,
      });

      appendOverrides(groups);
    },
    [appendOverrides, duration]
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
      pushUndoSnapshot();
      setWordEdits((prev) => ({ ...prev, [wordId]: newText }));
    },
    [pushUndoSnapshot]
  );

  const handleClearOverrides = useCallback(() => {
    pushUndoSnapshot();
    setManualOverrides([]);
  }, [pushUndoSnapshot]);

  // Transcription via OpenRouter inside the editor
  const handleStartTranscribe = useCallback(async () => {
    setTranscribing(true);
    setTranscribeProgress({
      stage: 'chunking',
      chunkIndex: 1,
      totalChunks: 1,
      percent: 2,
      message: 'Starting OpenRouter transcription...',
    });

    try {
      const sttKeptIntervals = transcribeOptions.trimSilenceBeforeTranscribe
        ? computeEffectiveKeptIntervals(duration, session.vad, vadConfig, manualOverrides, [])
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
      setDirty(true);
      await onPersistState({
        ...buildSavePatch(true),
        transcript: result,
        wordEdits: {},
      });
      showToast(`Transcribed ${result.words.length} words (cached for batch export).`);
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
    session.sourceFilePath,
    session.vad,
    duration,
    vadConfig,
    manualOverrides,
    transcribeOptions,
    onPersistState,
    buildSavePatch,
    showToast,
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
        ...buildSavePatch(dirty),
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
    dirty,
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
        setExportResult(res);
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

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        let t = audio.currentTime;
        if (previewEditedRef.current) {
          const nextKept = findNextKeptTime(t, keptRef.current);
          if (nextKept === null) {
            audio.pause();
            setIsPlaying(false);
            return;
          }
          if (nextKept > t + 0.025) {
            audio.currentTime = nextKept;
            t = nextKept;
          }
        }
        setCurrentTime(t);
        rafId = requestAnimationFrame(tick);
      }
    };
    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      if (previewEdited) {
        const nextKept = findNextKeptTime(audio.currentTime, keptIntervals);
        if (nextKept === null) {
          const firstKept = keptIntervals[0]?.start ?? 0;
          audio.currentTime = firstKept;
          setCurrentTime(firstKept);
        } else if (nextKept > audio.currentTime + 0.02) {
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
    showExportModal,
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

      if (isSettingsOpen || isShortcutsOpen) return;

      if (e.key === 'Escape') {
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
      if (e.key === 'F2' && !e.shiftKey) {
        if (transcriptRef.current?.editSelectedWord()) e.preventDefault();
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
    showExportModal,
    exporting,
    showFillerDrawer,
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
          <div className="file-pill" title={session.sourceFilePath}>
            <span className="file-pill-name">{session.media.fileName}</span>
            <span className="badge">{session.media.codec.toUpperCase()}</span>
            {hasCustomVad && <span className="badge badge-accent">Custom VAD</span>}
            {dirty && <span className="badge badge-warning">Edited</span>}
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
              setDirty(true);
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
    </div>
  );
};
