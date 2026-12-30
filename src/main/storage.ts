import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  AppSettings,
  BatchJobConfig,
  DEFAULT_FILLER_WORDS,
  PreviousBatchSessionData,
  PreviousBatchSessionSummary,
  RecentProjectEntry,
  SingleExportPreferences,
  StartupBehavior,
  VadPreset,
} from '../shared/types';
import {
  removeRecentProject,
  sanitizeRecentProjects,
  upsertRecentProject,
} from '../shared/recentProjects';
import { getFfmpegPath, getFfprobePath } from './ffmpeg';
import { getPortableState } from './portable';
import {
  clearPreviousSession as clearPreviousSessionInDir,
  getPreviousSessionSummary as getPreviousSessionSummaryInDir,
  loadPreviousSession as loadPreviousSessionInDir,
  normalizeStartupBehavior,
  savePreviousSession as savePreviousSessionInDir,
  savePreviousSessionSync as savePreviousSessionSyncInDir,
} from './sessionStore';

interface PersistedSettings {
  customPresets: VadPreset[];
  defaultFillerWords: string[];
  lastModel: string;
  theme: 'dark' | 'light';
  startupBehavior: StartupBehavior;
  autoAnalyzeVadOnAdd: boolean;
  lastBatchConfig?: Partial<BatchJobConfig>;
  lastSingleExportPrefs?: SingleExportPreferences;
  recentProjects: RecentProjectEntry[];
}

interface PersistedSecrets {
  encryptedApiKeyBase64?: string;
  plainApiKey?: string;
}

function getUserDataPath(fileName: string): string {
  return path.join(app.getPath('userData'), fileName);
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

const DEFAULT_PERSISTED_SETTINGS: PersistedSettings = {
  customPresets: [],
  defaultFillerWords: [...DEFAULT_FILLER_WORDS],
  lastModel: 'openai/whisper-large-v3-turbo',
  theme: 'dark',
  startupBehavior: 'restore-prompt',
  autoAnalyzeVadOnAdd: false,
  recentProjects: [],
};

export function loadPersistedSettings(): PersistedSettings {
  const loaded = readJsonFile<Partial<PersistedSettings>>(
    getUserDataPath('settings.json'),
    {}
  );
  return {
    customPresets: Array.isArray(loaded.customPresets) ? loaded.customPresets : [],
    defaultFillerWords:
      Array.isArray(loaded.defaultFillerWords) && loaded.defaultFillerWords.length > 0
        ? loaded.defaultFillerWords
        : [...DEFAULT_FILLER_WORDS],
    lastModel: loaded.lastModel || DEFAULT_PERSISTED_SETTINGS.lastModel,
    theme: loaded.theme === 'light' ? 'light' : 'dark',
    startupBehavior: normalizeStartupBehavior(loaded.startupBehavior),
    autoAnalyzeVadOnAdd: Boolean(loaded.autoAnalyzeVadOnAdd),
    lastBatchConfig: loaded.lastBatchConfig,
    lastSingleExportPrefs: loaded.lastSingleExportPrefs,
    recentProjects: sanitizeRecentProjects(loaded.recentProjects),
  };
}

export function savePersistedSettings(patch: Partial<PersistedSettings>): PersistedSettings {
  const current = loadPersistedSettings();
  const next: PersistedSettings = { ...current, ...patch };
  if (patch.recentProjects !== undefined) {
    next.recentProjects = sanitizeRecentProjects(patch.recentProjects);
  }
  writeJsonFile(getUserDataPath('settings.json'), next);
  return next;
}

export function recordRecentProject(entry: RecentProjectEntry): RecentProjectEntry[] {
  const current = loadPersistedSettings();
  const nextList = upsertRecentProject(current.recentProjects, entry);
  savePersistedSettings({ recentProjects: nextList });
  return nextList;
}

export function removeRecentProjectEntry(filePath: string): RecentProjectEntry[] {
  const current = loadPersistedSettings();
  const nextList = removeRecentProject(current.recentProjects, filePath);
  savePersistedSettings({ recentProjects: nextList });
  return nextList;
}

export function clearRecentProjects(): RecentProjectEntry[] {
  savePersistedSettings({ recentProjects: [] });
  return [];
}

export function getStoredApiKey(): { key: string | null; source: 'stored' | 'env' | 'none' } {
  const secrets = readJsonFile<PersistedSecrets>(getUserDataPath('secrets.json'), {});

  if (secrets.encryptedApiKeyBase64 && safeStorage.isEncryptionAvailable()) {
    try {
      const buf = Buffer.from(secrets.encryptedApiKeyBase64, 'base64');
      const key = safeStorage.decryptString(buf).trim();
      if (key) return { key, source: 'stored' };
    } catch {
      // fall through
    }
  }

  if (secrets.plainApiKey && secrets.plainApiKey.trim()) {
    return { key: secrets.plainApiKey.trim(), source: 'stored' };
  }

  const envKey = process.env.OPENROUTER_API_KEY?.trim();
  if (envKey) {
    return { key: envKey, source: 'env' };
  }

  return { key: null, source: 'none' };
}

export function setStoredApiKey(apiKey: string): void {
  const trimmed = apiKey.trim();
  const filePath = getUserDataPath('secrets.json');

  if (!trimmed) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return;
  }

  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(trimmed).toString('base64');
    writeJsonFile(filePath, { encryptedApiKeyBase64: encrypted } satisfies PersistedSecrets);
  } else {
    writeJsonFile(filePath, { plainApiKey: trimmed } satisfies PersistedSecrets);
  }
}

export function getAppSettings(): AppSettings {
  const persisted = loadPersistedSettings();
  const api = getStoredApiKey();
  const portable = getPortableState();
  return {
    hasApiKey: Boolean(api.key),
    apiKeySource: api.source,
    ffmpegPath: getFfmpegPath(),
    ffprobePath: getFfprobePath(),
    isPortable: portable.isPortable,
    dataDir: portable.dataDir ?? app.getPath('userData'),
    customPresets: persisted.customPresets,
    defaultFillerWords: persisted.defaultFillerWords,
    lastModel: persisted.lastModel,
    theme: persisted.theme,
    startupBehavior: persisted.startupBehavior,
    autoAnalyzeVadOnAdd: persisted.autoAnalyzeVadOnAdd,
    lastBatchConfig: persisted.lastBatchConfig,
    lastSingleExportPrefs: persisted.lastSingleExportPrefs,
    recentProjects: persisted.recentProjects,
  };
}

export function getPreviousSessionSummary(): PreviousBatchSessionSummary | null {
  return getPreviousSessionSummaryInDir(app.getPath('userData'));
}

export async function loadPreviousSession(): Promise<PreviousBatchSessionData | null> {
  return loadPreviousSessionInDir(app.getPath('userData'));
}

export async function savePreviousSession(
  data: PreviousBatchSessionData
): Promise<PreviousBatchSessionSummary> {
  return savePreviousSessionInDir(app.getPath('userData'), data);
}

export function savePreviousSessionSync(
  data: PreviousBatchSessionData
): PreviousBatchSessionSummary {
  return savePreviousSessionSyncInDir(app.getPath('userData'), data);
}

export async function clearPreviousSession(): Promise<void> {
  return clearPreviousSessionInDir(app.getPath('userData'));
}
