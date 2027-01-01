import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AppSettings,
  BatchJobConfig,
  BatchRunnerSnapshot,
  BatchTranscriptExportOptions,
  BatchTranscriptExportResult,
  EditorSavePatch,
  EditorSessionPayload,
  ExportOptions,
  ExportProgress,
  ExportResult,
  OpenRouterSttModel,
  PreviousBatchSessionSummary,
  ProjectFileData,
  RecentProjectEntry,
  RenameItemResult,
  SingleExportPreferences,
  StartupBehavior,
  TimeInterval,
  TranscribeOptions,
  TranscribeProgress,
  TranscriptData,
  TranscriptFormatKey,
  VadAnalysisData,
  VadConfig,
  VadPreset,
} from '../shared/types';

export interface BatchElectronApi {
  getPathForFile: (file: File) => string;
  pickFiles: (kind: 'media' | 'projects' | 'all') => Promise<string[]>;
  pickFolders: () => Promise<string[]>;
  pickOutputDir: (defaultPath?: string) => Promise<string | null>;
  getBatchSnapshot: () => Promise<BatchRunnerSnapshot>;
  addPaths: (
    paths: string[]
  ) => Promise<{ addedCount: number; addedIds: string[]; snapshot: BatchRunnerSnapshot }>;
  removeItem: (id: string) => Promise<BatchRunnerSnapshot>;
  setItemSelected: (id: string, selected: boolean) => Promise<BatchRunnerSnapshot>;
  setAllSelected: (selected: boolean) => Promise<BatchRunnerSnapshot>;
  clearCompleted: () => Promise<BatchRunnerSnapshot>;
  clearAll: () => Promise<BatchRunnerSnapshot>;
  removeSelected: () => Promise<BatchRunnerSnapshot>;
  removeItems: (itemIds: string[]) => Promise<BatchRunnerSnapshot>;
  renameItem: (itemId: string, newName: string) => Promise<RenameItemResult>;
  resetFailed: () => Promise<{ count: number; snapshot: BatchRunnerSnapshot }>;
  resetAll: () => Promise<BatchRunnerSnapshot>;
  resetItems: (itemIds: string[]) => Promise<{ count: number; snapshot: BatchRunnerSnapshot }>;
  resetItemVad: (itemId: string, batchVadConfig: VadConfig) => Promise<BatchRunnerSnapshot>;
  resetItemsVad: (itemIds: string[], batchVadConfig: VadConfig) => Promise<BatchRunnerSnapshot>;
  clearManualOverrides: (
    itemIds: string[],
    batchVadConfig: VadConfig
  ) => Promise<{ filesUpdated: number; overridesCleared: number; snapshot: BatchRunnerSnapshot }>;
  applyCustomVad: (
    itemIds: string[],
    vadConfig: VadConfig,
    presetName?: string
  ) => Promise<BatchRunnerSnapshot>;
  applyFillerCuts: (
    itemIds: string[],
    fillerWords: string[],
    batchVadConfig: VadConfig
  ) => Promise<{ filesUpdated: number; wordsCut: number; snapshot: BatchRunnerSnapshot }>;
  countPhraseMatches: (
    itemIds: string[],
    phrase: string
  ) => Promise<{ matchedFiles: number; matchedWords: number }>;
  cutPhrase: (
    itemIds: string[],
    phrase: string,
    batchVadConfig: VadConfig
  ) => Promise<{ filesUpdated: number; wordsCut: number; snapshot: BatchRunnerSnapshot }>;
  analyzeVad: (
    config: BatchJobConfig,
    opts?: { itemIds?: string[] }
  ) => Promise<BatchRunnerSnapshot>;
  exportBatchTranscripts: (
    itemIds: string[],
    options: BatchTranscriptExportOptions
  ) => Promise<BatchTranscriptExportResult>;
  getAuditionUrl: (itemId: string) => Promise<{ url: string; durationSec: number }>;
  recomputeInherited: (batchVadConfig: VadConfig) => Promise<BatchRunnerSnapshot>;
  startBatch: (
    config: BatchJobConfig,
    opts?: { rerunCompleted?: boolean; itemIds?: string[]; persistConfig?: boolean }
  ) => Promise<BatchRunnerSnapshot>;
  transcribeAll: (
    config: BatchJobConfig,
    opts?: { itemIds?: string[]; force?: boolean }
  ) => Promise<BatchRunnerSnapshot>;
  pauseBatch: () => Promise<BatchRunnerSnapshot>;
  resumeBatch: () => Promise<BatchRunnerSnapshot>;
  cancelBatch: () => Promise<BatchRunnerSnapshot>;
  getPreviousSessionSummary: () => Promise<PreviousBatchSessionSummary | null>;
  restorePreviousSession: () => Promise<{
    snapshot: BatchRunnerSnapshot;
    config: BatchJobConfig;
    projectPath: string | null;
    missingCount: number;
    savedAt: string;
  } | null>;
  savePreviousSession: (
    config: BatchJobConfig,
    projectPath?: string | null
  ) => Promise<PreviousBatchSessionSummary | null>;
  savePreviousSessionSync: (config: BatchJobConfig, projectPath?: string | null) => boolean;
  clearPreviousSession: () => Promise<void>;
  // Batch Project (.tbatch) export & re-import
  saveBatchProjectDialog: (defaultName: string) => Promise<string | null>;
  openBatchProjectDialog: () => Promise<string | null>;
  saveBatchProject: (
    filePath: string,
    config: BatchJobConfig
  ) => Promise<{
    filePath: string;
    projectName: string;
    fileCount: number;
    savedAt: string;
    recentProjects: RecentProjectEntry[];
  }>;
  loadBatchProject: (filePath: string) => Promise<{
    filePath: string;
    projectName: string;
    savedAt: string;
    config: BatchJobConfig;
    snapshot: BatchRunnerSnapshot;
    missingCount: number;
    recentProjects: RecentProjectEntry[];
  }>;
  removeRecentProject: (filePath: string) => Promise<RecentProjectEntry[]>;
  clearRecentProjects: () => Promise<RecentProjectEntry[]>;
  // Embedded single-file Editor APIs
  openItemInEditor: (itemId: string) => Promise<EditorSessionPayload>;
  saveEditorState: (patch: EditorSavePatch) => Promise<BatchRunnerSnapshot>;
  transcribeInEditor: (params: {
    filePath: string;
    duration: number;
    vad: VadAnalysisData | null;
    options: TranscribeOptions;
    keptIntervals?: TimeInterval[];
  }) => Promise<TranscriptData>;
  cancelEditorTranscribe: () => Promise<void>;
  saveProjectDialog: (defaultName: string) => Promise<string | null>;
  saveProject: (filePath: string, data: ProjectFileData) => Promise<void>;
  chooseExportPath: (
    defaultName: string,
    format: string,
    opts?: {
      transcriptOnly?: boolean;
      transcriptFormat?: TranscriptFormatKey;
      multipleFormats?: boolean;
    }
  ) => Promise<string | null>;
  runSingleExport: (params: {
    inputPath: string;
    keptIntervals: TimeInterval[];
    options: ExportOptions;
    transcript: TranscriptData | null;
  }) => Promise<ExportResult>;
  cancelEditorExport: () => Promise<void>;
  listSttModels: () => Promise<{
    models: OpenRouterSttModel[];
    fromLiveCatalog: boolean;
    warning?: string;
  }>;
  getSettings: () => Promise<AppSettings>;
  setApiKey: (apiKey: string) => Promise<AppSettings>;
  saveSettings: (patch: {
    customPresets?: VadPreset[];
    defaultFillerWords?: string[];
    lastModel?: string;
    theme?: 'dark' | 'light';
    startupBehavior?: StartupBehavior;
    autoAnalyzeVadOnAdd?: boolean;
    lastBatchConfig?: Partial<BatchJobConfig>;
    lastSingleExportPrefs?: SingleExportPreferences;
  }) => Promise<AppSettings>;
  showInFolder: (filePath: string) => Promise<{ opened: boolean; error?: string }>;
  openPath: (targetPath: string) => Promise<{ opened: boolean; error?: string }>;
  onBatchUpdate: (cb: (snapshot: BatchRunnerSnapshot) => void) => () => void;
  onEditorLoadProgress: (cb: (payload: { percent: number; message: string }) => void) => () => void;
  onEditorTranscribeProgress: (cb: (payload: TranscribeProgress) => void) => () => void;
  onEditorExportProgress: (cb: (payload: ExportProgress) => void) => () => void;
  onMenuAction: (cb: (action: string) => void) => () => void;
  onStartupOpenBatchProject: (cb: (filePath: string) => void) => () => void;
}

