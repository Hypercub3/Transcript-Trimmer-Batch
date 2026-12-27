import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AudioExportFormat,
  ExportOptions,
  ExportProgress,
  MediaInfo,
  TimeInterval,
  WaveformData,
} from '../shared/types';
import { computeTrimmedDuration, effectiveCrossfadeSec } from '../shared/timelineEngine';
import { getPortableState } from './portable';

const execFileAsync = promisify(execFile);

let cachedFfmpegPath: string | null | undefined;
let cachedFfprobePath: string | null | undefined;
let cachedFilterComplexFileFlag: '-/filter_complex' | '-filter_complex_script' | undefined;

async function getFilterComplexFileFlag(ffmpeg: string): Promise<'-/filter_complex' | '-filter_complex_script'> {
  if (cachedFilterComplexFileFlag) return cachedFilterComplexFileFlag;
  try {
    const { stdout } = await execFileAsync(ffmpeg, ['-version']);
    const match = /ffmpeg version\s+(?:n)?(\d+)\./i.exec(stdout);
    const major = match ? Number(match[1]) : 0;
    // FFmpeg 7.0+ added `-/filter_complex <file>`, and FFmpeg 8.0+ removed `-filter_complex_script`
    cachedFilterComplexFileFlag = major >= 7 ? '-/filter_complex' : '-filter_complex_script';
  } catch {
    cachedFilterComplexFileFlag = '-/filter_complex';
  }
  return cachedFilterComplexFileFlag;
}

function createAbortError(): Error {
  const err = new Error('Operation cancelled.');
  err.name = 'AbortError';
  return err;
}

function findExecutable(name: 'ffmpeg' | 'ffprobe'): string | null {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates: string[] = [];

  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'bin', exe));
  }

  candidates.push(path.join(__dirname, '..', 'resources', 'bin', exe));
  candidates.push(path.join(process.cwd(), 'resources', 'bin', exe));

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, exe));
  }

  if (process.platform === 'win32') {
    candidates.push(
      path.join('C:\\ProgramData\\chocolatey\\bin', exe),
      path.join('C:\\ffmpeg\\bin', exe),
      path.join(os.homedir(), 'scoop', 'shims', exe)
    );
  }

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

export function getFfmpegPath(): string | null {
  if (cachedFfmpegPath === undefined) {
    cachedFfmpegPath = findExecutable('ffmpeg');
  }
  return cachedFfmpegPath;
}

export function getFfprobePath(): string | null {
  if (cachedFfprobePath === undefined) {
    cachedFfprobePath = findExecutable('ffprobe');
  }
  return cachedFfprobePath;
}

export function getCacheDir(): string {
  const portable = getPortableState();
  const dir =
    portable.isPortable && portable.dataDir
      ? path.join(portable.dataDir, 'cache')
      : path.join(os.tmpdir(), 'transcript-trimmer-batch-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const DEFAULT_PLAYBACK_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_PLAYBACK_CACHE_MAX_BYTES = 512 * 1024 * 1024; // 512 MB

/**
 * Evict stale or oversized cached `playback-*` WAV/M4A files so neither %TEMP%
 * nor portable `./data/cache` grows unbounded across sessions.
 */
export async function prunePlaybackCache(
  maxAgeMs = DEFAULT_PLAYBACK_CACHE_MAX_AGE_MS,
  maxTotalBytes = DEFAULT_PLAYBACK_CACHE_MAX_BYTES,
  preservePath?: string
): Promise<void> {
  try {
    const dir = getCacheDir();
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const now = Date.now();
    const preserved = preservePath ? path.resolve(preservePath).toLowerCase() : null;

    const files: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith('playback-')) continue;
      const fullPath = path.join(dir, entry.name);
      if (preserved && path.resolve(fullPath).toLowerCase() === preserved) continue;
      try {
        const st = await fs.promises.stat(fullPath);
        if (now - st.mtimeMs > maxAgeMs) {
          await fs.promises.unlink(fullPath).catch(() => {});
        } else {
          files.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore raced files
      }
    }

    let totalBytes = files.reduce((acc, f) => acc + f.size, 0);
    if (totalBytes <= maxTotalBytes) return;

    // Delete oldest files first until under budget
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const f of files) {
      if (totalBytes <= maxTotalBytes) break;
      await fs.promises.unlink(f.fullPath).catch(() => {});
      totalBytes -= f.size;
    }
  } catch {
    // ignore cache cleanup failures
  }
}

