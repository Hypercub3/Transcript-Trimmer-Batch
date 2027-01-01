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
  FilePlus,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  History,
  Keyboard,
  Layers,
  Moon,
  Pause,
  Play,
  RefreshCw,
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
  BatchTranscriptExportOptions,
  BUILTIN_VAD_PRESETS,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_FILLER_WORDS,
  EditorSavePatch,
  EditorSessionPayload,
  OpenRouterSttModel,
  PreviousBatchSessionSummary,
  SingleExportPreferences,
  SUPPORTED_STT_LANGUAGES,
  TranscriptExportTiming,
  VAD_SLIDER_SPECS,
  VadConfig,
  VadPreset,
} from '@shared/types';
import {
  formatBatchOutputFileName,
  formatClockTime,
  formatDurationHuman,
  getEnabledTranscriptFormats,
  vadConfigsEqual,
} from '@shared/timelineEngine';
import {
  clampColumnWidth,
  DEFAULT_QUEUE_COLUMN_WIDTHS,
  extractContentMatchSnippet,
  filterQueueItems,
  nextSortState,
  QueueColumnWidths,
  QueueFilterTab,
  QueueSortField,
  QueueSortState,
  RESIZABLE_COLUMN_IDS,
  ResizableColumnId,
  sanitizeColumnWidths,
  sanitizeSortState,
  sortQueueItems,
} from '@shared/queueTable';
import { MiniTimelineCanvas } from './components/MiniTimelineCanvas';
import { QueueContextMenu } from './components/QueueContextMenu';
import { BatchPhraseCutModal } from './components/BatchPhraseCutModal';
import { BatchExportModal } from './components/BatchExportModal';
import { SettingsModal } from './components/SettingsModal';
import { CliModal } from './components/CliModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { ConfirmDialogState, ConfirmModal } from './components/ConfirmModal';
import { FileEditorView } from './components/FileEditorView';
import { RecentProjectsDropdown } from './components/RecentProjectsDropdown';
import { RenameFileModal } from './components/RenameFileModal';

type QueueFilter = QueueFilterTab;

const QUEUE_SORT_STORAGE_KEY = 'ttrim-batch.queueSort.v1';
const QUEUE_COL_WIDTHS_STORAGE_KEY = 'ttrim-batch.queueColWidths.v1';
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'ttrim-batch.sidebarCollapsed.v1';

interface SidebarCollapsedState {
  vad: boolean;
  stt: boolean;
  output: boolean;
}

