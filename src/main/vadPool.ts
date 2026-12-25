import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { VadAnalysisData } from '../shared/types';

export function resolveSileroModelPath(appPath?: string): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'models', 'silero_vad.onnx'),
    appPath ? path.join(appPath, 'resources', 'models', 'silero_vad.onnx') : '',
    path.join(__dirname, '..', 'resources', 'models', 'silero_vad.onnx'),
    path.join(process.cwd(), 'resources', 'models', 'silero_vad.onnx'),
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`Silero VAD ONNX model not found. Checked: ${candidates.join(', ')}`);
}

export function resolveVadWorkerPath(): string {
  const candidate = path.join(__dirname, 'vadWorker.js');
  if (candidate.includes(`app.asar${path.sep}`) || candidate.includes('app.asar/')) {
    const unpacked = candidate.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return candidate;
}

interface PooledWorker {
  worker: Worker;
  busy: boolean;
  ready: Promise<void>;
  activeJob: ActiveJob | null;
}

interface ActiveJob {
  jobId: string;
  resolve: (data: VadAnalysisData) => void;
  reject: (err: Error) => void;
  onProgress?: (percent: number) => void;
  cleanupAbort?: () => void;
}

interface QueuedJob {
  pcm: Float32Array;
  sampleRate: number;
  totalDuration: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  resolve: (data: VadAnalysisData) => void;
  reject: (err: Error) => void;
}

function createAbortError(): Error {
  const err = new Error('Silero VAD cancelled.');
  err.name = 'AbortError';
  return err;
}

/**
 * Reusable pool of persistent Silero VAD ONNX workers so ONNX session initialization
 * only happens once per worker instead of once per file.
 */
export class VadWorkerPool {
  private readonly modelPath: string;
  private readonly workerPath: string;
  private maxSize: number;
  private pool: PooledWorker[] = [];
  private queue: QueuedJob[] = [];
  private jobCounter = 0;

  constructor(modelPath: string, maxSize = 2, workerPath = resolveVadWorkerPath()) {
    this.modelPath = modelPath;
    this.workerPath = workerPath;
    this.maxSize = Math.max(1, Math.min(8, maxSize));
  }

  setMaxSize(maxSize: number): void {
    this.maxSize = Math.max(1, Math.min(8, maxSize));
    // Trim idle excess workers
    while (this.pool.length > this.maxSize) {
      const idleIdx = this.pool.findIndex((p) => !p.busy);
      if (idleIdx === -1) break;
      const [removed] = this.pool.splice(idleIdx, 1);
      removed.worker.terminate().catch(() => {});
    }
  }

  private spawnWorker(): PooledWorker {
    const worker = new Worker(this.workerPath, {
      workerData: { modelPath: this.modelPath },
    });

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    const entry: PooledWorker = {
      worker,
      busy: false,
      ready,
      activeJob: null,
    };

    worker.on(
      'message',
      (msg: {
        type: string;
        jobId?: string;
        percent?: number;
        data?: VadAnalysisData;
        error?: string;
      }) => {
        if (msg.type === 'ready') {
          resolveReady();
          return;
        }
        if (msg.type === 'init-error') {
          rejectReady(new Error(msg.error || 'Failed to initialize Silero VAD worker.'));
          return;
        }
        const active = entry.activeJob;
        if (!active || msg.jobId !== active.jobId) return;

        if (msg.type === 'progress' && typeof msg.percent === 'number') {
          active.onProgress?.(msg.percent);
        } else if (msg.type === 'done' && msg.data) {
          active.cleanupAbort?.();
          entry.activeJob = null;
          entry.busy = false;
          active.resolve(msg.data);
          this.drainQueue();
        } else if (msg.type === 'error') {
          active.cleanupAbort?.();
          entry.activeJob = null;
          entry.busy = false;
          active.reject(new Error(msg.error || 'Silero VAD worker failed.'));
          this.drainQueue();
        }
      }
    );

    worker.on('error', (err) => {
      rejectReady(err);
      const active = entry.activeJob;
      entry.activeJob = null;
      entry.busy = false;
      this.pool = this.pool.filter((p) => p !== entry);
      if (active) {
        active.cleanupAbort?.();
        active.reject(err);
      }
      this.drainQueue();
    });

    worker.on('exit', (code) => {
      this.pool = this.pool.filter((p) => p !== entry);
      const active = entry.activeJob;
      if (active) {
        entry.activeJob = null;
        entry.busy = false;
        active.cleanupAbort?.();
        active.reject(
          code === 0 ? createAbortError() : new Error(`Silero VAD worker exited with code ${code}`)
        );
      }
      this.drainQueue();
    });

    this.pool.push(entry);
    return entry;
  }

  run(
    pcm: Float32Array,
    sampleRate: number,
    totalDuration: number,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<VadAnalysisData> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    return new Promise((resolve, reject) => {
      const job: QueuedJob = {
        pcm,
        sampleRate,
        totalDuration,
        onProgress,
        signal,
        resolve,
        reject,
      };
      this.queue.push(job);
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (this.queue.length > 0) {
      let entry = this.pool.find((p) => !p.busy);
      if (!entry && this.pool.length < this.maxSize) {
        entry = this.spawnWorker();
      }
      if (!entry) return;

      const job = this.queue.shift()!;
      if (job.signal?.aborted) {
        job.reject(createAbortError());
        continue;
      }

      entry.busy = true;
      const jobId = `vad-${++this.jobCounter}`;

      const onAbort = () => {
        if (entry!.activeJob?.jobId === jobId) {
          entry!.activeJob = null;
          entry!.busy = false;
          this.pool = this.pool.filter((p) => p !== entry);
          entry!.worker.terminate().catch(() => {});
          job.reject(createAbortError());
          this.drainQueue();
        }
      };

      if (job.signal) {
        job.signal.addEventListener('abort', onAbort, { once: true });
      }

      const activeJob: ActiveJob = {
        jobId,
        resolve: job.resolve,
        reject: job.reject,
        onProgress: job.onProgress,
        cleanupAbort: () => {
          job.signal?.removeEventListener('abort', onAbort);
        },
      };
      entry.activeJob = activeJob;

      entry.ready
        .then(() => {
          if (entry!.activeJob !== activeJob) return;
          const copy = new Float32Array(job.pcm.length);
          copy.set(job.pcm);
          entry!.worker.postMessage(
            {
              type: 'run',
              jobId,
              pcmBuffer: copy.buffer,
              sampleRate: job.sampleRate,
              totalDuration: job.totalDuration,
            },
            [copy.buffer]
          );
        })
        .catch((err) => {
          if (entry!.activeJob === activeJob) {
            activeJob.cleanupAbort?.();
            entry!.activeJob = null;
            entry!.busy = false;
            job.reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
    }
  }

  async destroy(): Promise<void> {
    const workers = this.pool.splice(0, this.pool.length);
    for (const q of this.queue.splice(0, this.queue.length)) {
      q.reject(createAbortError());
    }
    await Promise.all(
      workers.map(async (entry) => {
        if (entry.activeJob) {
          entry.activeJob.cleanupAbort?.();
          entry.activeJob.reject(createAbortError());
          entry.activeJob = null;
        }
        await entry.worker.terminate().catch(() => {});
      })
    );
  }
}
