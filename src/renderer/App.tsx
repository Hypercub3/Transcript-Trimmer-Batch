import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  DollarSign,
  FileAudio,
  FilePlus,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  History,
  Layers,
  Moon,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  Unlink2,
  Upload,
  X,
} from 'lucide-react';
import {
  AppSettings,
  AudioExportFormat,
  BatchCollisionPolicy,
  BatchFileItem,
  BatchJobConfig,
  BatchRunnerSnapshot,
  BatchWorkflowMode,
  BUILTIN_VAD_PRESETS,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_FILLER_WORDS,
  EditorSavePatch,
  EditorSessionPayload,
  OpenRouterSttModel,
  PreviousBatchSessionSummary,
  SingleExportPreferences,
  VadConfig,
  VadPreset,
} from '@shared/types';
import { formatClockTime, formatDurationHuman } from '@shared/timelineEngine';
import {
  clampColumnWidth,
  DEFAULT_QUEUE_COLUMN_WIDTHS,
  MIN_QUEUE_COLUMN_WIDTHS,
  nextSortState,
  QueueColumnWidths,
  QueueSortField,
  QueueSortState,
  RESIZABLE_COLUMN_IDS,
  ResizableColumnId,
  sanitizeColumnWidths,
  sanitizeSortState,
  SELECT_COLUMN_WIDTH,
  sortQueueItems,
} from '@shared/queueTable';
import { MiniTimelineCanvas } from './components/MiniTimelineCanvas';
import { SettingsModal } from './components/SettingsModal';
import { CliModal } from './components/CliModal';
import { FileEditorView } from './components/FileEditorView';

type QueueFilter = 'all' | 'active' | 'done' | 'issues';

const QUEUE_SORT_STORAGE_KEY = 'ttrim-batch.queueSort.v1';
const QUEUE_COL_WIDTHS_STORAGE_KEY = 'ttrim-batch.queueColWidths.v1';

