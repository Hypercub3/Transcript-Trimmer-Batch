import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  BatchJobConfig,
  BatchProjectFileData,
  BatchTranscriptExportOptions,
  EditorSavePatch,
  EditorSessionPayload,
  ExportOptions,
  ExportResult,
  ProjectFileData,
  SUPPORTED_MEDIA_EXTENSIONS,
  TimeInterval,
  TranscribeOptions,
  TranscriptData,
  TranscriptFormatKey,
  VadAnalysisData,
  VadConfig,
} from '../shared/types';
import { computeTrimmedDuration, getEnabledTranscriptFormats } from '../shared/timelineEngine';
import { BatchRunner, scanInputPathsWithStates, writeTranscriptOutputs } from './batchRunner';
import { parseBatchCliArgs, runHeadlessBatchCli } from './cli';
import { exportTrimmedAudio, ensurePlaybackFile, prunePlaybackCache } from './ffmpeg';
import { listOpenRouterSttModels, transcribeWithOpenRouter } from './openrouter';
import { configurePortablePaths } from './portable';
import {
  loadBatchProjectFile,
  saveBatchProjectFile,
  saveProjectFile,
} from './projectFile';
import {
  clearPreviousSession,
  clearRecentProjects,
  getAppSettings,
  getPreviousSessionSummary,
  getStoredApiKey,
  loadPersistedSettings,
  loadPreviousSession,
  recordRecentProject,
  removeRecentProjectEntry,
  savePersistedSettings,
  savePreviousSession,
  savePreviousSessionSync,
  setStoredApiKey,
} from './storage';

configurePortablePaths(app);

// Register custom streamable media protocol before app ready for interactive editor playback
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ttrim-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let batchRunner: BatchRunner | null = null;
let activeEditorTranscribeAbort: AbortController | null = null;
let activeEditorExportAbort: AbortController | null = null;
const mediaTokenMap = new Map<string, string>();

const rawArgv = process.argv.slice(1);
const isHeadlessCli =
  rawArgv.includes('--batch') || rawArgv.includes('--help') || rawArgv.includes('-h');

function registerPlaybackUrl(playbackFilePath: string): string {
  for (const [tok, p] of mediaTokenMap.entries()) {
    if (p === playbackFilePath) return `ttrim-media://media/${tok}`;
  }
  const token = crypto.randomBytes(12).toString('hex');
  mediaTokenMap.set(token, playbackFilePath);
  return `ttrim-media://media/${token}`;
}

function updateMediaTokenPath(oldPath: string, newPath: string): void {
  const oldLower = oldPath.toLowerCase();
  for (const [tok, p] of mediaTokenMap.entries()) {
    if (p.toLowerCase() === oldLower) {
      mediaTokenMap.set(tok, newPath);
    }
  }
}

function getMimeType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.wav':
      return 'audio/wav';
    case '.mp3':
      return 'audio/mpeg';
    case '.m4a':
    case '.aac':
      return 'audio/mp4';
    case '.flac':
      return 'audio/flac';
    case '.ogg':
      return 'audio/ogg';
    case '.webm':
      return 'audio/webm';
    default:
      return 'application/octet-stream';
  }
}

function getOrCreateRunner(): BatchRunner {
  if (!batchRunner) {
    batchRunner = new BatchRunner({
      appPath: app.getAppPath(),
      getApiKey: () => getStoredApiKey().key,
      onUpdate: (snapshot) => {
        mainWindow?.webContents.send('batch:update', snapshot);
      },
    });
  }
  return batchRunner;
}

function sendMenuAction(action: string): void {
  mainWindow?.webContents.send('menu:action', action);
}

function buildAppMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        { label: 'New Batch Project (Clear Queue)', accelerator: 'CmdOrCtrl+N', click: () => sendMenuAction('new-batch-project') },
        { type: 'separator' },
        { label: 'Add Audio / Video Files...', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('add-files') },
        { label: 'Add Folder (Recursive)...', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendMenuAction('add-folder') },
        { label: 'Add .ttrim Projects...', click: () => sendMenuAction('add-projects') },
        { type: 'separator' },
        { label: 'Open Batch Project (.tbatch)...', accelerator: 'CmdOrCtrl+Alt+O', click: () => sendMenuAction('open-batch-project') },
        { label: 'Save Project (.tbatch / .ttrim)', accelerator: 'CmdOrCtrl+S', click: () => sendMenuAction('save-project') },
        { label: 'Save Batch Project As (.tbatch)...', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenuAction('save-batch-project-as') },
        { label: 'Restore Previous Session', click: () => sendMenuAction('restore-previous') },
        { type: 'separator' },
        {
          label: 'Rename File...',
          accelerator: 'Shift+F2',
          registerAccelerator: false,
          click: () => sendMenuAction('rename-file'),
        },
        {
          label: 'Show File in Folder',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => sendMenuAction('show-in-folder'),
        },
        { label: 'Export Active File...', accelerator: 'CmdOrCtrl+E', click: () => sendMenuAction('export') },
        { type: 'separator' },
        { label: 'Settings...', accelerator: 'CmdOrCtrl+,', click: () => sendMenuAction('settings') },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          registerAccelerator: false,
          click: () => sendMenuAction('undo'),
        },
        {
          label: 'Redo',
          accelerator: 'CmdOrCtrl+Y',
          registerAccelerator: false,
          click: () => sendMenuAction('redo'),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find in Transcript',
          accelerator: 'CmdOrCtrl+F',
          registerAccelerator: false,
          click: () => sendMenuAction('find'),
        },
        { label: 'Transcribe Active File with OpenRouter', accelerator: 'CmdOrCtrl+T', click: () => sendMenuAction('transcribe') },
      ],
    },
    {
      label: 'Batch',
      submenu: [
        { label: 'Start / Resume Batch', accelerator: 'CmdOrCtrl+Enter', click: () => sendMenuAction('run-batch') },
        { label: 'Transcribe Selected', click: () => sendMenuAction('transcribe-all') },
        { label: 'Show CLI Equivalent...', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendMenuAction('show-cli') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Inline / Markup View', accelerator: 'CmdOrCtrl+1', click: () => sendMenuAction('view-inline') },
        { label: 'Clean Edited View', accelerator: 'CmdOrCtrl+2', click: () => sendMenuAction('view-clean') },
        { label: 'Side-by-Side Diff View', accelerator: 'CmdOrCtrl+3', click: () => sendMenuAction('view-diff') },
        { type: 'separator' },
        { label: 'Toggle Theme', accelerator: 'CmdOrCtrl+Shift+L', click: () => sendMenuAction('toggle-theme') },
        { type: 'separator' },
        ...(process.env.VITE_DEV_SERVER_URL ? [{ role: 'reload' as const }] : []),
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts...', accelerator: 'CmdOrCtrl+/', click: () => sendMenuAction('shortcuts') },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function resolveIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(app.getAppPath(), 'resources', 'icon.ico'),
    path.join(__dirname, '..', 'resources', 'icon.ico'),
  ];
  return candidates.find((c) => c && fs.existsSync(c));
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    title: 'Transcript Trimmer Batch',
    icon: resolveIconPath(),
    backgroundColor: '#0d1017',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  const startupPaths = rawArgv.filter(
    (arg) => arg && !arg.startsWith('-') && arg !== '.' && fs.existsSync(arg)
  );
  if (startupPaths.length > 0) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const batchProjectArg = startupPaths.find((p) => {
          const lower = p.toLowerCase();
          return lower.endsWith('.tbatch') || lower.endsWith('.ttrim-batch');
        });
        if (batchProjectArg) {
          mainWindow?.webContents.send('startup:openBatchProject', path.resolve(batchProjectArg));
          return;
        }
        const runner = getOrCreateRunner();
        const existing = new Set(runner.getSnapshot().items.map((i) => i.filePath));
        const scanned = await scanInputPathsWithStates(startupPaths, existing);
        runner.addItems(scanned.items, scanned.initialWorkStates);
      } catch {
        // ignore startup scan errors
      }
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  if (isHeadlessCli) {
    try {
      const persisted = loadPersistedSettings();
      const parsed = parseBatchCliArgs(
        rawArgv,
        persisted.customPresets,
        persisted.defaultFillerWords
      );
      const exitCode = await runHeadlessBatchCli(parsed, {
        appPath: app.getAppPath(),
        getApiKey: () => getStoredApiKey().key,
      });
      app.exit(exitCode);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      app.exit(1);
    }
    return;
  }

  // Handle ttrim-media:// with full HTTP 206 Byte-Range streaming for instant audio seeking
  protocol.handle('ttrim-media', async (request) => {
    const url = new URL(request.url);
    const token = url.pathname.replace(/^\/+/, '');
    const filePath = mediaTokenMap.get(token);

    if (!filePath || !fs.existsSync(filePath)) {
      return new Response('Media file not found', { status: 404 });
    }

    const stat = await fs.promises.stat(filePath);
    const totalSize = stat.size;
    const mime = getMimeType(filePath);
    const rangeHeader = request.headers.get('range');

    if (rangeHeader) {
      const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(totalSize - 1, parseInt(match[2], 10)) : totalSize - 1;
        if (start >= totalSize || end < start) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${totalSize}` },
          });
        }
        const chunkSize = end - start + 1;
        const nodeStream = fs.createReadStream(filePath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream;
        return new Response(webStream, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(chunkSize),
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }
    }

    const nodeStream = fs.createReadStream(filePath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
      },
    });
  });

  buildAppMenu();
  registerIpcHandlers();
  createWindow();
  prunePlaybackCache().catch(() => {});

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', async () => {
  activeEditorTranscribeAbort?.abort();
  activeEditorExportAbort?.abort();
  if (batchRunner) {
    await batchRunner.destroy();
  }
  await prunePlaybackCache().catch(() => {});
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function registerIpcHandlers(): void {
  const mediaExts = [...SUPPORTED_MEDIA_EXTENSIONS].map((e) => e.slice(1));

  ipcMain.handle('dialog:pickFiles', async (_evt, kind: 'media' | 'projects' | 'all') => {
    const filters =
      kind === 'projects'
        ? [{ name: 'Transcript Trimmer Projects (.ttrim)', extensions: ['ttrim'] }]
        : kind === 'media'
          ? [{ name: 'Audio & Video Media', extensions: mediaExts }]
          : [
              { name: 'Audio, Video & Projects', extensions: [...mediaExts, 'ttrim'] },
              { name: 'All Files', extensions: ['*'] },
            ];

    const res = await dialog.showOpenDialog(mainWindow!, {
      title: kind === 'projects' ? 'Add .ttrim Projects' : 'Add Audio / Video Files',
      properties: ['openFile', 'multiSelections'],
      filters,
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pickFolders', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Add Folder(s) to Batch Queue (Recursive)',
      properties: ['openDirectory', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pickOutputDir', async (_evt, defaultPath?: string) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose Output Folder',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('batch:getSnapshot', () => getOrCreateRunner().getSnapshot());

  ipcMain.handle('batch:addPaths', async (_evt, paths: string[]) => {
    const runner = getOrCreateRunner();
    const existing = new Set(runner.getSnapshot().items.map((i) => i.filePath));
    const scanned = await scanInputPathsWithStates(paths, existing);
    const added = runner.addItems(scanned.items, scanned.initialWorkStates);
    return {
      addedCount: added.length,
      addedIds: added.map((i) => i.id),
      snapshot: runner.getSnapshot(),
    };
  });

  ipcMain.handle('batch:removeItem', (_evt, id: string) => {
    const runner = getOrCreateRunner();
    runner.removeItem(id);
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:setItemSelected', (_evt, params: { id: string; selected: boolean }) => {
    const runner = getOrCreateRunner();
    runner.setItemSelected(params.id, params.selected);
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:setAllSelected', (_evt, selected: boolean) => {
    const runner = getOrCreateRunner();
    runner.setAllSelected(selected);
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:clearCompleted', () => {
    const runner = getOrCreateRunner();
    runner.clearCompleted();
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:clearAll', () => {
    const runner = getOrCreateRunner();
    runner.clearAll();
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:removeSelected', () => {
    const runner = getOrCreateRunner();
    runner.removeSelected();
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:removeItems', (_evt, itemIds: string[]) => {
    const runner = getOrCreateRunner();
    runner.removeItems(itemIds);
    return runner.getSnapshot();
  });

  ipcMain.handle(
    'batch:renameItem',
    async (_evt, params: { itemId: string; newName: string }) => {
      const runner = getOrCreateRunner();
      const result = await runner.renameItem(params.itemId, params.newName);
      if (result.oldPath !== result.newPath) {
        updateMediaTokenPath(result.oldPath, result.newPath);
      }
      return result;
    }
  );

  ipcMain.handle('batch:resetItems', (_evt, itemIds: string[]) => {
    const runner = getOrCreateRunner();
    const count = runner.resetItemsToQueued(itemIds);
    return { count, snapshot: runner.getSnapshot() };
  });

  ipcMain.handle('batch:resetFailed', () => {
    const runner = getOrCreateRunner();
    const count = runner.resetFailedToQueued();
    return { count, snapshot: runner.getSnapshot() };
  });

  ipcMain.handle('batch:resetAll', () => {
    const runner = getOrCreateRunner();
    runner.resetAllToQueued();
    return runner.getSnapshot();
  });

  ipcMain.handle(
    'batch:resetItemVad',
    (_evt, params: { itemId: string; batchVadConfig: VadConfig }) => {
      return getOrCreateRunner().resetItemVadToBatch(params.itemId, params.batchVadConfig);
    }
  );

  ipcMain.handle(
    'batch:resetItemsVad',
    (_evt, params: { itemIds: string[]; batchVadConfig: VadConfig }) => {
      return getOrCreateRunner().resetItemsVadToBatch(params.itemIds, params.batchVadConfig);
    }
  );

  ipcMain.handle(
    'batch:clearManualOverrides',
    (_evt, params: { itemIds: string[]; batchVadConfig: VadConfig }) => {
      return getOrCreateRunner().clearManualOverridesInItems(
        params.itemIds,
        params.batchVadConfig
      );
    }
  );

  ipcMain.handle(
    'batch:applyCustomVad',
    (_evt, params: { itemIds: string[]; vadConfig: VadConfig; presetName?: string }) => {
      return getOrCreateRunner().applyCustomVadToItems(
        params.itemIds,
        params.vadConfig,
        params.presetName
      );
    }
  );

  ipcMain.handle(
    'batch:applyFillerCuts',
    (_evt, params: { itemIds: string[]; fillerWords: string[]; batchVadConfig: VadConfig }) => {
      return getOrCreateRunner().applyFillerCutsToItems(
        params.itemIds,
        params.fillerWords,
        params.batchVadConfig
      );
    }
  );

  ipcMain.handle(
    'batch:countPhraseMatches',
    (_evt, params: { itemIds: string[]; phrase: string }) => {
      return getOrCreateRunner().countPhraseMatchesInItems(params.itemIds, params.phrase);
    }
  );

  ipcMain.handle(
    'batch:cutPhrase',
    (_evt, params: { itemIds: string[]; phrase: string; batchVadConfig: VadConfig }) => {
      return getOrCreateRunner().cutPhraseInItems(
        params.itemIds,
        params.phrase,
        params.batchVadConfig
      );
    }
  );

  ipcMain.handle(
    'batch:analyzeVad',
    async (_evt, config: BatchJobConfig, opts?: { itemIds?: string[] }) => {
      const runner = getOrCreateRunner();
      return runner.analyzeVad(config, opts);
    }
  );

  ipcMain.handle(
    'batch:exportTranscripts',
    async (
      _evt,
      params: { itemIds: string[]; options: BatchTranscriptExportOptions }
    ) => {
      const runner = getOrCreateRunner();
      return runner.exportTranscriptsForItems(params.itemIds, params.options);
    }
  );

  const DIRECT_PLAYABLE_EXTS = new Set([
    '.wav',
    '.mp3',
    '.m4a',
    '.flac',
    '.ogg',
    '.aac',
    '.opus',
    '.webm',
    '.mp4',
  ]);

  ipcMain.handle('queue:getAuditionUrl', async (_evt, itemId: string) => {
    const runner = getOrCreateRunner();
    const { sourceFilePath, durationSec } = await runner.resolveAuditionSource(itemId);
    const ext = path.extname(sourceFilePath).toLowerCase();
    const playablePath = DIRECT_PLAYABLE_EXTS.has(ext)
      ? sourceFilePath
      : await ensurePlaybackFile(sourceFilePath, true, durationSec);
    return {
      url: registerPlaybackUrl(playablePath),
      durationSec,
    };
  });

  ipcMain.handle('batch:recomputeInherited', (_evt, batchVadConfig: VadConfig) => {
    return getOrCreateRunner().recomputeInheritedPreviews(batchVadConfig);
  });

  ipcMain.handle(
    'batch:start',
    async (
      _evt,
      config: BatchJobConfig,
      opts?: { rerunCompleted?: boolean; itemIds?: string[]; persistConfig?: boolean }
    ) => {
      if (opts?.persistConfig !== false) {
        savePersistedSettings({
          lastModel: config.transcribeOptions.model,
          lastBatchConfig: config,
        });
      }
      const runner = getOrCreateRunner();
      return runner.start(config, opts);
    }
  );

  ipcMain.handle(
    'batch:transcribeAll',
    async (_evt, config: BatchJobConfig, opts?: { itemIds?: string[]; force?: boolean }) => {
      savePersistedSettings({
        lastModel: config.transcribeOptions.model,
        lastBatchConfig: config,
      });
      const runner = getOrCreateRunner();
      return runner.transcribeAll(config, opts);
    }
  );

  ipcMain.handle('batch:pause', () => {
    const runner = getOrCreateRunner();
    runner.pause();
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:resume', () => {
    const runner = getOrCreateRunner();
    runner.resume();
    return runner.getSnapshot();
  });

  ipcMain.handle('batch:cancel', () => {
    const runner = getOrCreateRunner();
    runner.cancel();
    return runner.getSnapshot();
  });

  // Previous batch session persistence & restore
  ipcMain.handle('session:getPreviousSummary', () => {
    return getPreviousSessionSummary();
  });

  ipcMain.handle('session:restorePrevious', async () => {
    const saved = await loadPreviousSession();
    if (!saved) return null;
    const runner = getOrCreateRunner();
    const { snapshot, missingCount } = runner.restoreSessionData(saved);
    return {
      snapshot,
      config: saved.config,
      projectPath: saved.projectPath ?? null,
      missingCount,
      savedAt: saved.savedAt,
    };
  });

  ipcMain.handle(
    'session:savePrevious',
    async (_evt, params: { config: BatchJobConfig; projectPath?: string | null }) => {
      const runner = getOrCreateRunner();
      const snap = runner.getSnapshot();
      if (snap.items.length === 0) return null;
      const payload = runner.exportSessionData(params.config);
      payload.projectPath = params.projectPath ?? null;
      return savePreviousSession(payload);
    }
  );

  ipcMain.on(
    'session:savePreviousSync',
    (evt, params: { config: BatchJobConfig; projectPath?: string | null }) => {
      try {
        const runner = getOrCreateRunner();
        const snap = runner.getSnapshot();
        if (snap.items.length > 0) {
          const payload = runner.exportSessionData(params.config);
          payload.projectPath = params.projectPath ?? null;
          savePreviousSessionSync(payload);
        }
        evt.returnValue = true;
      } catch {
        evt.returnValue = false;
      }
    }
  );

  ipcMain.handle('session:clearPrevious', async () => {
    await clearPreviousSession();
  });

  // Batch Project (.tbatch) export & re-import
  ipcMain.handle('batchProject:saveDialog', async (_evt, defaultName: string) => {
    const cleanDefault =
      defaultName.endsWith('.tbatch') || defaultName.endsWith('.ttrim-batch')
        ? defaultName
        : `${defaultName}.tbatch`;
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Export Batch Project (.tbatch)',
      defaultPath: cleanDefault,
      filters: [
        { name: 'Transcript Trimmer Batch Project', extensions: ['tbatch', 'ttrim-batch'] },
      ],
    });
    return res.canceled ? null : res.filePath ?? null;
  });

  ipcMain.handle('batchProject:openDialog', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open Batch Project (.tbatch)',
      properties: ['openFile'],
      filters: [
        { name: 'Transcript Trimmer Batch Project', extensions: ['tbatch', 'ttrim-batch'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle(
    'batchProject:save',
    async (_evt, params: { filePath: string; config: BatchJobConfig }) => {
      const runner = getOrCreateRunner();
      const exported = runner.exportSessionData(params.config);
      const data: BatchProjectFileData = {
        version: 1,
        kind: 'transcript-trimmer-batch-project',
        projectName: path.basename(params.filePath, path.extname(params.filePath)),
        savedAt: exported.savedAt,
        config: exported.config,
        items: exported.items,
        workStates: exported.workStates,
      };
      await saveBatchProjectFile(params.filePath, data);
      const recentProjects = recordRecentProject({
        filePath: path.resolve(params.filePath),
        projectName: data.projectName,
        lastOpenedAt: data.savedAt,
        fileCount: data.items.length,
      });
      return {
        filePath: params.filePath,
        projectName: data.projectName,
        fileCount: data.items.length,
        savedAt: data.savedAt,
        recentProjects,
      };
    }
  );

  ipcMain.handle('batchProject:load', async (_evt, filePath: string) => {
    const resolvedPath = path.resolve(filePath);
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Project file not found: ${resolvedPath}`);
    }
    const loaded = await loadBatchProjectFile(resolvedPath);
    const runner = getOrCreateRunner();
    const { snapshot, missingCount } = runner.restoreSessionData({
      version: 1,
      savedAt: loaded.savedAt,
      projectPath: resolvedPath,
      config: loaded.config,
      items: loaded.items,
      workStates: loaded.workStates,
    });
    const recentProjects = recordRecentProject({
      filePath: resolvedPath,
      projectName: loaded.projectName,
      lastOpenedAt: new Date().toISOString(),
      fileCount: loaded.items.length,
    });
    return {
      filePath: resolvedPath,
      projectName: loaded.projectName,
      savedAt: loaded.savedAt,
      config: loaded.config,
      snapshot,
      missingCount,
      recentProjects,
    };
  });

  ipcMain.handle('recentProjects:remove', (_evt, filePath: string) => {
    return removeRecentProjectEntry(filePath);
  });

  ipcMain.handle('recentProjects:clear', () => {
    return clearRecentProjects();
  });

  // Embedded single-file Editor IPC handlers
  ipcMain.handle('editor:openItem', async (evt, itemId: string): Promise<EditorSessionPayload> => {
    const runner = getOrCreateRunner();
    const loaded = await runner.loadItemForEditor(itemId, (percent, message) => {
      evt.sender.send('editor:loadProgress', { percent, message });
    });
    const playbackUrl = registerPlaybackUrl(loaded.playbackFilePath);
    const persisted = loadPersistedSettings();
    return {
      itemId: loaded.itemId,
      sourceFilePath: loaded.sourceFilePath,
      media: {
        ...loaded.media,
        playbackFilePath: loaded.playbackFilePath,
        playbackUrl,
      },
      waveform: loaded.waveform,
      vad: loaded.vad,
      transcript: loaded.transcript,
      manualOverrides: loaded.manualOverrides,
      wordEdits: loaded.wordEdits,
      fillerWords: loaded.fillerWords ?? persisted.defaultFillerWords,
      transcribeOptions: loaded.transcribeOptions,
      hasCustomVad: loaded.hasCustomVad,
      customVadConfig: loaded.customVadConfig,
      projectPath: loaded.projectPath,
      isProject: loaded.isProject,
      hasExportedOutputs: loaded.hasExportedOutputs,
      initialEdited: loaded.initialEdited,
    };
  });

  ipcMain.handle('editor:saveState', (_evt, patch: EditorSavePatch) => {
    return getOrCreateRunner().saveEditorState(patch);
  });

  ipcMain.handle(
    'editor:transcribe',
    async (
      evt,
      params: {
        filePath: string;
        duration: number;
        vad: VadAnalysisData | null;
        options: TranscribeOptions;
        keptIntervals?: TimeInterval[];
      }
    ): Promise<TranscriptData> => {
      const { key } = getStoredApiKey();
      if (!key) {
        throw new Error('No OpenRouter API key found. Add it in Settings or set OPENROUTER_API_KEY.');
      }
      savePersistedSettings({ lastModel: params.options.model });
      activeEditorTranscribeAbort?.abort();
      const controller = new AbortController();
      activeEditorTranscribeAbort = controller;
      try {
        return await transcribeWithOpenRouter(
          params.filePath,
          params.duration,
          params.vad,
          params.options,
          key,
          (prog) => evt.sender.send('editor:transcribeProgress', prog),
          { signal: controller.signal, keptIntervals: params.keptIntervals }
        );
      } finally {
        if (activeEditorTranscribeAbort === controller) {
          activeEditorTranscribeAbort = null;
        }
      }
    }
  );

  ipcMain.handle('editor:cancelTranscribe', () => {
    activeEditorTranscribeAbort?.abort();
    activeEditorTranscribeAbort = null;
  });

  ipcMain.handle('editor:saveProjectDialog', async (_evt, defaultName: string) => {
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save Transcript Trimmer Project',
      defaultPath: defaultName.endsWith('.ttrim') ? defaultName : `${defaultName}.ttrim`,
      filters: [{ name: 'Transcript Trimmer Project', extensions: ['ttrim'] }],
    });
    return res.canceled ? null : res.filePath ?? null;
  });

  ipcMain.handle(
    'editor:saveProject',
    async (_evt, params: { filePath: string; data: ProjectFileData }) => {
      await saveProjectFile(params.filePath, params.data);
    }
  );

  ipcMain.handle(
    'editor:chooseExportPath',
    async (
      _evt,
      params: {
        defaultName: string;
        format: string;
        transcriptOnly?: boolean;
        transcriptFormat?: TranscriptFormatKey;
        multipleFormats?: boolean;
      }
    ) => {
      if (params.transcriptOnly) {
        const txExt = (params.transcriptFormat || 'txt').toLowerCase();
        const txLabelMap: Record<string, string> = {
          txt: 'Plain Text Transcript',
          srt: 'SubRip Subtitles',
          vtt: 'WebVTT Subtitles',
          json: 'Word-Timed JSON Transcript',
        };
        const filterName = params.multipleFormats
          ? `Transcript Base Filename (.${txExt} + selected formats)`
          : `${txLabelMap[txExt] ?? txExt.toUpperCase()} (.${txExt})`;
        const res = await dialog.showSaveDialog(mainWindow!, {
          title: params.multipleFormats
            ? 'Export Transcripts (Choose Base Filename)'
            : 'Export Transcript',
          defaultPath: `${params.defaultName}.${txExt}`,
          filters: [{ name: filterName, extensions: [txExt] }],
        });
        return res.canceled ? null : res.filePath ?? null;
      }

      const ext = params.format.toLowerCase();
      const res = await dialog.showSaveDialog(mainWindow!, {
        title: 'Export Trimmed Audio',
        defaultPath: `${params.defaultName}.${ext}`,
        filters: [{ name: `${ext.toUpperCase()} Audio`, extensions: [ext] }],
      });
      return res.canceled ? null : res.filePath ?? null;
    }
  );

  ipcMain.handle(
    'editor:runExport',
    async (
      evt,
      params: {
        inputPath: string;
        keptIntervals: TimeInterval[];
        options: ExportOptions;
        transcript: TranscriptData | null;
      }
    ): Promise<ExportResult> => {
      if (params.options.transcriptOnly) {
        if (!params.transcript || params.transcript.words.length === 0) {
          throw new Error('No transcript available to export. Transcribe the file first.');
        }
        const enabledFormats = getEnabledTranscriptFormats(params.options.exportTranscripts);
        if (enabledFormats.length === 0) {
          throw new Error('Select at least one transcript format (TXT, SRT, VTT, or JSON).');
        }

        const timing = params.options.transcriptTiming === 'original' ? 'original' : 'retimed';
        const crossfadeSec =
          timing === 'original' ? 0 : Math.max(0, params.options.crossfadeMs) / 1000;
        const lastWordEnd =
          params.transcript.words[params.transcript.words.length - 1]?.end ?? 0;
        const intervals =
          timing === 'original'
            ? params.options.selectionRange
              ? [params.options.selectionRange]
              : [{ start: 0, end: Math.max(lastWordEnd, params.keptIntervals[params.keptIntervals.length - 1]?.end ?? 0) }]
            : params.keptIntervals;

        evt.sender.send('editor:exportProgress', {
          percent: 35,
          message: 'Writing transcript files...',
        });

        const transcriptPaths = await writeTranscriptOutputs(
          params.options.outputPath,
          params.transcript,
          intervals,
          crossfadeSec,
          params.options.exportTranscripts,
          {
            timing,
            selectionRange: params.options.selectionRange,
          }
        );

        evt.sender.send('editor:exportProgress', {
          percent: 100,
          message: 'Transcript export complete.',
        });

        return {
          audioPath: null,
          transcriptPaths,
          trimmedDuration: computeTrimmedDuration(intervals, crossfadeSec),
        };
      }

      activeEditorExportAbort?.abort();
      const controller = new AbortController();
      activeEditorExportAbort = controller;
      try {
        const trimmedDuration = await exportTrimmedAudio(
          params.inputPath,
          params.keptIntervals,
          params.options,
          (prog) => evt.sender.send('editor:exportProgress', prog),
          controller.signal
        );

        const crossfadeSec = Math.max(0, params.options.crossfadeMs) / 1000;
        const transcriptPaths =
          params.transcript && params.transcript.words.length > 0
            ? await writeTranscriptOutputs(
                params.options.outputPath,
                params.transcript,
                params.keptIntervals,
                crossfadeSec,
                params.options.exportTranscripts
              )
            : [];

        return {
          audioPath: params.options.outputPath,
          transcriptPaths,
          trimmedDuration,
        };
      } finally {
        if (activeEditorExportAbort === controller) {
          activeEditorExportAbort = null;
        }
      }
    }
  );

  ipcMain.handle('editor:cancelExport', () => {
    activeEditorExportAbort?.abort();
    activeEditorExportAbort = null;
  });

  ipcMain.handle('openrouter:listModels', async () => {
    const { key } = getStoredApiKey();
    return listOpenRouterSttModels(key);
  });

  ipcMain.handle('settings:get', () => getAppSettings());

  ipcMain.handle('settings:setApiKey', (_evt, apiKey: string) => {
    setStoredApiKey(apiKey);
    return getAppSettings();
  });

  ipcMain.handle(
    'settings:save',
    (_evt, patch: Parameters<typeof savePersistedSettings>[0]) => {
      savePersistedSettings(patch);
      return getAppSettings();
    }
  );

  ipcMain.handle('shell:showInFolder', async (_evt, filePath: string) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return { opened: false, error: 'File or folder does not exist yet.' };
    }
    shell.showItemInFolder(filePath);
    return { opened: true };
  });

  ipcMain.handle('shell:openPath', async (_evt, targetPath: string) => {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return {
        opened: false,
        error: 'Folder does not exist yet — it will be created when the batch runs.',
      };
    }
    const err = await shell.openPath(targetPath);
    return err ? { opened: false, error: err } : { opened: true };
  });
}
