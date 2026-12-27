import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getCacheDir, prunePlaybackCache } from '../src/main/ffmpeg';
import { planAudioChunks } from '../src/main/openrouter';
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
