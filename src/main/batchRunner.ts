import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BatchFileItem,
  BatchJobConfig,
  BatchRunnerSnapshot,
  BatchTranscriptExportOptions,
  BatchTranscriptExportResult,
  EditorSavePatch,
  ManualOverride,
  MediaInfo,
  PersistedItemWorkState,
  PreviousBatchSessionData,
  ProjectFileData,
  RenameItemResult,
  SUPPORTED_MEDIA_EXTENSIONS,
  TimeInterval,
  TranscribeOptions,
  TranscriptData,
  TranscriptExportTiming,
  TranscriptFormatKey,
  VadAnalysisData,
  VadConfig,
  WaveformData,
} from '../shared/types';
import {
  buildFillerWordOverrides,
  computeEffectiveKeptIntervals,
  computeTranscriptWordsForExport,
  computeTrimmedDuration,
  findFillerWordIndices,
  formatDurationHuman,
  generateRetimedJson,
  generateRetimedSrt,
  generateRetimedTxt,
  generateRetimedVtt,
  getEnabledTranscriptFormats,
  hasCustomEditorEdits,
  resolveBatchOutputPath,
  resolveBatchTranscriptOutputPaths,
} from '../shared/timelineEngine';
import { validateRenamedFileName } from '../shared/fileRename';
import {
  computeWaveformPeaks,
  decodeToPcm16kMono,
  ensurePlaybackFile,
  exportTrimmedAudio,
  probeMedia,
} from './ffmpeg';
import { transcribeWithOpenRouter } from './openrouter';
import { loadProjectFile, saveProjectFile } from './projectFile';
import { resolveSileroModelPath, VadWorkerPool } from './vadPool';

interface DiscoveredFile {
  filePath: string;
  relativeDir: string;
  isProject: boolean;
}

interface ItemWorkState {
  sourceFilePath: string;
  vad: VadAnalysisData | null;
  waveform: WaveformData | null;
  transcript: TranscriptData | null;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
  fillerWords: string[] | null;
  transcribeOptions: TranscribeOptions | null;
  durationSec: number;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  projectPath: string | null;
}

export interface LoadedEditorData {
  itemId: string;
  sourceFilePath: string;
  media: MediaInfo;
  playbackFilePath: string;
  waveform: WaveformData;
  vad: VadAnalysisData;
  transcript: TranscriptData | null;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
  fillerWords: string[] | null;
  transcribeOptions: TranscribeOptions | null;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  projectPath: string | null;
  isProject: boolean;
  hasExportedOutputs: boolean;
  initialEdited: boolean;
}

interface EditorSessionMeta {
  status: BatchFileItem['status'];
  stage: string;
  percent: number;
  selected: boolean;
  edited: boolean;
  log: string;
  error: string | null;
  hasTranscript: boolean;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function isSupportedInputFile(filePath: string): { supported: boolean; isProject: boolean } {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.ttrim') return { supported: true, isProject: true };
  if (SUPPORTED_MEDIA_EXTENSIONS.has(ext)) return { supported: true, isProject: false };
  return { supported: false, isProject: false };
}

function applyWordEdits(
  transcript: TranscriptData | null,
  wordEdits: Record<string, string>
): TranscriptData | null {
  if (!transcript) return null;
  if (Object.keys(wordEdits).length === 0) return transcript;
  return {
    ...transcript,
    words: transcript.words.map((w) =>
      wordEdits[w.id] !== undefined ? { ...w, editedText: wordEdits[w.id] } : w
    ),
  };
}

function extractWordEdits(transcript: TranscriptData | null): Record<string, string> {
  const edits: Record<string, string> = {};
  for (const w of transcript?.words ?? []) {
    if (w.editedText !== undefined) {
      edits[w.id] = w.editedText;
    }
  }
  return edits;
}

export function extractTranscriptSearchText(
  transcript: TranscriptData | null,
  wordEdits?: Record<string, string>
): string {
  if (!transcript) return '';
  if (transcript.words.length > 0) {
    return transcript.words
      .map((w) => {
        const edited = wordEdits?.[w.id];
        return (edited !== undefined ? edited : (w.editedText ?? w.text)).trim();
      })
      .filter(Boolean)
      .join(' ');
  }
  if (transcript.segments.length > 0) {
    return transcript.segments
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

function collectFilesRecursive(
  rootDir: string,
  currentDir: string,
  out: DiscoveredFile[]
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(rootDir, full, out);
    } else if (entry.isFile()) {
      const check = isSupportedInputFile(full);
      if (check.supported) {
        const rel = path.relative(rootDir, currentDir);
        out.push({
          filePath: full,
          relativeDir: rel === '.' ? '' : rel,
          isProject: check.isProject,
        });
      }
    }
  }
}

export interface ScannedInputsResult {
  items: BatchFileItem[];
  initialWorkStates: Map<string, ItemWorkState>;
}

export async function scanInputPathsWithStates(
  inputPaths: string[],
  existingPaths = new Set<string>()
): Promise<ScannedInputsResult> {
  const discovered: DiscoveredFile[] = [];
  const seen = new Set<string>([...existingPaths].map((p) => p.toLowerCase()));

  for (const rawPath of inputPaths) {
    if (!rawPath) continue;
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved)) continue;
    const stat = fs.statSync(resolved);

    if (stat.isDirectory()) {
      const folderFiles: DiscoveredFile[] = [];
      collectFilesRecursive(resolved, resolved, folderFiles);
      for (const f of folderFiles) {
        const key = f.filePath.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          discovered.push(f);
        }
      }
    } else if (stat.isFile()) {
      const check = isSupportedInputFile(resolved);
      const key = resolved.toLowerCase();
      if (check.supported && !seen.has(key)) {
        seen.add(key);
        discovered.push({
          filePath: resolved,
          relativeDir: '',
          isProject: check.isProject,
        });
      }
    }
  }

  const results: BatchFileItem[] = new Array(discovered.length);
  const initialWorkStates = new Map<string, ItemWorkState>();
  let cursor = 0;

  const probeWorker = async () => {
    while (cursor < discovered.length) {
      const idx = cursor++;
      const d = discovered[idx];
      const ext = path.extname(d.filePath).slice(1).toUpperCase();
      const fileName = path.basename(d.filePath);
      const itemId = `item-${crypto.randomBytes(6).toString('hex')}`;
      let durationSec = 0;
      let fileSizeBytes = 0;
      let stage = d.isProject ? 'Queued (.ttrim project)' : 'Queued';
      let log = d.isProject
        ? 'Loaded .ttrim project metadata. Double-click to inspect or edit.'
        : 'Ready in queue. Double-click to open in editor.';
      let hasCustomVad = false;
      let customVadConfig: VadConfig | null = null;
      let manualOverrideCount = 0;
      let wordEditCount = 0;
      let hasTranscript = false;
      let transcriptText: string | undefined;
      let cachedVad = false;
      let trimmedDurationSec: number | null = null;
      let keptSegmentCount: number | null = null;
      let fillersCutCount = 0;
      let timelinePreview: BatchFileItem['timelinePreview'] = null;

      try {
        const stat = await fs.promises.stat(d.filePath);
        fileSizeBytes = stat.size;
        if (d.isProject) {
          const proj = await loadProjectFile(d.filePath);
          durationSec =
            proj.vadAnalysis?.totalDuration ??
            proj.waveform?.duration ??
            (fs.existsSync(proj.sourceFilePath)
              ? (await probeMedia(proj.sourceFilePath)).duration
              : 0);
          hasCustomVad = true;
          customVadConfig = { ...proj.vadConfig };
          const manualOverrides = proj.manualOverrides ?? [];
          const wordEdits = extractWordEdits(proj.transcript);
          manualOverrideCount = manualOverrides.length;
          wordEditCount = Object.keys(wordEdits).length;
          hasTranscript = Boolean(proj.transcript && proj.transcript.words.length > 0);
          transcriptText = extractTranscriptSearchText(proj.transcript, wordEdits) || undefined;
          cachedVad = Boolean(proj.vadAnalysis);

          // Hydrate work state & cut-map preview immediately so .ttrim isn't decompressed twice
          initialWorkStates.set(itemId, {
            sourceFilePath: proj.sourceFilePath,
            vad: proj.vadAnalysis,
            waveform: proj.waveform,
            transcript: proj.transcript,
            manualOverrides,
            wordEdits,
            fillerWords: proj.fillerWords ?? null,
            transcribeOptions: proj.transcribeOptions ?? null,
            durationSec,
            hasCustomVad: true,
            customVadConfig: { ...proj.vadConfig },
            projectPath: d.filePath,
          });

          if (durationSec > 0 && proj.vadAnalysis) {
            const kept = computeEffectiveKeptIntervals(
              durationSec,
              proj.vadAnalysis,
              proj.vadConfig,
              manualOverrides,
              proj.transcript?.words ?? []
            );
            const fillerIntervals = manualOverrides
              .filter((o) => o.action === 'cut' && o.reason === 'filler')
              .map((o) => ({ start: o.start, end: o.end }));
            keptSegmentCount = kept.length;
            fillersCutCount = fillerIntervals.length;
            trimmedDurationSec = computeTrimmedDuration(
              kept,
              Math.max(0, proj.vadConfig.crossfadeMs) / 1000
            );
            timelinePreview = {
              duration: durationSec,
              keptIntervals: kept,
              fillerIntervals,
            };
          }

          log = `Project source: ${proj.sourceFileName} (${manualOverrideCount} manual overrides, ${hasTranscript ? `${proj.transcript!.words.length} words` : 'no transcript'}).`;
        } else {
          const info = await probeMedia(d.filePath);
          durationSec = info.duration;
          log = `Probed ${info.codec.toUpperCase()} · ${info.sampleRate} Hz · ${info.channels}ch${info.hasVideo ? ' (video track ignored)' : ''}.`;
        }
      } catch (err) {
        stage = 'Probe warning';
        log = `Metadata probe warning: ${err instanceof Error ? err.message : String(err)}`;
      }

      results[idx] = {
        id: itemId,
        filePath: d.filePath,
        fileName,
        relativeDir: d.relativeDir,
        ext,
        isProject: d.isProject,
        durationSec,
        fileSizeBytes,
        selected: true,
        status: 'queued',
        stage,
        percent: 0,
        trimmedDurationSec,
        keptSegmentCount,
        fillersCutCount,
        outputs: [],
        timelinePreview,
        log,
        error: null,
        cachedVad,
        cachedTranscript: hasTranscript,
        hasCustomVad,
        customVadConfig,
        manualOverrideCount,
        wordEditCount,
        hasTranscript,
        transcriptText,
        edited: false,
        projectPath: d.isProject ? d.filePath : null,
      };
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(4, Math.max(1, discovered.length)) }, () => probeWorker())
  );

  return { items: results, initialWorkStates };
}

export async function scanInputPaths(
  inputPaths: string[],
  existingPaths = new Set<string>()
): Promise<BatchFileItem[]> {
  const { items } = await scanInputPathsWithStates(inputPaths, existingPaths);
  return items;
}

export interface BatchRunnerOptions {
  appPath?: string;
  getApiKey: () => string | null;
  onUpdate?: (snapshot: BatchRunnerSnapshot) => void;
  onLog?: (line: string) => void;
}

export class BatchRunner {
  private items: BatchFileItem[] = [];
  private workStates = new Map<string, ItemWorkState>();
  private editorSessionMeta = new Map<string, EditorSessionMeta>();
  private running = false;
  private paused = false;
  private activeWorkers = 0;
  private abortController: AbortController | null = null;
  private pauseWaiters: Array<() => void> = [];
  private vadPool: VadWorkerPool | null = null;
  private readonly opts: BatchRunnerOptions;

  constructor(opts: BatchRunnerOptions) {
    this.opts = opts;
  }

  getSnapshot(): BatchRunnerSnapshot {
    return {
      running: this.running,
      paused: this.paused,
      activeWorkers: this.activeWorkers,
      items: this.items.map((item) => ({
        ...item,
        outputs: [...item.outputs],
        customVadConfig: item.customVadConfig ? { ...item.customVadConfig } : null,
      })),
    };
  }

  /**
   * Export the full batch queue + cached VAD/waveform/transcript/editor overrides for session persistence.
   */
  exportSessionData(config: BatchJobConfig): PreviousBatchSessionData {
    const workStates: Record<string, PersistedItemWorkState> = {};
    for (const [id, st] of this.workStates.entries()) {
      workStates[id] = {
        ...st,
        manualOverrides: [...st.manualOverrides],
        wordEdits: { ...st.wordEdits },
        fillerWords: st.fillerWords ? [...st.fillerWords] : null,
        transcribeOptions: st.transcribeOptions ? { ...st.transcribeOptions } : null,
        customVadConfig: st.customVadConfig ? { ...st.customVadConfig } : null,
      };
    }

    const items = this.items.map(({ transcriptText: _transcriptText, ...item }) => ({
      ...item,
      // Never persist transient "running" state across restarts
      status: item.status === 'running' ? ('queued' as const) : item.status,
      stage: item.status === 'running' ? 'Interrupted · ready to resume' : item.stage,
      outputs: [...item.outputs],
      customVadConfig: item.customVadConfig ? { ...item.customVadConfig } : null,
    }));

    return {
      version: 1,
      savedAt: new Date().toISOString(),
      config: {
        ...config,
        vadConfig: { ...config.vadConfig },
        transcribeOptions: { ...config.transcribeOptions },
        exportTranscripts: { ...config.exportTranscripts },
        fillerWords: [...config.fillerWords],
      },
      items,
      workStates,
    };
  }