export async function probeMedia(filePath: string): Promise<MediaInfo> {
  const ffprobe = getFfprobePath();
  if (!ffprobe) {
    throw new Error('ffprobe not found. Please ensure FFmpeg is bundled or installed on PATH.');
  }

  const stat = await fs.promises.stat(filePath);
  const { stdout } = await execFileAsync(ffprobe, [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      sample_rate?: string;
      channels?: number;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('File does not contain an audio track.');
  }

  const hasVideo = streams.some((s) => s.codec_type === 'video');
  const duration = Number(parsed.format?.duration || audioStream.duration || 0);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('Could not determine audio duration from media file.');
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    duration,
    sampleRate: Number(audioStream.sample_rate || 44100),
    channels: Number(audioStream.channels || 1),
    codec: audioStream.codec_name || 'unknown',
    formatName: parsed.format?.format_name || path.extname(filePath).slice(1),
    hasVideo,
    fileSizeBytes: stat.size,
  };
}

const DIRECT_PLAYABLE_EXTS = new Set(['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.webm']);

/**
 * Ensures we have a cleanly seekable audio file for Chromium HTMLAudioElement playback
 * when opening a queue item in the interactive editor.
 */
export async function ensurePlaybackFile(
  filePath: string,
  hasVideo: boolean,
  duration: number
): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  if (!hasVideo && DIRECT_PLAYABLE_EXTS.has(ext)) {
    return filePath;
  }

  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) {
    throw new Error('ffmpeg not found. Please ensure FFmpeg is bundled or installed on PATH.');
  }

  const stat = await fs.promises.stat(filePath);
  const hash = crypto
    .createHash('sha1')
    .update(`${filePath}|${stat.size}|${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 16);

  const useWav = duration <= 1500;
  const outExt = useWav ? '.wav' : '.m4a';
  const outPath = path.join(getCacheDir(), `playback-${hash}${outExt}`);

  if (fs.existsSync(outPath)) {
    const now = new Date();
    fs.promises.utimes(outPath, now, now).catch(() => {});
    return outPath;
  }

  const args = useWav
    ? ['-y', '-v', 'error', '-i', filePath, '-vn', '-c:a', 'pcm_s16le', '-ar', '44100', outPath]
    : ['-y', '-v', 'error', '-i', filePath, '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outPath];

  await execFileAsync(ffmpeg, args, { maxBuffer: 10 * 1024 * 1024 });
  prunePlaybackCache(undefined, undefined, outPath).catch(() => {});
  return outPath;
}

export function decodeToPcm16kMono(
  filePath: string,
  signal?: AbortSignal
): Promise<Float32Array> {
  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) {
    return Promise.reject(new Error('ffmpeg not found. Please ensure FFmpeg is bundled or on PATH.'));
  }
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const chunks: Buffer[] = [];
    let stderr = '';
    let settled = false;

    const finish = (err?: Error, data?: Float32Array) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(data!);
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });

    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(new Error(`FFmpeg PCM decode failed (code ${code}): ${stderr.trim()}`));
        return;
      }
      const totalBuf = Buffer.concat(chunks);
      const sampleCount = Math.floor(totalBuf.byteLength / 4);
      const aligned = new ArrayBuffer(sampleCount * 4);
      new Uint8Array(aligned).set(totalBuf.subarray(0, sampleCount * 4));
      finish(undefined, new Float32Array(aligned));
    });
  });
}

export function computeWaveformPeaks(
  pcm: Float32Array,
  sampleRate: number,
  duration: number
): WaveformData {
  const targetBuckets = Math.max(1500, Math.min(48000, Math.round(duration * 80)));
  const peaks: number[] = new Array(targetBuckets);
  const samplesPerBucket = pcm.length / targetBuckets;

  let globalMax = 0.001;
  for (let b = 0; b < targetBuckets; b++) {
    const startIdx = Math.floor(b * samplesPerBucket);
    const endIdx = Math.min(
      pcm.length,
      Math.max(startIdx + 1, Math.floor((b + 1) * samplesPerBucket))
    );
    let maxAbs = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const v = Math.abs(pcm[i]);
      if (v > maxAbs) maxAbs = v;
    }
    peaks[b] = maxAbs;
    if (maxAbs > globalMax) globalMax = maxAbs;
  }

  const scale = globalMax < 0.7 ? 0.92 / globalMax : 1;
  for (let b = 0; b < targetBuckets; b++) {
    peaks[b] = Number(Math.min(1, peaks[b] * scale).toFixed(4));
  }

  return {
    duration: duration > 0 ? duration : pcm.length / sampleRate,
    samplesPerSecond: targetBuckets / Math.max(0.01, duration),
    peaks,
  };
}

export async function sliceAudioChunkForStt(
  inputPath: string,
  startSec: number,
  endSec: number,
  outPath: string,
  signal?: AbortSignal
): Promise<void> {
  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) throw new Error('ffmpeg not found.');
  if (signal?.aborted) throw createAbortError();

  const duration = Math.max(0.1, endSec - startSec);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-y',
        '-v',
        'error',
        '-ss',
        startSec.toFixed(3),
        '-i',
        inputPath,
        '-t',
        duration.toFixed(3),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '64k',
        outPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    let stderr = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`FFmpeg STT chunk slice failed (code ${code}): ${stderr.trim()}`));
      } else {
        finish();
      }
    });
  });
}

function runFfmpegSimple(
  ffmpeg: string,
  args: string[],
  errorLabel: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`${errorLabel} (code ${code}): ${stderr.slice(-800).trim()}`));
      } else {
        finish();
      }
    });
  });
}

function buildSttTrimFilterScript(
  segments: TimeInterval[],
  gapSec: number,
  padLast: boolean
): string {
  const lines: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const iv = segments[i];
    const padFilter =
      gapSec > 0.001 && (padLast || i < segments.length - 1)
        ? `,apad=pad_dur=${gapSec.toFixed(4)}`
        : '';
    lines.push(
      `[0:a]atrim=start=${iv.start.toFixed(4)}:end=${iv.end.toFixed(4)},asetpts=PTS-STARTPTS,aresample=16000,aformat=sample_fmts=fltp:channel_layouts=mono${padFilter}[s${i}]`
    );
  }
  const inputs = segments.map((_, i) => `[s${i}]`).join('');
  lines.push(`${inputs}concat=n=${segments.length}:v=0:a=1[outa]`);
  return lines.join(';\n');
}

/**
 * Render only the kept speech intervals for a single STT chunk (16 kHz mono MP3),
 * inserting a fixed synthetic silence spacer (`gapSec`) between stitched segments so
 * STT models do not glue adjacent words together across hard cuts.
 */
export async function sliceTrimmedAudioChunkForStt(
  inputPath: string,
  segments: TimeInterval[],
  gapSec: number,
  outPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (segments.length === 0) {
    throw new Error('No kept audio segments provided for STT chunk.');
  }
  if (segments.length === 1) {
    await sliceAudioChunkForStt(inputPath, segments[0].start, segments[0].end, outPath, signal);
    return;
  }

  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) throw new Error('ffmpeg not found.');
  if (signal?.aborted) throw createAbortError();

  const filterFlag = await getFilterComplexFileFlag(ffmpeg);
  const tempDir = fs.mkdtempSync(path.join(path.dirname(outPath), 'stt-trim-'));

  try {
    const BATCH_SIZE = 65;

    if (segments.length <= BATCH_SIZE) {
      const scriptPath = path.join(tempDir, 'filter.txt');
      await fs.promises.writeFile(
        scriptPath,
        buildSttTrimFilterScript(segments, gapSec, false),
        'utf8'
      );
      await runFfmpegSimple(
        ffmpeg,
        [
          '-y',
          '-v',
          'error',
          '-i',
          inputPath,
          filterFlag,
          scriptPath,
          '-map',
          '[outa]',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '64k',
          outPath,
        ],
        'FFmpeg trimmed STT chunk slice failed',
        signal
      );
    } else {
      const batchFiles: string[] = [];
      const batchCount = Math.ceil(segments.length / BATCH_SIZE);

      for (let b = 0; b < batchCount; b++) {
        if (signal?.aborted) throw createAbortError();
        const slice = segments.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
        const scriptPath = path.join(tempDir, `filter-${b}.txt`);
        const batchWav = path.join(tempDir, `batch-${b}.wav`);
        await fs.promises.writeFile(
          scriptPath,
          buildSttTrimFilterScript(slice, gapSec, b < batchCount - 1),
          'utf8'
        );
        await runFfmpegSimple(
          ffmpeg,
          [
            '-y',
            '-v',
            'error',
            '-i',
            inputPath,
            filterFlag,
            scriptPath,
            '-map',
            '[outa]',
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'pcm_s16le',
            batchWav,
          ],
          `FFmpeg trimmed STT batch ${b + 1}/${batchCount} failed`,
          signal
        );
        batchFiles.push(batchWav);
      }

      const joinScriptPath = path.join(tempDir, 'join.txt');
      const joinInputs = batchFiles.map((_, idx) => `[${idx}:a]`).join('');
      await fs.promises.writeFile(
        joinScriptPath,
        `${joinInputs}concat=n=${batchFiles.length}:v=0:a=1[outa]`,
        'utf8'
      );

      await runFfmpegSimple(
        ffmpeg,
        [
          '-y',
          '-v',
          'error',
          ...batchFiles.flatMap((f) => ['-i', f]),
          filterFlag,
          joinScriptPath,
          '-map',
          '[outa]',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '64k',
          outPath,
        ],
        'FFmpeg trimmed STT chunk join failed',
        signal
      );
    }
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function codecArgsForFormat(format: AudioExportFormat, bitrateKbps?: number): string[] {
  const br = `${bitrateKbps || 192}k`;
  switch (format) {
    case 'wav':
      return ['-c:a', 'pcm_s16le'];
    case 'mp3':
      return ['-c:a', 'libmp3lame', '-b:a', br];
    case 'm4a':
      return ['-c:a', 'aac', '-b:a', br, '-movflags', '+faststart'];
    case 'flac':
      return ['-c:a', 'flac'];
    case 'ogg':
      return ['-c:a', 'libvorbis', '-b:a', br];
  }
}

function buildFilterGraphForIntervals(
  intervals: TimeInterval[],
  crossfadeSec: number,
  normalizeLoudness: boolean,
  targetLufs: number
): { script: string; outputLabel: string } {
  const lines: string[] = [];

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    lines.push(
      `[0:a]atrim=start=${iv.start.toFixed(4)}:end=${iv.end.toFixed(4)},asetpts=PTS-STARTPTS[s${i}]`
    );
  }

  let finalLabel = 's0';
  if (intervals.length > 1) {
    if (crossfadeSec > 0.001) {
      let prevLabel = 's0';
      for (let i = 1; i < intervals.length; i++) {
        const cf = effectiveCrossfadeSec(intervals[i - 1], intervals[i], crossfadeSec);
        const outLabel = i === intervals.length - 1 ? 'joined' : `m${i}`;
        if (cf >= 0.002) {
          lines.push(
            `[${prevLabel}][s${i}]acrossfade=d=${cf.toFixed(4)}:c1=tri:c2=tri[${outLabel}]`
          );
        } else {
          lines.push(`[${prevLabel}][s${i}]concat=n=2:v=0:a=1[${outLabel}]`);
        }
        prevLabel = outLabel;
      }
      finalLabel = prevLabel;
    } else {
      const inputs = intervals.map((_, i) => `[s${i}]`).join('');
      lines.push(`${inputs}concat=n=${intervals.length}:v=0:a=1[joined]`);
      finalLabel = 'joined';
    }
  }

  if (normalizeLoudness) {
    lines.push(`[${finalLabel}]loudnorm=I=${targetLufs}:TP=-1.5:LRA=11[outa]`);
    finalLabel = 'outa';
  }

  return { script: lines.join(';\n'), outputLabel: finalLabel };
}

function runFfmpegWithProgress(
  ffmpeg: string,
  args: string[],
  expectedDurationSec: number,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [...args, '-progress', 'pipe:1', '-nostats'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let outBuf = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });

    child.stdout.on('data', (d: Buffer) => {
      outBuf += d.toString();
      const lines = outBuf.split(/\r?\n/);
      outBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(us) && expectedDurationSec > 0 && onProgress) {
            onProgress(Math.min(0.99, Math.max(0, us / 1_000_000 / expectedDurationSec)));
          }
        }
      }
    });

    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(new Error(`FFmpeg export failed (code ${code}): ${stderr.slice(-800)}`));
      } else {
        onProgress?.(1);
        finish();
      }
    });
  });
}

export async function exportTrimmedAudio(
  inputPath: string,
  keptIntervals: TimeInterval[],
  options: ExportOptions,
  onProgress?: (progress: ExportProgress) => void,
  signal?: AbortSignal
): Promise<number> {
  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) {
    throw new Error('ffmpeg not found. Please ensure FFmpeg is bundled or installed on PATH.');
  }
  if (keptIntervals.length === 0) {
    throw new Error('No kept audio segments to export.');
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });

  const crossfadeSec = Math.max(0, options.crossfadeMs) / 1000;
  const targetLufs = options.targetLufs ?? -16;
  const totalOutDuration = computeTrimmedDuration(keptIntervals, crossfadeSec);
  const workDir = fs.mkdtempSync(path.join(getCacheDir(), 'export-'));

  const filterFlag = await getFilterComplexFileFlag(ffmpeg);

  try {
    const BATCH_SIZE = 65;

    if (keptIntervals.length <= BATCH_SIZE) {
      onProgress?.({ percent: 5, message: `Encoding ${options.format.toUpperCase()}...` });
      const { script, outputLabel } = buildFilterGraphForIntervals(
        keptIntervals,
        crossfadeSec,
        options.normalizeLoudness,
        targetLufs
      );
      const scriptPath = path.join(workDir, 'filter.txt');
      await fs.promises.writeFile(scriptPath, script, 'utf8');

      const args = [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        filterFlag,
        scriptPath,
        '-map',
        `[${outputLabel}]`,
        ...codecArgsForFormat(options.format, options.bitrateKbps),
        options.outputPath,
      ];

      await runFfmpegWithProgress(
        ffmpeg,
        args,
        totalOutDuration,
        (frac) => {
          onProgress?.({
            percent: Math.round(5 + frac * 90),
            message: `Encoding ${options.format.toUpperCase()} (${Math.round(frac * 100)}%)...`,
          });
        },
        signal
      );
    } else {
      const batchFiles: string[] = [];
      const batchDurations: number[] = [];
      const batchCount = Math.ceil(keptIntervals.length / BATCH_SIZE);

      for (let b = 0; b < batchCount; b++) {
        if (signal?.aborted) throw createAbortError();
        const slice = keptIntervals.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
        const batchOut = path.join(workDir, `batch-${b}.wav`);
        const batchDur = computeTrimmedDuration(slice, crossfadeSec);

        const { script, outputLabel } = buildFilterGraphForIntervals(
          slice,
          crossfadeSec,
          false,
          targetLufs
        );
        const scriptPath = path.join(workDir, `filter-${b}.txt`);
        await fs.promises.writeFile(scriptPath, script, 'utf8');

        const batchBasePct = (b / (batchCount + 1)) * 80;
        const batchSpanPct = (1 / (batchCount + 1)) * 80;

        onProgress?.({
          percent: Math.round(batchBasePct),
          message: `Rendering segment batch ${b + 1}/${batchCount}...`,
        });

        await runFfmpegWithProgress(
          ffmpeg,
          [
            '-y',
            '-v',
            'error',
            '-i',
            inputPath,
            filterFlag,
            scriptPath,
            '-map',
            `[${outputLabel}]`,
            '-c:a',
            'pcm_s16le',
            batchOut,
          ],
          batchDur,
          (frac) => {
            onProgress?.({
              percent: Math.round(batchBasePct + frac * batchSpanPct),
              message: `Rendering segment batch ${b + 1}/${batchCount} (${Math.round(frac * 100)}%)...`,
            });
          },
          signal
        );

        batchFiles.push(batchOut);
        batchDurations.push(batchDur);
      }

      const joinLines: string[] = [];
      let prev = '0:a';
      for (let i = 1; i < batchFiles.length; i++) {
        const outLbl = i === batchFiles.length - 1 ? 'joined' : `j${i}`;
        const cf = Math.min(crossfadeSec, batchDurations[i - 1] * 0.4, batchDurations[i] * 0.4);
        if (cf >= 0.002) {
          joinLines.push(`[${prev}][${i}:a]acrossfade=d=${cf.toFixed(4)}:c1=tri:c2=tri[${outLbl}]`);
        } else {
          joinLines.push(`[${prev}][${i}:a]concat=n=2:v=0:a=1[${outLbl}]`);
        }
        prev = outLbl;
      }

      let finalLabel = prev;
      if (options.normalizeLoudness) {
        joinLines.push(`[${finalLabel}]loudnorm=I=${targetLufs}:TP=-1.5:LRA=11[outa]`);
        finalLabel = 'outa';
      }

      const joinScriptPath = path.join(workDir, 'join.txt');
      await fs.promises.writeFile(joinScriptPath, joinLines.join(';\n'), 'utf8');

      const inputArgs = batchFiles.flatMap((f) => ['-i', f]);
      await runFfmpegWithProgress(
        ffmpeg,
        [
          '-y',
          '-v',
          'error',
          ...inputArgs,
          filterFlag,
          joinScriptPath,
          '-map',
          `[${finalLabel}]`,
          ...codecArgsForFormat(options.format, options.bitrateKbps),
          options.outputPath,
        ],
        totalOutDuration,
        (frac) => {
          onProgress?.({
            percent: Math.round(80 + frac * 18),
            message: `Finalizing ${options.format.toUpperCase()} (${Math.round(frac * 100)}%)...`,
          });
        },
        signal
      );
    }

    onProgress?.({ percent: 100, message: 'Export complete.' });
    return totalOutDuration;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