const api: BatchElectronApi = {
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  pickFiles: (kind) => ipcRenderer.invoke('dialog:pickFiles', kind),
  pickFolders: () => ipcRenderer.invoke('dialog:pickFolders'),
  pickOutputDir: (defaultPath) => ipcRenderer.invoke('dialog:pickOutputDir', defaultPath),
  getBatchSnapshot: () => ipcRenderer.invoke('batch:getSnapshot'),
  addPaths: (paths) => ipcRenderer.invoke('batch:addPaths', paths),
  removeItem: (id) => ipcRenderer.invoke('batch:removeItem', id),
  setItemSelected: (id, selected) => ipcRenderer.invoke('batch:setItemSelected', { id, selected }),
  setAllSelected: (selected) => ipcRenderer.invoke('batch:setAllSelected', selected),
  clearCompleted: () => ipcRenderer.invoke('batch:clearCompleted'),
  clearAll: () => ipcRenderer.invoke('batch:clearAll'),
  removeSelected: () => ipcRenderer.invoke('batch:removeSelected'),
  removeItems: (itemIds) => ipcRenderer.invoke('batch:removeItems', itemIds),
  renameItem: (itemId, newName) =>
    ipcRenderer.invoke('batch:renameItem', { itemId, newName }),
  resetFailed: () => ipcRenderer.invoke('batch:resetFailed'),
  resetAll: () => ipcRenderer.invoke('batch:resetAll'),
  resetItems: (itemIds) => ipcRenderer.invoke('batch:resetItems', itemIds),
  resetItemVad: (itemId, batchVadConfig) =>
    ipcRenderer.invoke('batch:resetItemVad', { itemId, batchVadConfig }),
  resetItemsVad: (itemIds, batchVadConfig) =>
    ipcRenderer.invoke('batch:resetItemsVad', { itemIds, batchVadConfig }),
  clearManualOverrides: (itemIds, batchVadConfig) =>
    ipcRenderer.invoke('batch:clearManualOverrides', { itemIds, batchVadConfig }),
  applyCustomVad: (itemIds, vadConfig, presetName) =>
    ipcRenderer.invoke('batch:applyCustomVad', { itemIds, vadConfig, presetName }),
  applyFillerCuts: (itemIds, fillerWords, batchVadConfig) =>
    ipcRenderer.invoke('batch:applyFillerCuts', { itemIds, fillerWords, batchVadConfig }),
  countPhraseMatches: (itemIds, phrase) =>
    ipcRenderer.invoke('batch:countPhraseMatches', { itemIds, phrase }),
  cutPhrase: (itemIds, phrase, batchVadConfig) =>
    ipcRenderer.invoke('batch:cutPhrase', { itemIds, phrase, batchVadConfig }),
  analyzeVad: (config, opts) => ipcRenderer.invoke('batch:analyzeVad', config, opts),
  exportBatchTranscripts: (itemIds, options) =>
    ipcRenderer.invoke('batch:exportTranscripts', { itemIds, options }),
  getAuditionUrl: (itemId) => ipcRenderer.invoke('queue:getAuditionUrl', itemId),
  recomputeInherited: (batchVadConfig) =>
    ipcRenderer.invoke('batch:recomputeInherited', batchVadConfig),
  startBatch: (config, opts) => ipcRenderer.invoke('batch:start', config, opts),
  transcribeAll: (config, opts) => ipcRenderer.invoke('batch:transcribeAll', config, opts),
  pauseBatch: () => ipcRenderer.invoke('batch:pause'),
  resumeBatch: () => ipcRenderer.invoke('batch:resume'),
  cancelBatch: () => ipcRenderer.invoke('batch:cancel'),
  getPreviousSessionSummary: () => ipcRenderer.invoke('session:getPreviousSummary'),
  restorePreviousSession: () => ipcRenderer.invoke('session:restorePrevious'),
  savePreviousSession: (config, projectPath = null) =>
    ipcRenderer.invoke('session:savePrevious', { config, projectPath }),
  savePreviousSessionSync: (config, projectPath = null) =>
    ipcRenderer.sendSync('session:savePreviousSync', { config, projectPath }),
  clearPreviousSession: () => ipcRenderer.invoke('session:clearPrevious'),
  saveBatchProjectDialog: (defaultName) =>
    ipcRenderer.invoke('batchProject:saveDialog', defaultName),
  openBatchProjectDialog: () => ipcRenderer.invoke('batchProject:openDialog'),
  saveBatchProject: (filePath, config) =>
    ipcRenderer.invoke('batchProject:save', { filePath, config }),
  loadBatchProject: (filePath) => ipcRenderer.invoke('batchProject:load', filePath),
  removeRecentProject: (filePath) => ipcRenderer.invoke('recentProjects:remove', filePath),
  clearRecentProjects: () => ipcRenderer.invoke('recentProjects:clear'),
  openItemInEditor: (itemId) => ipcRenderer.invoke('editor:openItem', itemId),
  saveEditorState: (patch) => ipcRenderer.invoke('editor:saveState', patch),
  transcribeInEditor: (params) => ipcRenderer.invoke('editor:transcribe', params),
  cancelEditorTranscribe: () => ipcRenderer.invoke('editor:cancelTranscribe'),
  saveProjectDialog: (defaultName) => ipcRenderer.invoke('editor:saveProjectDialog', defaultName),
  saveProject: (filePath, data) => ipcRenderer.invoke('editor:saveProject', { filePath, data }),
  chooseExportPath: (defaultName, format, opts) =>
    ipcRenderer.invoke('editor:chooseExportPath', { defaultName, format, ...(opts ?? {}) }),
  runSingleExport: (params) => ipcRenderer.invoke('editor:runExport', params),
  cancelEditorExport: () => ipcRenderer.invoke('editor:cancelExport'),
  listSttModels: () => ipcRenderer.invoke('openrouter:listModels'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setApiKey: (apiKey) => ipcRenderer.invoke('settings:setApiKey', apiKey),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  onBatchUpdate: (cb) => {
    const handler = (_evt: Electron.IpcRendererEvent, snapshot: BatchRunnerSnapshot) => cb(snapshot);
    ipcRenderer.on('batch:update', handler);
    return () => ipcRenderer.removeListener('batch:update', handler);
  },
  onEditorLoadProgress: (cb) => {
    const handler = (
      _evt: Electron.IpcRendererEvent,
      payload: { percent: number; message: string }
    ) => cb(payload);
    ipcRenderer.on('editor:loadProgress', handler);
    return () => ipcRenderer.removeListener('editor:loadProgress', handler);
  },
  onEditorTranscribeProgress: (cb) => {
    const handler = (_evt: Electron.IpcRendererEvent, payload: TranscribeProgress) => cb(payload);
    ipcRenderer.on('editor:transcribeProgress', handler);
    return () => ipcRenderer.removeListener('editor:transcribeProgress', handler);
  },
  onEditorExportProgress: (cb) => {
    const handler = (_evt: Electron.IpcRendererEvent, payload: ExportProgress) => cb(payload);
    ipcRenderer.on('editor:exportProgress', handler);
    return () => ipcRenderer.removeListener('editor:exportProgress', handler);
  },
  onMenuAction: (cb) => {
    const handler = (_evt: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  },
  onStartupOpenBatchProject: (cb) => {
    const handler = (_evt: Electron.IpcRendererEvent, filePath: string) => cb(filePath);
    ipcRenderer.on('startup:openBatchProject', handler);
    return () => ipcRenderer.removeListener('startup:openBatchProject', handler);
  },
};

contextBridge.exposeInMainWorld('batchApi', api);
