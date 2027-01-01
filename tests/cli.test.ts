import { describe, expect, it } from 'vitest';
import { parseBatchCliArgs } from '../src/main/cli';
import { buildCliCommandPreview } from '../src/shared/timelineEngine';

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

  it('rejects invalid worker counts, unknown presets, and unknown CLI flags', () => {
    expect(() => parseBatchCliArgs(['--batch', '--workers', '9'])).toThrow(/workers/i);
    expect(() => parseBatchCliArgs(['--batch', '--vad-preset', 'nonexistent'])).toThrow(/preset/i);
    expect(() => parseBatchCliArgs(['--batch', '--bogus-flag'])).toThrow(/unknown cli option/i);
  });

  it('parses granular custom VAD flags, --no-cut-fillers, and --fillers', () => {
    const parsed = parseBatchCliArgs([
      '--batch',
      '--input',
      'C:\\Audio',
      '--start-threshold',
      '0.62',
      '--end-threshold',
      '0.40',
      '--min-silence',
      '350',
      '--min-speech',
      '140',
      '--pre-pad',
      '80',
      '--post-pad',
      '90',
      '--merge-gap',
      '110',
      '--crossfade',
      '25',
      '--transcribe',
      '--no-cut-fillers',
      '--fillers',
      'um,uh,you know',
    ]);

    expect(parsed.config.vadPresetId).toBe('custom');
    expect(parsed.config.vadConfig.startThreshold).toBe(0.62);
    expect(parsed.config.vadConfig.endThreshold).toBe(0.4);
    expect(parsed.config.vadConfig.minSilenceMs).toBe(350);
    expect(parsed.config.vadConfig.minSpeechMs).toBe(140);
    expect(parsed.config.vadConfig.prePadMs).toBe(80);
    expect(parsed.config.vadConfig.postPadMs).toBe(90);
    expect(parsed.config.vadConfig.mergeGapMs).toBe(110);
    expect(parsed.config.vadConfig.crossfadeMs).toBe(25);
    expect(parsed.config.autoCutFillers).toBe(false);
    expect(parsed.config.fillerWords).toEqual(['um', 'uh', 'you know']);
  });

  it('parses --trim-before-transcribe and emits it in CLI preview', () => {
    const parsed = parseBatchCliArgs([
      '--batch',
      '--input',
      'C:\\Audio',
      '--transcribe',
      '--trim-before-transcribe',
    ]);
    expect(parsed.config.transcribeOptions.trimSilenceBeforeTranscribe).toBe(true);
    const preview = buildCliCommandPreview(parsed.config, 'C:\\Audio');
    expect(preview).toContain('--trim-before-transcribe');
  });

  it('parses --transcripts-only, --no-audio, and --transcript-timing and reflects them in CLI preview', () => {
    const parsed = parseBatchCliArgs([
      '--batch',
      '--input',
      'C:\\Audio',
      '--transcribe',
      '--transcripts-only',
      '--transcript-timing',
      'original',
      '--transcripts',
      'txt,vtt',
    ]);
    expect(parsed.config.transcriptsOnly).toBe(true);
    expect(parsed.config.transcriptTiming).toBe('original');
    expect(parsed.config.exportTranscripts).toEqual({
      txt: true,
      srt: false,
      vtt: true,
      json: false,
    });

    const preview = buildCliCommandPreview(parsed.config, 'C:\\Audio');
    expect(preview).toContain('--transcripts-only');
    expect(preview).toContain('--transcript-timing original');
    expect(preview).toContain('--transcripts txt,vtt');
    expect(preview).not.toContain('--format');
    expect(preview).not.toContain('--bitrate');

    const aliasParsed = parseBatchCliArgs(['--batch', '--input', 'C:\\Audio', '--no-audio']);
    expect(aliasParsed.config.transcriptsOnly).toBe(true);
    expect(aliasParsed.config.transcriptTiming).toBe('retimed');

    expect(() =>
      parseBatchCliArgs(['--batch', '--input', 'C:\\Audio', '--transcript-timing', 'bogus'])
    ).toThrow(/transcript-timing/i);
  });
});
