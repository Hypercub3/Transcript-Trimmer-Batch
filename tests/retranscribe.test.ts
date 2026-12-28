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
} from '../src/shared/types';

vi.mock('../src/main/openrouter', () => ({
  transcribeWithOpenRouter: vi.fn(),
}));

import { transcribeWithOpenRouter } from '../src/main/openrouter';
import { BatchRunner } from '../src/main/batchRunner';

const mockedTranscribe = vi.mocked(transcribeWithOpenRouter);

function makeMockVad(): VadAnalysisData {
  const probs = new Array<number>(125).fill(0.05);
  for (let i = 10; i < 110; i++) probs[i] = 0.9;
  return {
    sampleRate: 16000,
    frameSamples: 512,
    hopSec: 0.032,
    totalDuration: 4.0,
    probabilities: probs,
  };
}

function makeMockItem(
  id: string,
  filePath: string,
  status: BatchFileItem['status'] = 'queued'
): BatchFileItem {
  return {
    id,
    filePath,
    fileName: path.basename(filePath),
    relativeDir: '',
    ext: 'WAV',
    isProject: false,
    durationSec: 4.0,
    fileSizeBytes: 128000,
    selected: true,
    status,
    stage: status === 'done' ? 'Export complete' : 'Queued',
    percent: status === 'done' ? 100 : 0,
    trimmedDurationSec: null,
    keptSegmentCount: null,
    fillersCutCount: 0,
    outputs: status === 'done' ? ['C:\\Out\\done_trimmed.mp3'] : [],
    timelinePreview: null,
    log: '',
    error: null,
    cachedVad: true,
    cachedTranscript: false,
    hasCustomVad: false,
    customVadConfig: null,
    manualOverrideCount: 0,
    wordEditCount: 0,
    hasTranscript: false,
    edited: false,
    projectPath: null,
  };
}

const tempFiles: string[] = [];

function createTempAudioFile(name: string): string {
  const filePath = path.join(os.tmpdir(), `ttrim-retranscribe-${Date.now()}-${name}`);
  fs.writeFileSync(filePath, Buffer.alloc(64));
  tempFiles.push(filePath);
  return filePath;
}

afterEach(() => {
  mockedTranscribe.mockReset();
  while (tempFiles.length > 0) {
    const f = tempFiles.pop()!;
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {
      // ignore cleanup errors
    }
  }
});

describe('Re-transcribe support (main page & editor)', () => {
  it('skips already-transcribed files by default and re-transcribes them when force is true', async () => {
    const audioPath = createTempAudioFile('sample.wav');
    const runner = new BatchRunner({ getApiKey: () => 'test-key' });
    const item = makeMockItem('a', audioPath, 'done');
    runner.setItems([item]);

    const oldTranscript: TranscriptData = {
      model: 'openai/whisper-1',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-01T00:00:00Z',
      words: [
        { id: 'old1', text: 'Um', start: 0.5, end: 0.7 },
        { id: 'old2', text: 'helo', start: 0.8, end: 1.2 },
      ],
      segments: [],
    };

    // Seed cached VAD, old transcript, word edit, a stale filler cut, and a manual waveform cut
    runner.saveEditorState({
      itemId: 'a',
      vad: makeMockVad(),
      waveform: null,
      transcript: oldTranscript,
      manualOverrides: [
        { id: 'fill-old', start: 0.48, end: 0.72, action: 'cut', reason: 'filler' },
        { id: 'wave-keep', start: 2.0, end: 2.5, action: 'cut', reason: 'waveform' },
      ],
      wordEdits: { old2: 'hello' },
      fillerWords: ['um', 'uh'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    // Default transcribeAll (without force) skips already-transcribed item
    await runner.transcribeAll({
      ...DEFAULT_BATCH_CONFIG,
      transcribeEnabled: true,
    });
    expect(mockedTranscribe).not.toHaveBeenCalled();

    // Now re-transcribe with force: true using a new model
    const newTranscript: TranscriptData = {
      model: 'deepgram/nova-3',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-02T00:00:00Z',
      words: [
        { id: 'new1', text: 'uh', start: 1.0, end: 1.2 },
        { id: 'new2', text: 'world', start: 1.3, end: 1.8 },
        { id: 'new3', text: 'today', start: 1.9, end: 2.2 },
      ],
      segments: [],
    };
    mockedTranscribe.mockResolvedValueOnce(newTranscript);

    const snap = await runner.transcribeAll(
      {
        ...DEFAULT_BATCH_CONFIG,
        transcribeEnabled: true,
        autoCutFillers: true,
        fillerWords: ['um', 'uh'],
        transcribeOptions: {
          ...DEFAULT_BATCH_CONFIG.transcribeOptions,
          model: 'deepgram/nova-3',
        },
      },
      { itemIds: ['a'], force: true }
    );

    expect(mockedTranscribe).toHaveBeenCalledTimes(1);
    const updated = snap.items[0];
    expect(updated.hasTranscript).toBe(true);
    expect(updated.transcriptText).toBe('uh world today');
    expect(updated.wordEditCount).toBe(0);
    // 1 preserved waveform cut + 1 new filler cut ('uh'), stale filler cut removed
    expect(updated.fillersCutCount).toBe(1);
    expect(updated.manualOverrideCount).toBe(2);
    // Previously exported item is marked edited and queued for re-export
    expect(updated.edited).toBe(true);
    expect(updated.status).toBe('queued');
    expect(updated.stage).toContain('Re-transcribed');
    expect(updated.log).toContain('deepgram/nova-3');
  });

  it('refreshes stage, log, and transcriptText when an unexported file is re-transcribed in the editor', () => {
    const audioPath = createTempAudioFile('editor.wav');
    const runner = new BatchRunner({ getApiKey: () => 'test-key' });
    const vad = makeMockVad();
    const initialTranscript: TranscriptData = {
      model: 'openai/whisper-1',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-01T00:00:00Z',
      words: [{ id: 'w1', text: 'old', start: 0.5, end: 0.9 }],
      segments: [],
    };

    const item: BatchFileItem = {
      ...makeMockItem('ed1', audioPath, 'queued'),
      stage: 'Transcribed (1 words) · ready',
      log: 'Transcribed 1 words with openai/whisper-1.',
      cachedTranscript: true,
      hasTranscript: true,
      transcriptText: 'old',
    };
    runner.setItems([item]);

    // Seed initial state
    runner.saveEditorState({
      itemId: 'ed1',
      vad,
      waveform: null,
      transcript: initialTranscript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    // Editor saves a brand new transcript from re-transcribe
    const replacedTranscript: TranscriptData = {
      model: 'deepgram/nova-3',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-02T00:00:00Z',
      words: [
        { id: 'n1', text: 'fresh', start: 0.5, end: 0.8 },
        { id: 'n2', text: 'transcript', start: 0.9, end: 1.4 },
      ],
      segments: [],
    };

    const snap = runner.saveEditorState({
      itemId: 'ed1',
      vad,
      waveform: null,
      transcript: replacedTranscript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    expect(snap.items[0].transcriptText).toBe('fresh transcript');
    expect(snap.items[0].stage).toBe('Transcribed (2 words) · ready');
    expect(snap.items[0].log).toContain('deepgram/nova-3');
  });
});
