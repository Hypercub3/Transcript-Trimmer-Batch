import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { BatchProjectFileData, ProjectFileData } from '../shared/types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

export async function saveProjectFile(filePath: string, data: ProjectFileData): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const json = JSON.stringify(data);
  const gzipped = await gzipAsync(Buffer.from(json, 'utf8'), { level: 6 });
  await fs.promises.writeFile(filePath, gzipped);
}

export async function loadProjectFile(filePath: string): Promise<ProjectFileData> {
  const buf = await fs.promises.readFile(filePath);
  let text: string;
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    text = (await gunzipAsync(buf)).toString('utf8');
  } else {
    text = buf.toString('utf8');
  }
  const parsed = JSON.parse(text) as ProjectFileData;
  if (!parsed || parsed.version !== 1 || !parsed.sourceFilePath) {
    throw new Error('Invalid or unsupported .ttrim project file.');
  }
  return parsed;
}

export async function saveBatchProjectFile(
  filePath: string,
  data: BatchProjectFileData
): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const json = JSON.stringify(data);
  const gzipped = await gzipAsync(Buffer.from(json, 'utf8'), { level: 6 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, gzipped);
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch {
    await fs.promises.writeFile(filePath, gzipped);
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

export async function loadBatchProjectFile(filePath: string): Promise<BatchProjectFileData> {
  const buf = await fs.promises.readFile(filePath);
  let text: string;
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    text = (await gunzipAsync(buf)).toString('utf8');
  } else {
    text = buf.toString('utf8');
  }
  const parsed = JSON.parse(text) as Partial<BatchProjectFileData>;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items) || !parsed.config) {
    throw new Error('Invalid or unsupported .tbatch batch project file.');
  }
  return {
    version: 1,
    kind: 'transcript-trimmer-batch-project',
    projectName:
      typeof parsed.projectName === 'string' && parsed.projectName.trim()
        ? parsed.projectName
        : path.basename(filePath, path.extname(filePath)),
    savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
    config: parsed.config,
    items: parsed.items,
    workStates:
      parsed.workStates && typeof parsed.workStates === 'object' ? parsed.workStates : {},
  };
}
