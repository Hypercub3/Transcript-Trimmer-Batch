import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  BatchWorkflowMode,
  PreviousBatchSessionData,
  PreviousBatchSessionSummary,
  StartupBehavior,
} from '../shared/types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

export const LAST_SESSION_DATA_FILE = 'last-batch-session.json.gz';
export const LAST_SESSION_META_FILE = 'last-batch-session-meta.json';

interface StoredSessionMeta {
  version: 1;
  savedAt: string;
  workflowMode: BatchWorkflowMode;
  totalDuration: number;
  doneCount: number;
  editedCount: number;
  customVadCount: number;
  transcribedCount: number;
  filePaths: string[];
  sampleFileNames: string[];
}

export function normalizeStartupBehavior(value: unknown): StartupBehavior {
  return value === 'clean-canvas' ? 'clean-canvas' : 'restore-prompt';
}

function buildSessionMeta(data: PreviousBatchSessionData): StoredSessionMeta {
  const items = Array.isArray(data.items) ? data.items : [];
  const totalDuration = items.reduce((acc, i) => acc + (i.durationSec || 0), 0);
  const doneCount = items.filter((i) => i.status === 'done').length;
  const editedCount = items.filter((i) => i.edited || i.manualOverrideCount > 0 || i.wordEditCount > 0).length;
  const customVadCount = items.filter((i) => i.hasCustomVad).length;
  const transcribedCount = items.filter((i) => i.hasTranscript).length;

  return {
    version: 1,
    savedAt: data.savedAt || new Date().toISOString(),
    workflowMode: data.config?.workflowMode ?? 'trim-export',
    totalDuration,
    doneCount,
    editedCount,
    customVadCount,
    transcribedCount,
    filePaths: items.map((i) => i.filePath),
    sampleFileNames: items.slice(0, 3).map((i) => i.fileName),
  };
}

function toSummary(meta: StoredSessionMeta): PreviousBatchSessionSummary {
  const filePaths = Array.isArray(meta.filePaths) ? meta.filePaths : [];
  let existingFileCount = 0;
  for (const fp of filePaths) {
    if (fp && fs.existsSync(fp)) existingFileCount++;
  }
  const fileCount = filePaths.length;
  return {
    savedAt: meta.savedAt,
    fileCount,
    existingFileCount,
    missingFileCount: Math.max(0, fileCount - existingFileCount),
    totalDuration: typeof meta.totalDuration === 'number' ? meta.totalDuration : 0,
    doneCount: typeof meta.doneCount === 'number' ? meta.doneCount : 0,
    editedCount: typeof meta.editedCount === 'number' ? meta.editedCount : 0,
    customVadCount: typeof meta.customVadCount === 'number' ? meta.customVadCount : 0,
    transcribedCount: typeof meta.transcribedCount === 'number' ? meta.transcribedCount : 0,
    workflowMode: meta.workflowMode ?? 'trim-export',
    sampleFileNames: Array.isArray(meta.sampleFileNames) ? meta.sampleFileNames : [],
  };
}

async function atomicWriteFile(filePath: string, content: Buffer | string): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, content);
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch {
    await fs.promises.writeFile(filePath, content);
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

function atomicWriteFileSync(filePath: string, content: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content);
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, content);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export async function savePreviousSession(
  userDataDir: string,
  data: PreviousBatchSessionData
): Promise<PreviousBatchSessionSummary> {
  const dataPath = path.join(userDataDir, LAST_SESSION_DATA_FILE);
  const metaPath = path.join(userDataDir, LAST_SESSION_META_FILE);

  const meta = buildSessionMeta(data);
  const json = JSON.stringify(data);
  const gzipped = await gzipAsync(Buffer.from(json, 'utf8'), { level: 4 });

  await atomicWriteFile(dataPath, gzipped);
  await atomicWriteFile(metaPath, JSON.stringify(meta, null, 2));

  return toSummary(meta);
}

export function savePreviousSessionSync(
  userDataDir: string,
  data: PreviousBatchSessionData
): PreviousBatchSessionSummary {
  const dataPath = path.join(userDataDir, LAST_SESSION_DATA_FILE);
  const metaPath = path.join(userDataDir, LAST_SESSION_META_FILE);

  const meta = buildSessionMeta(data);
  const json = JSON.stringify(data);
  const gzipped = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 4 });

  atomicWriteFileSync(dataPath, gzipped);
  atomicWriteFileSync(metaPath, JSON.stringify(meta, null, 2));

  return toSummary(meta);
}

export function getPreviousSessionSummary(
  userDataDir: string
): PreviousBatchSessionSummary | null {
  const dataPath = path.join(userDataDir, LAST_SESSION_DATA_FILE);
  const metaPath = path.join(userDataDir, LAST_SESSION_META_FILE);

  if (!fs.existsSync(dataPath) || !fs.existsSync(metaPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(metaPath, 'utf8');
    const meta = JSON.parse(raw) as Partial<StoredSessionMeta>;
    if (!meta || meta.version !== 1 || !Array.isArray(meta.filePaths) || meta.filePaths.length === 0) {
      return null;
    }
    return toSummary({
      version: 1,
      savedAt: typeof meta.savedAt === 'string' ? meta.savedAt : '',
      workflowMode: meta.workflowMode ?? 'trim-export',
      totalDuration: typeof meta.totalDuration === 'number' ? meta.totalDuration : 0,
      doneCount: typeof meta.doneCount === 'number' ? meta.doneCount : 0,
      editedCount: typeof meta.editedCount === 'number' ? meta.editedCount : 0,
      customVadCount: typeof meta.customVadCount === 'number' ? meta.customVadCount : 0,
      transcribedCount: typeof meta.transcribedCount === 'number' ? meta.transcribedCount : 0,
      filePaths: meta.filePaths,
      sampleFileNames: Array.isArray(meta.sampleFileNames) ? meta.sampleFileNames : [],
    });
  } catch {
    return null;
  }
}

export async function loadPreviousSession(
  userDataDir: string
): Promise<PreviousBatchSessionData | null> {
  const dataPath = path.join(userDataDir, LAST_SESSION_DATA_FILE);
  if (!fs.existsSync(dataPath)) {
    return null;
  }

  try {
    const buf = await fs.promises.readFile(dataPath);
    let text: string;
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
      text = (await gunzipAsync(buf)).toString('utf8');
    } else {
      text = buf.toString('utf8');
    }
    const parsed = JSON.parse(text) as Partial<PreviousBatchSessionData>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items) || !parsed.config) {
      return null;
    }
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      projectPath: typeof parsed.projectPath === 'string' ? parsed.projectPath : null,
      config: parsed.config,
      items: parsed.items,
      workStates: parsed.workStates && typeof parsed.workStates === 'object' ? parsed.workStates : {},
    };
  } catch {
    return null;
  }
}

export async function clearPreviousSession(userDataDir: string): Promise<void> {
  const dataPath = path.join(userDataDir, LAST_SESSION_DATA_FILE);
  const metaPath = path.join(userDataDir, LAST_SESSION_META_FILE);
  await Promise.all([
    fs.promises.unlink(dataPath).catch(() => {}),
    fs.promises.unlink(metaPath).catch(() => {}),
  ]);
}
