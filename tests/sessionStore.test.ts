import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearPreviousSession,
  getPreviousSessionSummary,
  LAST_SESSION_DATA_FILE,
  LAST_SESSION_META_FILE,
  loadPreviousSession,
  normalizeStartupBehavior,
  savePreviousSession,
  savePreviousSessionSync,
} from '../src/main/sessionStore';
import { BatchRunner } from '../src/main/batchRunner';
import { loadBatchProjectFile, saveBatchProjectFile } from '../src/main/projectFile';
import {
  BatchFileItem,
  BatchProjectFileData,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_VAD_CONFIG,
  PreviousBatchSessionData,
} from '../src/shared/types';

describe('normalizeStartupBehavior', () => {
  it('defaults unknown or missing values to restore-prompt', () => {
    expect(normalizeStartupBehavior(undefined)).toBe('restore-prompt');
    expect(normalizeStartupBehavior(null)).toBe('restore-prompt');
    expect(normalizeStartupBehavior('restore-prompt')).toBe('restore-prompt');
    expect(normalizeStartupBehavior('unexpected')).toBe('restore-prompt');
  });

  it('preserves clean-canvas when explicitly selected', () => {
    expect(normalizeStartupBehavior('clean-canvas')).toBe('clean-canvas');
  });
});

describe('batch sessionStore', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttrim-batch-session-'));
    tempDirs.push(dir);
    return dir;
  }

  function makeItem(filePath: string, overrides: Partial<BatchFileItem> = {}): BatchFileItem {
    return {
      id: `item-${path.basename(filePath)}`,
      filePath,
      fileName: path.basename(filePath),
      relativeDir: '',
      ext: 'WAV',
      isProject: false,
      durationSec: 60,
      fileSizeBytes: 1024,
      selected: true,
      status: 'done',
      stage: 'Export complete',
      percent: 100,
      trimmedDurationSec: 45,
      keptSegmentCount: 3,
      fillersCutCount: 2,
      outputs: [],
      timelinePreview: null,
      log: 'Done',
      error: null,
      cachedVad: true,
      cachedTranscript: true,
      hasCustomVad: true,
      customVadConfig: { ...DEFAULT_VAD_CONFIG, minSilenceMs: 320 },
      manualOverrideCount: 2,
      wordEditCount: 1,
      hasTranscript: true,
      edited: true,
      projectPath: null,
      ...overrides,
    };
  }

  it('returns null when no previous session exists', async () => {
    const dir = makeTempDir();
    expect(getPreviousSessionSummary(dir)).toBeNull();
    expect(await loadPreviousSession(dir)).toBeNull();
  });

  it('saves and restores a full batch session with runner workStates and accurate summary', async () => {
    const dir = makeTempDir();
    const f1 = path.join(dir, 'ep1.wav');
    const f2 = path.join(dir, 'ep2.wav');
    fs.writeFileSync(f1, 'audio-1', 'utf8');
    fs.writeFileSync(f2, 'audio-2', 'utf8');

    const runner = new BatchRunner({ getApiKey: () => null });
    runner.setItems([
      makeItem(f1),
      makeItem(f2, {
        status: 'running',
        hasCustomVad: false,
        customVadConfig: null,
        edited: false,
        manualOverrideCount: 0,
        wordEditCount: 0,
        hasTranscript: false,
      }),
    ]);
    runner.saveEditorState({
      itemId: `item-${path.basename(f1)}`,
      vad: {
        sampleRate: 16000,
        frameSamples: 512,
        hopSec: 0.032,
        totalDuration: 60,
        probabilities: [0.1, 0.9],
      },
      waveform: { duration: 60, samplesPerSecond: 10, peaks: [0.2, 0.8] },
      transcript: null,
      manualOverrides: [{ id: 'ov1', start: 1, end: 2, action: 'cut', reason: 'word' }],
      wordEdits: { w1: 'Hello' },
      fillerWords: ['um'],
      hasCustomVad: true,
      customVadConfig: { ...DEFAULT_VAD_CONFIG, minSilenceMs: 320 },
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG, minSilenceMs: 320 },
      projectPath: null,
      markEdited: true,
    });

    const exported: PreviousBatchSessionData = runner.exportSessionData({
      ...DEFAULT_BATCH_CONFIG,
      outputDir: path.join(dir, 'Trimmed'),
    });

    const summary = await savePreviousSession(dir, exported);
    expect(summary.fileCount).toBe(2);
    expect(summary.existingFileCount).toBe(2);
    expect(summary.missingFileCount).toBe(0);
    expect(summary.totalDuration).toBe(120);
    expect(summary.customVadCount).toBe(1);
    expect(summary.editedCount).toBe(1);
    expect(summary.sampleFileNames).toEqual(['ep1.wav', 'ep2.wav']);

    // Delete second file to test missing-file detection on summary & restore
    fs.unlinkSync(f2);
    const reloadedSummary = getPreviousSessionSummary(dir);
    expect(reloadedSummary?.existingFileCount).toBe(1);
    expect(reloadedSummary?.missingFileCount).toBe(1);

    const loaded = await loadPreviousSession(dir);
    expect(loaded).not.toBeNull();

    const runner2 = new BatchRunner({ getApiKey: () => null });
    const restored = runner2.restoreSessionData(loaded!);
    expect(restored.missingCount).toBe(1);
    expect(restored.snapshot.items).toHaveLength(2);
    expect(restored.snapshot.items[0].hasCustomVad).toBe(true);
    expect(restored.snapshot.items[0].manualOverrideCount).toBe(1);
    expect(restored.snapshot.items[1].status).toBe('failed');
    expect(restored.snapshot.items[1].selected).toBe(false);
  });

  it('supports synchronous flush, clearPreviousSession, and corrupted file fallback', async () => {
    const dir = makeTempDir();
    const f1 = path.join(dir, 'clip.wav');
    fs.writeFileSync(f1, 'audio', 'utf8');

    const data: PreviousBatchSessionData = {
      version: 1,
      savedAt: '2026-12-25T12:40:00.000Z',
      config: { ...DEFAULT_BATCH_CONFIG },
      items: [makeItem(f1)],
      workStates: {},
    };

    savePreviousSessionSync(dir, data);
    expect(fs.existsSync(path.join(dir, LAST_SESSION_DATA_FILE))).toBe(true);
    expect(fs.existsSync(path.join(dir, LAST_SESSION_META_FILE))).toBe(true);
    expect(getPreviousSessionSummary(dir)?.fileCount).toBe(1);

    await clearPreviousSession(dir);
    expect(getPreviousSessionSummary(dir)).toBeNull();

    fs.writeFileSync(path.join(dir, LAST_SESSION_DATA_FILE), 'corrupt', 'utf8');
    fs.writeFileSync(path.join(dir, LAST_SESSION_META_FILE), '{bad', 'utf8');
    expect(getPreviousSessionSummary(dir)).toBeNull();
    expect(await loadPreviousSession(dir)).toBeNull();
  });

  it('exports and re-imports a portable .tbatch project file with full config and edits', async () => {
    const dir = makeTempDir();
    const f1 = path.join(dir, 'interview.wav');
    fs.writeFileSync(f1, 'audio', 'utf8');
    const projPath = path.join(dir, 'Season04.tbatch');

    const payload: BatchProjectFileData = {
      version: 1,
      kind: 'transcript-trimmer-batch-project',
      projectName: 'Season04',
      savedAt: '2026-12-25T13:10:00.000Z',
      config: {
        ...DEFAULT_BATCH_CONFIG,
        audioFormat: 'flac',
        normalizeLoudness: true,
        targetLufs: -16,
        outputDir: path.join(dir, 'Trimmed'),
      },
      items: [makeItem(f1)],
      workStates: {
        [`item-${path.basename(f1)}`]: {
          sourceFilePath: f1,
          vad: null,
          waveform: null,
          transcript: null,
          manualOverrides: [{ id: 'cut-1', start: 0.5, end: 1.2, action: 'cut', reason: 'word' }],
          wordEdits: { w1: 'Fixed' },
          fillerWords: ['um', 'uh'],
          transcribeOptions: null,
          durationSec: 60,
          hasCustomVad: true,
          customVadConfig: { ...DEFAULT_VAD_CONFIG, minSilenceMs: 280 },
          projectPath: null,
        },
      },
    };

    await saveBatchProjectFile(projPath, payload);
    const loaded = await loadBatchProjectFile(projPath);
    expect(loaded.kind).toBe('transcript-trimmer-batch-project');
    expect(loaded.projectName).toBe('Season04');
    expect(loaded.config.audioFormat).toBe('flac');
    expect(loaded.config.normalizeLoudness).toBe(true);
    expect(loaded.items).toHaveLength(1);
    expect(loaded.workStates[`item-${path.basename(f1)}`].manualOverrides).toHaveLength(1);
    expect(loaded.workStates[`item-${path.basename(f1)}`].customVadConfig?.minSilenceMs).toBe(280);
  });
});
