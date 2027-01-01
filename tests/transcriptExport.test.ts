import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BatchFileItem,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_VAD_CONFIG,
  TranscriptData,
  VadAnalysisData,
  WordToken,
} from '../src/shared/types';
import {
  computeTranscriptWordsForExport,
  resolveBatchTranscriptOutputPaths,
} from '../src/shared/timelineEngine';

vi.mock('../src/main/ffmpeg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/ffmpeg')>();
  return {
    ...actual,
    exportTrimmedAudio: vi.fn(async () => {
      throw new Error('exportTrimmedAudio should not be called in transcript-only mode');
    }),
    decodeToPcm16kMono: vi.fn(async () => {
      throw new Error('decodeToPcm16kMono should not be called when VAD is not needed');
    }),
  };
});

import { decodeToPcm16kMono, exportTrimmedAudio } from '../src/main/ffmpeg';
import { BatchRunner } from '../src/main/batchRunner';

const mockedExportAudio = vi.mocked(exportTrimmedAudio);
const mockedDecodePcm = vi.mocked(decodeToPcm16kMono);

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  mockedExportAudio.mockClear();
  mockedDecodePcm.mockClear();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

function makeMockVad(): VadAnalysisData {
  // 200 frames @ 0.032s = 6.4s.
  // Silence 0..1.6s, speech ~1.6..3.2s, silence 3.2..4.8s, speech ~4.8..6.0s
  const probs = new Array<number>(200).fill(0.05);
  for (let i = 50; i < 100; i++) probs[i] = 0.9;
  for (let i = 150; i < 188; i++) probs[i] = 0.9;
  return {
    sampleRate: 16000,
    frameSamples: 512,
    hopSec: 0.032,
    totalDuration: 6.4,
    probabilities: probs,
  };
}

function makeTranscript(): TranscriptData {
  return {
    model: 'openai/whisper-large-v3-turbo',
    language: 'en',
    diarized: false,
    estimatedWordTimings: false,
    createdAt: '2026-01-01T00:00:00Z',
    words: [
      { id: 'w1', text: 'Um', start: 1.65, end: 1.85 },
      { id: 'w2', text: 'helo', start: 2.0, end: 2.4 },
      { id: 'w3', text: 'world.', start: 5.0, end: 5.5 },
    ],
    segments: [],
  };
}

function makeMockItem(
  id: string,
  filePath: string,
  overrides: Partial<BatchFileItem> = {}
): BatchFileItem {
  return {
    id,
    filePath,
    fileName: path.basename(filePath),
    relativeDir: '',
    ext: 'WAV',
    isProject: false,
    durationSec: 6.4,
    fileSizeBytes: 128000,
    selected: true,
    status: 'queued',
    stage: 'Queued',
    percent: 0,
    trimmedDurationSec: null,
    keptSegmentCount: null,
    fillersCutCount: 0,
    outputs: [],
    timelinePreview: null,
    log: '',
    error: null,
    cachedVad: true,
    cachedTranscript: true,
    hasCustomVad: false,
    customVadConfig: null,
    manualOverrideCount: 0,
    wordEditCount: 0,
    hasTranscript: true,
    edited: false,
    projectPath: null,
    ...overrides,
  };
}

