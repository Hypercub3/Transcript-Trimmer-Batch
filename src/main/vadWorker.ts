import { parentPort, workerData } from 'node:worker_threads';
import * as ort from 'onnxruntime-node';

interface InitData {
  modelPath: string;
}

interface JobMessage {
  type: 'run';
  jobId: string;
  pcmBuffer: ArrayBuffer;
  sampleRate: number;
  totalDuration: number;
}

async function main(): Promise<void> {
  if (!parentPort) {
    throw new Error('vadWorker must be run inside a worker thread.');
  }

  const { modelPath } = workerData as InitData;

  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
  });

  parentPort.postMessage({ type: 'ready' });

  parentPort.on('message', async (msg: JobMessage) => {
    if (!msg || msg.type !== 'run') return;

    const { jobId, pcmBuffer, sampleRate, totalDuration } = msg;

    try {
      const pcm = new Float32Array(pcmBuffer);
      const frameSamples = 512; // 32 ms at 16 kHz
      const contextSamples = 64; // Silero VAD v5 context window
      const inputLen = contextSamples + frameSamples; // 576
      const hopSec = frameSamples / sampleRate;
      const totalFrames = Math.ceil(pcm.length / frameSamples);

      const probabilities = new Array<number>(totalFrames);
      const srTensor = new ort.Tensor('int64', BigInt64Array.from([BigInt(sampleRate)]), []);

      let stateTensor: ort.Tensor = new ort.Tensor(
        'float32',
        new Float32Array(2 * 1 * 128),
        [2, 1, 128]
      );

      const context = new Float32Array(contextSamples);
      const inputBuf = new Float32Array(inputLen);
      let lastReportedPercent = -1;

      for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
        const start = frameIdx * frameSamples;
        inputBuf.set(context, 0);

        const remaining = Math.min(frameSamples, pcm.length - start);
        if (remaining > 0) {
          inputBuf.set(pcm.subarray(start, start + remaining), contextSamples);
        }
        if (remaining < frameSamples) {
          inputBuf.fill(0, contextSamples + remaining);
        }

        context.set(inputBuf.subarray(inputLen - contextSamples, inputLen), 0);

        const inputTensor = new ort.Tensor('float32', inputBuf, [1, inputLen]);
        const results = await session.run({
          input: inputTensor,
          state: stateTensor,
          sr: srTensor,
        });

        const outData = results.output.data as Float32Array;
        const prob = Number(Math.max(0, Math.min(1, outData[0])).toFixed(4));
        probabilities[frameIdx] = prob;
        stateTensor = results.stateN;

        const percent = Math.floor(((frameIdx + 1) / totalFrames) * 100);
        if (percent !== lastReportedPercent && (percent % 5 === 0 || percent === 100)) {
          lastReportedPercent = percent;
          parentPort?.postMessage({ type: 'progress', jobId, percent });
        }
      }

      parentPort?.postMessage({
        type: 'done',
        jobId,
        data: {
          sampleRate,
          frameSamples,
          hopSec,
          totalDuration,
          probabilities,
        },
      });
    } catch (err) {
      parentPort?.postMessage({
        type: 'error',
        jobId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

main().catch((err) => {
  parentPort?.postMessage({
    type: 'init-error',
    error: err instanceof Error ? err.message : String(err),
  });
});