function loadStoredSortState(): QueueSortState | null {
  try {
    const raw = window.localStorage.getItem(QUEUE_SORT_STORAGE_KEY);
    return raw ? sanitizeSortState(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function loadStoredColumnWidths(): QueueColumnWidths | null {
  try {
    const raw = window.localStorage.getItem(QUEUE_COL_WIDTHS_STORAGE_KEY);
    return raw ? sanitizeColumnWidths(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function makePresetId(): string {
  return `preset-custom-${Date.now().toString(36)}`;
}

function formatSavedTimestamp(iso: string): string {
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

export default function App() {
  const [settings, setSettings] = useState<AppSettings>({
    hasApiKey: false,
    apiKeySource: 'none',
    ffmpegPath: null,
    ffprobePath: null,
    customPresets: [],
    defaultFillerWords: [...DEFAULT_FILLER_WORDS],
    lastModel: 'openai/whisper-large-v3-turbo',
    theme: 'dark',
    startupBehavior: 'restore-prompt',
  });

  // Startup previous-session restore prompt state
  const [previousSession, setPreviousSession] = useState<PreviousBatchSessionSummary | null>(null);
  const [dismissedRestore, setDismissedRestore] = useState(false);
  const [restoringSession, setRestoringSession] = useState(false);
  const [batchProjectPath, setBatchProjectPath] = useState<string | null>(null);
  const latestConfigRef = useRef<BatchJobConfig | null>(null);
  const latestBatchProjectPathRef = useRef<string | null>(null);
  const hasItemsRef = useRef(false);
  const sessionDirtyVersionRef = useRef(0);
  const sessionSavedVersionRef = useRef(0);
  const skipNextAutosaveRef = useRef(false);

  const [config, setConfig] = useState<BatchJobConfig>({
    ...DEFAULT_BATCH_CONFIG,
    vadConfig: { ...DEFAULT_BATCH_CONFIG.vadConfig },
    transcribeOptions: { ...DEFAULT_BATCH_CONFIG.transcribeOptions },
    exportTranscripts: { ...DEFAULT_BATCH_CONFIG.exportTranscripts },
    fillerWords: [...DEFAULT_BATCH_CONFIG.fillerWords],
  });

  const [snapshot, setSnapshot] = useState<BatchRunnerSnapshot>({
    running: false,
    paused: false,
    activeWorkers: 0,
    items: [],
  });

  const [models, setModels] = useState<OpenRouterSttModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsWarning, setModelsWarning] = useState<string | null>(null);

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<QueueSortState | null>(() => loadStoredSortState());
  const [columnWidths, setColumnWidths] = useState<QueueColumnWidths | null>(() =>
    loadStoredColumnWidths()
  );
  const [resizingCol, setResizingCol] = useState<ResizableColumnId | null>(null);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const headerRefs = useRef<Record<ResizableColumnId, HTMLTableCellElement | null>>({
    source: null,
    duration: null,
    progress: null,
    status: null,
    actions: null,
  });
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const [showVadTune, setShowVadTune] = useState(false);
  const [savingPresetName, setSavingPresetName] = useState('');
  const [showSavePreset, setShowSavePreset] = useState(false);

  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showCliModal, setShowCliModal] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [activeEditorSession, setActiveEditorSession] = useState<EditorSessionPayload | null>(null);
  const [openingEditor, setOpeningEditor] = useState<{
    fileName: string;
    percent: number;
    message: string;
  } | null>(null);
  const [toast, setToast] = useState<{ message: string; isError?: boolean } | null>(null);

  const showToast = useCallback((message: string, isError = false) => {
    setToast({ message, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    try {
      if (sortState) {
        window.localStorage.setItem(QUEUE_SORT_STORAGE_KEY, JSON.stringify(sortState));
      } else {
        window.localStorage.removeItem(QUEUE_SORT_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, [sortState]);

  useEffect(() => {
    try {
      if (columnWidths) {
        window.localStorage.setItem(QUEUE_COL_WIDTHS_STORAGE_KEY, JSON.stringify(columnWidths));
      } else {
        window.localStorage.removeItem(QUEUE_COL_WIDTHS_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, [columnWidths]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const sortedItems = useMemo(
    () => sortQueueItems(snapshot.items, sortState),
    [snapshot.items, sortState]
  );

  const handleToggleSort = useCallback((field: QueueSortField) => {
    setSortState((prev) => nextSortState(prev, field));
  }, []);

  const handleResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, colId: ResizableColumnId) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      resizeCleanupRef.current?.();

      const snapshotWidths: QueueColumnWidths = {
        ...(columnWidths ?? DEFAULT_QUEUE_COLUMN_WIDTHS),
      };
      for (const id of RESIZABLE_COLUMN_IDS) {
        const el = headerRefs.current[id];
        if (el) {
          const measured = el.getBoundingClientRect().width;
          if (measured > 0) {
            snapshotWidths[id] = clampColumnWidth(id, measured);
          }
        }
      }

      const startX = e.clientX;
      const startWidth = snapshotWidths[colId];
      setColumnWidths(snapshotWidths);
      setResizingCol(colId);

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - startX;
        const nextWidth = clampColumnWidth(colId, startWidth + deltaX);
        setColumnWidths((prev) => ({
          ...(prev ?? snapshotWidths),
          [colId]: nextWidth,
        }));
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        resizeCleanupRef.current = null;
        setResizingCol(null);
      };

      resizeCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [columnWidths]
  );

  const handleResetColumnWidth = useCallback(
    (colId: ResizableColumnId, resetAll = false) => {
      if (resetAll) {
        setColumnWidths(null);
        return;
      }
      setColumnWidths((prev) => {
        if (!prev) return null;
        const next = { ...prev };
        if (colId === 'source') {
          const wrapWidth = tableWrapRef.current?.clientWidth ?? 0;
          const othersWidth =
            SELECT_COLUMN_WIDTH +
            next.duration +
            next.progress +
            next.status +
            next.actions;
          next.source = clampColumnWidth(
            'source',
            Math.max(DEFAULT_QUEUE_COLUMN_WIDTHS.source, wrapWidth - othersWidth)
          );
        } else {
          next[colId] = DEFAULT_QUEUE_COLUMN_WIDTHS[colId];
        }
        return next;
      });
    },
    []
  );

  const allPresets = useMemo(
    () => [...BUILTIN_VAD_PRESETS, ...settings.customPresets],
    [settings.customPresets]
  );

  const refreshModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const res = await window.batchApi.listSttModels();
      setModels(res.models);
      setModelsWarning(res.warning ?? null);
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      window.batchApi.getSettings(),
      window.batchApi.getBatchSnapshot(),
      window.batchApi.getPreviousSessionSummary().catch(() => null),
    ]).then(([s, snap, prevSummary]) => {
      if (!active) return;
      setSettings(s);
      setSnapshot(snap);
      setPreviousSession(prevSummary);
      if (snap.items.length > 0) {
        setSelectedItemId(snap.items[0].id);
      }
      setConfig((prev) => ({
        ...prev,
        ...(s.lastBatchConfig ?? {}),
        vadConfig: {
          ...prev.vadConfig,
          ...(s.lastBatchConfig?.vadConfig ?? {}),
        },
        transcribeOptions: {
          ...prev.transcribeOptions,
          model: s.lastModel || prev.transcribeOptions.model,
          ...(s.lastBatchConfig?.transcribeOptions ?? {}),
        },
        exportTranscripts: {
          ...prev.exportTranscripts,
          ...(s.lastBatchConfig?.exportTranscripts ?? {}),
        },
        fillerWords: s.defaultFillerWords,
      }));
    });
    refreshModels();

    const offUpdate = window.batchApi.onBatchUpdate((nextSnap) => {
      setSnapshot(nextSnap);
      setSelectedItemId((cur) => {
        if (cur && nextSnap.items.some((i) => i.id === cur)) return cur;
        return nextSnap.items[0]?.id ?? null;
      });
    });

    const offEditorLoad = window.batchApi.onEditorLoadProgress((p) => {
      setOpeningEditor((prev) => (prev ? { ...prev, percent: p.percent, message: p.message } : null));
    });

    return () => {
      active = false;
      offUpdate();
      offEditorLoad();
    };
  }, [refreshModels]);

  // Restore / forget previous batch session
  const handleRestorePreviousSession = useCallback(async () => {
    if (snapshot.running) {
      showToast('Pause or finish the active batch before restoring a session.', true);
      return;
    }
    setRestoringSession(true);
    try {
      const restored = await window.batchApi.restorePreviousSession();
      if (!restored) {
        setPreviousSession(null);
        showToast('No previous session available to restore.', true);
        return;
      }
      skipNextAutosaveRef.current = true;
      setSnapshot(restored.snapshot);
      setConfig((prev) => ({
        ...prev,
        ...restored.config,
        vadConfig: { ...prev.vadConfig, ...restored.config.vadConfig },
        transcribeOptions: { ...prev.transcribeOptions, ...restored.config.transcribeOptions },
        exportTranscripts: { ...prev.exportTranscripts, ...restored.config.exportTranscripts },
        fillerWords: restored.config.fillerWords?.length
          ? restored.config.fillerWords
          : prev.fillerWords,
      }));
      if (restored.snapshot.items.length > 0) {
        setSelectedItemId(restored.snapshot.items[0].id);
      }
      setDismissedRestore(true);
      setBatchProjectPath(restored.projectPath ?? null);
      const count = restored.snapshot.items.length;
      showToast(
        restored.missingCount > 0
          ? `Restored ${count} files (${restored.missingCount} source file${restored.missingCount === 1 ? '' : 's'} missing).`
          : `Restored previous session (${count} file${count === 1 ? '' : 's'}).`
      );
    } catch (err) {
      skipNextAutosaveRef.current = false;
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRestoringSession(false);
    }
  }, [snapshot.running, showToast]);

  const handleForgetPreviousSession = useCallback(async () => {
    await window.batchApi.clearPreviousSession();
    setPreviousSession(null);
    setDismissedRestore(true);
  }, []);

  const handleNewBatchProject = useCallback(async () => {
    if (snapshot.running) {
      showToast('Pause or cancel the active batch before creating a new project.', true);
      return;
    }
    setActiveEditorSession(null);
    const nextSnap = await window.batchApi.clearAll();
    setSnapshot(nextSnap);
    setSelectedItemId(null);
    setBatchProjectPath(null);
    setDismissedRestore(true);
    setFilter('all');
    setSearchQuery('');
    showToast('Started a new empty batch project.');
  }, [showToast, snapshot.running]);

  // Save / Export & Open / Re-import Batch Project (.tbatch)
  const handleSaveBatchProject = useCallback(
    async (forceSaveAs = false) => {
      if (snapshot.items.length === 0) {
        showToast('Add at least one file to the queue before exporting a batch project.', true);
        return;
      }
      let targetPath = forceSaveAs ? null : batchProjectPath;
      if (!targetPath) {
        const defaultBase =
          batchProjectPath
            ? batchProjectPath.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '')
            : config.outputDir
              ? config.outputDir.split(/[\\/]/).filter(Boolean).pop() || 'batch-project'
              : 'batch-project';
        targetPath = await window.batchApi.saveBatchProjectDialog(defaultBase);
        if (!targetPath) return;
      }

      try {
        const res = await window.batchApi.saveBatchProject(targetPath, {
          ...config,
          fillerWords: settings.defaultFillerWords,
        });
        setBatchProjectPath(res.filePath);
        showToast(
          `Saved batch project "${res.projectName}.tbatch" (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}, settings & edits).`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [batchProjectPath, config, settings.defaultFillerWords, showToast, snapshot.items.length]
  );

  const handleOpenBatchProjectFromPath = useCallback(
    async (filePath: string) => {
      if (snapshot.running) {
        showToast('Pause or finish the active batch before opening a project.', true);
        return;
      }
      try {
        const loaded = await window.batchApi.loadBatchProject(filePath);
        skipNextAutosaveRef.current = true;
        setActiveEditorSession(null);
        setSnapshot(loaded.snapshot);
        setConfig((prev) => ({
          ...prev,
          ...loaded.config,
          vadConfig: { ...prev.vadConfig, ...loaded.config.vadConfig },
          transcribeOptions: { ...prev.transcribeOptions, ...loaded.config.transcribeOptions },
          exportTranscripts: { ...prev.exportTranscripts, ...loaded.config.exportTranscripts },
          fillerWords: loaded.config.fillerWords?.length
            ? loaded.config.fillerWords
            : prev.fillerWords,
        }));
        setBatchProjectPath(loaded.filePath);
        setDismissedRestore(true);
        if (loaded.snapshot.items.length > 0) {
          setSelectedItemId(loaded.snapshot.items[0].id);
        }
        const count = loaded.snapshot.items.length;
        showToast(
          loaded.missingCount > 0
            ? `Opened "${loaded.projectName}" (${count} files; ${loaded.missingCount} source file${loaded.missingCount === 1 ? '' : 's'} missing).`
            : `Opened batch project "${loaded.projectName}" (${count} file${count === 1 ? '' : 's'}).`
        );
      } catch (err) {
        skipNextAutosaveRef.current = false;
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [showToast, snapshot.running]
  );

  const handleOpenBatchProjectDialog = useCallback(async () => {
    const picked = await window.batchApi.openBatchProjectDialog();
    if (picked) {
      await handleOpenBatchProjectFromPath(picked);
    }
  }, [handleOpenBatchProjectFromPath]);

  // Open a .tbatch file passed on startup (e.g. dragged onto Transcript Trimmer Batch.exe)
  useEffect(() => {
    return window.batchApi.onStartupOpenBatchProject((filePath) => {
      handleOpenBatchProjectFromPath(filePath);
    });
  }, [handleOpenBatchProjectFromPath]);

  // Automatically persist the active batch queue + per-file editor state so it can be restored on next launch
  useEffect(() => {
    latestConfigRef.current = config;
    latestBatchProjectPathRef.current = batchProjectPath;
    hasItemsRef.current = snapshot.items.length > 0;

    if (snapshot.items.length === 0 || snapshot.running) {
      return;
    }

    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }

    sessionDirtyVersionRef.current += 1;
    const targetVersion = sessionDirtyVersionRef.current;

    const timer = window.setTimeout(() => {
      window.batchApi
        .savePreviousSession(config, batchProjectPath)
        .then((summary) => {
          sessionSavedVersionRef.current = Math.max(
            sessionSavedVersionRef.current,
            targetVersion
          );
          if (summary) setPreviousSession(summary);
        })
        .catch(() => {
          // ignore transient autosave errors
        });
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [snapshot.items, snapshot.running, config, batchProjectPath]);

  // Flush any pending unsaved session state synchronously right before window closes
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (
        hasItemsRef.current &&
        latestConfigRef.current &&
        sessionDirtyVersionRef.current > sessionSavedVersionRef.current
      ) {
        window.batchApi.savePreviousSessionSync(
          latestConfigRef.current,
          latestBatchProjectPathRef.current
        );
        sessionSavedVersionRef.current = sessionDirtyVersionRef.current;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Open a queue item in the full interactive editor (double-click or Edit button)
  const handleOpenInEditor = useCallback(
    async (itemId: string) => {
      if (snapshot.running) {
        showToast('Pause or finish the active batch before opening the editor.', true);
        return;
      }
      const target = snapshot.items.find((i) => i.id === itemId);
      if (!target) return;

      setOpeningEditor({
        fileName: target.fileName,
        percent: 5,
        message: target.cachedVad ? 'Opening interactive editor...' : 'Loading audio & running Silero VAD...',
      });

      try {
        const session = await window.batchApi.openItemInEditor(itemId);
        setSelectedItemId(itemId);
        setActiveEditorSession(session);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      } finally {
        setOpeningEditor(null);
      }
    },
    [snapshot.items, snapshot.running, showToast]
  );

  const handlePersistEditorState = useCallback(async (patch: EditorSavePatch) => {
    const nextSnap = await window.batchApi.saveEditorState(patch);
    setSnapshot(nextSnap);
  }, []);

  const handleApplyVadFromEditor = useCallback(async (nextVad: VadConfig) => {
    setConfig((prev) => ({
      ...prev,
      vadPresetId: 'custom',
      vadConfig: { ...nextVad },
    }));
    const nextSnap = await window.batchApi.recomputeInherited(nextVad);
    setSnapshot(nextSnap);
  }, []);

  const handleNavigateQueueInEditor = useCallback(
    (direction: -1 | 1) => {
      if (!activeEditorSession) return;
      const idx = sortedItems.findIndex((i) => i.id === activeEditorSession.itemId);
      if (idx === -1) return;
      const next = sortedItems[idx + direction];
      if (next) {
        handleOpenInEditor(next.id);
      }
    },
    [activeEditorSession, sortedItems, handleOpenInEditor]
  );

  // Add paths helper
  const handleAddPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setScanning(true);
      try {
        const res = await window.batchApi.addPaths(paths);
        setSnapshot(res.snapshot);
        if (res.snapshot.items.length > 0 && !selectedItemId) {
          setSelectedItemId(res.snapshot.items[0].id);
        }
        if (res.addedCount === 0) {
          showToast('No new supported audio, video, or .ttrim files found.');
        } else {
          showToast(`Added ${res.addedCount} file${res.addedCount === 1 ? '' : 's'} to queue.`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      } finally {
        setScanning(false);
      }
    },
    [selectedItemId, showToast]
  );

  const handlePickFiles = useCallback(
    async (kind: 'media' | 'projects') => {
      const picked = await window.batchApi.pickFiles(kind);
      await handleAddPaths(picked);
    },
    [handleAddPaths]
  );

  const handlePickFolders = useCallback(async () => {
    const picked = await window.batchApi.pickFolders();
    await handleAddPaths(picked);
  }, [handleAddPaths]);

  const handlePickOutputDir = useCallback(async () => {
    const picked = await window.batchApi.pickOutputDir(config.outputDir || undefined);
    if (picked) {
      setConfig((prev) => ({ ...prev, outputDir: picked }));
    }
  }, [config.outputDir]);

  const handleRunBatch = useCallback(async () => {
    if (snapshot.running && snapshot.paused) {
      await window.batchApi.resumeBatch();
      return;
    }
    if (snapshot.running) return;

    const selectedItems = snapshot.items.filter((i) => i.selected);
    if (selectedItems.length === 0) {
      showToast('Add and select at least one file to process.', true);
      return;
    }

    if (
      config.transcribeEnabled &&
      config.workflowMode !== 'export-ttrim' &&
      !settings.hasApiKey
    ) {
      showToast('OpenRouter API key required when transcription is enabled. Opening Settings...', true);
      setShowSettingsModal(true);
      return;
    }

    try {
      await window.batchApi.startBatch({
        ...config,
        fillerWords: settings.defaultFillerWords,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [config, settings.defaultFillerWords, settings.hasApiKey, showToast, snapshot.items, snapshot.paused, snapshot.running]);

  const handleTranscribeAll = useCallback(async () => {
    if (snapshot.running) return;
    const pending = snapshot.items.filter((i) => i.selected && !i.hasTranscript);
    if (pending.length === 0) {
      showToast('All selected files already have transcripts cached.');
      return;
    }
    if (!settings.hasApiKey) {
      showToast('Add your OpenRouter API key in Settings to transcribe.', true);
      setShowSettingsModal(true);
      return;
    }
    try {
      await window.batchApi.transcribeAll({
        ...config,
        transcribeEnabled: true,
        fillerWords: settings.defaultFillerWords,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [config, settings.defaultFillerWords, settings.hasApiKey, showToast, snapshot.items, snapshot.running]);

  const handleRetryFailed = useCallback(async () => {
    const res = await window.batchApi.resetFailed();
    if (res.count === 0) return;
    showToast(`Re-queued ${res.count} failed item${res.count === 1 ? '' : 's'} (VAD cache preserved).`);
    try {
      await window.batchApi.startBatch({
        ...config,
        fillerWords: settings.defaultFillerWords,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [config, settings.defaultFillerWords, showToast]);

  // Menu shortcuts from Electron main process
  useEffect(() => {
    return window.batchApi.onMenuAction((action) => {
      switch (action) {
        case 'new-batch-project':
          handleNewBatchProject();
          break;
        case 'add-files':
          if (!activeEditorSession) handlePickFiles('media');
          break;
        case 'add-folder':
          if (!activeEditorSession) handlePickFolders();
          break;
        case 'add-projects':
          if (!activeEditorSession) handlePickFiles('projects');
          break;
        case 'open-batch-project':
          if (!activeEditorSession) handleOpenBatchProjectDialog();
          break;
        case 'save-project':
          if (!activeEditorSession) handleSaveBatchProject(false);
          break;
        case 'save-batch-project-as':
          if (!activeEditorSession) handleSaveBatchProject(true);
          break;
        case 'restore-previous':
          if (!activeEditorSession) handleRestorePreviousSession();
          break;
        case 'settings':
          setShowSettingsModal(true);
          break;
        case 'show-cli':
          if (!activeEditorSession) setShowCliModal(true);
          break;
        case 'run-batch':
          if (!activeEditorSession) handleRunBatch();
          break;
        case 'transcribe-all':
          if (!activeEditorSession) handleTranscribeAll();
          break;
        case 'toggle-theme':
          window.batchApi
            .saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
            .then(setSettings);
          break;
      }
    });
  }, [
    activeEditorSession,
    handleNewBatchProject,
    handleOpenBatchProjectDialog,
    handlePickFiles,
    handlePickFolders,
    handleRestorePreviousSession,
    handleRunBatch,
    handleSaveBatchProject,
    handleTranscribeAll,
    settings.theme,
  ]);

  // Global drag-and-drop (media, folders, .ttrim, or .tbatch project)
  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const droppedFiles = Array.from(e.dataTransfer.files);
      const paths: string[] = [];
      for (const f of droppedFiles) {
        try {
          const p = window.batchApi.getPathForFile(f);
          if (p) paths.push(p);
        } catch {
          // ignore
        }
      }
      const batchProj = paths.find((p) => {
        const lower = p.toLowerCase();
        return lower.endsWith('.tbatch') || lower.endsWith('.ttrim-batch');
      });
      if (batchProj) {
        await handleOpenBatchProjectFromPath(batchProj);
        return;
      }
      await handleAddPaths(paths);
    },
    [handleAddPaths, handleOpenBatchProjectFromPath]
  );

  // Derived metrics & preflight estimates
  const stats = useMemo(() => {
    const items = snapshot.items;
    const selected = items.filter((i) => i.selected);
    const totalDur = selected.reduce((acc, i) => acc + i.durationSec, 0);
    const done = items.filter((i) => i.status === 'done');
    const skipped = items.filter((i) => i.status === 'skipped');
    const warnings = items.filter((i) => i.status === 'warning');
    const failed = items.filter((i) => i.status === 'failed' || i.status === 'cancelled');

    const origDone = done.reduce((acc, i) => acc + i.durationSec, 0);
    const trimmedDone = done.reduce((acc, i) => acc + (i.trimmedDurationSec ?? i.durationSec), 0);
    const savedSec = Math.max(0, origDone - trimmedDone);
    const savedPct = origDone > 0 ? Math.round((savedSec / origDone) * 100) : 0;

    const avgPct =
      selected.length > 0
        ? Math.round(selected.reduce((acc, i) => acc + i.percent, 0) / selected.length)
        : 0;

    const selectedModel = models.find((m) => m.id === config.transcribeOptions.model);
    const ratePerMin = selectedModel?.pricingPerMinuteUsd ?? null;
    const billableSec = selected
      .filter((i) => !i.isProject)
      .reduce((acc, i) => acc + i.durationSec, 0);
    const estCost =
      config.transcribeEnabled && config.workflowMode !== 'export-ttrim' && ratePerMin !== null
        ? (billableSec / 60) * ratePerMin
        : null;

    const untranscribedSelectedCount = selected.filter((i) => !i.hasTranscript).length;

    return {
      selectedCount: selected.length,
      untranscribedSelectedCount,
      totalDur,
      doneCount: done.length,
      skippedCount: skipped.length,
      warnCount: warnings.length,
      failCount: failed.length,
      savedSec,
      savedPct,
      avgPct,
      estCost,
      selectedModel,
    };
  }, [snapshot.items, models, config.transcribeEnabled, config.transcribeOptions.model, config.workflowMode]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedItems.filter((item) => {
      if (filter === 'active' && item.status !== 'running' && item.status !== 'queued') return false;
      if (filter === 'done' && item.status !== 'done' && item.status !== 'skipped') return false;
      if (
        filter === 'issues' &&
        item.status !== 'warning' &&
        item.status !== 'failed' &&
        item.status !== 'cancelled'
      ) {
        return false;
      }
      if (q && !item.fileName.toLowerCase().includes(q) && !item.relativeDir.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [sortedItems, filter, searchQuery]);

  const defaultMinTableWidth =
    SELECT_COLUMN_WIDTH +
    MIN_QUEUE_COLUMN_WIDTHS.source +
    DEFAULT_QUEUE_COLUMN_WIDTHS.duration +
    DEFAULT_QUEUE_COLUMN_WIDTHS.progress +
    DEFAULT_QUEUE_COLUMN_WIDTHS.status +
    DEFAULT_QUEUE_COLUMN_WIDTHS.actions;

  const customMinTableWidth =
    SELECT_COLUMN_WIDTH +
    MIN_QUEUE_COLUMN_WIDTHS.source +
    MIN_QUEUE_COLUMN_WIDTHS.duration +
    MIN_QUEUE_COLUMN_WIDTHS.progress +
    MIN_QUEUE_COLUMN_WIDTHS.status +
    MIN_QUEUE_COLUMN_WIDTHS.actions;

  const totalCustomTableWidth = columnWidths
    ? SELECT_COLUMN_WIDTH +
      columnWidths.source +
      columnWidths.duration +
      columnWidths.progress +
      columnWidths.status +
      columnWidths.actions
    : null;

  const getAriaSort = (field: QueueSortField): 'ascending' | 'descending' | 'none' => {
    if (!sortState || sortState.field !== field) return 'none';
    return sortState.direction === 'asc' ? 'ascending' : 'descending';
  };

  const getSortTooltip = (label: string, field: QueueSortField): string => {
    if (!sortState || sortState.field !== field) return `Sort by ${label} (ascending)`;
    if (sortState.direction === 'asc') return `Sorted ascending — click to sort by ${label} descending`;
    return `Sorted descending — click to restore default queue order`;
  };

  const renderSortIcon = (field: QueueSortField) => {
    if (!sortState || sortState.field !== field) {
      return <ArrowUpDown size={12} className="sort-icon sort-icon-idle" />;
    }
    return sortState.direction === 'asc' ? (
      <ArrowUp size={12} className="sort-icon sort-icon-active" />
    ) : (
      <ArrowDown size={12} className="sort-icon sort-icon-active" />
    );
  };

  const inspectedItem: BatchFileItem | null = useMemo(() => {
    if (snapshot.items.length === 0) return null;
    return snapshot.items.find((i) => i.id === selectedItemId) ?? snapshot.items[0];
  }, [snapshot.items, selectedItemId]);

  const allSelected = snapshot.items.length > 0 && snapshot.items.every((i) => i.selected);
  const isLossy =
    config.audioFormat === 'mp3' || config.audioFormat === 'm4a' || config.audioFormat === 'ogg';

  const handlePresetChange = (presetId: string) => {
    const preset = allPresets.find((p) => p.id === presetId);
    if (!preset) return;
    const nextVad = { ...preset.config };
    setConfig((prev) => ({
      ...prev,
      vadPresetId: preset.id,
      vadConfig: nextVad,
    }));
    window.batchApi.recomputeInherited(nextVad).then(setSnapshot).catch(() => {});
  };

  const updateVadField = <K extends keyof VadConfig>(key: K, value: VadConfig[K]) => {
    setConfig((prev) => {
      const nextVad = { ...prev.vadConfig, [key]: value };
      if (key === 'startThreshold' && nextVad.endThreshold > (value as number)) {
        nextVad.endThreshold = value as number;
      }
      if (key === 'endThreshold' && (value as number) > nextVad.startThreshold) {
        nextVad.startThreshold = value as number;
      }
      window.batchApi.recomputeInherited(nextVad).then(setSnapshot).catch(() => {});
      return { ...prev, vadPresetId: 'custom', vadConfig: nextVad };
    });
  };

  const handleSavePresetDirect = useCallback(
    async (name: string, vadCfg: VadConfig) => {
      const nextPreset: VadPreset = {
        id: makePresetId(),
        name,
        config: { ...vadCfg },
      };
      const updated = await window.batchApi.saveSettings({
        customPresets: [...settings.customPresets, nextPreset],
      });
      setSettings(updated);
      showToast(`Saved custom preset "${name}".`);
    },
    [settings.customPresets, showToast]
  );

  const handleSaveCustomPreset = async () => {
    const name = savingPresetName.trim();
    if (!name) return;
    await handleSavePresetDirect(name, config.vadConfig);
    setSavingPresetName('');
    setShowSavePreset(false);
  };

  const handleDeleteCustomPreset = async (presetId: string) => {
    const next = settings.customPresets.filter((p) => p.id !== presetId);
    const updated = await window.batchApi.saveSettings({ customPresets: next });
    setSettings(updated);
    if (config.vadPresetId === presetId) {
      handlePresetChange('preset-natural');
    }
    showToast('Deleted custom preset.');
  };

  const sampleInputDir = useMemo(() => {
    const first = snapshot.items[0];
    if (!first) return 'C:\\Recordings';
    const idx = Math.max(first.filePath.lastIndexOf('\\'), first.filePath.lastIndexOf('/'));
    return idx > 0 ? first.filePath.slice(0, idx) : first.filePath;
  }, [snapshot.items]);

  const currentPreset = allPresets.find((p) => p.id === config.vadPresetId);
  const customVadCount = snapshot.items.filter((i) => i.hasCustomVad).length;

  const handleSaveSingleExportPrefs = useCallback((prefs: SingleExportPreferences) => {
    setSettings((prev) => ({ ...prev, lastSingleExportPrefs: prefs }));
    window.batchApi.saveSettings({ lastSingleExportPrefs: prefs }).catch(() => {});
  }, []);

  const resolvedSingleExportPrefs: SingleExportPreferences = useMemo(() => {
    if (settings.lastSingleExportPrefs) {
      return settings.lastSingleExportPrefs;
    }
    return {
      format: config.audioFormat,
      bitrateKbps: config.bitrateKbps,
      crossfadeMs: config.vadConfig.crossfadeMs,
      normalizeLoudness: config.normalizeLoudness,
      targetLufs: config.targetLufs,
      exportTranscripts: { ...config.exportTranscripts },
    };
  }, [
    settings.lastSingleExportPrefs,
    config.audioFormat,
    config.bitrateKbps,
    config.vadConfig.crossfadeMs,
    config.normalizeLoudness,
    config.targetLufs,
    config.exportTranscripts,
  ]);

  const activeEditorQueueIdx = activeEditorSession
    ? sortedItems.findIndex((i) => i.id === activeEditorSession.itemId)
    : -1;

  if (activeEditorSession) {
    return (
      <>
        <FileEditorView
          session={activeEditorSession}
          queueIndex={Math.max(0, activeEditorQueueIdx)}
          queueTotal={sortedItems.length}
          batchVadConfig={config.vadConfig}
          batchTranscribeOptions={config.transcribeOptions}
          singleExportPrefs={resolvedSingleExportPrefs}
          onSaveSingleExportPrefs={handleSaveSingleExportPrefs}
          settings={settings}
          models={models}
          modelsLoading={modelsLoading}
          modelsWarning={modelsWarning}
          onRefreshModels={refreshModels}
          onOpenSettings={() => setShowSettingsModal(true)}
          onToggleTheme={() =>
            window.batchApi
              .saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
              .then(setSettings)
          }
          onSavePreset={handleSavePresetDirect}
          onDeletePreset={handleDeleteCustomPreset}
          onApplyVadToBatch={handleApplyVadFromEditor}
          onPersistState={handlePersistEditorState}
          onBackToQueue={() => setActiveEditorSession(null)}
          onNavigateQueue={handleNavigateQueueInEditor}
          showToast={showToast}
        />

        {openingEditor && (
          <div className="modal-backdrop">
            <div className="modal-card" style={{ maxWidth: 440 }}>
              <div className="modal-body" style={{ padding: 22 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{openingEditor.fileName}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {openingEditor.message}
                </div>
                <div className="progress-bar-track">
                  <div
                    className="progress-bar-fill"
                    style={{ width: `${openingEditor.percent}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {showSettingsModal && (
          <SettingsModal
            settings={settings}
            onClose={() => setShowSettingsModal(false)}
            onSaveApiKey={async (key) => {
              const updated = await window.batchApi.setApiKey(key);
              setSettings(updated);
              refreshModels();
            }}
            onSaveSettings={async (patch) => {
              const updated = await window.batchApi.saveSettings(patch);
              setSettings(updated);
              if (patch.defaultFillerWords) {
                setConfig((prev) => ({ ...prev, fillerWords: patch.defaultFillerWords! }));
              }
              if (patch.startupBehavior === 'restore-prompt') {
                setDismissedRestore(false);
                window.batchApi
                  .getPreviousSessionSummary()
                  .then((summary) => setPreviousSession(summary))
                  .catch(() => {});
              }
              showToast('Settings saved.');
            }}
            onTestOpenRouter={async () => {
              const res = await window.batchApi.listSttModels();
              setModels(res.models);
              setModelsWarning(res.warning ?? null);
              return {
                ok: res.fromLiveCatalog,
                message: res.fromLiveCatalog
                  ? `Connected! Loaded ${res.models.length} OpenRouter STT models.`
                  : res.warning || 'Could not reach OpenRouter.',
              };
            }}
          />
        )}

        {toast && (
          <div className={`toast ${toast.isError ? 'toast-err' : ''}`}>
            {toast.isError && <AlertTriangle size={14} />}
            <span>{toast.message}</span>
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className="app-shell"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-icon">
              <Layers size={15} />
            </span>
            <span>Transcript Trimmer</span>
            <span className="batch-tag">Batch</span>
          </div>

          <button
            className="btn"
            disabled={snapshot.running}
            onClick={handleNewBatchProject}
            title="Clear canvas and start a new batch project (Ctrl+N)"
          >
            <FilePlus size={13} />
            <span>New</span>
          </button>

          <button
            className="btn"
            disabled={snapshot.running}
            onClick={handleOpenBatchProjectDialog}
            title="Open saved Batch Project (.tbatch) (Ctrl+Alt+O)"
          >
            <FolderOpen size={13} />
            <span>Open</span>
          </button>

          <button
            className="btn"
            disabled={snapshot.running || snapshot.items.length === 0}
            onClick={() => handleSaveBatchProject(false)}
            title={
              batchProjectPath
                ? `Save changes to ${batchProjectPath} (Ctrl+S)`
                : 'Save current working set, settings & edits as a .tbatch project (Ctrl+S)'
            }
          >
            <Save size={13} />
            <span>Save</span>
          </button>

          {batchProjectPath && (
            <button
              className="btn"
              disabled={snapshot.running || snapshot.items.length === 0}
              onClick={() => handleSaveBatchProject(true)}
              title="Save a new copy of this batch project (.tbatch) (Ctrl+Shift+S)"
            >
              <span>Save As…</span>
            </button>
          )}

          {batchProjectPath && (
            <button
              type="button"
              className="badge badge-accent"
              style={{ cursor: 'pointer' }}
              title={`${batchProjectPath} (click to show in Explorer)`}
              onClick={() => window.batchApi.showInFolder(batchProjectPath)}
            >
              {batchProjectPath.split(/[\\/]/).pop()}
            </button>
          )}
        </div>

        <div className="topbar-center">
          <div className="telemetry-pill">
            <Clock size={13} style={{ color: 'var(--text-muted)' }} />
            <strong>{stats.selectedCount}</strong>
            <span>file{stats.selectedCount === 1 ? '' : 's'}</span>
            <span className="sep">·</span>
            <span>{formatDurationHuman(stats.totalDur)} audio</span>
          </div>

          {!config.transcribeEnabled || config.workflowMode === 'export-ttrim' ? (
            <div className="telemetry-pill pill-kept">
              <CheckCircle2 size={13} />
              <span>100% Offline ($0.00)</span>
            </div>
          ) : (
            <div className="telemetry-pill pill-warn">
              <DollarSign size={13} />
              <span>
                {stats.estCost !== null
                  ? `Est. OpenRouter: ~$${stats.estCost.toFixed(2)}`
                  : 'OpenRouter STT enabled'}
              </span>
            </div>
          )}
        </div>

        <div className="topbar-right">
          <button className="btn" onClick={() => setShowCliModal(true)} title="Show headless CLI command">
            <Terminal size={14} />
            <span>CLI Command</span>
          </button>
          <button
            className="btn btn-icon"
            title="Toggle Light / Dark Theme"
            onClick={() =>
              window.batchApi
                .saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
                .then(setSettings)
            }
          >
            {settings.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button className="btn" onClick={() => setShowSettingsModal(true)}>
            <Settings size={14} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {/* Main 2-Column Workspace */}
      <div className="main-grid">
        {/* Left Configuration Sidebar */}
        <aside className="sidebar">
          {/* Workflow Mode */}
          <section className="panel-card">
            <div className="card-heading">
              <span>Workflow Mode</span>
              <span className="card-sub">Pipeline</span>
            </div>
            <div className="workflow-list">
              {(
                [
                  {
                    id: 'trim-export',
                    title: '1. Trim & Export',
                    desc: 'Silero VAD (+ optional STT & fillers) → audio + subtitles.',
                  },
                  {
                    id: 'prep-ttrim',
                    title: '2. Prep .ttrim Projects Only',
                    desc: 'Pre-compute VAD, waveform & transcript for manual review.',
                  },
                  {
                    id: 'export-ttrim',
                    title: '3. Batch Export .ttrim Files',
                    desc: 'Render existing .ttrim projects with their saved edits.',
                  },
                ] as Array<{ id: BatchWorkflowMode; title: string; desc: string }>
              ).map((wf) => {
                const active = config.workflowMode === wf.id;
                return (
                  <button
                    key={wf.id}
                    type="button"
                    disabled={snapshot.running}
                    className={`workflow-btn ${active ? 'active' : ''}`}
                    onClick={() => setConfig((prev) => ({ ...prev, workflowMode: wf.id }))}
                  >
                    <div className="wf-title">
                      <span>{wf.title}</span>
                      {active && <span className="wf-dot" />}
                    </div>
                    <div className="wf-desc">{wf.desc}</div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Silero VAD Configuration */}
          <section
            className={`panel-card ${config.workflowMode === 'export-ttrim' ? 'card-dimmed' : ''}`}
          >
            <div className="card-heading">
              <span>Silero VAD v5 (Local)</span>
              <span className="badge badge-kept">Offline</span>
            </div>

            <div className="form-field">
              <label className="form-label">Preset</label>
              <div className="row-gap">
                <select
                  className="select"
                  style={{ flex: 1 }}
                  disabled={snapshot.running || config.workflowMode === 'export-ttrim'}
                  value={config.vadPresetId}
                  onChange={(e) => handlePresetChange(e.target.value)}
                >
                  {config.vadPresetId === 'custom' && (
                    <option value="custom" disabled>
                      Custom (Modified)
                    </option>
                  )}
                  <optgroup label="Built-in Presets">
                    {BUILTIN_VAD_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                  {settings.customPresets.length > 0 && (
                    <optgroup label="Custom Presets">
                      {settings.customPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {currentPreset && !currentPreset.builtin && (
                  <button
                    className="btn btn-icon btn-danger"
                    title="Delete custom preset"
                    disabled={snapshot.running}
                    onClick={() => handleDeleteCustomPreset(currentPreset.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            {customVadCount > 0 && (
              <div className="custom-vad-note">
                <Unlink2 size={12} />
                <span>
                  {customVadCount} file{customVadCount === 1 ? '' : 's'} with Custom VAD won&apos;t
                  be overwritten by Batch VAD changes.
                </span>
              </div>
            )}

            <div className="vad-summary-grid">
              <div>
                <span>Start / End:</span>{' '}
                <code>
                  {config.vadConfig.startThreshold.toFixed(2)} /{' '}
                  {config.vadConfig.endThreshold.toFixed(2)}
                </code>
              </div>
              <div>
                <span>Min Silence:</span> <code>{config.vadConfig.minSilenceMs} ms</code>
              </div>
              <div>
                <span>Pre / Post Pad:</span>{' '}
                <code>
                  {config.vadConfig.prePadMs} / {config.vadConfig.postPadMs} ms
                </code>
              </div>
              <div>
                <span>Crossfade:</span> <code>{config.vadConfig.crossfadeMs} ms</code>
              </div>
            </div>

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ width: '100%', justifyContent: 'space-between' }}
              onClick={() => setShowVadTune((v) => !v)}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <SlidersHorizontal size={12} />
                Fine-tune VAD Sliders
              </span>
              {showVadTune ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {showVadTune && (
              <div className="vad-sliders-box">
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Speech Start Threshold</span>
                    <code>{config.vadConfig.startThreshold.toFixed(2)}</code>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={0.95}
                    step={0.01}
                    disabled={snapshot.running}
                    value={config.vadConfig.startThreshold}
                    onChange={(e) => updateVadField('startThreshold', Number(e.target.value))}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Speech End (Hysteresis)</span>
                    <code>{config.vadConfig.endThreshold.toFixed(2)}</code>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.9}
                    step={0.01}
                    disabled={snapshot.running}
                    value={config.vadConfig.endThreshold}
                    onChange={(e) => updateVadField('endThreshold', Number(e.target.value))}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Min Silence Duration</span>
                    <code>{config.vadConfig.minSilenceMs} ms</code>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={2500}
                    step={25}
                    disabled={snapshot.running}
                    value={config.vadConfig.minSilenceMs}
                    onChange={(e) => updateVadField('minSilenceMs', Number(e.target.value))}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Min Speech Burst</span>
                    <code>{config.vadConfig.minSpeechMs} ms</code>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={1000}
                    step={10}
                    disabled={snapshot.running}
                    value={config.vadConfig.minSpeechMs}
                    onChange={(e) => updateVadField('minSpeechMs', Number(e.target.value))}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Pre / Post Padding</span>
                    <code>
                      {config.vadConfig.prePadMs} / {config.vadConfig.postPadMs} ms
                    </code>
                  </div>
                  <div className="two-col">
                    <input
                      type="range"
                      min={0}
                      max={500}
                      step={10}
                      disabled={snapshot.running}
                      value={config.vadConfig.prePadMs}
                      onChange={(e) => updateVadField('prePadMs', Number(e.target.value))}
                    />
                    <input
                      type="range"
                      min={0}
                      max={500}
                      step={10}
                      disabled={snapshot.running}
                      value={config.vadConfig.postPadMs}
                      onChange={(e) => updateVadField('postPadMs', Number(e.target.value))}
                    />
                  </div>
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Merge Gap / Crossfade</span>
                    <code>
                      {config.vadConfig.mergeGapMs} / {config.vadConfig.crossfadeMs} ms
                    </code>
                  </div>
                  <div className="two-col">
                    <input
                      type="range"
                      min={0}
                      max={600}
                      step={10}
                      disabled={snapshot.running}
                      value={config.vadConfig.mergeGapMs}
                      onChange={(e) => updateVadField('mergeGapMs', Number(e.target.value))}
                    />
                    <input
                      type="range"
                      min={0}
                      max={80}
                      step={1}
                      disabled={snapshot.running}
                      value={config.vadConfig.crossfadeMs}
                      onChange={(e) => updateVadField('crossfadeMs', Number(e.target.value))}
                    />
                  </div>
                </div>

                {!showSavePreset ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowSavePreset(true)}
                  >
                    <Save size={12} />
                    Save as Custom Preset
                  </button>
                ) : (
                  <div className="row-gap">
                    <input
                      className="input"
                      style={{ flex: 1, height: 26 }}
                      placeholder="Preset name..."
                      value={savingPresetName}
                      onChange={(e) => setSavingPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveCustomPreset();
                      }}
                    />
                    <button className="btn btn-sm btn-primary" onClick={handleSaveCustomPreset}>
                      Save
                    </button>
                    <button className="btn btn-sm" onClick={() => setShowSavePreset(false)}>
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>
            )}

            <label className="check-row">
              <input
                type="checkbox"
                disabled={snapshot.running || !config.transcribeEnabled}
                checked={config.vadConfig.useTranscriptWordGaps}
                onChange={(e) => updateVadField('useTranscriptWordGaps', e.target.checked)}
              />
              <div>
                <div className="check-title">Also trim transcript word gaps</div>
                <div className="check-sub">Requires OpenRouter transcription enabled</div>
              </div>
            </label>
          </section>

          {/* OpenRouter Transcription */}
          <section
            className={`panel-card ${config.workflowMode === 'export-ttrim' ? 'card-dimmed' : ''}`}
          >
            <div className="card-heading">
              <span>OpenRouter STT</span>
              <label className="inline-toggle">
                <input
                  type="checkbox"
                  disabled={snapshot.running || config.workflowMode === 'export-ttrim'}
                  checked={config.transcribeEnabled}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, transcribeEnabled: e.target.checked }))
                  }
                />
                <span>Enable</span>
              </label>
            </div>

            <div className={!config.transcribeEnabled ? 'block-disabled' : ''}>
              <div className="form-field">
                <label className="form-label">
                  STT Model {modelsLoading ? '(loading...)' : ''}
                </label>
                <select
                  className="select"
                  disabled={snapshot.running || !config.transcribeEnabled}
                  value={config.transcribeOptions.model}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      transcribeOptions: { ...prev.transcribeOptions, model: e.target.value },
                    }))
                  }
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {m.pricingLabel ? ` (${m.pricingLabel})` : ''}
                      {m.supportsWordTimestamps ? ' [Words]' : ' [Seg]'}
                    </option>
                  ))}
                </select>
                {modelsWarning && <div className="warn-micro">{modelsWarning}</div>}
              </div>

              <div className="two-col" style={{ marginTop: 8 }}>
                <div className="form-field">
                  <label className="form-label">Language</label>
                  <select
                    className="select"
                    disabled={snapshot.running || !config.transcribeEnabled}
                    value={config.transcribeOptions.language || 'auto'}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        transcribeOptions: { ...prev.transcribeOptions, language: e.target.value },
                      }))
                    }
                  >
                    <option value="auto">Auto-detect</option>
                    <option value="en">English (en)</option>
                    <option value="es">Spanish (es)</option>
                    <option value="fr">French (fr)</option>
                    <option value="de">German (de)</option>
                    <option value="pt">Portuguese (pt)</option>
                    <option value="ja">Japanese (ja)</option>
                  </select>
                </div>
                <label className="check-row compact" style={{ alignSelf: 'end', height: 30 }}>
                  <input
                    type="checkbox"
                    disabled={snapshot.running || !config.transcribeEnabled}
                    checked={config.transcribeOptions.diarize}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        transcribeOptions: { ...prev.transcribeOptions, diarize: e.target.checked },
                      }))
                    }
                  />
                  <span>Diarize</span>
                </label>
              </div>

              <label className="check-row boxed" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  disabled={snapshot.running || !config.transcribeEnabled}
                  checked={config.autoCutFillers}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, autoCutFillers: e.target.checked }))
                  }
                />
                <div>
                  <div className="check-title">Auto-cut filler words</div>
                  <div className="check-sub">
                    {settings.defaultFillerWords.slice(0, 6).join(', ')}
                    {settings.defaultFillerWords.length > 6 ? '...' : ''}
                  </div>
                </div>
              </label>
            </div>
          </section>

          {/* Output & Execution */}
          <section className="panel-card">
            <div className="card-heading">
              <span>Output & Execution</span>
            </div>

            {config.workflowMode !== 'prep-ttrim' && (
              <>
                <div className="two-col">
                  <div className="form-field">
                    <label className="form-label">Audio Format</label>
                    <select
                      className="select"
                      disabled={snapshot.running}
                      value={config.audioFormat}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          audioFormat: e.target.value as AudioExportFormat,
                        }))
                      }
                    >
                      <option value="mp3">MP3</option>
                      <option value="wav">WAV (Lossless)</option>
                      <option value="m4a">M4A (AAC)</option>
                      <option value="flac">FLAC (Lossless)</option>
                      <option value="ogg">OGG (Vorbis)</option>
                    </select>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Bitrate</label>
                    <select
                      className="select"
                      disabled={snapshot.running || !isLossy}
                      value={config.bitrateKbps}
                      onChange={(e) =>
                        setConfig((prev) => ({ ...prev, bitrateKbps: Number(e.target.value) }))
                      }
                    >
                      <option value={96}>96 kbps (Compact Speech)</option>
                      <option value={128}>128 kbps</option>
                      <option value={192}>192 kbps</option>
                      <option value={256}>256 kbps</option>
                      <option value={320}>320 kbps</option>
                    </select>
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">Loudness Normalization (EBU R128)</label>
                  <select
                    className="select"
                    disabled={snapshot.running}
                    value={config.normalizeLoudness ? String(config.targetLufs) : 'off'}
                    onChange={(e) => {
                      const v = e.target.value;
                      setConfig((prev) => ({
                        ...prev,
                        normalizeLoudness: v !== 'off',
                        targetLufs: v !== 'off' ? Number(v) : prev.targetLufs,
                      }));
                    }}
                  >
                    <option value="off">Off (Original gain)</option>
                    <option value="-16">-16 LUFS (Podcasts — Recommended)</option>
                    <option value="-14">-14 LUFS (YouTube / Streaming)</option>
                    <option value="-19">-19 LUFS (Mono Speech)</option>
                    <option value="-23">-23 LUFS (Broadcast)</option>
                  </select>
                </div>

                <div className="form-field">
                  <span className="form-label">Re-timed Transcripts</span>
                  <div className="tx-grid">
                    {(['txt', 'srt', 'vtt', 'json'] as const).map((ext) => (
                      <label key={ext} className="tx-chip">
                        <input
                          type="checkbox"
                          disabled={snapshot.running}
                          checked={config.exportTranscripts[ext]}
                          onChange={(e) =>
                            setConfig((prev) => ({
                              ...prev,
                              exportTranscripts: {
                                ...prev.exportTranscripts,
                                [ext]: e.target.checked,
                              },
                            }))
                          }
                        />
                        <span>{ext.toUpperCase()}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <label className="check-row compact">
                  <input
                    type="checkbox"
                    disabled={snapshot.running}
                    checked={config.alsoSaveTtrim}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, alsoSaveTtrim: e.target.checked }))
                    }
                  />
                  <span>Also save companion .ttrim project per file</span>
                </label>
              </>
            )}

            <div className="divider" />

            <div className="form-field">
              <label className="form-label">Output Folder (blank = beside source)</label>
              <div className="row-gap">
                <input
                  className="input mono"
                  style={{ flex: 1, minWidth: 0 }}
                  placeholder="Same folder as each source file"
                  disabled={snapshot.running}
                  value={config.outputDir}
                  onChange={(e) => setConfig((prev) => ({ ...prev, outputDir: e.target.value }))}
                />
                <button className="btn" disabled={snapshot.running} onClick={handlePickOutputDir}>
                  Browse
                </button>
              </div>
            </div>

            <div className="two-col">
              <div className="form-field">
                <label className="form-label">Naming Pattern</label>
                <input
                  className="input mono"
                  disabled={snapshot.running || config.workflowMode === 'prep-ttrim'}
                  value={config.namingPattern}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, namingPattern: e.target.value }))
                  }
                />
              </div>
              <div className="form-field">
                <label className="form-label">If File Exists</label>
                <select
                  className="select"
                  disabled={snapshot.running}
                  value={config.collisionPolicy}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      collisionPolicy: e.target.value as BatchCollisionPolicy,
                    }))
                  }
                >
                  <option value="skip">Skip (Resume)</option>
                  <option value="overwrite">Overwrite</option>
                  <option value="suffix">Auto-suffix (_1)</option>
                </select>
              </div>
            </div>

            <label className="check-row compact">
              <input
                type="checkbox"
                disabled={snapshot.running}
                checked={config.preserveSubfolders}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, preserveSubfolders: e.target.checked }))
                }
              />
              <span>Preserve input subfolder structure</span>
            </label>

            <div className="divider" />

            <div className="slider-row">
              <div className="slider-head">
                <span>Local VAD / FFmpeg Workers</span>
                <code>{config.maxWorkers} parallel</code>
              </div>
              <input
                type="range"
                min={1}
                max={4}
                step={1}
                disabled={snapshot.running}
                value={config.maxWorkers}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, maxWorkers: Number(e.target.value) }))
                }
              />
              <div className="slider-foot">
                <span>API retries: {config.maxRetries}× exp. backoff</span>
                <span>~{(config.maxWorkers * 0.55).toFixed(1)} GB est. RAM/hr</span>
              </div>
            </div>
          </section>
        </aside>

        {/* Right Queue & Inspector Area */}
        <section className="content-area">
          {/* Batch Controls & KPI Progress Banner */}
          <div className="panel-card">
            <div className="controls-row">
              <div className="row-gap wrap">
                <button
                  className="btn btn-primary"
                  disabled={snapshot.items.length === 0 || (snapshot.running && !snapshot.paused)}
                  onClick={handleRunBatch}
                >
                  <Play size={14} />
                  <span>
                    {snapshot.running
                      ? snapshot.paused
                        ? 'Resume Batch'
                        : 'Running...'
                      : `Run Batch (${stats.selectedCount})`}
                  </span>
                </button>

                <button
                  className="btn btn-kept"
                  disabled={
                    snapshot.running ||
                    snapshot.items.length === 0 ||
                    stats.untranscribedSelectedCount === 0
                  }
                  onClick={handleTranscribeAll}
                  title="Transcribe all selected files via OpenRouter without exporting audio yet (skips files that already have transcripts)"
                >
                  <Sparkles size={14} />
                  <span>
                    {stats.untranscribedSelectedCount > 0
                      ? `Transcribe All (${stats.untranscribedSelectedCount})`
                      : 'All Transcribed'}
                  </span>
                </button>

                <button
                  className="btn"
                  disabled={!snapshot.running}
                  onClick={() =>
                    snapshot.paused
                      ? window.batchApi.resumeBatch()
                      : window.batchApi.pauseBatch()
                  }
                >
                  <Pause size={14} />
                  <span>{snapshot.paused ? 'Resume' : 'Pause'}</span>
                </button>

                <button
                  className="btn btn-danger"
                  disabled={!snapshot.running}
                  onClick={() => window.batchApi.cancelBatch()}
                >
                  <Square size={13} />
                  <span>Cancel</span>
                </button>

                {stats.failCount > 0 && !snapshot.running && (
                  <button className="btn btn-danger" onClick={handleRetryFailed}>
                    <RotateCcw size={13} />
                    <span>Retry Failed ({stats.failCount})</span>
                  </button>
                )}
              </div>

              <div className="row-gap wrap">
                {config.outputDir && (
                  <button
                    className="btn btn-sm"
                    onClick={() => window.batchApi.openPath(config.outputDir)}
                  >
                    <FolderOpen size={13} />
                    <span>Open Output</span>
                  </button>
                )}
                <button
                  className="btn btn-sm"
                  disabled={snapshot.running || stats.doneCount + stats.skippedCount + stats.warnCount === 0}
                  onClick={() => window.batchApi.clearCompleted()}
                >
                  Clear Done
                </button>
                <button
                  className="btn btn-sm"
                  disabled={snapshot.running || snapshot.items.length === 0}
                  onClick={() => window.batchApi.resetAll()}
                >
                  Reset Queue
                </button>
              </div>
            </div>

            <div className="progress-block">
              <div className="progress-labels">
                <span>
                  {snapshot.running
                    ? snapshot.paused
                      ? `Paused — ${stats.doneCount} of ${snapshot.items.length} completed`
                      : `Processing (${snapshot.activeWorkers} active worker${snapshot.activeWorkers === 1 ? '' : 's'}) — ${stats.doneCount} of ${snapshot.items.length} done`
                    : snapshot.items.length === 0
                      ? 'Drop audio, video, folders, or .ttrim projects below to build a batch queue'
                      : `Ready — ${stats.doneCount} completed${stats.skippedCount ? ` · ${stats.skippedCount} skipped` : ''}${stats.warnCount ? ` · ${stats.warnCount} warning` : ''}${stats.failCount ? ` · ${stats.failCount} failed` : ''}`}
                </span>
                <span className="mono">{stats.avgPct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${stats.avgPct}%` }} />
              </div>
            </div>

            <div className="kpi-grid">
              <div className="kpi-box">
                <span className="kpi-label">Completed</span>
                <strong className="kpi-val">
                  {stats.doneCount} / {snapshot.items.length}
                </strong>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Silence & Fillers Cut</span>
                <strong className="kpi-val" style={{ color: 'var(--kept)' }}>
                  {stats.savedSec > 0
                    ? `-${formatDurationHuman(stats.savedSec)} (${stats.savedPct}%)`
                    : '—'}
                </strong>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Active Workers</span>
                <strong className="kpi-val">
                  {snapshot.activeWorkers} / {config.maxWorkers}
                </strong>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Warnings / Errors</span>
                <strong
                  className="kpi-val"
                  style={{
                    color:
                      stats.failCount > 0
                        ? 'var(--cut)'
                        : stats.warnCount > 0
                          ? 'var(--warn)'
                          : 'var(--text-secondary)',
                  }}
                >
                  {stats.warnCount + stats.failCount === 0
                    ? 'None'
                    : `${stats.warnCount} warn · ${stats.failCount} err`}
                </strong>
              </div>
            </div>
          </div>

          {/* Queue Card */}
          <div className="panel-card queue-card">
            <div className="queue-toolbar">
              <div className="row-gap wrap">
                <button className="btn btn-sm" onClick={() => handlePickFiles('media')}>
                  <FilePlus2 size={13} />
                  <span>Add Files</span>
                </button>
                <button className="btn btn-sm" onClick={handlePickFolders}>
                  <FolderPlus size={13} />
                  <span>Add Folder</span>
                </button>
                <button className="btn btn-sm" onClick={() => handlePickFiles('projects')}>
                  <FileAudio size={13} />
                  <span>Add .ttrim</span>
                </button>
                {snapshot.items.length > 0 && !snapshot.running && (
                  <button
                    className="btn btn-sm btn-ghost"
                    disabled={stats.selectedCount === 0}
                    title="Remove all checked files from the queue"
                    onClick={async () => {
                      const next = await window.batchApi.removeSelected();
                      setSnapshot(next);
                      if (next.items.length === 0) {
                        setBatchProjectPath(null);
                      }
                    }}
                  >
                    Clear Selected{stats.selectedCount > 0 ? ` (${stats.selectedCount})` : ''}
                  </button>
                )}
              </div>

              <div className="row-gap wrap">
                <div className="filter-tabs">
                  {(['all', 'active', 'done', 'issues'] as QueueFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`filter-tab ${filter === f ? 'active' : ''}`}
                      onClick={() => setFilter(f)}
                    >
                      {f[0].toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
                <input
                  className="input search-input"
                  type="search"
                  placeholder="Filter filename..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
            </div>

            {snapshot.items.length === 0 ? (
              <div className="empty-queue-wrap">
                {settings.startupBehavior === 'restore-prompt' &&
                  previousSession &&
                  !dismissedRestore && (
                    <div className="restore-card">
                      <div className="restore-card-header">
                        <div className="restore-card-title">
                          <History size={15} style={{ color: 'var(--accent)' }} />
                          <span>Restore Previous Session</span>
                        </div>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Start with a clean queue"
                          onClick={() => setDismissedRestore(true)}
                        >
                          <X size={14} />
                        </button>
                      </div>

                      <div className="restore-card-details">
                        <div className="restore-card-file">
                          <span className="restore-card-filename">
                            {previousSession.fileCount} file
                            {previousSession.fileCount === 1 ? '' : 's'}
                            {previousSession.sampleFileNames.length > 0 && (
                              <span className="restore-sample-names">
                                {' — '}
                                {previousSession.sampleFileNames.join(', ')}
                                {previousSession.fileCount > previousSession.sampleFileNames.length
                                  ? `, +${previousSession.fileCount - previousSession.sampleFileNames.length} more`
                                  : ''}
                              </span>
                            )}
                          </span>
                        </div>

                        <div className="restore-card-meta">
                          {previousSession.savedAt && (
                            <span>Last active {formatSavedTimestamp(previousSession.savedAt)}</span>
                          )}
                          {previousSession.totalDuration > 0 && (
                            <span>{formatDurationHuman(previousSession.totalDuration)} audio</span>
                          )}
                          {previousSession.doneCount > 0 && (
                            <span>{previousSession.doneCount} done</span>
                          )}
                          {previousSession.editedCount > 0 && (
                            <span>{previousSession.editedCount} edited</span>
                          )}
                          {previousSession.customVadCount > 0 && (
                            <span>{previousSession.customVadCount} custom VAD</span>
                          )}
                          {previousSession.transcribedCount > 0 && (
                            <span>{previousSession.transcribedCount} transcribed</span>
                          )}
                        </div>

                        {previousSession.missingFileCount > 0 && (
                          <div className="restore-card-warning">
                            <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                            <span>
                              {previousSession.missingFileCount} of {previousSession.fileCount}{' '}
                              source file{previousSession.missingFileCount === 1 ? '' : 's'} not
                              found at original location.
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="restore-card-actions">
                        <button
                          className="btn btn-primary"
                          disabled={restoringSession || previousSession.existingFileCount === 0}
                          onClick={handleRestorePreviousSession}
                        >
                          <RotateCcw size={13} />
                          <span>
                            {restoringSession ? 'Restoring...' : 'Restore Previous Session'}
                          </span>
                        </button>
                        <button className="btn" onClick={() => setDismissedRestore(true)}>
                          Clean Queue
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={handleForgetPreviousSession}
                        >
                          Dismiss &amp; Clear
                        </button>
                      </div>
                    </div>
                  )}

                <div className="empty-dropzone" onClick={() => handlePickFiles('media')}>
                  <Upload size={28} style={{ color: 'var(--accent)', opacity: 0.9 }} />
                  <div className="empty-title">
                    {scanning
                      ? 'Scanning & probing media files...'
                      : 'Drop audio, video, folders, or .ttrim projects here'}
                  </div>
                  <div className="empty-sub">
                    Supports WAV, MP3, M4A, FLAC, OGG, MP4, MKV, MOV, <code>.ttrim</code>, or saved{' '}
                    <code>.tbatch</code> batch projects — subfolders are scanned recursively.
                  </div>
                </div>
              </div>
            ) : (
              <div className="table-wrap" ref={tableWrapRef}>
                <table
                  className={`queue-table ${resizingCol ? 'is-resizing' : ''}`}
                  style={
                    totalCustomTableWidth !== null
                      ? {
                          width: `max(100%, ${totalCustomTableWidth}px)`,
                          minWidth: customMinTableWidth,
                        }
                      : { width: '100%', minWidth: defaultMinTableWidth }
                  }
                >
                  <colgroup>
                    <col style={{ width: SELECT_COLUMN_WIDTH }} />
                    <col style={columnWidths ? { width: columnWidths.source } : undefined} />
                    <col
                      style={{
                        width: columnWidths
                          ? columnWidths.duration
                          : DEFAULT_QUEUE_COLUMN_WIDTHS.duration,
                      }}
                    />
                    <col
                      style={{
                        width: columnWidths
                          ? columnWidths.progress
                          : DEFAULT_QUEUE_COLUMN_WIDTHS.progress,
                      }}
                    />
                    <col
                      style={{
                        width: columnWidths
                          ? columnWidths.status
                          : DEFAULT_QUEUE_COLUMN_WIDTHS.status,
                      }}
                    />
                    <col
                      style={{
                        width: columnWidths
                          ? columnWidths.actions
                          : DEFAULT_QUEUE_COLUMN_WIDTHS.actions,
                      }}
                    />
                    {columnWidths && <col />}
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="th-check">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          disabled={snapshot.running}
                          onChange={(e) => window.batchApi.setAllSelected(e.target.checked)}
                        />
                      </th>
                      <th
                        ref={(el) => {
                          headerRefs.current.source = el;
                        }}
                        className={`sortable-th ${sortState?.field === 'fileName' ? 'sorted' : ''} ${resizingCol === 'source' ? 'resizing' : ''}`}
                        aria-sort={getAriaSort('fileName')}
                      >
                        <button
                          type="button"
                          className="th-sort-btn"
                          onClick={() => handleToggleSort('fileName')}
                          title={getSortTooltip('Source File', 'fileName')}
                        >
                          <span className="th-label">Source File</span>
                          {renderSortIcon('fileName')}
                        </button>
                        <div
                          className="col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize Source File column"
                          title="Drag to resize column (double-click to reset, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'source')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleResetColumnWidth('source', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      <th
                        ref={(el) => {
                          headerRefs.current.duration = el;
                        }}
                        className={`sortable-th ${sortState?.field === 'duration' ? 'sorted' : ''} ${resizingCol === 'duration' ? 'resizing' : ''}`}
                        aria-sort={getAriaSort('duration')}
                      >
                        <button
                          type="button"
                          className="th-sort-btn"
                          onClick={() => handleToggleSort('duration')}
                          title={getSortTooltip('Duration', 'duration')}
                        >
                          <span className="th-label">Duration</span>
                          {renderSortIcon('duration')}
                        </button>
                        <div
                          className="col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize Duration column"
                          title="Drag to resize column (double-click to reset, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'duration')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleResetColumnWidth('duration', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      <th
                        ref={(el) => {
                          headerRefs.current.progress = el;
                        }}
                        className={`sortable-th ${sortState?.field === 'progress' ? 'sorted' : ''} ${resizingCol === 'progress' ? 'resizing' : ''}`}
                        aria-sort={getAriaSort('progress')}
                      >
                        <button
                          type="button"
                          className="th-sort-btn"
                          onClick={() => handleToggleSort('progress')}
                          title={getSortTooltip('Stage / Progress', 'progress')}
                        >
                          <span className="th-label">Stage / Progress</span>
                          {renderSortIcon('progress')}
                        </button>
                        <div
                          className="col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize Stage / Progress column"
                          title="Drag to resize column (double-click to reset, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'progress')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleResetColumnWidth('progress', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      <th
                        ref={(el) => {
                          headerRefs.current.status = el;
                        }}
                        className={`sortable-th ${sortState?.field === 'status' ? 'sorted' : ''} ${resizingCol === 'status' ? 'resizing' : ''}`}
                        aria-sort={getAriaSort('status')}
                      >
                        <button
                          type="button"
                          className="th-sort-btn"
                          onClick={() => handleToggleSort('status')}
                          title={getSortTooltip('Status', 'status')}
                        >
                          <span className="th-label">Status</span>
                          {renderSortIcon('status')}
                        </button>
                        <div
                          className="col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize Status column"
                          title="Drag to resize column (double-click to reset, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'status')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleResetColumnWidth('status', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      <th
                        ref={(el) => {
                          headerRefs.current.actions = el;
                        }}
                        className={`resizable-th th-static th-right ${resizingCol === 'actions' ? 'resizing' : ''}`}
                      >
                        <span className="th-label">Actions</span>
                        <div
                          className="col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize Actions column"
                          title="Drag to resize column (double-click to reset, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'actions')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleResetColumnWidth('actions', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      {columnWidths && <th className="th-spacer" aria-hidden="true" />}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => {
                      const isSel = inspectedItem?.id === item.id;
                      const savedPct =
                        item.trimmedDurationSec !== null && item.durationSec > 0
                          ? Math.round(
                              ((item.durationSec - item.trimmedDurationSec) / item.durationSec) *
                                100
                            )
                          : null;

                      return (
                        <tr
                          key={item.id}
                          className={isSel ? 'selected' : ''}
                          title="Double-click to open in interactive editor"
                          onClick={() => setSelectedItemId(item.id)}
                          onDoubleClick={() => handleOpenInEditor(item.id)}
                        >
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={item.selected}
                              disabled={item.status === 'running'}
                              onChange={(e) =>
                                window.batchApi.setItemSelected(item.id, e.target.checked)
                              }
                            />
                          </td>
                          <td>
                            <div className="file-cell-name">
                              <span title={item.filePath}>{item.fileName}</span>
                              <span className="ext-pill">{item.ext}</span>
                              {item.hasTranscript && (
                                <span
                                  className="badge badge-kept"
                                  title="Transcript cached for editing & export"
                                >
                                  Transcript
                                </span>
                              )}
                              {item.hasCustomVad && (
                                <span
                                  className="badge badge-accent"
                                  title="Custom VAD override pinned for this file"
                                >
                                  Custom VAD
                                </span>
                              )}
                              {item.edited && (
                                <span
                                  className="badge badge-warning"
                                  title="Edited in interactive editor — will be exported on next Run Batch"
                                >
                                  Edited
                                </span>
                              )}
                            </div>
                            <div className="file-cell-dir" title={item.filePath}>
                              {item.relativeDir || item.filePath}
                              {item.manualOverrideCount > 0
                                ? ` · ${item.manualOverrideCount} edit${item.manualOverrideCount === 1 ? '' : 's'}`
                                : ''}
                            </div>
                          </td>
                          <td className="mono nowrap cell-clip">
                            {item.status === 'done' && item.trimmedDurationSec !== null ? (
                              <div>
                                <div className="truncate">
                                  {formatClockTime(item.durationSec)} →{' '}
                                  <strong style={{ color: 'var(--kept)' }}>
                                    {formatClockTime(item.trimmedDurationSec)}
                                  </strong>
                                </div>
                                <div className="micro-sub truncate">
                                  -{savedPct}%
                                  {item.fillersCutCount > 0
                                    ? ` · ${item.fillersCutCount} fillers`
                                    : ''}
                                </div>
                              </div>
                            ) : (
                              <div className="truncate">{formatClockTime(item.durationSec)}</div>
                            )}
                          </td>
                          <td>
                            <div className="stage-row">
                              <span
                                className={`stage-text ${
                                  item.status === 'failed'
                                    ? 'txt-err'
                                    : item.status === 'warning'
                                      ? 'txt-warn'
                                      : ''
                                }`}
                                title={item.stage}
                              >
                                {item.stage}
                              </span>
                              <span className="mono nowrap">{item.percent}%</span>
                            </div>
                            <div className="mini-bar-track">
                              <div
                                className={`mini-bar-fill status-${item.status}`}
                                style={{ width: `${item.percent}%` }}
                              />
                            </div>
                          </td>
                          <td className="cell-clip">
                            <span className={`badge badge-${item.status}`}>
                              {item.status === 'running' && <span className="live-dot" />}
                              {item.status}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                            <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                              <button
                                className="btn btn-sm"
                                title="Open in interactive editor (or double-click row)"
                                disabled={snapshot.running}
                                onClick={() => handleOpenInEditor(item.id)}
                              >
                                <Pencil size={12} />
                                <span>Edit</span>
                              </button>
                              {item.outputs.length > 0 && (
                                <button
                                  className="btn btn-sm"
                                  title="Reveal output in Explorer"
                                  onClick={() => window.batchApi.showInFolder(item.outputs[0])}
                                >
                                  <FolderOpen size={12} />
                                </button>
                              )}
                              <button
                                className="btn btn-sm btn-ghost"
                                title="Remove from queue"
                                disabled={item.status === 'running'}
                                onClick={() => window.batchApi.removeItem(item.id)}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          </td>
                          {columnWidths && <td className="td-spacer" aria-hidden="true" />}
                        </tr>
                      );
                    })}
                    {filteredItems.length === 0 && (
                      <tr>
                        <td
                          colSpan={columnWidths ? 7 : 6}
                          style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
                        >
                          No queue items match the current filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Per-File Inspector */}
          {inspectedItem && (
            <div className="panel-card inspector-card">
              <div className="inspector-header">
                <div className="row-gap" style={{ minWidth: 0 }}>
                  <span className="card-heading-inline">File Inspector</span>
                  <span className="sep">·</span>
                  <strong className="truncate">{inspectedItem.fileName}</strong>
                  <span className={`badge badge-${inspectedItem.status}`}>
                    {inspectedItem.status}
                  </span>
                </div>
                <div className="row-gap">
                  {inspectedItem.hasCustomVad && !snapshot.running && (
                    <button
                      className="btn btn-sm"
                      title="Discard custom VAD override and re-attach to Batch sidebar default"
                      onClick={() =>
                        window.batchApi
                          .resetItemVad(inspectedItem.id, config.vadConfig)
                          .then((next) => {
                            setSnapshot(next);
                            showToast(`Reset ${inspectedItem.fileName} to inherit Batch VAD.`);
                          })
                      }
                    >
                      <RotateCcw size={12} />
                      <span>Reset VAD to Batch</span>
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={snapshot.running}
                    onClick={() => handleOpenInEditor(inspectedItem.id)}
                  >
                    <Pencil size={12} />
                    <span>Open in Editor</span>
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      window.batchApi.showInFolder(
                        inspectedItem.outputs[0] || inspectedItem.filePath
                      )
                    }
                  >
                    <FolderOpen size={12} />
                    <span>Show in Explorer</span>
                  </button>
                </div>
              </div>

              <div className="timeline-legend-row">
                <span>
                  {inspectedItem.timelinePreview
                    ? `Cut map (${inspectedItem.keptSegmentCount ?? 0} kept speech clips${inspectedItem.fillersCutCount ? ` · ${inspectedItem.fillersCutCount} fillers cut` : ''})`
                    : 'Cut map will populate once Silero VAD analysis finishes'}
                </span>
                <div className="row-gap">
                  <span className="leg">
                    <i style={{ background: 'var(--kept)' }} /> Kept
                  </span>
                  <span className="leg">
                    <i style={{ background: 'var(--cut)' }} /> Cut
                  </span>
                  <span className="leg">
                    <i style={{ background: 'var(--warn)' }} /> Filler
                  </span>
                </div>
              </div>

              <MiniTimelineCanvas
                preview={inspectedItem.timelinePreview}
                progressPercent={inspectedItem.percent}
                status={inspectedItem.status}
                theme={settings.theme}
              />

              <div className="inspector-cols">
                <div className="insp-box">
                  <div className="insp-box-title">Generated Outputs</div>
                  {inspectedItem.outputs.length === 0 ? (
                    <div className="muted-note">No outputs written yet.</div>
                  ) : (
                    <div className="output-chips">
                      {inspectedItem.outputs.map((outPath) => {
                        const base = outPath.split(/[\\/]/).pop() || outPath;
                        return (
                          <button
                            key={outPath}
                            className="output-chip"
                            title={outPath}
                            onClick={() => window.batchApi.showInFolder(outPath)}
                          >
                            {base}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="insp-box">
                  <div className="insp-box-title">Pipeline Log & Diagnostics</div>
                  <div className={`insp-log ${inspectedItem.error ? 'txt-err' : ''}`}>
                    {inspectedItem.log}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Opening Editor Loading Overlay */}
      {openingEditor && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <div className="modal-body" style={{ padding: 22 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{openingEditor.fileName}</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {openingEditor.message}
              </div>
              <div className="progress-bar-track">
                <div
                  className="progress-bar-fill"
                  style={{ width: `${openingEditor.percent}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Drag Overlay */}
      {isDragging && (
        <div className="drag-overlay">
          <div className="drag-card">
            <Upload size={32} style={{ color: 'var(--accent)' }} />
            <div>Drop files, folders, or .ttrim projects to add to the batch queue</div>
          </div>
        </div>
      )}

      {/* Modals */}
      {showSettingsModal && (
        <SettingsModal
          settings={settings}
          onClose={() => setShowSettingsModal(false)}
          onSaveApiKey={async (key) => {
            const updated = await window.batchApi.setApiKey(key);
            setSettings(updated);
            refreshModels();
          }}
          onSaveSettings={async (patch) => {
            const updated = await window.batchApi.saveSettings(patch);
            setSettings(updated);
            if (patch.defaultFillerWords) {
              setConfig((prev) => ({ ...prev, fillerWords: patch.defaultFillerWords! }));
            }
            if (patch.startupBehavior === 'restore-prompt') {
              setDismissedRestore(false);
              window.batchApi
                .getPreviousSessionSummary()
                .then((summary) => setPreviousSession(summary))
                .catch(() => {});
            }
            showToast('Settings saved.');
          }}
          onTestOpenRouter={async () => {
            const res = await window.batchApi.listSttModels();
            setModels(res.models);
            setModelsWarning(res.warning ?? null);
            return {
              ok: res.fromLiveCatalog,
              message: res.fromLiveCatalog
                ? `Connected! Loaded ${res.models.length} OpenRouter STT models.`
                : res.warning || 'Could not reach OpenRouter.',
            };
          }}
        />
      )}

      {showCliModal && (
        <CliModal
          config={config}
          sampleInputPath={sampleInputDir}
          onClose={() => setShowCliModal(false)}
        />
      )}

      {/* Toast */}
      {toast && (
        <div className={`toast ${toast.isError ? 'toast-err' : ''}`}>
          {toast.isError && <AlertTriangle size={14} />}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
