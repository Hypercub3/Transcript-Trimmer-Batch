import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCliCommandPreview,
  buildFillerWordOverrides,
  buildWordCutOverrides,
  clipIntervalsToRange,
  computeEffectiveKeptIntervals,
  computeRetimedWords,
  computeTrimmedDuration,
  computeVadKeptIntervals,
  computeWordSelectionSpan,
  findFillerWordIndices,
  formatWordsForClipboard,
  generateRetimedSrt,
  getWordsInTimeRange,
  resolveBatchOutputPath,
} from '../src/shared/timelineEngine';
import { DEFAULT_BATCH_CONFIG, DEFAULT_VAD_CONFIG, VadAnalysisData, WordToken } from '../src/shared/types';

describe('timelineEngine (batch extensions)', () => {
  it('computes VAD kept intervals with hysteresis and padding', () => {
    const hopSec = 0.032;
    const probs = new Array<number>(100).fill(0.05);
    // Speech burst from frames 20..40 (~0.64s..1.28s)
    for (let i = 20; i < 40; i++) probs[i] = 0.85;
    const vad: VadAnalysisData = {
      sampleRate: 16000,
      frameSamples: 512,
      hopSec,
      totalDuration: 3.2,
      probabilities: probs,
    };

    const kept = computeVadKeptIntervals(vad, DEFAULT_VAD_CONFIG);
    expect(kept).toHaveLength(1);
    expect(kept[0].start).toBeCloseTo(20 * hopSec - 0.12, 2);
    expect(kept[0].end).toBeCloseTo(40 * hopSec + 0.15, 2);
  });

  it('matches single and multi-word filler phrases cleanly', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'So,', start: 0.2, end: 0.4 },
      { id: 'w2', text: 'um,', start: 0.5, end: 0.7 },
      { id: 'w3', text: 'you', start: 0.9, end: 1.05 },
      { id: 'w4', text: 'know,', start: 1.06, end: 1.25 },
      { id: 'w5', text: 'great!', start: 1.5, end: 1.9 },
    ];

    const res = buildFillerWordOverrides(words, ['um', 'you know'], 2.5);
    expect(res.matchedWordCount).toBe(3);
    expect(res.overrides).toHaveLength(3);
    expect(res.overrides.every((o) => o.action === 'cut' && o.reason === 'filler')).toBe(true);

    const kept = computeEffectiveKeptIntervals(2.5, null, DEFAULT_VAD_CONFIG, res.overrides, words);
    const retimed = computeRetimedWords(words, kept, 0);
    expect(retimed.map((w) => w.text)).toEqual(['So,', 'great!']);
    expect(computeTrimmedDuration(kept, 0)).toBeLessThan(2.0);
    expect(generateRetimedSrt(retimed)).toContain('So, great!');
  });

  it('resolves output paths for skip, overwrite, suffix, and subfolder preservation', () => {
    const existing = new Set<string>([
      path.join('C:\\Out', 'Sub', 'clip_trimmed.mp3'),
      path.join('C:\\Out', 'Sub', 'clip_trimmed_1.mp3'),
    ]);

    const skipped = resolveBatchOutputPath({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'clip',
      extension: '.mp3',
      namingPattern: '{name}_trimmed',
      preserveSubfolders: true,
      collisionPolicy: 'skip',
      existsSync: (p) => existing.has(p),
      joinPath: path.join,
    });
    expect(skipped.skipped).toBe(true);
    expect(skipped.targetPath).toBe(path.join('C:\\Out', 'Sub', 'clip_trimmed.mp3'));

    const suffixed = resolveBatchOutputPath({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'clip',
      extension: '.mp3',
      namingPattern: '{name}_trimmed',
      preserveSubfolders: true,
      collisionPolicy: 'suffix',
      existsSync: (p) => existing.has(p),
      joinPath: path.join,
    });
    expect(suffixed.skipped).toBe(false);
    expect(suffixed.targetPath).toBe(path.join('C:\\Out', 'Sub', 'clip_trimmed_2.mp3'));

    const flat = resolveBatchOutputPath({
      outputRootDir: 'C:\\Out',
      sourceDir: 'C:\\Src\\Sub',
      relativeDir: 'Sub',
      baseName: 'clip',
      extension: 'wav',
      namingPattern: '{name}_clean',
      preserveSubfolders: false,
      collisionPolicy: 'overwrite',
      existsSync: () => true,
      joinPath: path.join,
    });
    expect(flat.skipped).toBe(false);
    expect(flat.targetPath).toBe(path.join('C:\\Out', 'clip_clean.wav'));
  });

  it('builds a valid PowerShell CLI preview including custom VAD and --no-cut-fillers', () => {
    const cmd = buildCliCommandPreview({
      ...DEFAULT_BATCH_CONFIG,
      outputDir: 'D:\\Trimmed',
      transcribeEnabled: true,
      autoCutFillers: false,
      normalizeLoudness: true,
      targetLufs: -16,
      alsoSaveTtrim: true,
    });
    expect(cmd.startsWith('& ".\\Transcript Trimmer Batch.exe" --batch')).toBe(true);
    expect(cmd).toContain('--output "D:\\Trimmed"');
    expect(cmd).toContain('--transcribe --model "openai/whisper-large-v3-turbo"');
    expect(cmd).toContain('--no-cut-fillers');
    expect(cmd).toContain('--lufs -16');
    expect(cmd).toContain('--save-ttrim');

    const customCmd = buildCliCommandPreview({
      ...DEFAULT_BATCH_CONFIG,
      vadPresetId: 'custom',
      vadConfig: { ...DEFAULT_VAD_CONFIG, startThreshold: 0.65, minSilenceMs: 325 },
    });
    expect(customCmd).not.toContain('--vad-preset custom');
    expect(customCmd).toContain('--start-threshold 0.65');
    expect(customCmd).toContain('--min-silence 325');
  });

  it('findFillerWordIndices matches multi-word phrases and respects editedText', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'Well', start: 0, end: 0.2 },
      { id: 'w2', text: 'you', start: 0.3, end: 0.45 },
      { id: 'w3', text: 'know,', start: 0.46, end: 0.65 },
      { id: 'w4', text: 'actually', editedText: 'um', start: 0.7, end: 0.9 },
    ];
    const indices = findFillerWordIndices(words, ['um', 'you know']);
    expect([...indices].sort()).toEqual([1, 2, 3]);
  });

  it('emits quoted custom preset name in CLI preview when customPresets are provided', () => {
    const cmd = buildCliCommandPreview(
      {
        ...DEFAULT_BATCH_CONFIG,
        vadPresetId: 'preset-custom-xyz123',
      },
      'C:\\Podcasts',
      [{ id: 'preset-custom-xyz123', name: 'My Podcast', config: { ...DEFAULT_VAD_CONFIG } }]
    );
    expect(cmd).toContain('--vad-preset "My Podcast"');
  });

  it('prunes VAD pre/post padding and inter-word slivers when deleting all words', () => {
    const hopSec = 0.032;
    const totalDuration = 6.4;
    const probs = new Array<number>(200).fill(0.05);
    // Two speech islands: ~0.64..1.60s and ~3.20..4.48s
    for (let i = 20; i < 50; i++) probs[i] = 0.9;
    for (let i = 100; i < 140; i++) probs[i] = 0.9;
    const vad: VadAnalysisData = {
      sampleRate: 16000,
      frameSamples: 512,
      hopSec,
      totalDuration,
      probabilities: probs,
    };
    const words: WordToken[] = [
      { id: 'w1', text: 'First', start: 0.66, end: 1.0 },
      { id: 'w2', text: 'part', start: 1.4, end: 1.58 }, // 0.40s gap (> 0.35s) inside island 1
      { id: 'w3', text: 'Second', start: 3.22, end: 3.7 },
      { id: 'w4', text: 'part', start: 4.15, end: 4.46 }, // 0.45s gap inside island 2
    ];

    // Even when deleted individually (not merged), no orphan slivers should survive
    const individualCuts = words.map((w) => ({
      id: `cut-${w.id}`,
      start: w.start - 0.015,
      end: w.end + 0.015,
      action: 'cut' as const,
      reason: 'word' as const,
    }));
    const keptIndividual = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      DEFAULT_VAD_CONFIG,
      individualCuts,
      words
    );
    expect(keptIndividual).toEqual([]);

    // And contiguous word selection bridges across >0.35s gaps in a single override
    const contiguousOverrides = buildWordCutOverrides(words, words, totalDuration, 'word');
    expect(contiguousOverrides).toHaveLength(1);
    const keptContiguous = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      DEFAULT_VAD_CONFIG,
      contiguousOverrides,
      words
    );
    expect(keptContiguous).toEqual([]);
  });

  it('prunes orphan padding around a deleted phrase while preserving kept words, untouched VAD islands, and explicit keeps', () => {
    const hopSec = 0.032;
    const totalDuration = 8.0;
    const probs = new Array<number>(250).fill(0.05);
    // Island 1 (kept speech): ~0.64..1.60s
    for (let i = 20; i < 50; i++) probs[i] = 0.9;
    // Island 2 (deleted word): ~2.56..3.20s
    for (let i = 80; i < 100; i++) probs[i] = 0.9;
    // Island 3 (untouched non-speech sound effect): ~4.80..5.76s
    for (let i = 150; i < 180; i++) probs[i] = 0.9;
    const vad: VadAnalysisData = {
      sampleRate: 16000,
      frameSamples: 512,
      hopSec,
      totalDuration,
      probabilities: probs,
    };
    const words: WordToken[] = [
      { id: 'w1', text: 'Hello', start: 0.66, end: 1.05 },
      { id: 'w2', text: 'world', start: 1.1, end: 1.56 },
      { id: 'w3', text: 'oops', start: 2.58, end: 3.18 },
    ];

    const overrides = buildWordCutOverrides([words[2]], words, totalDuration, 'word');
    const kept = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      DEFAULT_VAD_CONFIG,
      overrides,
      words
    );

    // Island 2 (and its pre/post padding) is completely gone; Island 1 and untouched Island 3 remain
    expect(kept).toHaveLength(2);
    expect(kept[0].start).toBeLessThan(0.66);
    expect(kept[0].end).toBeGreaterThan(1.56);
    expect(kept[1].start).toBeGreaterThan(4.5);
    expect(kept[1].end).toBeGreaterThan(5.7);

    // Explicit manual keep override inside a cut region is respected
    const keptWithManualKeep = computeEffectiveKeptIntervals(
      totalDuration,
      vad,
      DEFAULT_VAD_CONFIG,
      [
        ...overrides,
        { id: 'keep-1', start: 2.8, end: 3.0, action: 'keep', reason: 'waveform' },
      ],
      words
    );
    expect(keptWithManualKeep).toHaveLength(3);
    expect(keptWithManualKeep[1].start).toBeCloseTo(2.8, 2);
    expect(keptWithManualKeep[1].end).toBeCloseTo(3.0, 2);
  });

  it('clips kept intervals to a selection range while respecting internal cuts', () => {
    const kept = [
      { start: 0.5, end: 2.0 },
      { start: 3.0, end: 5.0 },
      { start: 6.0, end: 8.0 },
    ];
    const clipped = clipIntervalsToRange(kept, { start: 1.2, end: 6.5 });
    expect(clipped).toEqual([
      { start: 1.2, end: 2.0 },
      { start: 3.0, end: 5.0 },
      { start: 6.0, end: 6.5 },
    ]);

    // Selection wholly inside a cut gap produces empty kept list
    expect(clipIntervalsToRange(kept, { start: 2.1, end: 2.9 })).toEqual([]);
  });

  it('computes word selection span and finds words within a waveform range', () => {
    const words = [
      { id: 'w1', text: 'Hello', start: 1.0, end: 1.4 },
      { id: 'w2', text: 'world', start: 1.5, end: 2.0 },
      { id: 'w3', text: 'today', start: 3.0, end: 3.6 },
    ];
    expect(computeWordSelectionSpan(words, new Set(['w2', 'w3']))).toEqual({
      start: 1.5,
      end: 3.6,
    });
    expect(computeWordSelectionSpan(words, new Set())).toBeNull();

    const inRange = getWordsInTimeRange(words, { start: 1.3, end: 3.2 });
    // w1 has only 0.1/0.4 = 25% overlap (excluded); w2 is 100%; w3 has 0.2/0.6 = 33% (excluded)
    expect(inRange.map((w) => w.id)).toEqual(['w2']);
  });

  it('formats words for clipboard with editedText, cut filtering, and multi-speaker labels', () => {
    const words = [
      { id: 'w1', text: 'Helo', editedText: 'Hello', start: 1.0, end: 1.3, speaker: 'Speaker 1' },
      { id: 'w2', text: 'um', start: 1.4, end: 1.6, speaker: 'Speaker 1' },
      { id: 'w3', text: 'world', start: 1.7, end: 2.0, speaker: 'Speaker 1' },
    ];
    const kept = [
      { start: 0.9, end: 1.35 },
      { start: 1.65, end: 2.1 },
    ];

    // Default (no respectCuts): keeps exact selected words with editedText
    expect(formatWordsForClipboard(words)).toBe('Hello um world');

    // respectCuts: skips cut filler word 'um'
    expect(formatWordsForClipboard(words, { keptIntervals: kept, respectCuts: true })).toBe(
      'Hello world'
    );

    // Falls back to all words if every word in the selection is cut
    expect(
      formatWordsForClipboard([words[1]], { keptIntervals: kept, respectCuts: true })
    ).toBe('um');

    // Multi-speaker includes labels and paragraph break
    const dialogue = [
      { id: 'd1', text: 'Hi', start: 0.0, end: 0.3, speaker: 'Alice' },
      { id: 'd2', text: 'there', start: 0.4, end: 0.7, speaker: 'Alice' },
      { id: 'd3', text: 'Hey!', start: 0.9, end: 1.2, speaker: 'Bob' },
    ];
    expect(formatWordsForClipboard(dialogue)).toBe('Alice: Hi there\n\nBob: Hey!');
  });
});