  /**
   * Restore a previously saved batch session (queue items + all cached VAD, transcripts, and edits).
   */
  restoreSessionData(data: PreviousBatchSessionData): {
    snapshot: BatchRunnerSnapshot;
    missingCount: number;
  } {
    if (this.running) {
      return { snapshot: this.getSnapshot(), missingCount: 0 };
    }

    this.workStates.clear();
    this.editorSessionMeta.clear();
    let missingCount = 0;

    const restoredItems: BatchFileItem[] = [];
    for (const rawItem of data.items) {
      const exists = Boolean(rawItem.filePath && fs.existsSync(rawItem.filePath));
      if (!exists) missingCount++;

      const savedState = data.workStates?.[rawItem.id];
      const restoredTranscriptText =
        extractTranscriptSearchText(savedState?.transcript ?? null, savedState?.wordEdits) ||
        rawItem.transcriptText ||
        undefined;

      const item: BatchFileItem = {
        ...rawItem,
        transcriptText: restoredTranscriptText,
        outputs: Array.isArray(rawItem.outputs) ? [...rawItem.outputs] : [],
        customVadConfig: rawItem.customVadConfig ? { ...rawItem.customVadConfig } : null,
        status: !exists
          ? 'failed'
          : rawItem.status === 'running'
            ? 'queued'
            : rawItem.status,
        stage: !exists
          ? 'Source file missing'
          : rawItem.status === 'running'
            ? 'Restored · ready'
            : rawItem.stage,
        error: !exists ? `File not found: ${rawItem.filePath}` : rawItem.error,
        selected: exists ? rawItem.selected : false,
      };

      restoredItems.push(item);

      if (savedState) {
        this.workStates.set(rawItem.id, {
          ...savedState,
          manualOverrides: Array.isArray(savedState.manualOverrides)
            ? [...savedState.manualOverrides]
            : [],
          wordEdits: savedState.wordEdits ? { ...savedState.wordEdits } : {},
          fillerWords: savedState.fillerWords ? [...savedState.fillerWords] : null,
          transcribeOptions: savedState.transcribeOptions
            ? { ...savedState.transcribeOptions }
            : null,
          customVadConfig: savedState.customVadConfig ? { ...savedState.customVadConfig } : null,
        });
      }
    }

    this.items = restoredItems;
    this.emit();
    return { snapshot: this.getSnapshot(), missingCount };
  }

  private emit(): void {
    this.opts.onUpdate?.(this.getSnapshot());
  }

  setItems(items: BatchFileItem[]): void {
    if (this.running) return;
    this.items = items;
    const validIds = new Set(items.map((i) => i.id));
    for (const key of this.workStates.keys()) {
      if (!validIds.has(key)) this.workStates.delete(key);
    }
    for (const key of this.editorSessionMeta.keys()) {
      if (!validIds.has(key)) this.editorSessionMeta.delete(key);
    }
    this.emit();
  }

  addItems(
    newItems: BatchFileItem[],
    initialWorkStates?: Map<string, ItemWorkState>
  ): BatchFileItem[] {
    const existing = new Set(this.items.map((i) => i.filePath.toLowerCase()));
    const added: BatchFileItem[] = [];
    for (const item of newItems) {
      if (!existing.has(item.filePath.toLowerCase())) {
        existing.add(item.filePath.toLowerCase());
        this.items.push(item);
        const st = initialWorkStates?.get(item.id);
        if (st) {
          this.workStates.set(item.id, st);
        }
        added.push(item);
      }
    }
    this.emit();
    return added;
  }

  removeItem(id: string): void {
    const target = this.items.find((i) => i.id === id);
    if (!target || target.status === 'running') return;
    this.items = this.items.filter((i) => i.id !== id);
    this.workStates.delete(id);
    this.editorSessionMeta.delete(id);
    this.emit();
  }

  setItemSelected(id: string, selected: boolean): void {
    const item = this.items.find((i) => i.id === id);
    if (!item || item.status === 'running') return;
    item.selected = selected;
    this.emit();
  }

  setAllSelected(selected: boolean): void {
    for (const item of this.items) {
      if (item.status !== 'running') item.selected = selected;
    }
    this.emit();
  }

  clearCompleted(): void {
    const removedIds = new Set(
      this.items
        .filter((i) => i.status === 'done' || i.status === 'skipped' || i.status === 'warning')
        .map((i) => i.id)
    );
    this.items = this.items.filter((i) => !removedIds.has(i.id));
    for (const id of removedIds) {
      this.workStates.delete(id);
      this.editorSessionMeta.delete(id);
    }
    this.emit();
  }

  clearAll(): void {
    if (this.running) return;
    this.items = [];
    this.workStates.clear();
    this.editorSessionMeta.clear();
    this.emit();
  }

  removeSelected(): void {
    if (this.running) return;
    const removedIds = new Set(
      this.items.filter((i) => i.selected && i.status !== 'running').map((i) => i.id)
    );
    if (removedIds.size === 0) return;
    this.items = this.items.filter((i) => !removedIds.has(i.id));
    for (const id of removedIds) {
      this.workStates.delete(id);
      this.editorSessionMeta.delete(id);
    }
    this.emit();
  }

  removeItems(itemIds: string[]): void {
    if (this.running || itemIds.length === 0) return;
    const idSet = new Set(itemIds);
    const removedIds = new Set(
      this.items.filter((i) => idSet.has(i.id) && i.status !== 'running').map((i) => i.id)
    );
    if (removedIds.size === 0) return;
    this.items = this.items.filter((i) => !removedIds.has(i.id));
    for (const id of removedIds) {
      this.workStates.delete(id);
      this.editorSessionMeta.delete(id);
    }
    this.emit();
  }

