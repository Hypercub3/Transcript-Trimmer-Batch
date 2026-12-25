import { describe, expect, it } from 'vitest';
import { parseBatchCliArgs } from '../src/main/cli';

describe('parseBatchCliArgs', () => {
  it('parses full batch flags accurately', () => {
    const parsed = parseBatchCliArgs([
      '.',
      '--batch',
      '--input',
      'C:\\Raw\\Ep1.wav',
      '-i',
      'C:\\Raw\\Folder',
      '--output',
      'C:\\Trimmed',
      '--mode',
      'trim-export',
      '--vad-preset',
      'tight',
      '--transcribe',
      '--model',
      'deepgram/nova-3',
      '--language',
      'en',
      '--diarize',
      '--cut-fillers',
      '--format',
      'flac',
      '--lufs',
      '-16',
      '--transcripts',
      'srt,json',
      '--save-ttrim',
      '--on-exists',
      'suffix',
      '--flat',
      '--workers',
      '3',
      '--retries',
      '5',
    ]);

    expect(parsed.isBatchCli).toBe(true);
    expect(parsed.inputs).toEqual(['C:\\Raw\\Ep1.wav', 'C:\\Raw\\Folder']);
    expect(parsed.config.outputDir).toBe('C:\\Trimmed');
    expect(parsed.config.vadPresetId).toBe('preset-tight');
    expect(parsed.config.vadConfig.minSilenceMs).toBe(250);
    expect(parsed.config.transcribeEnabled).toBe(true);
    expect(parsed.config.transcribeOptions.model).toBe('deepgram/nova-3');
    expect(parsed.config.transcribeOptions.language).toBe('en');
    expect(parsed.config.transcribeOptions.diarize).toBe(true);
    expect(parsed.config.autoCutFillers).toBe(true);
    expect(parsed.config.audioFormat).toBe('flac');
    expect(parsed.config.normalizeLoudness).toBe(true);
    expect(parsed.config.targetLufs).toBe(-16);
    expect(parsed.config.exportTranscripts).toEqual({
      txt: false,
      srt: true,
      vtt: false,
      json: true,
    });
    expect(parsed.config.alsoSaveTtrim).toBe(true);
    expect(parsed.config.collisionPolicy).toBe('suffix');
    expect(parsed.config.preserveSubfolders).toBe(false);
    expect(parsed.config.maxWorkers).toBe(3);
    expect(parsed.config.maxRetries).toBe(5);
  });

  it('rejects invalid worker counts and unknown presets', () => {
    expect(() => parseBatchCliArgs(['--batch', '--workers', '9'])).toThrow(/workers/i);
    expect(() => parseBatchCliArgs(['--batch', '--vad-preset', 'nonexistent'])).toThrow(/preset/i);
  });
});