function loadSidebarCollapsed(): SidebarCollapsedState {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarCollapsedState>;
      return {
        vad: Boolean(parsed.vad),
        stt: Boolean(parsed.stt),
        output: Boolean(parsed.output),
      };
    }
  } catch {
    // ignore storage errors
  }
  return { vad: false, stt: true, output: false };
}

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
    autoAnalyzeVadOnAdd: false,
    recentProjects: [],
  });

  // Startup previous-session restore prompt state
  const [previousSession, setPreviousSession] = useState<PreviousBatchSessionSummary | null>(null);
  const [dismissedRestore, setDismissedRestore] = useState(false);
  const [restoringSession, setRestoringSession] = useState(false);
  const [batchProjectPath, setBatchProjectPath] = useState<string | null>(null);
  const [projectDirty, setProjectDirty] = useState(false);
  const latestConfigRef = useRef<BatchJobConfig | null>(null);
  const latestBatchProjectPathRef = useRef<string | null>(null);
  const hasItemsRef = useRef(false);
  const sessionDirtyVersionRef = useRef(0);
  const sessionSavedVersionRef = useRef(0);
  const skipNextAutosaveRef = useRef(false);
  const skipNextDirtyMarkRef = useRef(false);
  const recomputeTimerRef = useRef<number | null>(null);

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

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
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
  });
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const [showVadTune, setShowVadTune] = useState(false);
  const [savingPresetName, setSavingPresetName] = useState('');
  const [showSavePreset, setShowSavePreset] = useState(false);
  const [editingProjectFillers, setEditingProjectFillers] = useState(false);
  const [projectFillerInput, setProjectFillerInput] = useState('');
  const [customLangMode, setCustomLangMode] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<SidebarCollapsedState>(() =>
    loadSidebarCollapsed()
  );
  const [phraseCutItems, setPhraseCutItems] = useState<BatchFileItem[] | null>(null);
  const [exportModalState, setExportModalState] = useState<{
    items: BatchFileItem[];
    initialTranscriptsOnly?: boolean;
  } | null>(null);
  const [renameModalItem, setRenameModalItem] = useState<BatchFileItem | null>(null);
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);
  const [auditionState, setAuditionState] = useState<{
    itemId: string;
    playing: boolean;
    loading: boolean;
    currentTime: number;
    duration: number;
  } | null>(null);

  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showCliModal, setShowCliModal] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [shortcutsQuery, setShortcutsQuery] = useState('');
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [activeEditorSession, setActiveEditorSession] = useState<EditorSessionPayload | null>(null);
  const [openingEditor, setOpeningEditor] = useState<{
    fileName: string;
    percent: number;
    message: string;
  } | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    isError?: boolean;
    action?: { label: string; onClick: () => void };
  } | null>(null);

  const showToast = useCallback(
    (message: string, isError = false, action?: { label: string; onClick: () => void }) => {
      setToast({ message, isError, action });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.action ? 6500 : 4200);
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
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, JSON.stringify(sidebarCollapsed));
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  const toggleSidebarSection = useCallback((section: keyof SidebarCollapsedState) => {
    setSidebarCollapsed((prev) => ({ ...prev, [section]: !prev[section] }));
  }, []);

  const stopAudition = useCallback(() => {
    const audio = auditionAudioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setAuditionState(null);
  }, []);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      if (recomputeTimerRef.current) {
        window.clearTimeout(recomputeTimerRef.current);
      }
      if (auditionAudioRef.current) {
        auditionAudioRef.current.pause();
      }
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

      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.closest('.queue-table thead')) {
        activeEl.blur();
      }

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

  const handleAutoFitColumnWidth = useCallback(
    (colId: ResizableColumnId, resetAll = false) => {
      if (resetAll) {
        setColumnWidths(null);
        return;
      }

      const wrap = tableWrapRef.current;
      const table = wrap?.querySelector('table.queue-table');
      const colIndex = RESIZABLE_COLUMN_IDS.indexOf(colId);
      if (!wrap || !table || colIndex < 0) return;

      const probeTable = document.createElement('table');
      probeTable.className = 'queue-table queue-table-measure';
      const probeThead = document.createElement('thead');
      const probeHeadRow = document.createElement('tr');
      const th = table.querySelectorAll('thead tr th')[colIndex];
      if (th) {
        probeHeadRow.appendChild(th.cloneNode(true));
      }
      probeThead.appendChild(probeHeadRow);
      probeTable.appendChild(probeThead);

      const probeTbody = document.createElement('tbody');
      const rows = table.querySelectorAll('tbody tr');
      const maxRowsToMeasure = Math.min(rows.length, 250);
      for (let i = 0; i < maxRowsToMeasure; i++) {
        const cell = rows[i].children[colIndex] as HTMLElement | undefined;
        if (!cell || cell.hasAttribute('colspan')) continue;
        const tr = document.createElement('tr');
        tr.appendChild(cell.cloneNode(true));
        probeTbody.appendChild(tr);
      }
      probeTable.appendChild(probeTbody);

      let measuredWidth = DEFAULT_QUEUE_COLUMN_WIDTHS[colId];
      wrap.appendChild(probeTable);
      try {
        const rectWidth = probeTable.getBoundingClientRect().width;
        if (rectWidth > 0) {
          measuredWidth = Math.ceil(rectWidth) + 8;
        }
      } finally {
        probeTable.remove();
      }

      const nextWidth = clampColumnWidth(colId, measuredWidth);
      setColumnWidths((prev) => ({
        ...(prev ?? DEFAULT_QUEUE_COLUMN_WIDTHS),
        [colId]: nextWidth,
      }));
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
        setSelectedIds([snap.items[0].id]);
        setSelectionAnchorId(snap.items[0].id);
        setActiveItemId(snap.items[0].id);
      }
      setConfig((prev) => ({
        ...prev,
        ...(s.lastBatchConfig ?? {}),
        workflowMode: 'trim-export',
        transcriptsOnly: Boolean(s.lastBatchConfig?.transcriptsOnly),
        transcriptTiming:
          s.lastBatchConfig?.transcriptTiming === 'original' ? 'original' : 'retimed',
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
      const validIds = new Set(nextSnap.items.map((i) => i.id));
      setSelectedIds((cur) => {
        const kept = cur.filter((id) => validIds.has(id));
        if (kept.length > 0) return kept;
        return nextSnap.items[0] ? [nextSnap.items[0].id] : [];
      });
      setActiveItemId((cur) => {
        if (cur && validIds.has(cur)) return cur;
        return nextSnap.items[0]?.id ?? null;
      });
      setSelectionAnchorId((cur) => (cur && validIds.has(cur) ? cur : nextSnap.items[0]?.id ?? null));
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
      skipNextDirtyMarkRef.current = true;
      setSnapshot(restored.snapshot);
      setConfig((prev) => ({
        ...prev,
        ...restored.config,
        workflowMode: 'trim-export',
        transcriptsOnly: Boolean(restored.config.transcriptsOnly),
        transcriptTiming:
          restored.config.transcriptTiming === 'original' ? 'original' : 'retimed',
        vadConfig: { ...prev.vadConfig, ...restored.config.vadConfig },
        transcribeOptions: { ...prev.transcribeOptions, ...restored.config.transcribeOptions },
        exportTranscripts: { ...prev.exportTranscripts, ...restored.config.exportTranscripts },
        fillerWords: restored.config.fillerWords?.length
          ? restored.config.fillerWords
          : prev.fillerWords,
      }));
      if (restored.snapshot.items.length > 0) {
        const firstId = restored.snapshot.items[0].id;
        setSelectedIds([firstId]);
        setSelectionAnchorId(firstId);
        setActiveItemId(firstId);
      }
      setDismissedRestore(true);
      setBatchProjectPath(restored.projectPath ?? null);
      setProjectDirty(false);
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

    const doClear = async () => {
      setActiveEditorSession(null);
      const nextSnap = await window.batchApi.clearAll();
      setSnapshot(nextSnap);
      setSelectedIds([]);
      setSelectionAnchorId(null);
      setActiveItemId(null);
      setContextMenu(null);
      setBatchProjectPath(null);
      setProjectDirty(false);
      setDismissedRestore(true);
      setFilter('all');
      setSearchQuery('');
      showToast('Started a new empty batch project.');
    };

    if (snapshot.items.length > 0) {
      const editedCount = snapshot.items.filter(
        (i) => i.edited || i.hasCustomVad || i.hasTranscript || i.manualOverrideCount > 0
      ).length;
      setConfirmDialog({
        title: 'Start New Batch Project?',
        message:
          `This will clear ${snapshot.items.length} file${snapshot.items.length === 1 ? '' : 's'} from the queue` +
          (editedCount > 0
            ? ` (including ${editedCount} with cached transcripts, custom VAD, or manual edits)`
            : '') +
          (batchProjectPath && projectDirty ? ' and discard unsaved changes to the current .tbatch project.' : '.'),
        confirmLabel: 'Clear Queue',
        danger: true,
        onConfirm: doClear,
      });
      return;
    }

    await doClear();
  }, [batchProjectPath, projectDirty, showToast, snapshot.items, snapshot.running]);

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
        const res = await window.batchApi.saveBatchProject(targetPath, config);
        skipNextDirtyMarkRef.current = true;
        setBatchProjectPath(res.filePath);
        setProjectDirty(false);
        setSettings((prev) => ({ ...prev, recentProjects: res.recentProjects }));
        showToast(
          `Saved batch project "${res.projectName}.tbatch" (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}, settings & edits).`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [batchProjectPath, config, showToast, snapshot.items.length]
  );

  const handleRemoveRecentProject = useCallback(
    async (filePath: string) => {
      try {
        const nextList = await window.batchApi.removeRecentProject(filePath);
        setSettings((prev) => ({ ...prev, recentProjects: nextList }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [showToast]
  );

  const handleClearRecentProjects = useCallback(async () => {
    try {
      const nextList = await window.batchApi.clearRecentProjects();
      setSettings((prev) => ({ ...prev, recentProjects: nextList }));
      showToast('Cleared recent projects list.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [showToast]);

  const loadBatchProjectNow = useCallback(
    async (filePath: string) => {
      try {
        const loaded = await window.batchApi.loadBatchProject(filePath);
        skipNextAutosaveRef.current = true;
        skipNextDirtyMarkRef.current = true;
        setActiveEditorSession(null);
        setSnapshot(loaded.snapshot);
        setConfig((prev) => ({
          ...prev,
          ...loaded.config,
          workflowMode: 'trim-export',
          transcriptsOnly: Boolean(loaded.config.transcriptsOnly),
          transcriptTiming:
            loaded.config.transcriptTiming === 'original' ? 'original' : 'retimed',
          vadConfig: { ...prev.vadConfig, ...loaded.config.vadConfig },
          transcribeOptions: { ...prev.transcribeOptions, ...loaded.config.transcribeOptions },
          exportTranscripts: { ...prev.exportTranscripts, ...loaded.config.exportTranscripts },
          fillerWords: loaded.config.fillerWords?.length
            ? loaded.config.fillerWords
            : prev.fillerWords,
        }));
        setBatchProjectPath(loaded.filePath);
        setProjectDirty(false);
        setDismissedRestore(true);
        setSettings((prev) => ({ ...prev, recentProjects: loaded.recentProjects }));
        if (loaded.snapshot.items.length > 0) {
          const firstId = loaded.snapshot.items[0].id;
          setSelectedIds([firstId]);
          setSelectionAnchorId(firstId);
          setActiveItemId(firstId);
        }
        const count = loaded.snapshot.items.length;
        showToast(
          loaded.missingCount > 0
            ? `Opened "${loaded.projectName}" (${count} files; ${loaded.missingCount} source file${loaded.missingCount === 1 ? '' : 's'} missing).`
            : `Opened batch project "${loaded.projectName}" (${count} file${count === 1 ? '' : 's'}).`
        );
      } catch (err) {
        skipNextAutosaveRef.current = false;
        skipNextDirtyMarkRef.current = false;
        const message = err instanceof Error ? err.message : String(err);
        if (/not found|ENOENT/i.test(message)) {
          showToast(message, true, {
            label: 'Remove from Recent',
            onClick: () => {
              void handleRemoveRecentProject(filePath);
            },
          });
        } else {
          showToast(message, true);
        }
      }
    },
    [handleRemoveRecentProject, showToast]
  );

  const handleOpenBatchProjectFromPath = useCallback(
    async (filePath: string, skipConfirm = false) => {
      if (snapshot.running) {
        showToast('Pause or finish the active batch before opening a project.', true);
        return;
      }
      const hasWorkToReplace =
        !skipConfirm &&
        snapshot.items.length > 0 &&
        (projectDirty ||
          snapshot.items.some((i) => i.edited || i.hasCustomVad || i.hasTranscript));
      if (hasWorkToReplace) {
        const projName = filePath.split(/[\\/]/).pop() || filePath;
        setConfirmDialog({
          title: 'Replace Current Queue?',
          message: `Opening "${projName}" will replace your current queue of ${snapshot.items.length} file${snapshot.items.length === 1 ? '' : 's'}. Save your current project first if you want to keep it.`,
          confirmLabel: 'Open Project',
          onConfirm: () => loadBatchProjectNow(filePath),
        });
        return;
      }
      await loadBatchProjectNow(filePath);
    },
    [loadBatchProjectNow, projectDirty, showToast, snapshot.items, snapshot.running]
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
      handleOpenBatchProjectFromPath(filePath, true);
    });
  }, [handleOpenBatchProjectFromPath]);

  // Track unsaved edits when a .tbatch project is open
  useEffect(() => {
    if (!batchProjectPath || snapshot.running) return;
    if (skipNextDirtyMarkRef.current) {
      skipNextDirtyMarkRef.current = false;
      return;
    }
    setProjectDirty(true);
  }, [batchProjectPath, config, snapshot.items, snapshot.running]);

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
        setSelectedIds([itemId]);
        setSelectionAnchorId(itemId);
        setActiveItemId(itemId);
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

  const handleRenameItem = useCallback(
    async (itemId: string, newName: string) => {
      if (auditionState?.itemId === itemId) {
        stopAudition();
      }
      const res = await window.batchApi.renameItem(itemId, newName);
      setSnapshot(res.snapshot);
      setActiveEditorSession((prev) => {
        if (!prev || prev.itemId !== itemId) return prev;
        if (res.item.isProject) {
          return {
            ...prev,
            projectPath: res.newPath,
          };
        }
        const playbackWasSource =
          prev.media.playbackFilePath.toLowerCase() === res.oldPath.toLowerCase();
        return {
          ...prev,
          sourceFilePath: res.newPath,
          media: {
            ...prev.media,
            filePath: res.newPath,
            fileName: res.item.fileName,
            playbackFilePath: playbackWasSource ? res.newPath : prev.media.playbackFilePath,
          },
        };
      });
      if (res.oldPath !== res.newPath) {
        showToast(`Renamed to "${res.item.fileName}".`);
      }
    },
    [auditionState?.itemId, showToast, stopAudition]
  );

  const handleApplyVadFromEditor = useCallback(
    async (nextVad: VadConfig) => {
      const matched = allPresets.find((p) => vadConfigsEqual(p.config, nextVad));
      setConfig((prev) => ({
        ...prev,
        vadPresetId: matched?.id ?? 'custom',
        vadConfig: { ...nextVad },
      }));
      const nextSnap = await window.batchApi.recomputeInherited(nextVad);
      setSnapshot(nextSnap);
    },
    [allPresets]
  );

  // Add paths helper
  const handleAddPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setScanning(true);
      try {
        const res = await window.batchApi.addPaths(paths);
        setSnapshot(res.snapshot);
        if (res.snapshot.items.length > 0 && selectedIds.length === 0) {
          const firstId = res.snapshot.items[0].id;
          setSelectedIds([firstId]);
          setSelectionAnchorId(firstId);
          setActiveItemId(firstId);
        }
        if (res.addedCount === 0) {
          showToast('No new supported audio, video, or .ttrim files found.');
        } else {
          const addedUnanalyzedIds = res.addedIds.filter((id) => {
            const item = res.snapshot.items.find((i) => i.id === id);
            return Boolean(item && !item.cachedVad);
          });
          if (settings.autoAnalyzeVadOnAdd && !snapshot.running && addedUnanalyzedIds.length > 0) {
            showToast(
              `Added ${res.addedCount} file${res.addedCount === 1 ? '' : 's'} — running Silero VAD preview...`
            );
            void window.batchApi
              .analyzeVad(config, { itemIds: addedUnanalyzedIds })
              .catch((err) => showToast(err instanceof Error ? err.message : String(err), true));
          } else {
            showToast(`Added ${res.addedCount} file${res.addedCount === 1 ? '' : 's'} to queue.`);
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      } finally {
        setScanning(false);
      }
    },
    [config, selectedIds.length, settings.autoAnalyzeVadOnAdd, showToast, snapshot.running]
  );

  const handlePickFiles = useCallback(
    async (kind: 'media' | 'projects' | 'all') => {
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

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedItems = useMemo(
    () => snapshot.items.filter((i) => selectedIdSet.has(i.id)),
    [snapshot.items, selectedIdSet]
  );
  const isMultiSelect = selectedItems.length > 1;
  const actionTargetItems = isMultiSelect ? selectedItems : snapshot.items;

  const handleRunBatch = useCallback(
    async (explicitItems?: BatchFileItem[]) => {
      if (snapshot.running && snapshot.paused) {
        await window.batchApi.resumeBatch();
        return;
      }
      if (snapshot.running) return;

      const targets = explicitItems ?? actionTargetItems;
      if (targets.length === 0) {
        showToast('Add at least one file to process.', true);
        return;
      }

      const pendingTargets = targets.filter(
        (i) => i.status === 'queued' || i.status === 'failed' || i.status === 'cancelled'
      );
      const shouldRerunCompleted = pendingTargets.length === 0;

      if (config.transcriptsOnly) {
        if (getEnabledTranscriptFormats(config.exportTranscripts).length === 0) {
          showToast(
            'Select at least one transcript format (TXT, SRT, VTT, or JSON) in Output & Execution.',
            true
          );
          return;
        }
        if (!config.transcribeEnabled && targets.every((i) => !i.hasTranscript)) {
          showToast(
            'No targeted files have transcripts yet. Click Transcribe first or enable "Auto in Batch" under OpenRouter STT.',
            true
          );
          return;
        }
      }

      if (
        config.transcribeEnabled &&
        !settings.hasApiKey &&
        targets.some((i) => !i.isProject && !i.hasTranscript)
      ) {
        showToast(
          'OpenRouter API key required when transcription is enabled. Opening Settings...',
          true
        );
        setShowSettingsModal(true);
        return;
      }

      if (shouldRerunCompleted) {
        showToast(
          `Re-running ${targets.length} file${targets.length === 1 ? '' : 's'} with current settings...`
        );
      }

      try {
        await window.batchApi.startBatch(config, {
          rerunCompleted: shouldRerunCompleted,
          itemIds: targets.map((i) => i.id),
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [actionTargetItems, config, settings.hasApiKey, showToast, snapshot.paused, snapshot.running]
  );

  const handleTranscribeAll = useCallback(
    async (explicitItems?: BatchFileItem[], opts?: { force?: boolean }) => {
      if (snapshot.running) return;
      const targets = explicitItems ?? actionTargetItems;
      if (targets.length === 0) return;

      const untranscribed = targets.filter((i) => !i.hasTranscript);
      const effectiveForce = Boolean(opts?.force) || untranscribed.length === 0;
      const runTargets = effectiveForce ? targets : untranscribed;
      if (runTargets.length === 0) return;

      if (!settings.hasApiKey) {
        showToast('Add your OpenRouter API key in Settings to transcribe.', true);
        setShowSettingsModal(true);
        return;
      }

      const executeTranscribe = async () => {
        try {
          await window.batchApi.transcribeAll(
            {
              ...config,
              transcribeEnabled: true,
            },
            { itemIds: runTargets.map((i) => i.id), force: effectiveForce }
          );
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), true);
        }
      };

      const alreadyTranscribedCount = runTargets.filter((i) => i.hasTranscript).length;
      if (effectiveForce && alreadyTranscribedCount > 0) {
        const selectedModel = models.find((m) => m.id === config.transcribeOptions.model);
        const modelLabel = selectedModel?.name ?? config.transcribeOptions.model;
        const ratePerMin = selectedModel?.pricingPerMinuteUsd ?? null;
        const totalSec = runTargets.reduce((acc, i) => acc + i.durationSec, 0);
        const estCostText =
          ratePerMin !== null && totalSec > 0
            ? ` (~$${((totalSec / 60) * ratePerMin).toFixed(2)} est.)`
            : '';
        const wordEditCount = runTargets.reduce((acc, i) => acc + i.wordEditCount, 0);
        const fileWord = runTargets.length === 1 ? 'file' : 'files';
        setConfirmDialog({
          title: `Re-transcribe ${runTargets.length === 1 ? 'File' : `${runTargets.length} Files`}?`,
          message:
            `Re-transcribe ${runTargets.length} ${fileWord} using ${modelLabel}${estCostText}? ` +
            `Existing cached transcripts` +
            (wordEditCount > 0 ? `, ${wordEditCount} word typo fix${wordEditCount === 1 ? '' : 'es'},` : '') +
            ` and auto-cut filler overrides will be replaced. Silero VAD cache and manual timeline cuts are preserved.`,
          confirmLabel: 'Re-transcribe',
          onConfirm: executeTranscribe,
        });
        return;
      }

      await executeTranscribe();
    },
    [actionTargetItems, config, models, settings.hasApiKey, showToast, snapshot.running]
  );

  const handleRemoveItems = useCallback(
    (targetItems: BatchFileItem[]) => {
      if (snapshot.running) return;
      const removable = targetItems.filter((i) => i.status !== 'running');
      if (removable.length === 0) return;

      const needsConfirm =
        removable.length > 1 ||
        removable.some(
          (i) => i.edited || i.hasCustomVad || i.hasTranscript || i.manualOverrideCount > 0
        );

      const doRemove = async () => {
        const next = await window.batchApi.removeItems(removable.map((i) => i.id));
        setSnapshot(next);
        if (next.items.length === 0) {
          setBatchProjectPath(null);
          setProjectDirty(false);
        }
      };

      if (!needsConfirm) {
        void doRemove();
        return;
      }

      setConfirmDialog({
        title: `Remove ${removable.length} File${removable.length === 1 ? '' : 's'} from Queue?`,
        message: `Remove ${removable.length} selected item${removable.length === 1 ? '' : 's'} from the queue (source files on disk are not deleted, but cached transcripts and unsaved edits for removed items will be discarded).`,
        confirmLabel: `Remove ${removable.length} File${removable.length === 1 ? '' : 's'}`,
        danger: true,
        onConfirm: doRemove,
      });
    },
    [snapshot.running]
  );

  const handleApplyVadPresetToItems = useCallback(
    async (targetItems: BatchFileItem[], preset: VadPreset) => {
      if (snapshot.running || targetItems.length === 0) return;
      const next = await window.batchApi.applyCustomVad(
        targetItems.map((i) => i.id),
        preset.config,
        preset.name
      );
      setSnapshot(next);
      showToast(
        `Applied "${preset.name}" Custom VAD to ${targetItems.length} file${targetItems.length === 1 ? '' : 's'}.`
      );
    },
    [showToast, snapshot.running]
  );

  const handleResetVadToBatchItems = useCallback(
    async (targetItems: BatchFileItem[]) => {
      if (snapshot.running) return;
      const withCustom = targetItems.filter((i) => i.hasCustomVad);
      if (withCustom.length === 0) return;
      const next = await window.batchApi.resetItemsVad(
        withCustom.map((i) => i.id),
        config.vadConfig
      );
      setSnapshot(next);
      showToast(
        `Reset ${withCustom.length} file${withCustom.length === 1 ? '' : 's'} to inherit Batch VAD.`
      );
    },
    [config.vadConfig, showToast, snapshot.running]
  );

  const handleClearManualOverrides = useCallback(
    async (targetItems: BatchFileItem[]) => {
      if (snapshot.running) return;
      const withOverrides = targetItems.filter((i) => i.manualOverrideCount > 0);
      if (withOverrides.length === 0) return;
      const res = await window.batchApi.clearManualOverrides(
        withOverrides.map((i) => i.id),
        config.vadConfig
      );
      setSnapshot(res.snapshot);
      if (res.filesUpdated > 0) {
        showToast(
          `Cleared ${res.overridesCleared} manual override${res.overridesCleared === 1 ? '' : 's'} across ${res.filesUpdated} file${res.filesUpdated === 1 ? '' : 's'}.`
        );
      }
    },
    [config.vadConfig, showToast, snapshot.running]
  );

  const handleAnalyzeVad = useCallback(
    async (explicitItems: BatchFileItem[]) => {
      if (snapshot.running || explicitItems.length === 0) return;
      try {
        await window.batchApi.analyzeVad(config, {
          itemIds: explicitItems.map((i) => i.id),
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [config, showToast, snapshot.running]
  );

  const handleApplyFillerCuts = useCallback(
    async (targetItems: BatchFileItem[]) => {
      if (snapshot.running || targetItems.length === 0) return;
      const res = await window.batchApi.applyFillerCuts(
        targetItems.map((i) => i.id),
        config.fillerWords,
        config.vadConfig
      );
      setSnapshot(res.snapshot);
      if (res.filesUpdated === 0) {
        showToast('No matching filler words found in the selected transcripts.');
      } else {
        showToast(
          `Cut ${res.wordsCut} filler word${res.wordsCut === 1 ? '' : 's'} across ${res.filesUpdated} file${res.filesUpdated === 1 ? '' : 's'}.`
        );
      }
    },
    [config.fillerWords, config.vadConfig, showToast, snapshot.running]
  );

  const handleCutPhraseInItems = useCallback(
    async (targetItems: BatchFileItem[], phrase: string) => {
      if (snapshot.running || targetItems.length === 0) return;
      const res = await window.batchApi.cutPhrase(
        targetItems.map((i) => i.id),
        phrase,
        config.vadConfig
      );
      setSnapshot(res.snapshot);
      if (res.filesUpdated === 0) {
        showToast(`No uncut occurrences of "${phrase}" found.`);
      } else {
        showToast(
          `Cut ${res.wordsCut} occurrence${res.wordsCut === 1 ? '' : 's'} of "${phrase}" across ${res.filesUpdated} file${res.filesUpdated === 1 ? '' : 's'}.`
        );
      }
    },
    [config.vadConfig, showToast, snapshot.running]
  );

  const handleExportSelectedBatch = useCallback(
    async (targetItems: BatchFileItem[], overrideConfig: BatchJobConfig) => {
      if (snapshot.running || targetItems.length === 0) return;

      if (
        overrideConfig.transcribeEnabled &&
        !settings.hasApiKey &&
        targetItems.some((i) => !i.isProject && !i.hasTranscript)
      ) {
        showToast(
          'OpenRouter API key required when transcription is enabled. Opening Settings...',
          true
        );
        setShowSettingsModal(true);
        return;
      }

      try {
        await window.batchApi.startBatch(overrideConfig, {
          rerunCompleted: true,
          itemIds: targetItems.map((i) => i.id),
          persistConfig: false,
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    },
    [settings.hasApiKey, showToast, snapshot.running]
  );

  const handleExportBatchTranscripts = useCallback(
    async (
      targetItems: BatchFileItem[],
      options: Omit<BatchTranscriptExportOptions, 'batchVadConfig'>
    ) => {
      if (snapshot.running || targetItems.length === 0) return;
      const res = await window.batchApi.exportBatchTranscripts(
        targetItems.map((i) => i.id),
        {
          ...options,
          batchVadConfig: config.vadConfig,
        }
      );
      setSnapshot(res.snapshot);

      const firstWritten = res.writtenPaths[0];
      if (res.filesExported === 0) {
        if (res.filesSkipped > 0) {
          showToast(
            `Skipped ${res.filesSkipped} file${res.filesSkipped === 1 ? '' : 's'} (transcript files already exist).`
          );
        } else if (res.filesEmptySpeech > 0) {
          showToast(
            `Skipped ${res.filesEmptySpeech} file${res.filesEmptySpeech === 1 ? '' : 's'} with 0s kept speech. Switch to Original Timeline to export uncut transcripts.`,
            true
          );
        } else {
          showToast('No transcribed files found to export.', true);
        }
        return;
      }

      const notes: string[] = [];
      if (res.filesSkipped > 0) notes.push(`${res.filesSkipped} skipped`);
      if (res.filesMissingTranscript > 0) notes.push(`${res.filesMissingTranscript} untranscribed`);
      if (res.filesEmptySpeech > 0) notes.push(`${res.filesEmptySpeech} empty`);
      const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      const msg =
        res.writtenPaths.length === 1
          ? `Exported ${firstWritten.split(/[\\/]/).pop() || firstWritten}${suffix}.`
          : `Exported ${res.writtenPaths.length} transcript files for ${res.filesExported} recording${res.filesExported === 1 ? '' : 's'}${suffix}.`;

      showToast(
        msg,
        false,
        firstWritten
          ? {
              label: 'Show in Explorer',
              onClick: () => {
                window.batchApi.showInFolder(firstWritten).then((openRes) => {
                  if (!openRes.opened && openRes.error) showToast(openRes.error, true);
                });
              },
            }
          : undefined
      );
    },
    [config.vadConfig, showToast, snapshot.running]
  );

  const handleToggleAudition = useCallback(
    async (item: BatchFileItem) => {
      const audio = auditionAudioRef.current;
      if (!audio) return;

      if (auditionState && auditionState.itemId === item.id) {
        if (auditionState.loading) return;
        if (auditionState.playing) {
          audio.pause();
          setAuditionState((prev) => (prev ? { ...prev, playing: false } : null));
        } else {
          try {
            await audio.play();
            setAuditionState((prev) => (prev ? { ...prev, playing: true } : null));
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to play audio.', true);
          }
        }
        return;
      }

      audio.pause();
      setAuditionState({
        itemId: item.id,
        playing: false,
        loading: true,
        currentTime: 0,
        duration: item.durationSec,
      });

      try {
        const res = await window.batchApi.getAuditionUrl(item.id);
        audio.src = res.url;
        audio.currentTime = 0;
        await audio.play();
        setAuditionState({
          itemId: item.id,
          playing: true,
          loading: false,
          currentTime: 0,
          duration: res.durationSec || item.durationSec,
        });
      } catch (err) {
        setAuditionState(null);
        showToast(err instanceof Error ? err.message : 'Unable to preview audio.', true);
      }
    },
    [auditionState, showToast]
  );

  const handleResetStatusItems = useCallback(
    async (targetItems: BatchFileItem[]) => {
      if (snapshot.running || targetItems.length === 0) return;
      const res = await window.batchApi.resetItems(targetItems.map((i) => i.id));
      setSnapshot(res.snapshot);
      if (res.count > 0) {
        showToast(
          `Reset ${res.count} file${res.count === 1 ? '' : 's'} back to Queued.`
        );
      }
    },
    [showToast, snapshot.running]
  );

  const handleRetryFailed = useCallback(async () => {
    const res = await window.batchApi.resetFailed();
    if (res.count === 0) return;
    showToast(`Re-queued ${res.count} failed item${res.count === 1 ? '' : 's'} (VAD cache preserved).`);
    try {
      await window.batchApi.startBatch(config);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [config, showToast]);

  // Menu shortcuts from Electron main process
  useEffect(() => {
    return window.batchApi.onMenuAction((action) => {
      switch (action) {
        case 'new-batch-project':
          handleNewBatchProject();
          break;
        case 'add-files':
          if (!activeEditorSession) handlePickFiles('all');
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
        case 'rename-file':
          if (
            !activeEditorSession &&
            !snapshot.running &&
            selectedItems.length === 1 &&
            selectedItems[0].status !== 'running'
          ) {
            setRenameModalItem(selectedItems[0]);
          }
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
        case 'shortcuts':
          setShowShortcutsModal((v) => !v);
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
    selectedItems,
    settings.theme,
    snapshot.running,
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
        if (paths.length > 1) {
          showToast(
            'Opening dropped .tbatch project — drop extra media files afterward to add them to this project.'
          );
        }
        await handleOpenBatchProjectFromPath(batchProj);
        return;
      }
      await handleAddPaths(paths);
    },
    [handleAddPaths, handleOpenBatchProjectFromPath, showToast]
  );

  // Derived metrics & preflight estimates
  const stats = useMemo(() => {
    const items = snapshot.items;
    const targets = actionTargetItems;
    const totalDur = targets.reduce((acc, i) => acc + i.durationSec, 0);
    const done = items.filter((i) => i.status === 'done');
    const skipped = items.filter((i) => i.status === 'skipped');
    const warnings = items.filter((i) => i.status === 'warning');
    const failed = items.filter((i) => i.status === 'failed' || i.status === 'cancelled');

    const origDone = done.reduce((acc, i) => acc + i.durationSec, 0);
    const trimmedDone = done.reduce((acc, i) => acc + (i.trimmedDurationSec ?? i.durationSec), 0);
    const savedSec = Math.max(0, origDone - trimmedDone);
    const savedPct = origDone > 0 ? Math.round((savedSec / origDone) * 100) : 0;

    const avgPct =
      items.length > 0
        ? Math.round(items.reduce((acc, i) => acc + i.percent, 0) / items.length)
        : 0;

    const selectedModel = models.find((m) => m.id === config.transcribeOptions.model);
    const ratePerMin = selectedModel?.pricingPerMinuteUsd ?? null;
    const untranscribedTargets = targets.filter((i) => !i.isProject && !i.hasTranscript);
    const billableSec = untranscribedTargets.reduce((acc, i) => acc + i.durationSec, 0);
    const transcribeAllEstCost =
      ratePerMin !== null && billableSec > 0 ? (billableSec / 60) * ratePerMin : null;
    const retranscribeAllEstCost =
      ratePerMin !== null && totalDur > 0 ? (totalDur / 60) * ratePerMin : null;
    const estCost =
      config.transcribeEnabled && ratePerMin !== null
        ? (billableSec / 60) * ratePerMin
        : null;

    const untranscribedTargetCount = targets.filter((i) => !i.hasTranscript).length;
    const pendingTargetCount = targets.filter(
      (i) => i.status === 'queued' || i.status === 'failed' || i.status === 'cancelled'
    ).length;
    const completedTargetCount = targets.length - pendingTargetCount;

    // Selection-specific summary (used for multi-selection inspector & context menu cost)
    const selTotalDur = selectedItems.reduce((acc, i) => acc + i.durationSec, 0);
    const selPreviewed = selectedItems.filter((i) => i.trimmedDurationSec !== null);
    const selOrigPreviewed = selPreviewed.reduce((acc, i) => acc + i.durationSec, 0);
    const selTrimmedPreviewed = selPreviewed.reduce(
      (acc, i) => acc + (i.trimmedDurationSec ?? i.durationSec),
      0
    );
    const selSavedSec = Math.max(0, selOrigPreviewed - selTrimmedPreviewed);
    const selSavedPct =
      selOrigPreviewed > 0 ? Math.round((selSavedSec / selOrigPreviewed) * 100) : 0;
    const selTranscribedCount = selectedItems.filter((i) => i.hasTranscript).length;
    const selCustomVadCount = selectedItems.filter((i) => i.hasCustomVad).length;
    const selEditedCount = selectedItems.filter((i) => i.edited).length;
    const selDoneCount = selectedItems.filter((i) => i.status === 'done').length;
    const selBillableSec = selectedItems
      .filter((i) => !i.isProject && !i.hasTranscript)
      .reduce((acc, i) => acc + i.durationSec, 0);
    const selTranscribeEstCost =
      ratePerMin !== null && selBillableSec > 0 ? (selBillableSec / 60) * ratePerMin : null;
    const selRetranscribeEstCost =
      ratePerMin !== null && selTotalDur > 0 ? (selTotalDur / 60) * ratePerMin : null;

    return {
      targetCount: targets.length,
      pendingTargetCount,
      completedTargetCount,
      untranscribedTargetCount,
      transcribeAllEstCost,
      retranscribeAllEstCost,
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
      selectionSummary: {
        count: selectedItems.length,
        totalDur: selTotalDur,
        previewedCount: selPreviewed.length,
        trimmedPreviewed: selTrimmedPreviewed,
        savedSec: selSavedSec,
        savedPct: selSavedPct,
        transcribedCount: selTranscribedCount,
        customVadCount: selCustomVadCount,
        editedCount: selEditedCount,
        doneCount: selDoneCount,
        transcribeEstCost: selTranscribeEstCost,
        retranscribeEstCost: selRetranscribeEstCost,
      },
    };
  }, [
    actionTargetItems,
    selectedItems,
    snapshot.items,
    models,
    config.transcribeEnabled,
    config.transcribeOptions.model,
  ]);

  const filteredItems = useMemo(
    () => filterQueueItems(sortedItems, filter, searchQuery),
    [sortedItems, filter, searchQuery]
  );

  const filterCounts = useMemo(() => {
    let active = 0;
    let done = 0;
    let issues = 0;
    for (const item of snapshot.items) {
      if (item.status === 'running' || item.status === 'queued') active++;
      else if (item.status === 'done' || item.status === 'skipped') done++;
      else if (item.status === 'warning' || item.status === 'failed' || item.status === 'cancelled') {
        issues++;
      }
    }
    return {
      all: snapshot.items.length,
      active,
      done,
      issues,
    };
  }, [snapshot.items]);

  const activeColumnWidths = columnWidths ?? DEFAULT_QUEUE_COLUMN_WIDTHS;
  const totalTableWidth =
    activeColumnWidths.source +
    activeColumnWidths.duration +
    activeColumnWidths.progress +
    activeColumnWidths.status;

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
    if (selectedItems.length === 1) return selectedItems[0];
    if (activeItemId) {
      const found = snapshot.items.find((i) => i.id === activeItemId);
      if (found) return found;
    }
    return snapshot.items[0];
  }, [snapshot.items, selectedItems, activeItemId]);

  // Stop quick audition if switching away from the auditioned item, entering the editor, or starting a batch
  useEffect(() => {
    if (!auditionState) return;
    if (
      activeEditorSession ||
      snapshot.running ||
      isMultiSelect ||
      !inspectedItem ||
      inspectedItem.id !== auditionState.itemId
    ) {
      stopAudition();
    }
  }, [activeEditorSession, auditionState, inspectedItem, isMultiSelect, snapshot.running, stopAudition]);

  const handleRowClick = useCallback(
    (itemId: string, e: React.MouseEvent) => {
      setContextMenu(null);
      if (e.shiftKey) {
        const anchor = selectionAnchorId ?? activeItemId ?? itemId;
        const startIdx = filteredItems.findIndex((i) => i.id === anchor);
        const endIdx = filteredItems.findIndex((i) => i.id === itemId);
        if (startIdx !== -1 && endIdx !== -1) {
          const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          const rangeIds = filteredItems.slice(lo, hi + 1).map((i) => i.id);
          setSelectedIds(rangeIds);
          setActiveItemId(itemId);
          return;
        }
      }

      if (e.ctrlKey || e.metaKey) {
        setSelectedIds((prev) => {
          const exists = prev.includes(itemId);
          return exists ? prev.filter((id) => id !== itemId) : [...prev, itemId];
        });
        setSelectionAnchorId(itemId);
        setActiveItemId(itemId);
        return;
      }

      setSelectedIds([itemId]);
      setSelectionAnchorId(itemId);
      setActiveItemId(itemId);
    },
    [activeItemId, filteredItems, selectionAnchorId]
  );

  const handleRowContextMenu = useCallback(
    (itemId: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selectedIdSet.has(itemId)) {
        setSelectedIds([itemId]);
        setSelectionAnchorId(itemId);
        setActiveItemId(itemId);
      }
      setContextMenu({ x: e.clientX, y: e.clientY });
    },
    [selectedIdSet]
  );

  // Queue-view keyboard navigation (Arrows, Shift+Arrows, Ctrl+A, Space audition, Enter, Delete, Esc, '?')
  useEffect(() => {
    if (activeEditorSession) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        showSettingsModal ||
        showCliModal ||
        showShortcutsModal ||
        confirmDialog ||
        phraseCutItems ||
        exportModalState ||
        renameModalItem
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
        if (filteredItems.length > 0) {
          e.preventDefault();
          const allIds = filteredItems.map((i) => i.id);
          setSelectedIds(allIds);
          setSelectionAnchorId(allIds[0]);
          setActiveItemId(allIds[allIds.length - 1]);
          setContextMenu(null);
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        setShowShortcutsModal(true);
        return;
      }

      if (e.key === 'Escape') {
        if (contextMenu) {
          e.preventDefault();
          setContextMenu(null);
          return;
        }
        if (selectedIds.length > 1 && activeItemId) {
          e.preventDefault();
          setSelectedIds([activeItemId]);
          setSelectionAnchorId(activeItemId);
        }
        return;
      }

      if (filteredItems.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const focusId = activeItemId ?? inspectedItem?.id ?? null;
        const curIdx = focusId ? filteredItems.findIndex((i) => i.id === focusId) : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(filteredItems.length - 1, curIdx + 1)
            : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        const nextItem = filteredItems[nextIdx];
        if (nextItem) {
          if (e.shiftKey) {
            const anchor = selectionAnchorId ?? focusId ?? nextItem.id;
            const anchorIdx = filteredItems.findIndex((i) => i.id === anchor);
            if (anchorIdx !== -1) {
              const [lo, hi] = anchorIdx <= nextIdx ? [anchorIdx, nextIdx] : [nextIdx, anchorIdx];
              setSelectedIds(filteredItems.slice(lo, hi + 1).map((i) => i.id));
            } else {
              setSelectedIds([nextItem.id]);
            }
          } else {
            setSelectedIds([nextItem.id]);
            setSelectionAnchorId(nextItem.id);
          }
          setActiveItemId(nextItem.id);
          const rowEl = tableWrapRef.current?.querySelector(
            `tr[data-item-id="${CSS.escape(nextItem.id)}"]`
          );
          rowEl?.scrollIntoView({ block: 'nearest' });
        }
        return;
      }

      const isInteractiveTarget = Boolean(
        target && (target.tagName === 'BUTTON' || target.tagName === 'A')
      );

      if (
        e.key === 'Enter' &&
        !isInteractiveTarget &&
        selectedItems.length <= 1 &&
        inspectedItem &&
        !snapshot.running
      ) {
        e.preventDefault();
        void handleOpenInEditor(inspectedItem.id);
        return;
      }

      if (
        e.code === 'Space' &&
        !isInteractiveTarget &&
        !isMultiSelect &&
        inspectedItem &&
        !snapshot.running
      ) {
        e.preventDefault();
        void handleToggleAudition(inspectedItem);
        return;
      }

      if (
        e.key === 'F2' &&
        !isInteractiveTarget &&
        selectedItems.length <= 1 &&
        inspectedItem &&
        inspectedItem.status !== 'running' &&
        !snapshot.running
      ) {
        e.preventDefault();
        setRenameModalItem(inspectedItem);
        return;
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !isInteractiveTarget &&
        selectedItems.length > 0 &&
        !snapshot.running
      ) {
        e.preventDefault();
        handleRemoveItems(selectedItems);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeEditorSession,
    activeItemId,
    confirmDialog,
    contextMenu,
    filteredItems,
    handleOpenInEditor,
    handleRemoveItems,
    handleToggleAudition,
    inspectedItem,
    isMultiSelect,
    phraseCutItems,
    exportModalState,
    renameModalItem,
    selectedIds.length,
    selectedItems,
    selectionAnchorId,
    showCliModal,
    showSettingsModal,
    showShortcutsModal,
    snapshot.running,
  ]);

  const showExpandedBanner =
    snapshot.running ||
    stats.doneCount > 0 ||
    stats.skippedCount > 0 ||
    stats.warnCount > 0 ||
    stats.failCount > 0;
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
      if (recomputeTimerRef.current) {
        window.clearTimeout(recomputeTimerRef.current);
      }
      recomputeTimerRef.current = window.setTimeout(() => {
        recomputeTimerRef.current = null;
        window.batchApi.recomputeInherited(nextVad).then(setSnapshot).catch(() => {});
      }, 150);
      const matched = allPresets.find((p) => vadConfigsEqual(p.config, nextVad));
      return { ...prev, vadPresetId: matched?.id ?? 'custom', vadConfig: nextVad };
    });
  };

  const handleSavePresetDirect = useCallback(
    async (name: string, vadCfg: VadConfig, selectInBatch = false): Promise<void> => {
      const nextPreset: VadPreset = {
        id: makePresetId(),
        name,
        config: { ...vadCfg },
      };
      const updated = await window.batchApi.saveSettings({
        customPresets: [...settings.customPresets, nextPreset],
      });
      setSettings(updated);
      if (selectInBatch) {
        setConfig((prev) => ({ ...prev, vadPresetId: nextPreset.id }));
      }
      showToast(`Saved custom preset "${name}".`);
    },
    [settings.customPresets, showToast]
  );

  const handleSaveCustomPreset = async () => {
    const name = savingPresetName.trim();
    if (!name) return;
    await handleSavePresetDirect(name, config.vadConfig, true);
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

  const sampleOutputFileName = useMemo(() => {
    const sample = inspectedItem ?? snapshot.items[0];
    const rawName = sample?.fileName ?? 'recording.wav';
    const baseName = rawName.replace(/\.[^.]+$/, '') || 'recording';
    if (config.transcriptsOnly) {
      const firstTx = getEnabledTranscriptFormats(config.exportTranscripts)[0] ?? 'txt';
      return formatBatchOutputFileName(baseName, config.namingPattern, firstTx);
    }
    return formatBatchOutputFileName(baseName, config.namingPattern, config.audioFormat);
  }, [
    inspectedItem,
    snapshot.items,
    config.transcriptsOnly,
    config.exportTranscripts,
    config.namingPattern,
    config.audioFormat,
  ]);

  const enabledTranscriptExts = useMemo(
    () =>
      (['txt', 'srt', 'vtt', 'json'] as const)
        .filter((ext) => config.exportTranscripts[ext])
        .map((ext) => ext.toUpperCase()),
    [config.exportTranscripts]
  );

  const handleSaveSingleExportPrefs = useCallback((prefs: SingleExportPreferences) => {
    setSettings((prev) => ({ ...prev, lastSingleExportPrefs: prefs }));
    window.batchApi.saveSettings({ lastSingleExportPrefs: prefs }).catch(() => {});
  }, []);

  const resolvedSingleExportPrefs: SingleExportPreferences = useMemo(() => {
    if (settings.lastSingleExportPrefs) {
      return {
        ...settings.lastSingleExportPrefs,
        autoCloseOnComplete: settings.lastSingleExportPrefs.autoCloseOnComplete ?? true,
      };
    }
    return {
      format: config.audioFormat,
      bitrateKbps: config.bitrateKbps,
      crossfadeMs: config.vadConfig.crossfadeMs,
      normalizeLoudness: config.normalizeLoudness,
      targetLufs: config.targetLufs,
      exportTranscripts: { ...config.exportTranscripts },
      transcriptOnly: config.transcriptsOnly,
      transcriptTiming: config.transcriptTiming,
      autoCloseOnComplete: true,
    };
  }, [
    settings.lastSingleExportPrefs,
    config.audioFormat,
    config.bitrateKbps,
    config.vadConfig.crossfadeMs,
    config.normalizeLoudness,
    config.targetLufs,
    config.exportTranscripts,
    config.transcriptsOnly,
    config.transcriptTiming,
  ]);

  const handleOpenPathWithFeedback = useCallback(
    (targetPath: string) => {
      window.batchApi.openPath(targetPath).then((res) => {
        if (!res.opened && res.error) {
          showToast(res.error, true);
        }
      });
    },
    [showToast]
  );

  const handleShowInFolderWithFeedback = useCallback(
    (filePath: string) => {
      window.batchApi.showInFolder(filePath).then((res) => {
        if (!res.opened && res.error) {
          showToast(res.error, true);
        }
      });
    },
    [showToast]
  );

  const isQueueFiltered = filter !== 'all' || searchQuery.trim().length > 0;
  const editorNavItems = useMemo(() => {
    if (
      activeEditorSession &&
      isQueueFiltered &&
      filteredItems.some((i) => i.id === activeEditorSession.itemId)
    ) {
      return filteredItems;
    }
    return sortedItems;
  }, [activeEditorSession, filteredItems, isQueueFiltered, sortedItems]);

  const activeEditorQueueIdx = activeEditorSession
    ? editorNavItems.findIndex((i) => i.id === activeEditorSession.itemId)
    : -1;

  const handleNavigateQueueInEditorFiltered = useCallback(
    (direction: -1 | 1) => {
      if (!activeEditorSession) return;
      const idx = editorNavItems.findIndex((i) => i.id === activeEditorSession.itemId);
      if (idx === -1) return;
      const next = editorNavItems[idx + direction];
      if (next) {
        handleOpenInEditor(next.id);
      }
    },
    [activeEditorSession, editorNavItems, handleOpenInEditor]
  );

  return (
    <>
      {activeEditorSession ? (
        <FileEditorView
          session={activeEditorSession}
          queueIndex={Math.max(0, activeEditorQueueIdx)}
          queueTotal={editorNavItems.length}
          isQueueFiltered={isQueueFiltered && editorNavItems === filteredItems}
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
          onOpenShortcuts={() => setShowShortcutsModal(true)}
          isSettingsOpen={showSettingsModal}
          isShortcutsOpen={showShortcutsModal}
          onToggleTheme={() =>
            window.batchApi
              .saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
              .then(setSettings)
          }
          onSavePreset={handleSavePresetDirect}
          onDeletePreset={handleDeleteCustomPreset}
          onApplyVadToBatch={handleApplyVadFromEditor}
          onPersistState={handlePersistEditorState}
          onRenameFile={(newName) => handleRenameItem(activeEditorSession.itemId, newName)}
          onBackToQueue={() => setActiveEditorSession(null)}
          onNavigateQueue={handleNavigateQueueInEditorFiltered}
          showToast={showToast}
        />
      ) : (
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

          <RecentProjectsDropdown
            recentProjects={settings.recentProjects}
            currentProjectPath={batchProjectPath}
            disabled={snapshot.running}
            onOpenProject={(filePath) => {
              void handleOpenBatchProjectFromPath(filePath);
            }}
            onRemoveProject={(filePath) => {
              void handleRemoveRecentProject(filePath);
            }}
            onClearAll={() => {
              void handleClearRecentProjects();
            }}
          />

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
              title={
                projectDirty
                  ? `${batchProjectPath} (unsaved changes — Ctrl+S to save, click to show in Explorer)`
                  : `${batchProjectPath} (click to show in Explorer)`
              }
              onClick={() => handleShowInFolderWithFeedback(batchProjectPath)}
            >
              {batchProjectPath.split(/[\\/]/).pop()}
              {projectDirty ? ' •' : ''}
            </button>
          )}
        </div>

        <div className="topbar-center">
          <div className="telemetry-pill">
            <Clock size={13} style={{ color: 'var(--text-muted)' }} />
            <strong>{stats.targetCount}</strong>
            <span>
              {isMultiSelect
                ? `of ${snapshot.items.length} selected`
                : `file${stats.targetCount === 1 ? '' : 's'}`}
            </span>
            <span className="sep">·</span>
            <span>{formatDurationHuman(stats.totalDur)} audio</span>
          </div>

          {!config.transcribeEnabled ? (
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
          <button className="btn" onClick={() => setShowCliModal(true)} title="Show headless CLI command (Ctrl+Shift+C)">
            <Terminal size={14} />
            <span>CLI Command</span>
          </button>
          <button
            className="btn btn-icon"
            title="Keyboard Shortcuts (? or Ctrl+/)"
            onClick={() => setShowShortcutsModal(true)}
          >
            <Keyboard size={14} />
          </button>
          <button
            className="btn btn-icon"
            title="Toggle Light / Dark Theme (Ctrl+Shift+L)"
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
          {/* Silero VAD Configuration */}
          <section className="panel-card">
            <div className="card-heading">
              <button
                type="button"
                className="card-heading-btn"
                onClick={() => toggleSidebarSection('vad')}
                title={sidebarCollapsed.vad ? 'Expand Silero VAD settings' : 'Collapse Silero VAD settings'}
              >
                {sidebarCollapsed.vad ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                <span>Silero VAD v5 (Local)</span>
              </button>
              <span className="badge badge-kept">Offline</span>
            </div>

            {sidebarCollapsed.vad ? (
              <div className="sidebar-collapsed-summary">
                {currentPreset?.name ?? 'Custom'} · {Math.round(config.vadConfig.startThreshold * 100)}%/
                {Math.round(config.vadConfig.endThreshold * 100)}% · {config.vadConfig.minSilenceMs} ms
                {customVadCount > 0 ? ` · ${customVadCount} custom` : ''}
              </div>
            ) : (
              <>

            <div className="form-field">
              <label className="form-label">Preset</label>
              <div className="row-gap">
                <select
                  className="select"
                  style={{ flex: 1 }}
                  disabled={snapshot.running}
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
                <button
                  type="button"
                  className="btn btn-icon"
                  title="Save current settings as custom preset"
                  disabled={snapshot.running}
                  onClick={() => setShowSavePreset((v) => !v)}
                >
                  <Save size={13} />
                </button>
                {currentPreset && !currentPreset.builtin && (
                  <button
                    type="button"
                    className="btn btn-icon btn-danger"
                    title="Delete custom preset"
                    disabled={snapshot.running}
                    onClick={() => handleDeleteCustomPreset(currentPreset.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
              {showSavePreset && (
                <div className="row-gap" style={{ marginTop: 6 }}>
                  <input
                    className="input"
                    style={{ flex: 1, height: 28 }}
                    placeholder="Preset name..."
                    value={savingPresetName}
                    disabled={snapshot.running}
                    autoFocus
                    onChange={(e) => setSavingPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSaveCustomPreset();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setShowSavePreset(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={snapshot.running || !savingPresetName.trim()}
                    onClick={() => void handleSaveCustomPreset()}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    title="Cancel"
                    onClick={() => setShowSavePreset(false)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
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
                  {Math.round(config.vadConfig.startThreshold * 100)}% /{' '}
                  {Math.round(config.vadConfig.endThreshold * 100)}%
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
                {VAD_SLIDER_SPECS.map((s) => {
                  const val = config.vadConfig[s.key];
                  return (
                    <div key={s.key} className="slider-row" title={s.hint}>
                      <div className="slider-head">
                        <span>{s.label}</span>
                        <code>{s.format(val)}</code>
                      </div>
                      <input
                        type="range"
                        aria-label={s.label}
                        min={s.min}
                        max={s.max}
                        step={s.step}
                        disabled={snapshot.running}
                        value={val}
                        onChange={(e) => updateVadField(s.key, Number(e.target.value))}
                      />
                    </div>
                  );
                })}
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
              </>
            )}
          </section>

          {/* OpenRouter Transcription */}
          <section className="panel-card">
            <div className="card-heading">
              <button
                type="button"
                className="card-heading-btn"
                onClick={() => toggleSidebarSection('stt')}
                title={sidebarCollapsed.stt ? 'Expand OpenRouter STT settings' : 'Collapse OpenRouter STT settings'}
              >
                {sidebarCollapsed.stt ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                <span>OpenRouter STT</span>
              </button>
              <label
                className="inline-toggle"
                title="Automatically transcribe untranscribed files during Run Batch"
              >
                <input
                  type="checkbox"
                  disabled={snapshot.running}
                  checked={config.transcribeEnabled}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, transcribeEnabled: e.target.checked }))
                  }
                />
                <span>Auto in Batch</span>
              </label>
            </div>

            {sidebarCollapsed.stt ? (
              <div className="sidebar-collapsed-summary">
                {stats.selectedModel?.name ?? config.transcribeOptions.model} ·{' '}
                {config.transcribeOptions.language && config.transcribeOptions.language !== 'auto'
                  ? config.transcribeOptions.language.toUpperCase()
                  : 'Auto'}
                {config.transcribeOptions.trimSilenceBeforeTranscribe ? ' · Pre-trim VAD' : ''}
                {config.autoCutFillers ? ' · Fillers on' : ' · Fillers off'}
              </div>
            ) : (
              <>

            {!config.transcribeEnabled && (
              <div className="check-sub" style={{ marginTop: -4 }}>
                Auto-transcribe is off for Run Batch; model &amp; filler options below still apply to{' '}
                <strong>Transcribe</strong>.
              </div>
            )}

            <div>
              <div className="form-field">
                <label className="form-label">
                  STT Model {modelsLoading ? '(loading...)' : ''}
                </label>
                <select
                  className="select"
                  disabled={snapshot.running}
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
                    disabled={snapshot.running}
                    value={
                      customLangMode ||
                      (config.transcribeOptions.language &&
                        !SUPPORTED_STT_LANGUAGES.some(
                          (l) => l.code === config.transcribeOptions.language
                        ))
                        ? '__custom__'
                        : config.transcribeOptions.language || 'auto'
                    }
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomLangMode(true);
                      } else {
                        setCustomLangMode(false);
                        setConfig((prev) => ({
                          ...prev,
                          transcribeOptions: {
                            ...prev.transcribeOptions,
                            language: e.target.value,
                          },
                        }));
                      }
                    }}
                  >
                    {SUPPORTED_STT_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                    <option value="__custom__">Custom code...</option>
                  </select>
                </div>
                <label className="check-row compact" style={{ alignSelf: 'end', height: 30 }}>
                  <input
                    type="checkbox"
                    disabled={snapshot.running}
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

              {(customLangMode ||
                (config.transcribeOptions.language &&
                  !SUPPORTED_STT_LANGUAGES.some(
                    (l) => l.code === config.transcribeOptions.language
                  ))) && (
                <div className="form-field" style={{ marginTop: 6 }}>
                  <input
                    className="input mono"
                    placeholder="ISO-639-1 code (e.g. ru, uk, ar, pl)"
                    disabled={snapshot.running}
                    value={
                      config.transcribeOptions.language === 'auto'
                        ? ''
                        : config.transcribeOptions.language || ''
                    }
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        transcribeOptions: {
                          ...prev.transcribeOptions,
                          language: e.target.value.trim().toLowerCase() || 'auto',
                        },
                      }))
                    }
                  />
                </div>
              )}

              <label className="check-row boxed" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  disabled={snapshot.running}
                  checked={Boolean(config.transcribeOptions.trimSilenceBeforeTranscribe)}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      transcribeOptions: {
                        ...prev.transcribeOptions,
                        trimSilenceBeforeTranscribe: e.target.checked,
                      },
                    }))
                  }
                />
                <div>
                  <div className="check-title">Skip VAD silence before transcribing</div>
                  <div className="check-sub">
                    Sends only VAD-kept speech to OpenRouter STT and remaps timestamps back to the
                    original timeline.
                  </div>
                </div>
              </label>

              <div className="check-row boxed" style={{ marginTop: 8, flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', width: '100%', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', flex: 1 }}>
                    <input
                      type="checkbox"
                      disabled={snapshot.running}
                      checked={config.autoCutFillers}
                      onChange={(e) =>
                        setConfig((prev) => ({ ...prev, autoCutFillers: e.target.checked }))
                      }
                    />
                    <div>
                      <div className="check-title">Auto-cut filler words</div>
                      <div className="check-sub">
                        {config.fillerWords.slice(0, 6).join(', ')}
                        {config.fillerWords.length > 6 ? ` (+${config.fillerWords.length - 6})` : ''}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    disabled={snapshot.running}
                    onClick={() => {
                      if (!editingProjectFillers) {
                        setProjectFillerInput(config.fillerWords.join(', '));
                      }
                      setEditingProjectFillers((v) => !v);
                    }}
                  >
                    {editingProjectFillers ? 'Done' : 'Edit'}
                  </button>
                </div>
                {editingProjectFillers && (
                  <div className="row-gap" style={{ width: '100%' }}>
                    <input
                      className="input"
                      style={{ flex: 1, height: 26, fontSize: 11.5 }}
                      placeholder="um, uh, er, you know..."
                      value={projectFillerInput}
                      onChange={(e) => setProjectFillerInput(e.target.value)}
                      onBlur={() => {
                        const next = projectFillerInput
                          .split(',')
                          .map((s) => s.trim().toLowerCase())
                          .filter(Boolean);
                        if (next.length > 0) {
                          setConfig((prev) => ({ ...prev, fillerWords: next }));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const next = projectFillerInput
                            .split(',')
                            .map((s) => s.trim().toLowerCase())
                            .filter(Boolean);
                          if (next.length > 0) {
                            setConfig((prev) => ({ ...prev, fillerWords: next }));
                          }
                          setEditingProjectFillers(false);
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
              </>
            )}
          </section>

          {/* Output & Execution */}
          <section className="panel-card">
            <div className="card-heading">
              <button
                type="button"
                className="card-heading-btn"
                onClick={() => toggleSidebarSection('output')}
                title={sidebarCollapsed.output ? 'Expand Output & Execution settings' : 'Collapse Output & Execution settings'}
              >
                {sidebarCollapsed.output ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                <span>Output &amp; Execution</span>
              </button>
            </div>

            {sidebarCollapsed.output ? (
              <div className="sidebar-collapsed-summary">
                {config.transcriptsOnly ? (
                  <>
                    Transcripts only
                    {config.transcriptTiming === 'original' ? ' (Original)' : ''}
                    {enabledTranscriptExts.length > 0 ? ` · ${enabledTranscriptExts.join(', ')}` : ''} ·{' '}
                    {config.maxWorkers}w
                  </>
                ) : (
                  <>
                    {config.audioFormat.toUpperCase()}
                    {isLossy ? ` ${config.bitrateKbps}k` : ''}
                    {config.normalizeLoudness ? ` · ${config.targetLufs} LUFS` : ''}
                    {enabledTranscriptExts.length > 0 ? ` · ${enabledTranscriptExts.join(', ')}` : ''} ·{' '}
                    {config.maxWorkers}w
                  </>
                )}
              </div>
            ) : (
              <>
                <div className="mode-toggle-pill export-mode-pill" role="tablist" aria-label="Batch output type">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!config.transcriptsOnly}
                    className={`mode-toggle-btn ${!config.transcriptsOnly ? 'active' : ''}`}
                    disabled={snapshot.running}
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        transcriptsOnly: false,
                      }))
                    }
                  >
                    Audio + Transcripts
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={config.transcriptsOnly}
                    className={`mode-toggle-btn ${config.transcriptsOnly ? 'active' : ''}`}
                    disabled={snapshot.running}
                    title="Skip FFmpeg audio rendering and export only the selected transcript files"
                    onClick={() =>
                      setConfig((prev) => {
                        const hasAnyTx = getEnabledTranscriptFormats(prev.exportTranscripts).length > 0;
                        return {
                          ...prev,
                          transcriptsOnly: true,
                          exportTranscripts: hasAnyTx
                            ? prev.exportTranscripts
                            : { ...prev.exportTranscripts, txt: true },
                        };
                      })
                    }
                  >
                    Transcripts Only
                  </button>
                </div>

                {!config.transcriptsOnly ? (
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
                  </>
                ) : (
                  <div className="form-field">
                    <label className="form-label">Transcript Content &amp; Timing</label>
                    <select
                      className="select"
                      disabled={snapshot.running}
                      value={config.transcriptTiming}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          transcriptTiming: e.target.value as TranscriptExportTiming,
                        }))
                      }
                    >
                      <option value="retimed">Edited &amp; Re-timed (matches cuts)</option>
                      <option value="original">Original Timeline (uncut, original times)</option>
                    </select>
                  </div>
                )}

                <div className="form-field">
                  <span className="form-label">
                    {config.transcriptsOnly ? 'Transcript Formats (no audio rendered)' : 'Re-timed Transcripts'}
                  </span>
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
                  {config.transcriptsOnly && enabledTranscriptExts.length === 0 ? (
                    <div className="warn-micro">Select at least one transcript format.</div>
                  ) : !config.transcribeEnabled && !snapshot.items.some((i) => i.hasTranscript) ? (
                    <div className="check-sub">
                      Applies to transcribed files &amp; .ttrim projects with transcripts.
                    </div>
                  ) : null}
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
                  disabled={snapshot.running}
                  value={config.namingPattern}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, namingPattern: e.target.value }))
                  }
                />
                <div className="naming-preview mono" title={`Preview: ${sampleOutputFileName}`}>
                  → {sampleOutputFileName}
                </div>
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
              <div className="slider-foot" style={{ alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>API retries:</span>
                  <select
                    className="select"
                    style={{ height: 22, width: 58, padding: '0 4px', fontSize: 11 }}
                    disabled={snapshot.running}
                    value={config.maxRetries}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, maxRetries: Number(e.target.value) }))
                    }
                  >
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                      <option key={n} value={n}>
                        {n}×
                      </option>
                    ))}
                  </select>
                </label>
                <span>~{(config.maxWorkers * 0.55).toFixed(1)} GB est. RAM/hr</span>
              </div>
            </div>
              </>
            )}
          </section>
        </aside>

        {/* Right Queue & Inspector Area */}
        <section className="content-area">
          {/* Batch Controls & KPI Progress Banner (compact when idle) */}
          <div className={`panel-card batch-controls-card ${showExpandedBanner ? '' : 'is-idle'}`}>
            <div className="controls-row">
              <div className="row-gap wrap">
                <button
                  className="btn btn-primary"
                  disabled={snapshot.items.length === 0 || snapshot.running}
                  onClick={() => handleRunBatch()}
                  title={
                    !snapshot.running &&
                    stats.pendingTargetCount === 0 &&
                    stats.completedTargetCount > 0
                      ? 'Target files already completed — click to re-run them with current settings (Ctrl+Enter)'
                      : isMultiSelect
                        ? `Start processing ${stats.targetCount} selected files (Ctrl+Enter)`
                        : 'Start processing queued items (Ctrl+Enter)'
                  }
                >
                  <Play size={14} />
                  <span>
                    {snapshot.running
                      ? snapshot.paused
                        ? 'Paused'
                        : 'Running...'
                      : config.transcriptsOnly
                        ? isMultiSelect
                          ? stats.pendingTargetCount > 0
                            ? `Export Transcripts (${stats.pendingTargetCount})`
                            : `Re-export Transcripts (${stats.completedTargetCount})`
                          : stats.pendingTargetCount > 0
                            ? `Export Transcripts (${stats.pendingTargetCount})`
                            : stats.completedTargetCount > 0
                              ? `Re-export Transcripts (${stats.completedTargetCount})`
                              : 'Export Transcripts (0)'
                        : isMultiSelect
                          ? stats.pendingTargetCount > 0
                            ? `Run Selected (${stats.pendingTargetCount})`
                            : `Re-run Selected (${stats.completedTargetCount})`
                          : stats.pendingTargetCount > 0
                            ? `Run Batch (${stats.pendingTargetCount})`
                            : stats.completedTargetCount > 0
                              ? `Re-run Batch (${stats.completedTargetCount})`
                              : 'Run Batch (0)'}
                  </span>
                </button>

                <button
                  className="btn btn-kept"
                  disabled={snapshot.running || snapshot.items.length === 0}
                  onClick={() => handleTranscribeAll()}
                  title={
                    stats.untranscribedTargetCount === 0 && stats.targetCount > 0
                      ? `Re-transcribe ${stats.targetCount} ${isMultiSelect ? 'selected' : 'queued'} file(s) via ${stats.selectedModel?.name ?? config.transcribeOptions.model}` +
                        (stats.retranscribeAllEstCost !== null
                          ? ` (~$${stats.retranscribeAllEstCost.toFixed(2)} est.)`
                          : '') +
                        ', replacing existing cached transcripts'
                      : `Transcribe ${stats.untranscribedTargetCount} ${isMultiSelect ? 'selected' : 'queued'} file(s) via ${stats.selectedModel?.name ?? config.transcribeOptions.model}` +
                        (stats.transcribeAllEstCost !== null
                          ? ` (~$${stats.transcribeAllEstCost.toFixed(2)} est.)`
                          : '') +
                        ' without exporting audio yet'
                  }
                >
                  {stats.untranscribedTargetCount === 0 && stats.targetCount > 0 ? (
                    <RefreshCw size={14} />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <span>
                    {stats.untranscribedTargetCount === 0 && stats.targetCount > 0
                      ? isMultiSelect
                        ? `Re-transcribe Selected (${stats.targetCount})`
                        : `Re-transcribe (${stats.targetCount})`
                      : isMultiSelect
                        ? `Transcribe Selected (${stats.untranscribedTargetCount})`
                        : `Transcribe (${stats.untranscribedTargetCount})`}
                  </span>
                </button>

                {snapshot.running && (
                  <>
                    <button
                      className={`btn ${snapshot.paused ? 'btn-primary' : ''}`}
                      onClick={() =>
                        snapshot.paused
                          ? window.batchApi.resumeBatch()
                          : window.batchApi.pauseBatch()
                      }
                    >
                      {snapshot.paused ? <Play size={14} /> : <Pause size={14} />}
                      <span>{snapshot.paused ? 'Resume' : 'Pause'}</span>
                    </button>

                    <button
                      className="btn btn-danger"
                      onClick={() => window.batchApi.cancelBatch()}
                    >
                      <Square size={13} />
                      <span>Cancel</span>
                    </button>
                  </>
                )}

                {stats.failCount > 0 && !snapshot.running && (
                  <button className="btn btn-danger" onClick={handleRetryFailed}>
                    <RotateCcw size={13} />
                    <span>Retry Failed ({stats.failCount})</span>
                  </button>
                )}
              </div>

              <div className="row-gap wrap">
                {!showExpandedBanner && (
                  <span className="idle-status-note">
                    {snapshot.items.length === 0
                      ? 'Drop audio, video, folders, or .ttrim projects below'
                      : isMultiSelect
                        ? `${selectedItems.length} selected · right-click for batch actions`
                        : `${snapshot.items.length} queued · double-click to edit, right-click for actions`}
                  </span>
                )}
                {config.outputDir && (
                  <button
                    className="btn btn-sm"
                    onClick={() => handleOpenPathWithFeedback(config.outputDir)}
                  >
                    <FolderOpen size={13} />
                    <span>Open Output</span>
                  </button>
                )}
                {showExpandedBanner && (
                  <>
                    <button
                      className="btn btn-sm"
                      disabled={
                        snapshot.running ||
                        stats.doneCount + stats.skippedCount + stats.warnCount === 0
                      }
                      onClick={() => window.batchApi.clearCompleted()}
                    >
                      Clear Done
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={snapshot.running || snapshot.items.length === 0}
                      onClick={() => {
                        const completedOrEdited = snapshot.items.filter(
                          (i) => i.status !== 'queued' || i.outputs.length > 0
                        ).length;
                        if (completedOrEdited === 0) {
                          window.batchApi.resetAll();
                          return;
                        }
                        setConfirmDialog({
                          title: 'Reset Queue Statuses?',
                          message: `Reset all ${snapshot.items.length} queue item${snapshot.items.length === 1 ? '' : 's'} back to Queued? Cached VAD, transcripts, and editor edits are preserved, but output links will be cleared.`,
                          confirmLabel: 'Reset Queue',
                          onConfirm: async () => {
                            await window.batchApi.resetAll();
                            showToast('Reset queue statuses to Queued.');
                          },
                        });
                      }}
                    >
                      Reset Queue
                    </button>
                  </>
                )}
              </div>
            </div>

            {showExpandedBanner && (
              <>
                <div className="progress-block">
                  <div className="progress-labels">
                    <span>
                      {snapshot.running
                        ? snapshot.paused
                          ? `Paused — ${stats.doneCount} of ${snapshot.items.length} completed`
                          : `Processing (${snapshot.activeWorkers} active worker${snapshot.activeWorkers === 1 ? '' : 's'}) — ${stats.doneCount} of ${snapshot.items.length} done`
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
              </>
            )}
          </div>

          {/* Queue Card */}
          <div className="panel-card queue-card">
            <div className="queue-toolbar">
              <div className="row-gap wrap">
                <button
                  className="btn btn-sm"
                  onClick={() => handlePickFiles('all')}
                  title="Add audio, video, or .ttrim project files (Ctrl+O)"
                >
                  <FilePlus2 size={13} />
                  <span>Add Files</span>
                </button>
                <button
                  className="btn btn-sm"
                  onClick={handlePickFolders}
                  title="Scan a folder and its subfolders recursively (Ctrl+Shift+O)"
                >
                  <FolderPlus size={13} />
                  <span>Add Folder</span>
                </button>
                {scanning && (
                  <span className="badge badge-running" style={{ textTransform: 'none' }}>
                    <RefreshCw size={11} />
                    <span>Scanning files...</span>
                  </span>
                )}
              </div>

              <div className="row-gap wrap">
                <div className="filter-tabs">
                  {(['all', 'active', 'done', 'issues'] as QueueFilter[]).map((f) => {
                    const count = filterCounts[f];
                    const issueClass =
                      f === 'issues' && count > 0
                        ? stats.failCount > 0
                          ? 'has-errors'
                          : 'has-issues'
                        : '';
                    return (
                      <button
                        key={f}
                        type="button"
                        className={`filter-tab ${filter === f ? 'active' : ''} ${issueClass}`}
                        onClick={() => setFilter(f)}
                      >
                        <span>{f[0].toUpperCase() + f.slice(1)}</span>
                        {snapshot.items.length > 0 && (
                          <span className="filter-count">{count}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <input
                  className="input search-input"
                  type="search"
                  placeholder="Filter name or contents..."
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

                <div className="empty-dropzone" onClick={() => handlePickFiles('all')}>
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
                  style={{ width: `max(100%, ${totalTableWidth}px)` }}
                >
                  <colgroup>
                    <col style={{ width: activeColumnWidths.source }} />
                    <col style={{ width: activeColumnWidths.duration }} />
                    <col style={{ width: activeColumnWidths.progress }} />
                    <col style={{ width: activeColumnWidths.status }} />
                    <col />
                  </colgroup>
                  <thead>
                    <tr>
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
                          title="Drag to resize column (double-click to auto-fit, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'source')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleAutoFitColumnWidth('source', e.shiftKey);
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
                          title="Drag to resize column (double-click to auto-fit, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'duration')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleAutoFitColumnWidth('duration', e.shiftKey);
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
                          title="Drag to resize column (double-click to auto-fit, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'progress')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleAutoFitColumnWidth('progress', e.shiftKey);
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
                          title="Drag to resize column (double-click to auto-fit, Shift+double-click to reset all)"
                          onPointerDown={(e) => handleResizeStart(e, 'status')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleAutoFitColumnWidth('status', e.shiftKey);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </th>
                      <th className="th-spacer" aria-hidden="true" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => {
                      const isSel = selectedIdSet.has(item.id);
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
                          data-item-id={item.id}
                          className={isSel ? 'selected' : ''}
                          title="Double-click to edit · Right-click for batch actions · Ctrl/Shift-click to multi-select"
                          onClick={(e) => handleRowClick(item.id, e)}
                          onContextMenu={(e) => handleRowContextMenu(item.id, e)}
                          onDoubleClick={() => handleOpenInEditor(item.id)}
                        >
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
                            {searchQuery.trim() &&
                              (() => {
                                const snippet = extractContentMatchSnippet(
                                  item.transcriptText,
                                  searchQuery
                                );
                                if (!snippet) return null;
                                return (
                                  <div
                                    className="file-cell-snippet"
                                    title={`${snippet.hasLeadingEllipsis ? '…' : ''}${snippet.before}${snippet.match}${snippet.after}${snippet.hasTrailingEllipsis ? '…' : ''}`}
                                  >
                                    {snippet.hasLeadingEllipsis ? '…' : ''}
                                    {snippet.before}
                                    <mark className="queue-match-mark">{snippet.match}</mark>
                                    {snippet.after}
                                    {snippet.hasTrailingEllipsis ? '…' : ''}
                                  </div>
                                );
                              })()}
                          </td>
                          <td className="mono nowrap cell-clip">
                            {item.trimmedDurationSec !== null ? (
                              <div>
                                <div className="truncate">
                                  {formatClockTime(item.durationSec)} →{' '}
                                  <strong
                                    style={{
                                      color:
                                        item.status === 'done'
                                          ? 'var(--kept)'
                                          : 'var(--text-primary)',
                                    }}
                                    title={
                                      item.status === 'done'
                                        ? 'Exported trimmed duration'
                                        : 'Estimated trimmed duration (preview)'
                                    }
                                  >
                                    {item.status === 'done' ? '' : '~'}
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
                          <td className="td-spacer" aria-hidden="true" />
                        </tr>
                      );
                    })}
                    {filteredItems.length === 0 && (
                      <tr>
                        <td
                          colSpan={5}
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

          {/* Selection-Aware File Inspector / Multi-Selection Summary */}
          {snapshot.items.length > 0 && (isMultiSelect ? (
            <div className="panel-card inspector-card">
              <div className="inspector-header">
                <div className="row-gap" style={{ minWidth: 0 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    style={{ width: 22, height: 22 }}
                    title={inspectorCollapsed ? 'Expand Selection Summary' : 'Collapse Selection Summary'}
                    onClick={() => setInspectorCollapsed((v) => !v)}
                  >
                    {inspectorCollapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                  <span className="card-heading-inline">Selection Summary</span>
                  <span className="sep">·</span>
                  <strong>{stats.selectionSummary.count} files selected</strong>
                </div>
                <span className="idle-status-note">Right-click selection for batch actions</span>
              </div>

              {!inspectorCollapsed && (
                <div className="selection-summary-grid">
                  <div className="kpi-box">
                    <span className="kpi-label">Total Audio</span>
                    <strong className="kpi-val">
                      {formatDurationHuman(stats.selectionSummary.totalDur)}
                    </strong>
                  </div>
                  <div className="kpi-box">
                    <span className="kpi-label">Est. Trimmed / Saved</span>
                    <strong
                      className="kpi-val"
                      style={{
                        color:
                          stats.selectionSummary.savedSec > 0
                            ? 'var(--kept)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {stats.selectionSummary.previewedCount > 0
                        ? `-${formatDurationHuman(stats.selectionSummary.savedSec)} (${stats.selectionSummary.savedPct}%)`
                        : 'Not analyzed yet'}
                    </strong>
                  </div>
                  <div className="kpi-box">
                    <span className="kpi-label">Transcripts</span>
                    <strong className="kpi-val">
                      {stats.selectionSummary.transcribedCount} / {stats.selectionSummary.count} cached
                      {stats.selectionSummary.transcribeEstCost !== null
                        ? ` · ~$${stats.selectionSummary.transcribeEstCost.toFixed(2)}`
                        : ''}
                    </strong>
                  </div>
                  <div className="kpi-box">
                    <span className="kpi-label">VAD &amp; Status</span>
                    <strong className="kpi-val">
                      {stats.selectionSummary.customVadCount} custom VAD ·{' '}
                      {stats.selectionSummary.doneCount} done
                      {stats.selectionSummary.editedCount > 0
                        ? ` · ${stats.selectionSummary.editedCount} edited`
                        : ''}
                    </strong>
                  </div>
                </div>
              )}
            </div>
          ) : inspectedItem ? (
            <div className="panel-card inspector-card">
              <div className="inspector-header">
                <div className="row-gap" style={{ minWidth: 0 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    style={{ width: 22, height: 22 }}
                    title={inspectorCollapsed ? 'Expand File Inspector' : 'Collapse File Inspector'}
                    onClick={() => setInspectorCollapsed((v) => !v)}
                  >
                    {inspectorCollapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                  <span className="card-heading-inline">File Inspector</span>
                  <span className="sep">·</span>
                  <strong className="truncate">{inspectedItem.fileName}</strong>
                  <span className={`badge badge-${inspectedItem.status}`}>
                    {inspectedItem.status}
                  </span>
                </div>
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={snapshot.running}
                    title={
                      inspectedItem.hasTranscript
                        ? `Re-transcribe ${inspectedItem.fileName} via ${stats.selectedModel?.name ?? config.transcribeOptions.model}`
                        : `Transcribe ${inspectedItem.fileName} via ${stats.selectedModel?.name ?? config.transcribeOptions.model}`
                    }
                    onClick={() =>
                      void handleTranscribeAll([inspectedItem], {
                        force: inspectedItem.hasTranscript,
                      })
                    }
                  >
                    {inspectedItem.hasTranscript ? <RefreshCw size={12} /> : <Sparkles size={12} />}
                    <span>{inspectedItem.hasTranscript ? 'Re-transcribe' : 'Transcribe'}</span>
                  </button>
                  <div className="audition-pill">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={snapshot.running || auditionState?.loading}
                      title="Quick-audition source audio without opening Editor (Space)"
                      onClick={() => void handleToggleAudition(inspectedItem)}
                    >
                      {auditionState?.itemId === inspectedItem.id && auditionState.playing ? (
                        <Pause size={12} />
                      ) : (
                        <Play size={12} />
                      )}
                      <span>
                        {auditionState?.itemId === inspectedItem.id && auditionState.loading
                          ? 'Loading...'
                          : auditionState?.itemId === inspectedItem.id && auditionState.playing
                            ? 'Pause'
                            : 'Audition'}
                      </span>
                    </button>
                    {auditionState?.itemId === inspectedItem.id && (
                      <span className="audition-time mono">
                        {formatClockTime(auditionState.currentTime)} /{' '}
                        {formatClockTime(auditionState.duration || inspectedItem.durationSec)}
                      </span>
                    )}
                  </div>
                  <span className="idle-status-note">Double-click to edit · Right-click for actions</span>
                </div>
              </div>

              {!inspectorCollapsed && (
                <>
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
                                onClick={() => handleShowInFolderWithFeedback(outPath)}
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
                </>
              )}
            </div>
          ) : null)}
        </section>
      </div>

          <audio
            ref={auditionAudioRef}
            style={{ display: 'none' }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              const d = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
              setAuditionState((prev) =>
                prev ? { ...prev, currentTime: t, duration: d || prev.duration } : null
              );
            }}
            onEnded={() =>
              setAuditionState((prev) => (prev ? { ...prev, playing: false, currentTime: 0 } : null))
            }
          />

          {contextMenu && selectedItems.length > 0 && (
            <QueueContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              items={selectedItems}
              running={snapshot.running}
              transcriptsOnly={config.transcriptsOnly}
              presets={allPresets}
              transcribeEstCost={stats.selectionSummary.transcribeEstCost}
              retranscribeEstCost={stats.selectionSummary.retranscribeEstCost}
              onClose={() => setContextMenu(null)}
              onOpenEditor={(id) => void handleOpenInEditor(id)}
              onRenameItem={(item) => setRenameModalItem(item)}
              onRunSelected={(items) => void handleRunBatch(items)}
              onExportSelected={(items) =>
                setExportModalState({ items, initialTranscriptsOnly: undefined })
              }
              onExportTranscripts={(items) =>
                setExportModalState({ items, initialTranscriptsOnly: true })
              }
              onAnalyzeVadSelected={(items) => void handleAnalyzeVad(items)}
              onTranscribeSelected={(items) => void handleTranscribeAll(items)}
              onRetranscribeSelected={(items) => void handleTranscribeAll(items, { force: true })}
              onApplyFillerCuts={(items) => void handleApplyFillerCuts(items)}
              onOpenPhraseCut={(items) => setPhraseCutItems(items)}
              onApplyVadPreset={(items, preset) => void handleApplyVadPresetToItems(items, preset)}
              onResetVadToBatch={(items) => void handleResetVadToBatchItems(items)}
              onClearManualOverrides={(items) => void handleClearManualOverrides(items)}
              onResetStatusToQueued={(items) => void handleResetStatusItems(items)}
              onShowInExplorer={handleShowInFolderWithFeedback}
              onRemoveItems={handleRemoveItems}
            />
          )}

          {phraseCutItems && (
            <BatchPhraseCutModal
              items={phraseCutItems}
              onClose={() => setPhraseCutItems(null)}
              onCutPhrase={(phrase) => handleCutPhraseInItems(phraseCutItems, phrase)}
            />
          )}

          {exportModalState && (
            <BatchExportModal
              items={exportModalState.items}
              config={config}
              initialTranscriptsOnly={exportModalState.initialTranscriptsOnly}
              onClose={() => setExportModalState(null)}
              onExportBatch={(overrideConfig) =>
                void handleExportSelectedBatch(exportModalState.items, overrideConfig)
              }
              onExportTranscriptsDirect={(opts) =>
                handleExportBatchTranscripts(exportModalState.items, opts)
              }
            />
          )}

          {renameModalItem && (
            <RenameFileModal
              fileName={renameModalItem.fileName}
              filePath={renameModalItem.filePath}
              onClose={() => setRenameModalItem(null)}
              onRename={(newName) => handleRenameItem(renameModalItem.id, newName)}
            />
          )}

          {/* Drag Overlay */}
          {isDragging && (
            <div className="drag-overlay">
              <div className="drag-card">
                <Upload size={32} style={{ color: 'var(--accent)' }} />
                <div>Drop files, folders, .ttrim, or .tbatch projects here</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Shared Overlays & Modals (Queue + Editor) */}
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
          trimSilenceBeforeTranscribe={Boolean(
            config.transcribeOptions.trimSilenceBeforeTranscribe
          )}
          onClose={() => setShowSettingsModal(false)}
          onSaveApiKey={async (key) => {
            const updated = await window.batchApi.setApiKey(key);
            setSettings(updated);
            refreshModels();
          }}
          onSaveSettings={async (patch) => {
            const { trimSilenceBeforeTranscribe, ...settingsPatch } = patch;
            let nextBatchConfig: BatchJobConfig | null = null;
            if (trimSilenceBeforeTranscribe !== undefined) {
              nextBatchConfig = {
                ...config,
                transcribeOptions: {
                  ...config.transcribeOptions,
                  trimSilenceBeforeTranscribe,
                },
              };
              setConfig(nextBatchConfig);
            }
            const updated = await window.batchApi.saveSettings({
              ...settingsPatch,
              ...(nextBatchConfig ? { lastBatchConfig: nextBatchConfig } : {}),
            });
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
          customPresets={settings.customPresets}
          onClose={() => setShowCliModal(false)}
        />
      )}

      {showShortcutsModal && (
        <ShortcutsModal
          query={shortcutsQuery}
          onQueryChange={setShortcutsQuery}
          onClose={() => setShowShortcutsModal(false)}
        />
      )}

      {confirmDialog && (
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      )}

      {toast && (
        <div className={`toast ${toast.isError ? 'toast-err' : ''}`}>
          {toast.isError ? (
            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
          ) : toast.action ? (
            <CheckCircle2 size={14} style={{ color: 'var(--kept)', flexShrink: 0 }} />
          ) : null}
          <span className="toast-message">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="btn btn-kept btn-sm toast-action"
              onClick={() => {
                const fn = toast.action?.onClick;
                setToast(null);
                fn?.();
              }}
            >
              <FolderOpen size={12} />
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </>
  );
}