  async renameItem(itemId: string, newName: string): Promise<RenameItemResult> {
    if (this.running) {
      throw new Error('Pause or finish the active batch before renaming files.');
    }

    const item = this.items.find((i) => i.id === itemId);
    if (!item) {
      throw new Error('Queue item no longer exists.');
    }
    if (item.status === 'running') {
      throw new Error('Cannot rename a file while it is being processed.');
    }

    const validation = validateRenamedFileName(item.fileName, newName);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const oldPath = item.filePath;
    if (validation.unchanged) {
      const snapshot = this.getSnapshot();
      const unchangedItem = snapshot.items.find((i) => i.id === itemId)!;
      return { item: unchangedItem, oldPath, newPath: oldPath, snapshot };
    }

    if (!fs.existsSync(oldPath)) {
      throw new Error(`File not found on disk: ${oldPath}`);
    }

    const dir = path.dirname(oldPath);
    const newPath = path.join(dir, validation.fileName);
    const isCaseOnly = oldPath.toLowerCase() === newPath.toLowerCase();

    if (!isCaseOnly) {
      if (
        this.items.some(
          (i) => i.id !== item.id && i.filePath.toLowerCase() === newPath.toLowerCase()
        )
      ) {
        throw new Error(`A file named "${validation.fileName}" is already in the queue.`);
      }
      if (fs.existsSync(newPath)) {
        throw new Error(`A file named "${validation.fileName}" already exists in this folder.`);
      }
    }

    try {
      await fs.promises.rename(oldPath, newPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EBUSY' || code === 'EPERM') {
        await new Promise((r) => setTimeout(r, 60));
        try {
          await fs.promises.rename(oldPath, newPath);
        } catch {
          throw new Error(
            `Could not rename "${item.fileName}": the file may be open in another program.`
          );
        }
      } else {
        throw new Error(
          `Could not rename "${item.fileName}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    item.filePath = newPath;
    item.fileName = validation.fileName;
    item.ext = path.extname(validation.fileName).slice(1).toUpperCase();

    const state = this.workStates.get(itemId);
    if (item.isProject) {
      item.projectPath = newPath;
      if (state) {
        state.projectPath = newPath;
      }
    } else if (state) {
      state.sourceFilePath = newPath;
    }

    this.emit();
    const snapshot = this.getSnapshot();
    const updatedItem = snapshot.items.find((i) => i.id === itemId)!;
    return { item: updatedItem, oldPath, newPath, snapshot };
  }

  resetItemsToQueued(itemIds: string[]): number {
    if (this.running || itemIds.length === 0) return 0;
    const idSet = new Set(itemIds);
    let count = 0;
    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      this.editorSessionMeta.delete(item.id);
      item.status = 'queued';
      item.error = null;
      item.stage = item.edited
        ? 'Edited · ready to export'
        : item.cachedVad
          ? 'Queued (VAD cached)'
          : item.isProject
            ? 'Queued (.ttrim project)'
            : 'Queued';
      item.percent = 0;
      item.outputs = [];
      count++;
    }
    if (count > 0) this.emit();
    return count;
  }

  resetFailedToQueued(): number {
    let count = 0;
    for (const item of this.items) {
      if (item.status === 'failed' || item.status === 'cancelled') {
        this.editorSessionMeta.delete(item.id);
        item.status = 'queued';
        item.error = null;
        item.stage = item.cachedVad ? 'Queued (VAD cached)' : 'Queued for retry';
        item.percent = item.cachedVad ? 30 : 0;
        count++;
      }
    }
    this.emit();
    return count;
  }

  resetAllToQueued(): void {
    if (this.running) return;
    this.editorSessionMeta.clear();
    for (const item of this.items) {
      item.status = 'queued';
      item.error = null;
      item.stage = item.edited
        ? 'Edited · ready to export'
        : item.isProject
          ? 'Queued (.ttrim project)'
          : 'Queued';
      item.percent = 0;
      item.outputs = [];
    }
    this.emit();
  }

  resetSelectedToQueued(): number {
    if (this.running) return 0;
    let count = 0;
    for (const item of this.items) {
      if (!item.selected) continue;
      if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
        this.editorSessionMeta.delete(item.id);
        item.status = 'queued';
        item.error = null;
        item.stage = item.cachedVad ? 'Queued (VAD cached)' : 'Queued';
        item.percent = 0;
        count++;
      }
    }
    if (count > 0) this.emit();
    return count;
  }

  /**
   * Open a queue item in the full interactive single-file editor, reusing any cached
   * Silero VAD, waveform, transcript, manual overrides, and custom VAD settings.
   */
  async loadItemForEditor(
    itemId: string,
    onProgress?: (percent: number, message: string) => void
  ): Promise<LoadedEditorData> {
    const item = this.items.find((i) => i.id === itemId);
    if (!item) {
      throw new Error('Queue item no longer exists.');
    }

    let state = this.workStates.get(itemId);

    // Hydrate from .ttrim project on first open if applicable
    if (item.isProject && !state) {
      onProgress?.(10, 'Loading .ttrim project...');
      const proj = await loadProjectFile(item.filePath);
      if (!fs.existsSync(proj.sourceFilePath)) {
        throw new Error(`Project source media not found: ${proj.sourceFilePath}`);
      }
      const wordEdits = extractWordEdits(proj.transcript);
      state = {
        sourceFilePath: proj.sourceFilePath,
        vad: proj.vadAnalysis,
        waveform: proj.waveform,
        transcript: proj.transcript,
        manualOverrides: proj.manualOverrides ?? [],
        wordEdits,
        fillerWords: proj.fillerWords ?? null,
        transcribeOptions: proj.transcribeOptions ?? null,
        durationSec: proj.vadAnalysis?.totalDuration ?? proj.waveform?.duration ?? item.durationSec,
        hasCustomVad: true,
        customVadConfig: { ...proj.vadConfig },
        projectPath: item.filePath,
      };
      this.workStates.set(itemId, state);
    }

    const sourceFilePath = state?.sourceFilePath ?? item.filePath;
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error(`Source file not found: ${sourceFilePath}`);
    }

    onProgress?.(14, 'Inspecting media file...');
    const media = await probeMedia(sourceFilePath);
    item.durationSec = media.duration;

    onProgress?.(22, media.hasVideo ? 'Extracting audio track for playback...' : 'Preparing audio stream...');
    const playbackFilePath = await ensurePlaybackFile(
      sourceFilePath,
      media.hasVideo,
      media.duration
    );

    let vad = state?.vad ?? null;
    let waveform = state?.waveform ?? null;

    if (!vad || !waveform) {
      onProgress?.(30, 'Decoding 16 kHz audio for Silero VAD & waveform...');
      const pcm = await decodeToPcm16kMono(sourceFilePath);

      if (!waveform) {
        onProgress?.(44, 'Building high-resolution waveform peaks...');
        waveform = computeWaveformPeaks(pcm, 16000, media.duration);
      }

      if (!vad) {
        onProgress?.(50, 'Running Silero neural voice activity detection...');
        const pool = this.getVadPool(2);
        vad = await pool.run(pcm, 16000, media.duration, (vadPct) => {
          onProgress?.(
            50 + Math.round(vadPct * 0.48),
            `Analyzing speech probability (${vadPct}%)...`
          );
        });
      }
    }

    state = {
      sourceFilePath,
      vad,
      waveform,
      transcript: state?.transcript ?? null,
      manualOverrides: state?.manualOverrides ?? [],
      wordEdits: state?.wordEdits ?? {},
      fillerWords: state?.fillerWords ?? null,
      transcribeOptions: state?.transcribeOptions ?? null,
      durationSec: media.duration,
      hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
      customVadConfig: state?.customVadConfig ?? item.customVadConfig,
      projectPath: state?.projectPath ?? item.projectPath,
    };
    this.workStates.set(itemId, state);

    item.cachedVad = true;
    item.cachedTranscript = Boolean(state.transcript && state.transcript.words.length > 0);
    item.hasTranscript = item.cachedTranscript;
    item.transcriptText =
      extractTranscriptSearchText(state.transcript, state.wordEdits) || undefined;
    this.editorSessionMeta.set(itemId, {
      status: item.status,
      stage: item.stage,
      percent: item.percent,
      selected: item.selected,
      edited: item.edited,
      log: item.log,
      error: item.error,
      hasTranscript: item.hasTranscript,
    });
    this.emit();

    onProgress?.(100, 'Editor ready.');

    return {
      itemId,
      sourceFilePath,
      media,
      playbackFilePath,
      waveform,
      vad,
      transcript: state.transcript,
      manualOverrides: state.manualOverrides,
      wordEdits: state.wordEdits,
      fillerWords: state.fillerWords,
      transcribeOptions: state.transcribeOptions,
      hasCustomVad: state.hasCustomVad,
      customVadConfig: state.customVadConfig,
      projectPath: state.projectPath,
      isProject: item.isProject,
      hasExportedOutputs:
        item.outputs.length > 0 ||
        item.status === 'done' ||
        item.status === 'skipped' ||
        item.status === 'warning',
      initialEdited: item.edited,
    };
  }

  private buildDefaultQueuedStage(item: BatchFileItem, state?: ItemWorkState): string {
    if (item.hasTranscript && state?.transcript && state.transcript.words.length > 0) {
      return `Transcribed (${state.transcript.words.length.toLocaleString()} words) · ready`;
    }
    if (item.isProject) return 'Queued (.ttrim project)';
    if (item.cachedVad) return 'VAD analyzed · ready';
    return 'Queued';
  }

  private buildDefaultQueuedLog(item: BatchFileItem, state?: ItemWorkState): string {
    if (item.hasTranscript && state?.transcript && state.transcript.words.length > 0) {
      const fillersCut = item.fillersCutCount;
      return `Transcribed ${state.transcript.words.length.toLocaleString()} words with ${state.transcript.model}${fillersCut ? ` (${fillersCut} fillers auto-cut)` : ''}. Double-click to edit transcript or click Run Batch to export.`;
    }
    if (item.cachedVad && item.trimmedDurationSec !== null && item.durationSec > 0) {
      const savedPct = Math.round(
        ((item.durationSec - item.trimmedDurationSec) / item.durationSec) * 100
      );
      return `Silero VAD preview ready: ${formatDurationHuman(item.durationSec)} → ~${formatDurationHuman(item.trimmedDurationSec)} (-${savedPct}%, ${item.keptSegmentCount ?? 0} kept speech clips).`;
    }
    return '';
  }

  /**
   * Persist edits from the interactive editor back onto the queue item & checkpoint.
   * Marks edited files as queued ("Edited · ready to export") so Run Batch exports them,
   * and restores unedited status when changes are reset or undone back to the baseline/batch state.
   */
  saveEditorState(patch: EditorSavePatch): BatchRunnerSnapshot {
    const item = this.items.find((i) => i.id === patch.itemId);
    if (!item) return this.getSnapshot();

    const prevHadTranscript = item.hasTranscript;
    const prev = this.workStates.get(patch.itemId);
    const nextState: ItemWorkState = {
      sourceFilePath: prev?.sourceFilePath ?? item.filePath,
      vad: patch.vad !== undefined ? patch.vad : prev?.vad ?? null,
      waveform: patch.waveform !== undefined ? patch.waveform : prev?.waveform ?? null,
      transcript: patch.transcript !== undefined ? patch.transcript : prev?.transcript ?? null,
      manualOverrides: [...patch.manualOverrides],
      wordEdits: { ...patch.wordEdits },
      fillerWords: [...patch.fillerWords],
      transcribeOptions: patch.transcribeOptions ?? prev?.transcribeOptions ?? null,
      durationSec: prev?.durationSec || item.durationSec,
      hasCustomVad: patch.hasCustomVad,
      customVadConfig: patch.hasCustomVad && patch.customVadConfig ? { ...patch.customVadConfig } : null,
      projectPath: patch.projectPath,
    };
    this.workStates.set(patch.itemId, nextState);

    const effectiveTranscript = applyWordEdits(nextState.transcript, nextState.wordEdits);
    const totalDuration = nextState.durationSec || item.durationSec;

    if (totalDuration > 0 && nextState.vad) {
      const effectiveVad = {
        ...patch.effectiveVadConfig,
        useTranscriptWordGaps: Boolean(
          patch.effectiveVadConfig.useTranscriptWordGaps &&
            effectiveTranscript &&
            effectiveTranscript.words.length > 0
        ),
      };
      const kept = computeEffectiveKeptIntervals(
        totalDuration,
        nextState.vad,
        effectiveVad,
        nextState.manualOverrides,
        effectiveTranscript?.words ?? []
      );
      const fillerIntervals = nextState.manualOverrides
        .filter((o) => o.action === 'cut' && o.reason === 'filler')
        .map((o) => ({ start: o.start, end: o.end }));

      item.keptSegmentCount = kept.length;
      item.trimmedDurationSec = computeTrimmedDuration(
        kept,
        Math.max(0, effectiveVad.crossfadeMs) / 1000
      );
      item.fillersCutCount = fillerIntervals.length;
      item.timelinePreview = {
        duration: totalDuration,
        keptIntervals: kept,
        fillerIntervals,
      };
    }

    item.cachedVad = Boolean(nextState.vad);
    item.cachedTranscript = Boolean(nextState.transcript && nextState.transcript.words.length > 0);
    item.hasTranscript = item.cachedTranscript;
    item.transcriptText =
      extractTranscriptSearchText(nextState.transcript, nextState.wordEdits) || undefined;
    item.hasCustomVad = nextState.hasCustomVad;
    item.customVadConfig = nextState.customVadConfig ? { ...nextState.customVadConfig } : null;
    item.manualOverrideCount = nextState.manualOverrides.length;
    item.wordEditCount = Object.keys(nextState.wordEdits).length;
    item.projectPath = nextState.projectPath;

    if (item.status !== 'running') {
      const prevMeta = this.editorSessionMeta.get(item.id);
      const hasCustomEdits = hasCustomEditorEdits({
        hasCustomVad: nextState.hasCustomVad,
        manualOverrides: nextState.manualOverrides,
        wordEdits: nextState.wordEdits,
      });
      const isUnexportedQueuedMedia =
        !item.isProject &&
        item.outputs.length === 0 &&
        (prevMeta?.status ?? item.status) === 'queued';

      if (patch.markEdited && !(isUnexportedQueuedMedia && !hasCustomEdits)) {
        if (!prevMeta) {
          this.editorSessionMeta.set(item.id, {
            status: item.status,
            stage: item.stage,
            percent: item.percent,
            selected: item.selected,
            edited: item.edited,
            log: item.log,
            error: item.error,
            hasTranscript: prevHadTranscript,
          });
        }
        item.edited = true;
        item.status = 'queued';
        item.error = null;
        item.selected = true;
        item.percent = 0;
        const parts: string[] = [];
        if (item.hasCustomVad) parts.push('Custom VAD');
        if (item.manualOverrideCount > 0) {
          parts.push(
            `${item.manualOverrideCount} cut/keep edit${item.manualOverrideCount === 1 ? '' : 's'}`
          );
        }
        if (item.wordEditCount > 0) {
          parts.push(`${item.wordEditCount} typo fix${item.wordEditCount === 1 ? '' : 'es'}`);
        }
        if (item.hasTranscript) parts.push('transcript cached');
        item.stage = 'Edited · ready to export';
        item.log = `Edited in interactive editor (${parts.length > 0 ? parts.join(', ') : 'ready'}). Run Batch will export using these changes.`;
      } else {
        const transcriptChanged = prev?.transcript !== nextState.transcript;
        const transcriptWasAdded =
          item.hasTranscript && !(prevMeta ? prevMeta.hasTranscript : prevHadTranscript);

        if (isUnexportedQueuedMedia && !hasCustomEdits) {
          item.edited = false;
          item.status = 'queued';
          item.error = null;
          item.percent = 0;
          if (prevMeta && !prevMeta.edited && !transcriptWasAdded && !transcriptChanged) {
            item.stage = prevMeta.stage;
            item.log = prevMeta.log;
            item.selected = prevMeta.selected;
          } else {
            item.stage = this.buildDefaultQueuedStage(item, nextState);
            item.log = this.buildDefaultQueuedLog(item, nextState);
          }
        } else if (prevMeta) {
          item.edited = prevMeta.edited;
          item.status = prevMeta.status;
          item.stage = prevMeta.stage;
          item.percent = prevMeta.percent;
          item.selected = prevMeta.selected;
          item.log = prevMeta.log;
          item.error = prevMeta.error;
          if ((transcriptWasAdded || transcriptChanged) && !prevMeta.edited) {
            item.stage = this.buildDefaultQueuedStage(item, nextState);
            item.log = this.buildDefaultQueuedLog(item, nextState);
          }
        }
      }
    }

    this.emit();
    return this.getSnapshot();
  }

  /**
   * Re-attach one or more files with a custom VAD override back to inheriting the Batch sidebar default.
   */
  resetItemVadToBatch(itemId: string, batchVadConfig: VadConfig): BatchRunnerSnapshot {
    return this.resetItemsVadToBatch([itemId], batchVadConfig);
  }

  resetItemsVadToBatch(itemIds: string[], batchVadConfig: VadConfig): BatchRunnerSnapshot {
    if (itemIds.length === 0) return this.getSnapshot();
    const idSet = new Set(itemIds);
    let changed = false;

    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      this.editorSessionMeta.delete(item.id);
      const state = this.workStates.get(item.id);
      if (state) {
        state.hasCustomVad = false;
        state.customVadConfig = null;
      }
      item.hasCustomVad = false;
      item.customVadConfig = null;

      this.recomputeItemPreview(item, batchVadConfig);
      if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
        item.edited = true;
        item.status = 'queued';
        item.stage = 'Edited · inherits Batch VAD';
        item.percent = 0;
      } else if (
        item.edited &&
        !item.isProject &&
        item.outputs.length === 0 &&
        item.manualOverrideCount === 0 &&
        item.wordEditCount === 0
      ) {
        item.edited = false;
        item.stage = this.buildDefaultQueuedStage(item, state);
        item.log = this.buildDefaultQueuedLog(item, state);
      }
      changed = true;
    }

    if (changed) this.emit();
    return this.getSnapshot();
  }

  /**
   * Clear all manual cut/keep overrides (including filler and phrase cuts) on the specified
   * queue items while preserving cached VAD, transcripts, custom VAD, and word typo fixes.
   */
  clearManualOverridesInItems(
    itemIds: string[],
    batchVadConfig: VadConfig
  ): { filesUpdated: number; overridesCleared: number; snapshot: BatchRunnerSnapshot } {
    if (this.running || itemIds.length === 0) {
      return { filesUpdated: 0, overridesCleared: 0, snapshot: this.getSnapshot() };
    }

    const idSet = new Set(itemIds);
    let filesUpdated = 0;
    let overridesCleared = 0;

    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      const state = this.workStates.get(item.id);
      const count = state ? state.manualOverrides.length : item.manualOverrideCount;
      if (count === 0) continue;

      this.editorSessionMeta.delete(item.id);
      if (state) {
        state.manualOverrides = [];
      }
      item.manualOverrideCount = 0;
      item.fillersCutCount = 0;
      this.recomputeItemPreview(item, batchVadConfig);

      if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
        item.edited = true;
        item.status = 'queued';
        item.stage = 'Edited · overrides cleared';
        item.percent = 0;
        item.log = `Cleared ${count} manual override${count === 1 ? '' : 's'}. Ready to re-export.`;
      } else if (
        item.edited &&
        !item.isProject &&
        item.outputs.length === 0 &&
        !item.hasCustomVad &&
        item.wordEditCount === 0
      ) {
        item.edited = false;
        item.stage = this.buildDefaultQueuedStage(item, state);
        item.log = this.buildDefaultQueuedLog(item, state);
      } else {
        item.log = `Cleared ${count} manual override${count === 1 ? '' : 's'}.`;
      }

      filesUpdated++;
      overridesCleared += count;
    }

    if (filesUpdated > 0) this.emit();
    return { filesUpdated, overridesCleared, snapshot: this.getSnapshot() };
  }

  /**
   * Pin a custom VAD configuration onto one or more queue items (protecting them from Batch VAD changes).
   */
  applyCustomVadToItems(
    itemIds: string[],
    vadConfig: VadConfig,
    presetName?: string
  ): BatchRunnerSnapshot {
    if (this.running || itemIds.length === 0) return this.getSnapshot();
    const idSet = new Set(itemIds);
    let changed = false;

    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      this.editorSessionMeta.delete(item.id);
      const clonedVad: VadConfig = { ...vadConfig };
      const state = this.workStates.get(item.id);
      if (state) {
        state.hasCustomVad = true;
        state.customVadConfig = clonedVad;
      }
      item.hasCustomVad = true;
      item.customVadConfig = clonedVad;

      this.recomputeItemPreview(item, clonedVad);
      if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
        item.edited = true;
        item.status = 'queued';
        item.stage = presetName ? `Custom VAD (${presetName}) · ready` : 'Custom VAD · ready';
        item.percent = 0;
      }
      changed = true;
    }

    if (changed) this.emit();
    return this.getSnapshot();
  }

  /**
   * Apply filler-word cut overrides across one or more transcribed queue items.
   */
  applyFillerCutsToItems(
    itemIds: string[],
    fillerWords: string[],
    batchVadConfig: VadConfig
  ): { filesUpdated: number; wordsCut: number; snapshot: BatchRunnerSnapshot } {
    if (this.running || itemIds.length === 0) {
      return { filesUpdated: 0, wordsCut: 0, snapshot: this.getSnapshot() };
    }
    const idSet = new Set(itemIds);
    let filesUpdated = 0;
    let wordsCut = 0;

    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      const state = this.workStates.get(item.id);
      if (!state?.transcript || state.transcript.words.length === 0) continue;

      const totalDuration = state.durationSec || item.durationSec;
      if (totalDuration <= 0) continue;

      const effectiveTranscript = applyWordEdits(state.transcript, state.wordEdits);
      const { overrides, matchedWordCount } = buildFillerWordOverrides(
        effectiveTranscript?.words ?? [],
        fillerWords,
        totalDuration
      );

      const nonFillerOverrides = state.manualOverrides.filter((o) => o.reason !== 'filler');
      state.manualOverrides = [...nonFillerOverrides, ...overrides];
      state.fillerWords = [...fillerWords];

      item.manualOverrideCount = state.manualOverrides.length;
      item.fillersCutCount = overrides.length;
      this.recomputeItemPreview(item, batchVadConfig);

      if (matchedWordCount > 0 || nonFillerOverrides.length !== state.manualOverrides.length) {
        this.editorSessionMeta.delete(item.id);
        item.edited = true;
        if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
          item.status = 'queued';
          item.percent = 0;
          item.stage = `Edited (${matchedWordCount} filler${matchedWordCount === 1 ? '' : 's'} cut)`;
        }
        filesUpdated++;
        wordsCut += matchedWordCount;
      }
    }

    if (filesUpdated > 0) this.emit();
    return { filesUpdated, wordsCut, snapshot: this.getSnapshot() };
  }

  /**
   * Count matches for a word or multi-word phrase across the specified transcribed queue items.
   */
  countPhraseMatchesInItems(
    itemIds: string[],
    phrase: string
  ): { matchedFiles: number; matchedWords: number } {
    const cleanPhrase = phrase.trim();
    if (!cleanPhrase || itemIds.length === 0) {
      return { matchedFiles: 0, matchedWords: 0 };
    }
    const idSet = new Set(itemIds);
    let matchedFiles = 0;
    let matchedWords = 0;

    for (const item of this.items) {
      if (!idSet.has(item.id)) continue;
      const state = this.workStates.get(item.id);
      if (!state?.transcript || state.transcript.words.length === 0) continue;
      const effectiveTranscript = applyWordEdits(state.transcript, state.wordEdits);
      const indices = findFillerWordIndices(effectiveTranscript?.words ?? [], [cleanPhrase]);
      if (indices.size > 0) {
        matchedFiles++;
        matchedWords += indices.size;
      }
    }

    return { matchedFiles, matchedWords };
  }

  /**
   * Cut all occurrences of a word or multi-word phrase across the specified transcribed queue items.
   */
  cutPhraseInItems(
    itemIds: string[],
    phrase: string,
    batchVadConfig: VadConfig
  ): { filesUpdated: number; wordsCut: number; snapshot: BatchRunnerSnapshot } {
    const cleanPhrase = phrase.trim();
    if (this.running || !cleanPhrase || itemIds.length === 0) {
      return { filesUpdated: 0, wordsCut: 0, snapshot: this.getSnapshot() };
    }
    const idSet = new Set(itemIds);
    let filesUpdated = 0;
    let wordsCut = 0;

    for (const item of this.items) {
      if (!idSet.has(item.id) || item.status === 'running') continue;
      const state = this.workStates.get(item.id);
      if (!state?.transcript || state.transcript.words.length === 0) continue;

      const totalDuration = state.durationSec || item.durationSec;
      if (totalDuration <= 0) continue;

      const effectiveTranscript = applyWordEdits(state.transcript, state.wordEdits);
      const words = effectiveTranscript?.words ?? [];
      const indices = findFillerWordIndices(words, [cleanPhrase]);
      if (indices.size === 0) continue;

      const sortedWords = [...indices]
        .sort((a, b) => a - b)
        .map((idx) => words[idx]);

      const added: ManualOverride[] = [];
      for (let i = 0; i < sortedWords.length; i++) {
        const w = sortedWords[i];
        const start = Math.max(0, w.start - 0.015);
        const end = Math.min(totalDuration, w.end + 0.015);
        const alreadyExists = state.manualOverrides.some(
          (o) =>
            o.action === 'cut' &&
            Math.abs(o.start - start) < 0.01 &&
            Math.abs(o.end - end) < 0.01
        );
        if (!alreadyExists) {
          added.push({
            id: `search-${Date.now().toString(36)}-${i}-${Math.round(w.start * 1000)}`,
            start,
            end,
            action: 'cut',
            reason: 'search',
          });
        }
      }

      if (added.length > 0) {
        this.editorSessionMeta.delete(item.id);
        state.manualOverrides = [...state.manualOverrides, ...added];
        item.manualOverrideCount = state.manualOverrides.length;
        this.recomputeItemPreview(item, batchVadConfig);
        item.edited = true;
        if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
          item.status = 'queued';
          item.percent = 0;
          item.stage = `Edited (cut "${cleanPhrase}")`;
        }
        filesUpdated++;
        wordsCut += added.length;
      }
    }

    if (filesUpdated > 0) this.emit();
    return { filesUpdated, wordsCut, snapshot: this.getSnapshot() };
  }

  /**
   * Resolve the underlying source media path and duration for quick audio audition in the queue view.
   */
  async resolveAuditionSource(itemId: string): Promise<{ sourceFilePath: string; durationSec: number }> {
    const item = this.items.find((i) => i.id === itemId);
    if (!item) {
      throw new Error('Queue item no longer exists.');
    }
    const state = this.workStates.get(itemId);
    let sourceFilePath = state?.sourceFilePath ?? item.filePath;
    if (item.isProject && !state) {
      const proj = await loadProjectFile(item.filePath);
      sourceFilePath = proj.sourceFilePath;
    }
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error(`Source file not found: ${sourceFilePath}`);
    }
    return { sourceFilePath, durationSec: state?.durationSec || item.durationSec };
  }

  /**
   * Recompute cached timeline previews for all files currently inheriting the Batch VAD default.
   */
  recomputeInheritedPreviews(batchVadConfig: VadConfig): BatchRunnerSnapshot {
    for (const item of this.items) {
      if (!item.hasCustomVad) {
        this.recomputeItemPreview(item, batchVadConfig);
      }
    }
    this.emit();
    return this.getSnapshot();
  }

  private recomputeItemPreview(item: BatchFileItem, batchVadConfig: VadConfig): void {
    const state = this.workStates.get(item.id);
    if (!state?.vad || item.durationSec <= 0) return;

    const effectiveTranscript = applyWordEdits(state.transcript, state.wordEdits);
    const activeVad = state.hasCustomVad && state.customVadConfig ? state.customVadConfig : batchVadConfig;
    const effectiveVad = {
      ...activeVad,
      useTranscriptWordGaps: Boolean(
        activeVad.useTranscriptWordGaps &&
          effectiveTranscript &&
          effectiveTranscript.words.length > 0
      ),
    };
    const kept = computeEffectiveKeptIntervals(
      item.durationSec,
      state.vad,
      effectiveVad,
      state.manualOverrides,
      effectiveTranscript?.words ?? []
    );
    const fillerIntervals = state.manualOverrides
      .filter((o) => o.action === 'cut' && o.reason === 'filler')
      .map((o) => ({ start: o.start, end: o.end }));

    item.keptSegmentCount = kept.length;
    item.trimmedDurationSec = computeTrimmedDuration(
      kept,
      Math.max(0, effectiveVad.crossfadeMs) / 1000
    );
    item.timelinePreview = {
      duration: item.durationSec,
      keptIntervals: kept,
      fillerIntervals,
    };
  }

  pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
    this.emit();
  }

  resume(): void {
    if (!this.running || !this.paused) return;
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    for (const w of waiters) w();
    this.emit();
  }

  cancel(): void {
    if (!this.running) return;
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    for (const w of waiters) w();
    this.abortController?.abort();
    this.emit();
  }

  private async waitIfPaused(signal: AbortSignal): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve) => {
      if (!this.paused || signal.aborted) {
        resolve();
        return;
      }
      const done = () => {
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done, { once: true });
      this.pauseWaiters.push(done);
    });
  }

  private getVadPool(maxWorkers: number): VadWorkerPool {
    if (!this.vadPool) {
      const modelPath = resolveSileroModelPath(this.opts.appPath);
      this.vadPool = new VadWorkerPool(modelPath, maxWorkers);
    } else {
      this.vadPool.setMaxSize(maxWorkers);
    }
    return this.vadPool;
  }

  async destroy(): Promise<void> {
    this.cancel();
    if (this.vadPool) {
      await this.vadPool.destroy();
      this.vadPool = null;
    }
  }

  private async runWorkerPool(
    queue: BatchFileItem[],
    maxWorkers: number,
    workerFn: (item: BatchFileItem, signal: AbortSignal) => Promise<void>,
    labels: { cancelLog: string; failPrefix: string; vadCacheHint: string }
  ): Promise<BatchRunnerSnapshot> {
    this.running = true;
    this.paused = false;
    this.activeWorkers = 0;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.emit();

    let nextIdx = 0;

    const runWorkerLoop = async () => {
      while (nextIdx < queue.length) {
        await this.waitIfPaused(signal);
        if (signal.aborted) break;

        const item = queue[nextIdx++];
        if (!item) break;

        this.activeWorkers++;
        this.emit();

        try {
          await workerFn(item, signal);
        } catch (err) {
          if (isAbortError(err) || signal.aborted) {
            item.status = 'cancelled';
            item.stage = 'Cancelled';
            item.log = labels.cancelLog;
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            item.status = 'failed';
            item.error = msg;
            item.stage = msg.slice(0, 64);
            item.log = `${labels.failPrefix}: ${msg}${item.cachedVad ? labels.vadCacheHint : ''}`;
            this.opts.onLog?.(`[FAIL] ${item.fileName}: ${msg}`);
          }
        } finally {
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
          this.emit();
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(maxWorkers, queue.length) }, () => runWorkerLoop())
      );
    } finally {
      this.running = false;
      this.paused = false;
      this.abortController = null;
      this.emit();
    }

    return this.getSnapshot();
  }

  async start(
    config: BatchJobConfig,
    opts?: { rerunCompleted?: boolean; itemIds?: string[] }
  ): Promise<BatchRunnerSnapshot> {
    if (this.running) {
      return this.getSnapshot();
    }

    const targetedIds = opts?.itemIds && opts.itemIds.length > 0 ? new Set(opts.itemIds) : null;

    if (opts?.rerunCompleted) {
      if (targetedIds) {
        let count = 0;
        for (const item of this.items) {
          if (!targetedIds.has(item.id)) continue;
          if (item.status === 'done' || item.status === 'skipped' || item.status === 'warning') {
            item.status = 'queued';
            item.error = null;
            item.stage = item.cachedVad ? 'Queued (VAD cached)' : 'Queued';
            item.percent = 0;
            count++;
          }
        }
        if (count > 0) this.emit();
      } else {
        this.resetSelectedToQueued();
      }
    }

    const queue = this.items.filter(
      (i) =>
        (targetedIds ? targetedIds.has(i.id) : i.selected) &&
        (i.status === 'queued' || i.status === 'failed' || i.status === 'cancelled')
    );

    if (queue.length === 0) {
      return this.getSnapshot();
    }

    if (
      config.workflowMode !== 'prep-ttrim' &&
      config.transcriptsOnly &&
      getEnabledTranscriptFormats(config.exportTranscripts).length === 0
    ) {
      throw new Error(
        'Select at least one transcript format (TXT, SRT, VTT, or JSON) to export transcripts.'
      );
    }

    const needsApiKey =
      config.transcribeEnabled &&
      config.workflowMode !== 'export-ttrim' &&
      queue.some((i) => !i.isProject && !i.hasTranscript);

    if (needsApiKey && !this.opts.getApiKey()) {
      throw new Error(
        'OpenRouter transcription is enabled, but no API key is configured. Add one in Settings or set OPENROUTER_API_KEY.'
      );
    }

    for (const item of queue) {
      item.status = 'queued';
      item.error = null;
      item.stage = item.cachedVad ? 'Waiting (VAD cached)...' : 'Waiting for worker...';
      item.percent = item.cachedVad ? 30 : 0;
    }

    const maxWorkers = Math.max(1, Math.min(4, Math.round(config.maxWorkers || 2)));
    return this.runWorkerPool(
      queue,
      maxWorkers,
      (item, signal) => this.processItem(item, config, maxWorkers, signal),
      {
        cancelLog: 'Cancelled by user.',
        failPrefix: 'Failed',
        vadCacheHint: ' (Silero VAD cached — retry will resume without re-running VAD.)',
      }
    );
  }

  /**
   * Run local Silero VAD analysis only (no audio export) so cut-map previews and trimmed
   * duration estimates populate immediately across the batch.
   */
  async analyzeVad(
    config: BatchJobConfig,
    opts?: { itemIds?: string[] }
  ): Promise<BatchRunnerSnapshot> {
    if (this.running) {
      return this.getSnapshot();
    }

    const targetedIds = opts?.itemIds && opts.itemIds.length > 0 ? new Set(opts.itemIds) : null;
    const targets = this.items.filter((i) => (targetedIds ? targetedIds.has(i.id) : true));
    const needsVad = targets.filter((i) => !i.cachedVad);

    if (needsVad.length === 0) {
      for (const item of targets) {
        this.recomputeItemPreview(item, config.vadConfig);
      }
      this.emit();
      return this.getSnapshot();
    }

    for (const item of needsVad) {
      item.status = 'queued';
      item.error = null;
      item.stage = 'Waiting for Silero VAD...';
      item.percent = 0;
    }

    const maxWorkers = Math.max(1, Math.min(4, Math.round(config.maxWorkers || 2)));
    return this.runWorkerPool(
      needsVad,
      maxWorkers,
      (item, signal) => this.analyzeSingleItemVad(item, config, maxWorkers, signal),
      {
        cancelLog: 'VAD preview cancelled by user.',
        failPrefix: 'VAD analysis failed',
        vadCacheHint: '',
      }
    );
  }

  private async analyzeSingleItemVad(
    item: BatchFileItem,
    config: BatchJobConfig,
    maxWorkers: number,
    signal: AbortSignal
  ): Promise<void> {
    this.editorSessionMeta.delete(item.id);
    item.status = 'running';
    item.error = null;
    this.emit();

    let state = this.workStates.get(item.id);
    if (item.isProject && !state) {
      item.stage = 'Loading .ttrim project...';
      item.percent = 8;
      this.emit();
      const proj = await loadProjectFile(item.filePath);
      if (!fs.existsSync(proj.sourceFilePath)) {
        throw new Error(`Project source media not found: ${proj.sourceFilePath}`);
      }
      state = {
        sourceFilePath: proj.sourceFilePath,
        vad: proj.vadAnalysis,
        waveform: proj.waveform,
        transcript: proj.transcript,
        manualOverrides: proj.manualOverrides ?? [],
        wordEdits: extractWordEdits(proj.transcript),
        fillerWords: proj.fillerWords ?? null,
        transcribeOptions: proj.transcribeOptions ?? null,
        durationSec: proj.vadAnalysis?.totalDuration ?? proj.waveform?.duration ?? item.durationSec,
        hasCustomVad: true,
        customVadConfig: { ...proj.vadConfig },
        projectPath: item.filePath,
      };
      this.workStates.set(item.id, state);
    }

    const sourceFilePath = state?.sourceFilePath ?? item.filePath;
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error(`Source file not found: ${sourceFilePath}`);
    }

    let durationSec = state?.durationSec || item.durationSec;
    if (durationSec <= 0) {
      const info = await probeMedia(sourceFilePath);
      durationSec = info.duration;
      item.durationSec = durationSec;
    }

    let vad = state?.vad ?? null;
    if (!vad) {
      item.stage = 'Decoding 16 kHz audio...';
      item.percent = 18;
      this.emit();
      const pcm = await decodeToPcm16kMono(sourceFilePath, signal);

      item.stage = 'Running Silero VAD v5...';
      item.percent = 32;
      this.emit();
      const pool = this.getVadPool(maxWorkers);
      vad = await pool.run(
        pcm,
        16000,
        durationSec,
        (vadPct) => {
          item.percent = 32 + Math.round(vadPct * 0.65);
          item.stage = `Silero VAD (${vadPct}%)...`;
          this.emit();
        },
        signal
      );
    }

    const nextState: ItemWorkState = {
      sourceFilePath,
      vad,
      waveform: state?.waveform ?? null,
      transcript: state?.transcript ?? null,
      manualOverrides: state?.manualOverrides ?? [],
      wordEdits: state?.wordEdits ?? {},
      fillerWords: state?.fillerWords ?? null,
      transcribeOptions: state?.transcribeOptions ?? null,
      durationSec,
      hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
      customVadConfig: state?.customVadConfig ?? item.customVadConfig,
      projectPath: state?.projectPath ?? item.projectPath,
    };
    this.workStates.set(item.id, nextState);

    item.cachedVad = true;
    this.recomputeItemPreview(item, config.vadConfig);
    item.status = 'queued';
    item.percent = 0;
    const savedPct =
      item.trimmedDurationSec !== null && durationSec > 0
        ? Math.round(((durationSec - item.trimmedDurationSec) / durationSec) * 100)
        : 0;
    item.stage = 'VAD analyzed · ready';
    item.log =
      item.trimmedDurationSec !== null
        ? `Silero VAD preview ready: ${formatDurationHuman(durationSec)} → ~${formatDurationHuman(item.trimmedDurationSec)} (-${savedPct}%, ${item.keptSegmentCount ?? 0} kept speech clips).`
        : 'Silero VAD preview ready.';
    this.emit();
  }

  /**
   * Transcribe selected queue items (skipping items that already have a cached transcript
   * unless `opts.force` is true), caching Silero VAD and OpenRouter transcripts without exporting audio yet.
   */
  async transcribeAll(
    config: BatchJobConfig,
    opts?: { itemIds?: string[]; force?: boolean }
  ): Promise<BatchRunnerSnapshot> {
    if (this.running) {
      return this.getSnapshot();
    }

    const targetedIds = opts?.itemIds && opts.itemIds.length > 0 ? new Set(opts.itemIds) : null;
    const force = Boolean(opts?.force);
    const queue = this.items.filter(
      (i) => (targetedIds ? targetedIds.has(i.id) : i.selected) && (force || !i.hasTranscript)
    );
    if (queue.length === 0) {
      return this.getSnapshot();
    }

    const apiKey = this.opts.getApiKey();
    if (!apiKey) {
      throw new Error(
        'No OpenRouter API key configured. Add it in Settings or set OPENROUTER_API_KEY.'
      );
    }

    for (const item of queue) {
      item.status = 'queued';
      item.error = null;
      item.stage = item.cachedVad
        ? item.hasTranscript
          ? 'Waiting to re-transcribe (VAD cached)...'
          : 'Waiting for STT (VAD cached)...'
        : item.hasTranscript
          ? 'Waiting to re-transcribe...'
          : 'Waiting for transcription...';
      item.percent = item.cachedVad ? 30 : 0;
    }

    const maxWorkers = Math.max(1, Math.min(4, Math.round(config.maxWorkers || 2)));
    return this.runWorkerPool(
      queue,
      maxWorkers,
      (item, signal) => this.transcribeSingleItem(item, config, apiKey, maxWorkers, signal),
      {
        cancelLog: 'Transcription cancelled by user.',
        failPrefix: 'Transcription failed',
        vadCacheHint: ' (Silero VAD cached — retry will skip VAD.)',
      }
    );
  }

  private async transcribeSingleItem(
    item: BatchFileItem,
    config: BatchJobConfig,
    apiKey: string,
    maxWorkers: number,
    signal: AbortSignal
  ): Promise<void> {
    this.editorSessionMeta.delete(item.id);
    const wasExported =
      item.outputs.length > 0 ||
      item.status === 'done' ||
      item.status === 'skipped' ||
      item.status === 'warning';
    item.status = 'running';
    item.error = null;
    this.emit();

    let state = this.workStates.get(item.id);
    if (item.isProject && !state) {
      item.stage = 'Loading .ttrim project...';
      item.percent = 5;
      this.emit();
      const proj = await loadProjectFile(item.filePath);
      if (!fs.existsSync(proj.sourceFilePath)) {
        throw new Error(`Project source media not found: ${proj.sourceFilePath}`);
      }
      state = {
        sourceFilePath: proj.sourceFilePath,
        vad: proj.vadAnalysis,
        waveform: proj.waveform,
        transcript: proj.transcript,
        manualOverrides: proj.manualOverrides ?? [],
        wordEdits: extractWordEdits(proj.transcript),
        fillerWords: proj.fillerWords ?? null,
        transcribeOptions: proj.transcribeOptions ?? null,
        durationSec: proj.vadAnalysis?.totalDuration ?? proj.waveform?.duration ?? item.durationSec,
        hasCustomVad: true,
        customVadConfig: { ...proj.vadConfig },
        projectPath: item.filePath,
      };
      this.workStates.set(item.id, state);
    }

    const sourceFilePath = state?.sourceFilePath ?? item.filePath;
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error(`Source file not found: ${sourceFilePath}`);
    }

    let totalDuration = state?.durationSec || item.durationSec;
    if (!totalDuration || totalDuration <= 0) {
      item.stage = 'Probing media...';
      item.percent = 8;
      this.emit();
      const info = await probeMedia(sourceFilePath);
      totalDuration = info.duration;
      item.durationSec = totalDuration;
    }

    let vad = state?.vad ?? null;
    if (!vad) {
      item.stage = 'Decoding 16 kHz PCM...';
      item.percent = 12;
      this.emit();
      const pcm = await decodeToPcm16kMono(sourceFilePath, signal);

      item.stage = 'Silero VAD v5 (0%)';
      item.percent = 18;
      this.emit();
      const pool = this.getVadPool(maxWorkers);
      vad = await pool.run(
        pcm,
        16000,
        totalDuration,
        (pct) => {
          item.stage = `Silero VAD v5 (${pct}%)`;
          item.percent = 18 + Math.round(pct * 0.2);
          this.emit();
        },
        signal
      );

      state = {
        sourceFilePath,
        vad,
        waveform: state?.waveform ?? null,
        transcript: state?.transcript ?? null,
        manualOverrides: state?.manualOverrides ?? [],
        wordEdits: state?.wordEdits ?? {},
        fillerWords: state?.fillerWords ?? null,
        transcribeOptions: state?.transcribeOptions ?? null,
        durationSec: totalDuration,
        hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
        customVadConfig: state?.customVadConfig ?? item.customVadConfig,
        projectPath: state?.projectPath ?? item.projectPath,
      };
      this.workStates.set(item.id, state);
      item.cachedVad = true;
      this.emit();
    }

    const isRetranscribe = Boolean(state?.transcript && state.transcript.words.length > 0);
    const baseOverridesForStt = isRetranscribe
      ? (state?.manualOverrides ?? []).filter((o) => o.reason !== 'filler')
      : (state?.manualOverrides ?? []);

    item.stage = isRetranscribe ? 'Re-transcribing via OpenRouter STT...' : 'Starting OpenRouter STT...';
    item.percent = 40;
    this.emit();

    const sttVadConfig =
      state?.hasCustomVad && state.customVadConfig ? state.customVadConfig : config.vadConfig;
    const sttKeptIntervals = config.transcribeOptions.trimSilenceBeforeTranscribe
      ? computeEffectiveKeptIntervals(
          totalDuration,
          vad,
          sttVadConfig,
          baseOverridesForStt,
          []
        )
      : undefined;

    const transcript = await transcribeWithOpenRouter(
      sourceFilePath,
      totalDuration,
      vad,
      config.transcribeOptions,
      apiKey,
      (prog) => {
        item.stage = prog.message;
        item.percent = 40 + Math.round(prog.percent * 0.56);
        this.emit();
      },
      { maxRetries: config.maxRetries, signal, keptIntervals: sttKeptIntervals }
    );

    let manualOverrides = isRetranscribe
      ? (state?.manualOverrides ?? []).filter((o) => o.reason !== 'filler')
      : [...(state?.manualOverrides ?? [])];
    let fillersCutCount = manualOverrides.filter(
      (o) => o.action === 'cut' && o.reason === 'filler'
    ).length;

    if (config.autoCutFillers && transcript.words.length > 0 && fillersCutCount === 0) {
      const fillerRes = buildFillerWordOverrides(
        transcript.words,
        state?.fillerWords ?? config.fillerWords,
        totalDuration
      );
      if (fillerRes.overrides.length > 0) {
        manualOverrides = [...manualOverrides, ...fillerRes.overrides];
        fillersCutCount = fillerRes.matchedWordCount;
      }
    }

    const nextState: ItemWorkState = {
      sourceFilePath,
      vad,
      waveform: state?.waveform ?? null,
      transcript,
      manualOverrides,
      wordEdits: {},
      fillerWords: state?.fillerWords ?? [...config.fillerWords],
      transcribeOptions: { ...config.transcribeOptions },
      durationSec: totalDuration,
      hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
      customVadConfig: state?.customVadConfig ?? item.customVadConfig,
      projectPath: state?.projectPath ?? item.projectPath,
    };
    this.workStates.set(item.id, nextState);

    const baseVad =
      nextState.hasCustomVad && nextState.customVadConfig
        ? nextState.customVadConfig
        : config.vadConfig;
    const kept = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      baseVad,
      manualOverrides,
      transcript.words
    );
    const trimmed = computeTrimmedDuration(kept, Math.max(0, baseVad.crossfadeMs) / 1000);

    item.cachedVad = true;
    item.cachedTranscript = transcript.words.length > 0;
    item.hasTranscript = item.cachedTranscript;
    item.transcriptText = extractTranscriptSearchText(transcript) || undefined;
    item.manualOverrideCount = manualOverrides.length;
    item.wordEditCount = 0;
    item.fillersCutCount = fillersCutCount;
    item.keptSegmentCount = kept.length;
    item.trimmedDurationSec = trimmed;
    item.timelinePreview = {
      duration: totalDuration,
      keptIntervals: kept,
      fillerIntervals: manualOverrides
        .filter((o) => o.action === 'cut' && o.reason === 'filler')
        .map((o) => ({ start: o.start, end: o.end })),
    };

    // Keep item ready for Run Batch export (and mark edited if it was exported earlier)
    if (wasExported) {
      item.edited = true;
    }
    item.status = 'queued';
    item.percent = 0;
    const verb = isRetranscribe ? 'Re-transcribed' : 'Transcribed';
    item.stage = `${verb} (${transcript.words.length.toLocaleString()} words) · ready`;
    item.log = `${verb} ${transcript.words.length.toLocaleString()} words with ${transcript.model}${fillersCutCount ? ` (${fillersCutCount} fillers auto-cut)` : ''}. Double-click to edit transcript or click Run Batch to export.`;
    this.opts.onLog?.(`[STT] ${item.fileName}: ${transcript.words.length} words`);
  }

  private async processItem(
    item: BatchFileItem,
    config: BatchJobConfig,
    maxWorkers: number,
    signal: AbortSignal
  ): Promise<void> {
    this.editorSessionMeta.delete(item.id);
    item.status = 'running';
    item.error = null;
    item.outputs = [];
    this.emit();

    if (config.workflowMode === 'prep-ttrim' && item.isProject) {
      item.status = 'skipped';
      item.stage = 'Skipped (already .ttrim)';
      item.percent = 100;
      item.outputs = [item.filePath];
      item.log =
        'Already a .ttrim project; skipped in Prep .ttrim mode. Switch to Batch Export .ttrim to render audio.';
      this.opts.onLog?.(`[SKIP] ${item.fileName} -> already a .ttrim project`);
      return;
    }

    if (config.workflowMode === 'export-ttrim' || item.isProject) {
      await this.processProjectExportItem(item, config, signal);
      return;
    }

    const baseName = path.basename(item.fileName, path.extname(item.fileName));
    const sourceDir = path.dirname(item.filePath);
    // If the user explicitly edited this file in the editor, overwrite stale outputs instead of skipping
    const effectiveCollision =
      item.edited && config.collisionPolicy === 'skip' ? 'overwrite' : config.collisionPolicy;
    const transcriptsOnly = Boolean(config.transcriptsOnly) && config.workflowMode !== 'prep-ttrim';
    const transcriptTiming: TranscriptExportTiming =
      config.transcriptTiming === 'original' ? 'original' : 'retimed';

    let audioTargetPath = '';
    let ttrimTargetPath = '';
    let transcriptTargetPaths: Partial<Record<TranscriptFormatKey, string>> | undefined;
    let existingTranscriptPaths: string[] = [];

    if (config.workflowMode === 'prep-ttrim') {
      const ttrimRes = resolveBatchOutputPath({
        outputRootDir: config.outputDir,
        sourceDir,
        relativeDir: item.relativeDir,
        baseName,
        extension: '.ttrim',
        namingPattern: '{name}',
        preserveSubfolders: config.preserveSubfolders,
        collisionPolicy: effectiveCollision,
        existsSync: fs.existsSync,
        joinPath: path.join,
      });
      if (ttrimRes.skipped) {
        item.status = 'skipped';
        item.stage = 'Skipped (output exists)';
        item.percent = 100;
        item.outputs = [ttrimRes.targetPath];
        item.log = `Skipped because ${ttrimRes.targetPath} already exists (collision policy: Skip).`;
        this.opts.onLog?.(`[SKIP] ${item.fileName} -> already exists`);
        return;
      }
      ttrimTargetPath = ttrimRes.targetPath;
    } else if (transcriptsOnly) {
      const txRes = resolveBatchTranscriptOutputPaths({
        outputRootDir: config.outputDir,
        sourceDir,
        relativeDir: item.relativeDir,
        baseName,
        formats: config.exportTranscripts,
        namingPattern: config.namingPattern,
        preserveSubfolders: config.preserveSubfolders,
        collisionPolicy: effectiveCollision,
        existsSync: fs.existsSync,
        joinPath: path.join,
      });
      if (txRes.skipped) {
        item.status = 'skipped';
        item.stage = 'Skipped (output exists)';
        item.percent = 100;
        item.outputs = txRes.existingPaths;
        item.log = `Skipped because transcript output already exists (collision policy: Skip).`;
        this.opts.onLog?.(`[SKIP] ${item.fileName} -> transcript outputs already exist`);
        return;
      }
      audioTargetPath = txRes.basePath;
      transcriptTargetPaths = txRes.targetPaths;
      existingTranscriptPaths = txRes.existingPaths;
      if (config.alsoSaveTtrim) {
        const ttrimCompanionRes = resolveBatchOutputPath({
          outputRootDir: config.outputDir,
          sourceDir,
          relativeDir: item.relativeDir,
          baseName,
          extension: '.ttrim',
          namingPattern: '{name}',
          preserveSubfolders: config.preserveSubfolders,
          collisionPolicy: effectiveCollision,
          existsSync: fs.existsSync,
          joinPath: path.join,
        });
        if (!ttrimCompanionRes.skipped) {
          ttrimTargetPath = ttrimCompanionRes.targetPath;
        }
      }
    } else {
      const audioRes = resolveBatchOutputPath({
        outputRootDir: config.outputDir,
        sourceDir,
        relativeDir: item.relativeDir,
        baseName,
        extension: `.${config.audioFormat}`,
        namingPattern: config.namingPattern,
        preserveSubfolders: config.preserveSubfolders,
        collisionPolicy: effectiveCollision,
        existsSync: fs.existsSync,
        joinPath: path.join,
      });
      if (audioRes.skipped) {
        item.status = 'skipped';
        item.stage = 'Skipped (output exists)';
        item.percent = 100;
        item.outputs = [audioRes.targetPath];
        item.log = `Skipped because ${audioRes.targetPath} already exists (collision policy: Skip).`;
        this.opts.onLog?.(`[SKIP] ${item.fileName} -> already exists`);
        return;
      }
      audioTargetPath = audioRes.targetPath;
      if (config.alsoSaveTtrim) {
        const ttrimCompanionRes = resolveBatchOutputPath({
          outputRootDir: config.outputDir,
          sourceDir,
          relativeDir: item.relativeDir,
          baseName,
          extension: '.ttrim',
          namingPattern: '{name}',
          preserveSubfolders: config.preserveSubfolders,
          collisionPolicy: effectiveCollision,
          existsSync: fs.existsSync,
          joinPath: path.join,
        });
        if (!ttrimCompanionRes.skipped) {
          ttrimTargetPath = ttrimCompanionRes.targetPath;
        }
      }
    }

    let state = this.workStates.get(item.id);

    // Early guard in Transcripts Only mode when no transcript exists and Auto in Batch STT is off
    if (
      transcriptsOnly &&
      !config.transcribeEnabled &&
      (!state?.transcript || state.transcript.words.length === 0)
    ) {
      item.status = 'warning';
      item.stage = 'Skipped · no transcript';
      item.percent = 100;
      item.log =
        'No cached transcript available. Enable OpenRouter STT ("Auto in Batch") or click Transcribe first to export transcripts.';
      this.opts.onLog?.(`[WARN] ${item.fileName}: no transcript available for transcript-only export.`);
      return;
    }

    const needsWaveform = config.workflowMode === 'prep-ttrim' || config.alsoSaveTtrim;

    // 1. Probe duration if not yet probed
    let totalDuration = state?.durationSec || item.durationSec;
    if (!totalDuration || totalDuration <= 0) {
      item.stage = 'Probing media...';
      item.percent = 4;
      this.emit();
      const info = await probeMedia(item.filePath);
      totalDuration = info.duration;
      item.durationSec = totalDuration;
    }

    // 2. Decode PCM + Silero VAD (skip if cached, or if exporting an original-timeline transcript without needing VAD)
    let vad: VadAnalysisData | null = state?.vad ?? null;
    let waveform: WaveformData | null = state?.waveform ?? null;
    const needsVad =
      !transcriptsOnly ||
      transcriptTiming === 'retimed' ||
      config.alsoSaveTtrim ||
      (!state?.transcript &&
        config.transcribeEnabled &&
        (Boolean(config.transcribeOptions.trimSilenceBeforeTranscribe) || totalDuration > 420));

    if ((needsVad && !vad) || (needsWaveform && !waveform)) {
      item.stage = 'Decoding 16 kHz PCM...';
      item.percent = 10;
      this.emit();

      const pcm = await decodeToPcm16kMono(item.filePath, signal);

      if (needsWaveform && !waveform) {
        item.stage = 'Building waveform peaks...';
        item.percent = 18;
        this.emit();
        waveform = computeWaveformPeaks(pcm, 16000, totalDuration);
      }

      if (needsVad && !vad) {
        item.stage = 'Silero VAD v5 (0%)';
        item.percent = 20;
        this.emit();
        const pool = this.getVadPool(maxWorkers);
        vad = await pool.run(
          pcm,
          16000,
          totalDuration,
          (pct) => {
            item.stage = `Silero VAD v5 (${pct}%)`;
            item.percent = 20 + Math.round(pct * 0.22);
            this.emit();
          },
          signal
        );
      }

      state = {
        sourceFilePath: state?.sourceFilePath ?? item.filePath,
        vad,
        waveform,
        transcript: state?.transcript ?? null,
        manualOverrides: state?.manualOverrides ?? [],
        wordEdits: state?.wordEdits ?? {},
        fillerWords: state?.fillerWords ?? null,
        transcribeOptions: state?.transcribeOptions ?? null,
        durationSec: totalDuration,
        hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
        customVadConfig: state?.customVadConfig ?? item.customVadConfig,
        projectPath: state?.projectPath ?? item.projectPath,
      };
      this.workStates.set(item.id, state);
      item.cachedVad = Boolean(vad);
      this.emit();
    }

    // 3. Optional OpenRouter Transcription (skip if already transcribed in editor or cached)
    let transcript: TranscriptData | null = state?.transcript ?? null;
    let newlyTranscribed = false;
    if (config.transcribeEnabled && !transcript) {
      const apiKey = this.opts.getApiKey();
      if (!apiKey) {
        throw new Error('OpenRouter API key missing.');
      }

      item.stage = 'Starting OpenRouter STT...';
      item.percent = 44;
      this.emit();

      const sttVadConfig =
        state?.hasCustomVad && state.customVadConfig ? state.customVadConfig : config.vadConfig;
      const sttKeptIntervals = config.transcribeOptions.trimSilenceBeforeTranscribe
        ? computeEffectiveKeptIntervals(
            totalDuration,
            vad,
            sttVadConfig,
            state?.manualOverrides ?? [],
            []
          )
        : undefined;

      transcript = await transcribeWithOpenRouter(
        item.filePath,
        totalDuration,
        vad,
        config.transcribeOptions,
        apiKey,
        (prog) => {
          item.stage = prog.message;
          item.percent = 44 + Math.round(prog.percent * 0.32);
          this.emit();
        },
        { maxRetries: config.maxRetries, signal, keptIntervals: sttKeptIntervals }
      );
      newlyTranscribed = true;

      state = {
        sourceFilePath: state?.sourceFilePath ?? item.filePath,
        vad,
        waveform,
        transcript,
        manualOverrides: state?.manualOverrides ?? [],
        wordEdits: state?.wordEdits ?? {},
        fillerWords: state?.fillerWords ?? null,
        transcribeOptions: state?.transcribeOptions ?? { ...config.transcribeOptions },
        durationSec: totalDuration,
        hasCustomVad: state?.hasCustomVad ?? item.hasCustomVad,
        customVadConfig: state?.customVadConfig ?? item.customVadConfig,
        projectPath: state?.projectPath ?? item.projectPath,
      };
      this.workStates.set(item.id, state);
      item.cachedTranscript = true;
      item.hasTranscript = true;
      item.transcriptText =
        extractTranscriptSearchText(transcript, state.wordEdits) || undefined;
      this.emit();
    }

    const effectiveTranscript = applyWordEdits(transcript, state?.wordEdits ?? {});
    const existingOverrides = state?.manualOverrides ?? [];

    // 4. Respect per-file Custom VAD override (or inherit Batch default) + manual overrides
    const baseVadConfig =
      state?.hasCustomVad && state.customVadConfig ? state.customVadConfig : config.vadConfig;

    let combinedOverrides = [...existingOverrides];
    let fillersCutCount = existingOverrides.filter(
      (o) => o.action === 'cut' && o.reason === 'filler'
    ).length;

    // Auto-cut fillers only when batch-transcribed fresh (don't clobber manual editor overrides)
    if (
      newlyTranscribed &&
      config.autoCutFillers &&
      effectiveTranscript &&
      effectiveTranscript.words.length > 0
    ) {
      const fillerRes = buildFillerWordOverrides(
        effectiveTranscript.words,
        state?.fillerWords ?? config.fillerWords,
        totalDuration
      );
      combinedOverrides = [...combinedOverrides, ...fillerRes.overrides];
      fillersCutCount += fillerRes.matchedWordCount;
      if (state) {
        state.manualOverrides = combinedOverrides;
        item.manualOverrideCount = combinedOverrides.length;
      }
    }

    const effectiveVadConfig = {
      ...baseVadConfig,
      useTranscriptWordGaps: Boolean(
        baseVadConfig.useTranscriptWordGaps &&
          effectiveTranscript &&
          effectiveTranscript.words.length > 0
      ),
    };

    const keptIntervals = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      effectiveVadConfig,
      combinedOverrides,
      effectiveTranscript?.words ?? []
    );

    const crossfadeSec = Math.max(0, effectiveVadConfig.crossfadeMs) / 1000;
    const trimmedDuration = computeTrimmedDuration(keptIntervals, crossfadeSec);

    item.fillersCutCount = fillersCutCount;
    item.keptSegmentCount = keptIntervals.length;
    item.trimmedDurationSec = trimmedDuration;
    item.timelinePreview = {
      duration: totalDuration,
      keptIntervals,
      fillerIntervals: combinedOverrides
        .filter((o) => o.action === 'cut' && o.reason === 'filler')
        .map((o) => ({ start: o.start, end: o.end })),
    };

    const buildProjectData = (): ProjectFileData => ({
      version: 1,
      savedAt: new Date().toISOString(),
      sourceFilePath: item.filePath,
      sourceFileName: item.fileName,
      vadConfig: effectiveVadConfig,
      manualOverrides: combinedOverrides,
      vadAnalysis: vad,
      waveform,
      transcript: effectiveTranscript,
      fillerWords: [...(state?.fillerWords ?? config.fillerWords)],
      transcribeOptions: { ...(state?.transcribeOptions ?? config.transcribeOptions) },
    });

    if (config.workflowMode === 'prep-ttrim') {
      item.stage = 'Saving .ttrim project...';
      item.percent = 92;
      this.emit();
      await saveProjectFile(ttrimTargetPath, buildProjectData());
      item.outputs = [ttrimTargetPath];
      item.projectPath = ttrimTargetPath;
      item.edited = false;
      item.status = keptIntervals.length === 0 ? 'warning' : 'done';
      item.stage = keptIntervals.length === 0 ? 'Saved .ttrim (0s speech)' : 'Saved .ttrim project';
      item.percent = 100;
      item.log = `Saved ${path.basename(ttrimTargetPath)} (${keptIntervals.length} VAD clips${effectiveTranscript ? `, ${effectiveTranscript.words.length} words` : ''}${fillersCutCount ? `, ${fillersCutCount} fillers flagged` : ''}).`;
      this.opts.onLog?.(`[DONE] ${item.fileName} -> ${ttrimTargetPath}`);
      return;
    }

    if (transcriptsOnly) {
      if (!effectiveTranscript || effectiveTranscript.words.length === 0) {
        item.status = 'warning';
        item.edited = false;
        item.stage = 'Skipped · empty transcript';
        item.percent = 100;
        item.log = 'Transcription returned 0 words; skipped writing empty transcript files.';
        this.opts.onLog?.(`[WARN] ${item.fileName}: 0 transcript words, skipped export.`);
        return;
      }

      if (transcriptTiming === 'retimed' && keptIntervals.length === 0) {
        const maxProb = vad ? Math.max(0, ...vad.probabilities) : 0;
        item.status = 'warning';
        item.edited = false;
        item.stage = 'Skipped · 0s speech';
        item.percent = 100;
        item.trimmedDurationSec = 0;
        item.log = `Silero VAD detected 0 speech segments above startThreshold ${effectiveVadConfig.startThreshold.toFixed(2)} (peak probability ${maxProb.toFixed(2)}). Switch to Original timing or adjust thresholds.`;
        this.opts.onLog?.(`[WARN] ${item.fileName}: 0s speech detected, skipped retimed transcript export.`);
        return;
      }

      item.stage = 'Writing transcripts...';
      item.percent = 88;
      this.emit();

      const exportIntervals =
        transcriptTiming === 'original'
          ? [{ start: 0, end: Math.max(totalDuration, effectiveTranscript.words[effectiveTranscript.words.length - 1]?.end ?? 0) }]
          : keptIntervals;
      const exportCrossfadeSec = transcriptTiming === 'original' ? 0 : crossfadeSec;

      const txPaths = await writeTranscriptOutputs(
        audioTargetPath,
        effectiveTranscript,
        exportIntervals,
        exportCrossfadeSec,
        config.exportTranscripts,
        {
          timing: transcriptTiming,
          targetPaths: transcriptTargetPaths,
        }
      );

      const writtenOutputs: string[] = [...existingTranscriptPaths, ...txPaths];

      if (config.alsoSaveTtrim && ttrimTargetPath) {
        item.stage = 'Saving .ttrim project...';
        item.percent = 96;
        this.emit();
        await saveProjectFile(ttrimTargetPath, buildProjectData());
        item.projectPath = ttrimTargetPath;
        writtenOutputs.push(ttrimTargetPath);
      }

      const exportedWordCount = computeTranscriptWordsForExport(
        effectiveTranscript.words,
        exportIntervals,
        exportCrossfadeSec,
        transcriptTiming
      ).length;

      item.outputs = writtenOutputs;
      item.edited = false;
      item.status = 'done';
      item.stage = 'Transcripts exported';
      item.percent = 100;
      const timingNote = transcriptTiming === 'original' ? 'original uncut timing' : 're-timed to edits';
      item.log = `Exported ${txPaths.length} transcript file${txPaths.length === 1 ? '' : 's'} (${timingNote}, ${exportedWordCount.toLocaleString()} words, audio skipped).`;
      this.opts.onLog?.(`[DONE] ${item.fileName} -> ${txPaths.join(', ')}`);
      return;
    }

    if (keptIntervals.length === 0) {
      const maxProb = vad ? Math.max(0, ...vad.probabilities) : 0;
      item.status = 'warning';
      item.edited = false;
      item.stage = 'Skipped · 0s speech';
      item.percent = 100;
      item.trimmedDurationSec = 0;
      item.log = `Silero VAD detected 0 speech segments above startThreshold ${effectiveVadConfig.startThreshold.toFixed(2)} (peak probability ${maxProb.toFixed(2)}). Double-click to inspect or adjust thresholds.`;
      this.opts.onLog?.(`[WARN] ${item.fileName}: 0s speech detected, skipped export.`);
      return;
    }

    // 5. Export trimmed audio via FFmpeg
    item.stage = `Encoding ${config.audioFormat.toUpperCase()}...`;
    item.percent = 78;
    this.emit();

    const finalDuration = await exportTrimmedAudio(
      item.filePath,
      keptIntervals,
      {
        outputPath: audioTargetPath,
        format: config.audioFormat,
        bitrateKbps: config.bitrateKbps,
        crossfadeMs: effectiveVadConfig.crossfadeMs,
        normalizeLoudness: config.normalizeLoudness,
        targetLufs: config.targetLufs,
        exportTranscripts: config.exportTranscripts,
      },
      (prog) => {
        item.stage = prog.message;
        item.percent = 78 + Math.round(prog.percent * 0.18);
        this.emit();
      },
      signal
    );

    const writtenOutputs: string[] = [audioTargetPath];

    // 6. Write re-timed transcript exports if we have a transcript
    if (effectiveTranscript && effectiveTranscript.words.length > 0) {
      const txPaths = await writeTranscriptOutputs(
        audioTargetPath,
        effectiveTranscript,
        keptIntervals,
        crossfadeSec,
        config.exportTranscripts
      );
      writtenOutputs.push(...txPaths);
    }

    // 7. Optionally save companion .ttrim project
    if (config.alsoSaveTtrim && ttrimTargetPath) {
      item.stage = 'Saving .ttrim project...';
      item.percent = 98;
      this.emit();
      await saveProjectFile(ttrimTargetPath, buildProjectData());
      item.projectPath = ttrimTargetPath;
      writtenOutputs.push(ttrimTargetPath);
    }

    const savedSec = Math.max(0, totalDuration - finalDuration);
    const savedPct = totalDuration > 0 ? Math.round((savedSec / totalDuration) * 100) : 0;

    item.outputs = writtenOutputs;
    item.trimmedDurationSec = finalDuration;
    item.edited = false;
    item.status = 'done';
    item.stage = 'Export complete';
    item.percent = 100;
    item.log = `Kept ${keptIntervals.length} clips (${formatDurationHuman(totalDuration)} -> ${formatDurationHuman(finalDuration)}, -${savedPct}%${item.hasCustomVad ? ', Custom VAD' : ''}${combinedOverrides.length ? `, ${combinedOverrides.length} overrides` : ''}). Wrote ${writtenOutputs.length} file${writtenOutputs.length === 1 ? '' : 's'}.`;
    this.opts.onLog?.(`[DONE] ${item.fileName} -> ${audioTargetPath} (-${savedPct}%)`);
  }

  private async processProjectExportItem(
    item: BatchFileItem,
    config: BatchJobConfig,
    signal: AbortSignal
  ): Promise<void> {
    if (!item.isProject) {
      item.status = 'warning';
      item.stage = 'Skipped (not a .ttrim file)';
      item.percent = 100;
      item.log = 'Export .ttrim mode only processes .ttrim project files. Switch workflow mode to Trim & Export for raw audio/video.';
      return;
    }

    item.stage = 'Loading .ttrim project...';
    item.percent = 10;
    this.emit();

    const state = this.workStates.get(item.id);
    const project = state ? null : await loadProjectFile(item.filePath);
    const sourceFilePath = state?.sourceFilePath ?? project!.sourceFilePath;

    if (!fs.existsSync(sourceFilePath)) {
      throw new Error(`Project source media not found: ${sourceFilePath}`);
    }

    const vad = state?.vad ?? project!.vadAnalysis;
    const activeVadConfig =
      state?.hasCustomVad && state.customVadConfig
        ? state.customVadConfig
        : state && !state.hasCustomVad
          ? config.vadConfig
          : project!.vadConfig;
    const manualOverrides = state?.manualOverrides ?? project!.manualOverrides ?? [];
    const effectiveTranscript = state
      ? applyWordEdits(state.transcript, state.wordEdits)
      : project!.transcript;

    const totalDuration =
      vad?.totalDuration ??
      state?.waveform?.duration ??
      project?.waveform?.duration ??
      (await probeMedia(sourceFilePath)).duration;
    item.durationSec = totalDuration;

    const effectiveCollision =
      item.edited && config.collisionPolicy === 'skip' ? 'overwrite' : config.collisionPolicy;
    const baseName = path.basename(item.fileName, path.extname(item.fileName));
    const transcriptsOnly = Boolean(config.transcriptsOnly);
    const transcriptTiming: TranscriptExportTiming =
      config.transcriptTiming === 'original' ? 'original' : 'retimed';

    if (transcriptsOnly) {
      if (!effectiveTranscript || effectiveTranscript.words.length === 0) {
        item.status = 'warning';
        item.edited = false;
        item.stage = 'Skipped · no transcript';
        item.percent = 100;
        item.log = 'Project has no transcript to export. Transcribe the file first.';
        this.opts.onLog?.(`[WARN] ${item.fileName}: .ttrim project has no transcript.`);
        return;
      }

      const txRes = resolveBatchTranscriptOutputPaths({
        outputRootDir: config.outputDir,
        sourceDir: path.dirname(item.filePath),
        relativeDir: item.relativeDir,
        baseName,
        formats: config.exportTranscripts,
        namingPattern: config.namingPattern,
        preserveSubfolders: config.preserveSubfolders,
        collisionPolicy: effectiveCollision,
        existsSync: fs.existsSync,
        joinPath: path.join,
      });

      if (txRes.skipped) {
        item.status = 'skipped';
        item.stage = 'Skipped (output exists)';
        item.percent = 100;
        item.outputs = txRes.existingPaths;
        item.log = 'Skipped because transcript output already exists (collision policy: Skip).';
        return;
      }

      const keptIntervals = computeEffectiveKeptIntervals(
        totalDuration,
        vad,
        activeVadConfig,
        manualOverrides,
        effectiveTranscript.words
      );
      const fillerIntervals: TimeInterval[] = manualOverrides
        .filter((o) => o.action === 'cut' && o.reason === 'filler')
        .map((o) => ({ start: o.start, end: o.end }));

      item.keptSegmentCount = keptIntervals.length;
      item.fillersCutCount = fillerIntervals.length;
      item.timelinePreview = {
        duration: totalDuration,
        keptIntervals,
        fillerIntervals,
      };

      if (transcriptTiming === 'retimed' && keptIntervals.length === 0) {
        item.status = 'warning';
        item.edited = false;
        item.stage = 'Skipped · 0s kept audio';
        item.percent = 100;
        item.trimmedDurationSec = 0;
        item.log = 'Project has 0 kept segments after applying VAD config and manual overrides.';
        return;
      }

      const crossfadeSec = transcriptTiming === 'original' ? 0 : Math.max(0, activeVadConfig.crossfadeMs) / 1000;
      const exportIntervals =
        transcriptTiming === 'original'
          ? [{ start: 0, end: Math.max(totalDuration, effectiveTranscript.words[effectiveTranscript.words.length - 1]?.end ?? 0) }]
          : keptIntervals;

      item.stage = 'Writing transcripts...';
      item.percent = 65;
      this.emit();

      const txPaths = await writeTranscriptOutputs(
        txRes.basePath,
        effectiveTranscript,
        exportIntervals,
        crossfadeSec,
        config.exportTranscripts,
        {
          timing: transcriptTiming,
          targetPaths: txRes.targetPaths,
        }
      );

      item.outputs = [...txRes.existingPaths, ...txPaths];
      item.trimmedDurationSec = computeTrimmedDuration(keptIntervals, Math.max(0, activeVadConfig.crossfadeMs) / 1000);
      item.edited = false;
      item.status = 'done';
      item.stage = 'Transcripts exported';
      item.percent = 100;
      const timingNote = transcriptTiming === 'original' ? 'original uncut timing' : 're-timed to edits';
      item.log = `Exported ${txPaths.length} transcript file${txPaths.length === 1 ? '' : 's'} from .ttrim (${timingNote}, audio skipped).`;
      this.opts.onLog?.(`[DONE] ${item.fileName} -> ${txPaths.join(', ')}`);
      return;
    }

    const audioRes = resolveBatchOutputPath({
      outputRootDir: config.outputDir,
      sourceDir: path.dirname(item.filePath),
      relativeDir: item.relativeDir,
      baseName,
      extension: `.${config.audioFormat}`,
      namingPattern: config.namingPattern,
      preserveSubfolders: config.preserveSubfolders,
      collisionPolicy: effectiveCollision,
      existsSync: fs.existsSync,
      joinPath: path.join,
    });

    if (audioRes.skipped) {
      item.status = 'skipped';
      item.stage = 'Skipped (output exists)';
      item.percent = 100;
      item.outputs = [audioRes.targetPath];
      item.log = `Skipped because ${audioRes.targetPath} already exists.`;
      return;
    }

    const keptIntervals = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      activeVadConfig,
      manualOverrides,
      effectiveTranscript?.words ?? []
    );

    const fillerIntervals: TimeInterval[] = manualOverrides
      .filter((o) => o.action === 'cut' && o.reason === 'filler')
      .map((o) => ({ start: o.start, end: o.end }));

    item.keptSegmentCount = keptIntervals.length;
    item.fillersCutCount = fillerIntervals.length;
    item.timelinePreview = {
      duration: totalDuration,
      keptIntervals,
      fillerIntervals,
    };

    if (keptIntervals.length === 0) {
      item.status = 'warning';
      item.edited = false;
      item.stage = 'Skipped · 0s kept audio';
      item.percent = 100;
      item.trimmedDurationSec = 0;
      item.log = 'Project has 0 kept segments after applying VAD config and manual overrides.';
      return;
    }

    const crossfadeSec = Math.max(0, activeVadConfig.crossfadeMs) / 1000;
    item.stage = `Exporting ${config.audioFormat.toUpperCase()}...`;
    item.percent = 30;
    this.emit();

    const finalDuration = await exportTrimmedAudio(
      sourceFilePath,
      keptIntervals,
      {
        outputPath: audioRes.targetPath,
        format: config.audioFormat,
        bitrateKbps: config.bitrateKbps,
        crossfadeMs: activeVadConfig.crossfadeMs,
        normalizeLoudness: config.normalizeLoudness,
        targetLufs: config.targetLufs,
        exportTranscripts: config.exportTranscripts,
      },
      (prog) => {
        item.stage = prog.message;
        item.percent = 30 + Math.round(prog.percent * 0.65);
        this.emit();
      },
      signal
    );

    const writtenOutputs: string[] = [audioRes.targetPath];
    if (effectiveTranscript && effectiveTranscript.words.length > 0) {
      const txPaths = await writeTranscriptOutputs(
        audioRes.targetPath,
        effectiveTranscript,
        keptIntervals,
        crossfadeSec,
        config.exportTranscripts
      );
      writtenOutputs.push(...txPaths);
    }

    const savedSec = Math.max(0, totalDuration - finalDuration);
    const savedPct = totalDuration > 0 ? Math.round((savedSec / totalDuration) * 100) : 0;

    item.outputs = writtenOutputs;
    item.trimmedDurationSec = finalDuration;
    item.edited = false;
    item.status = 'done';
    item.stage = 'Export complete';
    item.percent = 100;
    item.log = `Exported from .ttrim (${manualOverrides.length} overrides, ${keptIntervals.length} clips, -${savedPct}%).`;
    this.opts.onLog?.(`[DONE] ${item.fileName} -> ${audioRes.targetPath} (-${savedPct}%)`);
  }

  /**
   * Export transcripts directly for the specified already-transcribed queue items
   * without running FFmpeg audio rendering or mutating unrelated queue statuses.
   */
  async exportTranscriptsForItems(
    itemIds: string[],
    options: BatchTranscriptExportOptions
  ): Promise<BatchTranscriptExportResult> {
    if (getEnabledTranscriptFormats(options.exportTranscripts).length === 0) {
      throw new Error('Select at least one transcript format (TXT, SRT, VTT, or JSON).');
    }

    const idSet = new Set(itemIds);
    const targets = this.items.filter((i) => idSet.has(i.id));
    let filesExported = 0;
    let filesSkipped = 0;
    let filesMissingTranscript = 0;
    let filesEmptySpeech = 0;
    const writtenPaths: string[] = [];

    for (const item of targets) {
      let state = this.workStates.get(item.id);
      if (item.isProject && !state && fs.existsSync(item.filePath)) {
        try {
          const proj = await loadProjectFile(item.filePath);
          state = {
            sourceFilePath: proj.sourceFilePath,
            vad: proj.vadAnalysis,
            waveform: proj.waveform,
            transcript: proj.transcript,
            manualOverrides: proj.manualOverrides ?? [],
            wordEdits: extractWordEdits(proj.transcript),
            fillerWords: proj.fillerWords ?? null,
            transcribeOptions: proj.transcribeOptions ?? null,
            durationSec: proj.vadAnalysis?.totalDuration ?? proj.waveform?.duration ?? item.durationSec,
            hasCustomVad: true,
            customVadConfig: { ...proj.vadConfig },
            projectPath: item.filePath,
          };
          this.workStates.set(item.id, state);
        } catch {
          // treat as untranscribed below
        }
      }

      const effectiveTranscript = state
        ? applyWordEdits(state.transcript, state.wordEdits)
        : null;
      if (!effectiveTranscript || effectiveTranscript.words.length === 0) {
        filesMissingTranscript++;
        continue;
      }

      const lastWordEnd =
        effectiveTranscript.words[effectiveTranscript.words.length - 1]?.end ?? 0;
      const totalDuration = Math.max(
        state?.durationSec || item.durationSec || 0,
        lastWordEnd
      );
      const activeVad =
        state?.hasCustomVad && state.customVadConfig
          ? state.customVadConfig
          : options.batchVadConfig;
      const manualOverrides = state?.manualOverrides ?? [];

      const keptIntervals =
        options.transcriptTiming === 'original'
          ? [{ start: 0, end: totalDuration }]
          : computeEffectiveKeptIntervals(
              totalDuration,
              state?.vad ?? null,
              {
                ...activeVad,
                useTranscriptWordGaps: Boolean(
                  activeVad.useTranscriptWordGaps && effectiveTranscript.words.length > 0
                ),
              },
              manualOverrides,
              effectiveTranscript.words
            );

      if (options.transcriptTiming === 'retimed' && keptIntervals.length === 0) {
        filesEmptySpeech++;
        continue;
      }

      const baseName = path.basename(item.fileName, path.extname(item.fileName));
      const txRes = resolveBatchTranscriptOutputPaths({
        outputRootDir: options.outputDir,
        sourceDir: path.dirname(item.filePath),
        relativeDir: item.relativeDir,
        baseName,
        formats: options.exportTranscripts,
        namingPattern: options.namingPattern,
        preserveSubfolders: options.preserveSubfolders,
        collisionPolicy: options.collisionPolicy,
        existsSync: fs.existsSync,
        joinPath: path.join,
      });

      if (txRes.skipped) {
        filesSkipped++;
        continue;
      }

      const crossfadeSec =
        options.transcriptTiming === 'original'
          ? 0
          : Math.max(0, activeVad.crossfadeMs) / 1000;

      const txPaths = await writeTranscriptOutputs(
        txRes.basePath,
        effectiveTranscript,
        keptIntervals,
        crossfadeSec,
        options.exportTranscripts,
        {
          timing: options.transcriptTiming,
          targetPaths: txRes.targetPaths,
        }
      );

      if (txPaths.length > 0) {
        filesExported++;
        writtenPaths.push(...txPaths);

        const mergedOutputs = [...item.outputs];
        const existingLower = new Set(mergedOutputs.map((p) => p.toLowerCase()));
        for (const p of txPaths) {
          if (!existingLower.has(p.toLowerCase())) {
            mergedOutputs.push(p);
            existingLower.add(p.toLowerCase());
          }
        }
        item.outputs = mergedOutputs;

        const timingNote =
          options.transcriptTiming === 'original' ? 'original timing' : 're-timed';
        item.log = `Exported ${txPaths.length} transcript file${txPaths.length === 1 ? '' : 's'} (${timingNote}): ${txPaths.map((p) => path.basename(p)).join(', ')}.`;
      }
    }

    if (filesExported > 0) {
      this.emit();
    }

    return {
      filesExported,
      filesSkipped,
      filesMissingTranscript,
      filesEmptySpeech,
      writtenPaths,
      snapshot: this.getSnapshot(),
    };
  }
}

export async function writeTranscriptOutputs(
  audioPath: string,
  transcript: TranscriptData,
  keptIntervals: TimeInterval[],
  crossfadeSec: number,
  formats: BatchJobConfig['exportTranscripts'],
  opts?: {
    timing?: TranscriptExportTiming;
    selectionRange?: TimeInterval;
    targetPaths?: Partial<Record<TranscriptFormatKey, string>>;
  }
): Promise<string[]> {
  const written: string[] = [];
  const timing: TranscriptExportTiming = opts?.timing === 'original' ? 'original' : 'retimed';
  const basePath = audioPath.replace(/\.[^.\\/]+$/, '');
  const retimed = computeTranscriptWordsForExport(
    transcript.words,
    keptIntervals,
    crossfadeSec,
    timing,
    opts?.selectionRange
  );

  const resolveTarget = (fmt: TranscriptFormatKey): string | null => {
    if (opts?.targetPaths) {
      return opts.targetPaths[fmt] ?? null;
    }
    return formats[fmt] ? `${basePath}.${fmt}` : null;
  };

  const writeFileEnsured = async (targetPath: string, content: string) => {
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.promises.writeFile(targetPath, content, 'utf8');
    written.push(targetPath);
  };

  const txtPath = resolveTarget('txt');
  if (txtPath) {
    await writeFileEnsured(txtPath, generateRetimedTxt(retimed));
  }
  const srtPath = resolveTarget('srt');
  if (srtPath) {
    await writeFileEnsured(srtPath, generateRetimedSrt(retimed));
  }
  const vttPath = resolveTarget('vtt');
  if (vttPath) {
    await writeFileEnsured(vttPath, generateRetimedVtt(retimed));
  }
  const jsonPath = resolveTarget('json');
  if (jsonPath) {
    const jsonIntervals =
      timing === 'original'
        ? opts?.selectionRange
          ? [opts.selectionRange]
          : keptIntervals
        : keptIntervals;
    await writeFileEnsured(
      jsonPath,
      generateRetimedJson(
        transcript,
        retimed,
        jsonIntervals,
        timing === 'original' ? 0 : crossfadeSec,
        timing
      )
    );
  }

  return written;
}