describe('transcript-only export helpers', () => {
  it('computes retimed vs original transcript words with typo edits and selection range', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'Um', start: 1.0, end: 1.2 },
      { id: 'w2', text: 'helo', editedText: 'hello', start: 2.0, end: 2.4 },
      { id: 'w3', text: 'world', start: 5.0, end: 5.5 },
    ];
    // Only keep [1.9, 2.5] and [4.9, 5.6] (w1 is cut)
    const kept = [
      { start: 1.9, end: 2.5 },
      { start: 4.9, end: 5.6 },
    ];

    const retimed = computeTranscriptWordsForExport(words, kept, 0, 'retimed');
    expect(retimed.map((w) => w.text)).toEqual(['hello', 'world']);
    expect(retimed[0].start).toBeCloseTo(0.1, 2);
    expect(retimed[1].start).toBeCloseTo(0.7, 2);

    const originalAll = computeTranscriptWordsForExport(words, kept, 0, 'original');
    expect(originalAll.map((w) => w.text)).toEqual(['Um', 'hello', 'world']);
    expect(originalAll[0].start).toBe(1.0);
    expect(originalAll[2].start).toBe(5.0);

    const originalRange = computeTranscriptWordsForExport(words, kept, 0, 'original', {
      start: 0.9,
      end: 2.5,
    });
    expect(originalRange.map((w) => w.text)).toEqual(['Um', 'hello']);
    expect(originalRange[1].start).toBe(2.0);
  });

  it('resolves multi-format transcript output paths atomically across skip, overwrite, and suffix', () => {
    const formats = { txt: true, srt: true, vtt: false, json: false };
    const existing = new Set<string>([
      path.join('C:\\Out', 'Sub', 'ep1_trimmed.txt'),
      path.join('C:\\Out', 'Sub', 'ep1_trimmed_1.srt'),
    ]);

    // Skip policy: only .txt exists, so .srt is still scheduled to write (not skipped)
    const partialSkip = resolveBatchTranscriptOutputPaths({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'ep1',
      formats,
      namingPattern: '{name}_trimmed',
      preserveSubfolders: true,
      collisionPolicy: 'skip',
      existsSync: (p) => existing.has(p),
      joinPath: path.join,
    });
    expect(partialSkip.skipped).toBe(false);
    expect(partialSkip.targetPaths).toEqual({
      srt: path.join('C:\\Out', 'Sub', 'ep1_trimmed.srt'),
    });
    expect(partialSkip.existingPaths).toEqual([path.join('C:\\Out', 'Sub', 'ep1_trimmed.txt')]);

    // Skip policy: when all enabled formats exist, item is skipped
    const fullSkip = resolveBatchTranscriptOutputPaths({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'ep1',
      formats: { txt: true, srt: false, vtt: false, json: false },
      namingPattern: '{name}_trimmed',
      preserveSubfolders: true,
      collisionPolicy: 'skip',
      existsSync: (p) => existing.has(p),
      joinPath: path.join,
    });
    expect(fullSkip.skipped).toBe(true);

    // Suffix policy: base collides on .txt and _1 collides on .srt -> picks _2 for BOTH
    const suffixed = resolveBatchTranscriptOutputPaths({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'ep1',
      formats,
      namingPattern: '{name}_trimmed',
      preserveSubfolders: true,
      collisionPolicy: 'suffix',
      existsSync: (p) => existing.has(p),
      joinPath: path.join,
    });
    expect(suffixed.skipped).toBe(false);
    expect(suffixed.targetPaths).toEqual({
      txt: path.join('C:\\Out', 'Sub', 'ep1_trimmed_2.txt'),
      srt: path.join('C:\\Out', 'Sub', 'ep1_trimmed_2.srt'),
    });
  });
});

