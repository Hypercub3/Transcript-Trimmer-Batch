import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCliCommandPreview,
  buildFillerWordOverrides,
  computeEffectiveKeptIntervals,
  computeRetimedWords,
  computeTrimmedDuration,
  computeVadKeptIntervals,
  findFillerWordIndices,
  generateRetimedSrt,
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
});
