import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getCacheDir, prunePlaybackCache } from '../src/main/ffmpeg';
import {
  planAudioChunks,
  planTrimmedAudioChunks,
  remapTrimmedChunkTranscript,
  STT_STITCH_GAP_SEC,
} from '../src/main/openrouter';
import { VadAnalysisData } from '../src/shared/types';

describe('planAudioChunks (VAD-guided silence splitting)', () => {
  it('returns a single chunk for short recordings', () => {
    expect(planAudioChunks(180, null)).toEqual([{ start: 0, end: 180 }]);
  });

  it('splits long audio near the lowest VAD probability valley', () => {
    const totalDuration = 760;
    const hopSec = 1;
    const probs = new Array<number>(totalDuration).fill(0.9);
    // Quiet silence valley around t=380s (within 360 +/- 45s)
    for (let t = 375; t <= 385; t++) probs[t] = 0.02;

    const vad: VadAnalysisData = {
      sampleRate: 16000,
      frameSamples: 16000,
      hopSec,
      totalDuration,
      probabilities: probs,
    };

    const chunks = planAudioChunks(totalDuration, vad, 360, 45);
    expect(chunks.length).toBe(2);
    expect(chunks[0].start).toBe(0);
    expect(chunks[0].end).toBeGreaterThanOrEqual(375);
    expect(chunks[0].end).toBeLessThanOrEqual(386);
    expect(chunks[1].start).toBe(chunks[0].end);
    expect(chunks[1].end).toBe(totalDuration);
  });
});

describe('planTrimmedAudioChunks & remapTrimmedChunkTranscript', () => {
  it('packs kept intervals with fixed silence spacers and splits across chunk boundaries', () => {
    const kept = [
      { start: 10, end: 15 },
      { start: 30, end: 40 },
      { start: 100, end: 112 },
    ];
    const plans = planTrimmedAudioChunks(kept, 150, null, 20, 5, 0.25);
    // Chunk 0: [10..15] (5s) + 0.25s + [30..40] (10s) = 15.25s (adding 0.25 + 12 = 27.5 > 20)
    // Chunk 1: [100..112] (12s)
    expect(plans.length).toBe(2);
    expect(plans[0].chunkDuration).toBeCloseTo(15.25, 3);
    expect(plans[0].segments).toEqual([
      { sourceStart: 10, sourceEnd: 15, chunkStart: 0, chunkEnd: 5 },
      { sourceStart: 30, sourceEnd: 40, chunkStart: 5.25, chunkEnd: 15.25 },
    ]);
    expect(plans[1].chunkDuration).toBeCloseTo(12, 3);
    expect(plans[1].segments).toEqual([
      { sourceStart: 100, sourceEnd: 112, chunkStart: 0, chunkEnd: 12 },
    ]);
  });

  it('remaps word and segment timestamps back to the original source timeline', () => {
    const plans = planTrimmedAudioChunks(
      [
        { start: 10, end: 15 },
        { start: 30, end: 40 },
      ],
      60,
      null,
      360,
      45,
      STT_STITCH_GAP_SEC
    );
    expect(plans.length).toBe(1);
    const segments = plans[0].segments;

    const remapped = remapTrimmedChunkTranscript(
      {
        words: [
          // Inside first segment [0..5] -> [10..15]
          { id: 'w1', text: 'hello', start: 1.0, end: 1.8 },
          // Slightly bleeding into the synthetic 0.25s spacer at the end of segment 0
          { id: 'w2', text: 'world', start: 4.6, end: 5.1 },
          // Inside second segment [5.25..15.25] -> [30..40]
          { id: 'w3', text: 'again', start: 6.25, end: 7.0 },
        ],
        segments: [
          // A sentence spanning both kept segments
          { id: 's1', start: 1.0, end: 7.0, text: 'hello world again' },
        ],
        estimatedWordTimings: false,
      },
      segments,
      60
    );

    expect(remapped.words[0]).toMatchObject({ start: 11.0, end: 11.8 });
    // Clamped to segment 0 end (15.0) instead of spanning across the 15s->30s cut
    expect(remapped.words[1].start).toBeCloseTo(14.6, 3);
    expect(remapped.words[1].end).toBeCloseTo(15.0, 3);
    expect(remapped.words[2]).toMatchObject({ start: 31.0, end: 31.75 });
    expect(remapped.segments[0]).toMatchObject({ start: 11.0, end: 31.75 });
  });
});

describe('prunePlaybackCache', () => {
  const createdFiles: string[] = [];

  afterEach(() => {
    for (const f of createdFiles.splice(0)) {
      fs.rmSync(f, { force: true });
    }
  });

  it('evicts stale and over-budget playback-* files while preserving active file', async () => {
    const cacheDir = getCacheDir();
    const prefix = `playback-vitest-${Date.now()}`;
    const stale = path.join(cacheDir, `${prefix}-stale.wav`);
    const older = path.join(cacheDir, `${prefix}-older.wav`);
    const active = path.join(cacheDir, `${prefix}-active.wav`);

    fs.writeFileSync(stale, Buffer.alloc(1024));
    fs.writeFileSync(older, Buffer.alloc(4096));
    fs.writeFileSync(active, Buffer.alloc(4096));
    createdFiles.push(stale, older, active);

    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(stale, oldDate, oldDate);

    const midDate = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(older, midDate, midDate);

    // Budget of 2048 bytes should evict stale (by age) and older (by LRU), keeping preserved active
    await prunePlaybackCache(7 * 24 * 60 * 60 * 1000, 2048, active);

    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(older)).toBe(false);
    expect(fs.existsSync(active)).toBe(true);
  });
});