describe('BatchRunner transcript-only exports', () => {
  it('exports retimed transcripts in batch mode without calling FFmpeg and warns on untranscribed items', async () => {
    const dir = createTempDir('ttrim-txonly-');
    const outDir = path.join(dir, 'nested', 'out');
    const audioA = path.join(dir, 'ep1.wav');
    const audioB = path.join(dir, 'ep2.wav');
    fs.writeFileSync(audioA, Buffer.alloc(32));
    fs.writeFileSync(audioB, Buffer.alloc(32));

    const runner = new BatchRunner({ getApiKey: () => null });
    runner.setItems([
      makeMockItem('a', audioA),
      makeMockItem('b', audioB, { cachedTranscript: false, hasTranscript: false }),
    ]);

    runner.saveEditorState({
      itemId: 'a',
      vad: makeMockVad(),
      waveform: null,
      transcript: makeTranscript(),
      manualOverrides: [{ id: 'f1', start: 1.63, end: 1.87, action: 'cut', reason: 'filler' }],
      wordEdits: { w2: 'hello' },
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    const snap = await runner.start({
      ...DEFAULT_BATCH_CONFIG,
      outputDir: outDir,
      transcriptsOnly: true,
      transcriptTiming: 'retimed',
      exportTranscripts: { txt: true, srt: true, vtt: false, json: true },
    });

    expect(mockedExportAudio).not.toHaveBeenCalled();

    const itemA = snap.items.find((i) => i.id === 'a')!;
    expect(itemA.status).toBe('done');
    expect(itemA.stage).toBe('Transcripts exported');
    expect(itemA.outputs).toHaveLength(3);

    const txtPath = path.join(outDir, 'ep1_trimmed.txt');
    const srtPath = path.join(outDir, 'ep1_trimmed.srt');
    const jsonPath = path.join(outDir, 'ep1_trimmed.json');
    expect(fs.existsSync(txtPath)).toBe(true);
    expect(fs.existsSync(srtPath)).toBe(true);
    expect(fs.existsSync(jsonPath)).toBe(true);

    // Filler "Um" was cut; typo "helo" -> "hello" applied
    const txt = fs.readFileSync(txtPath, 'utf8');
    expect(txt).not.toContain('Um');
    expect(txt).toContain('hello');
    expect(txt).toContain('world.');

    const parsedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
      words: { text: string; start: number }[];
    };
    expect(parsedJson.words.map((w) => w.text)).toEqual(['hello', 'world.']);
    // Timestamps were re-timed down from 2.0s / 5.0s
    expect(parsedJson.words[0].start).toBeLessThan(1.0);

    // Untranscribed item B warns cleanly instead of failing
    const itemB = snap.items.find((i) => i.id === 'b')!;
    expect(itemB.status).toBe('warning');
    expect(itemB.stage).toContain('no transcript');
  });

  it('skips PCM/VAD decoding in original-timeline transcript-only mode when transcript is cached', async () => {
    const dir = createTempDir('ttrim-txorig-');
    const audioA = path.join(dir, 'lecture.wav');
    fs.writeFileSync(audioA, Buffer.alloc(32));

    const runner = new BatchRunner({ getApiKey: () => null });
    runner.setItems([makeMockItem('a', audioA, { cachedVad: false })]);

    runner.saveEditorState({
      itemId: 'a',
      vad: null,
      waveform: null,
      transcript: makeTranscript(),
      manualOverrides: [{ id: 'f1', start: 1.63, end: 1.87, action: 'cut', reason: 'filler' }],
      wordEdits: { w2: 'hello' },
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    const snap = await runner.start({
      ...DEFAULT_BATCH_CONFIG,
      outputDir: dir,
      namingPattern: '{name}',
      transcriptsOnly: true,
      transcriptTiming: 'original',
      exportTranscripts: { txt: true, srt: false, vtt: false, json: true },
    });

    expect(mockedDecodePcm).not.toHaveBeenCalled();
    expect(mockedExportAudio).not.toHaveBeenCalled();
    expect(snap.items[0].status).toBe('done');

    const jsonPath = path.join(dir, 'lecture.json');
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
      timing?: string;
      words: { text: string; start: number }[];
    };
    expect(parsed.timing).toBe('original');
    expect(parsed.words.map((w) => w.text)).toEqual(['Um', 'hello', 'world.']);
    expect(parsed.words[0].start).toBe(1.65);
    expect(parsed.words[2].start).toBe(5.0);
  });

  it('rejects transcript-only batch run when no transcript formats are enabled', async () => {
    const dir = createTempDir('ttrim-txnone-');
    const audioA = path.join(dir, 'clip.wav');
    fs.writeFileSync(audioA, Buffer.alloc(32));

    const runner = new BatchRunner({ getApiKey: () => null });
    runner.setItems([makeMockItem('a', audioA)]);

    await expect(
      runner.start({
        ...DEFAULT_BATCH_CONFIG,
        transcriptsOnly: true,
        exportTranscripts: { txt: false, srt: false, vtt: false, json: false },
      })
    ).rejects.toThrow(/at least one transcript format/i);
  });

  it('exports transcripts directly via exportTranscriptsForItems without clobbering existing audio outputs', async () => {
    const dir = createTempDir('ttrim-txdirect-');
    const outDir = path.join(dir, 'exports');
    const audioA = path.join(dir, 'pod1.wav');
    const audioB = path.join(dir, 'pod2.wav');
    fs.writeFileSync(audioA, Buffer.alloc(32));
    fs.writeFileSync(audioB, Buffer.alloc(32));

    const existingAudioOut = path.join(outDir, 'pod1_trimmed.mp3');
    const runner = new BatchRunner({ getApiKey: () => null });
    runner.setItems([
      makeMockItem('a', audioA, { status: 'done', outputs: [existingAudioOut] }),
      makeMockItem('b', audioB, { cachedTranscript: false, hasTranscript: false }),
    ]);

    runner.saveEditorState({
      itemId: 'a',
      vad: makeMockVad(),
      waveform: null,
      transcript: makeTranscript(),
      manualOverrides: [],
      wordEdits: { w2: 'hello' },
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    const res = await runner.exportTranscriptsForItems(['a', 'b'], {
      exportTranscripts: { txt: true, srt: false, vtt: true, json: false },
      transcriptTiming: 'original',
      outputDir: outDir,
      namingPattern: '{name}',
      preserveSubfolders: true,
      collisionPolicy: 'overwrite',
      batchVadConfig: { ...DEFAULT_VAD_CONFIG },
    });

    expect(mockedExportAudio).not.toHaveBeenCalled();
    expect(res.filesExported).toBe(1);
    expect(res.filesMissingTranscript).toBe(1);
    expect(res.filesSkipped).toBe(0);
    expect(res.writtenPaths).toHaveLength(2);
    expect(fs.existsSync(path.join(outDir, 'pod1.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'pod1.vtt'))).toBe(true);

    const updatedA = res.snapshot.items.find((i) => i.id === 'a')!;
    expect(updatedA.status).toBe('done');
    expect(updatedA.outputs).toContain(existingAudioOut);
    expect(updatedA.outputs).toContain(path.join(outDir, 'pod1.txt'));
    expect(updatedA.outputs).toContain(path.join(outDir, 'pod1.vtt'));
  });
});
