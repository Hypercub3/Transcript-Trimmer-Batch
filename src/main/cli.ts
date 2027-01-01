import {
  AudioExportFormat,
  BatchCollisionPolicy,
  BatchJobConfig,
  BatchWorkflowMode,
  BUILTIN_VAD_PRESETS,
  DEFAULT_BATCH_CONFIG,
  TranscriptExportTiming,
  VadPreset,
} from '../shared/types';
import { BatchRunner, scanInputPaths } from './batchRunner';

export interface ParsedBatchCli {
  isBatchCli: boolean;
  showHelp: boolean;
  inputs: string[];
  config: BatchJobConfig;
  apiKeyOverride?: string;
}

export const CLI_HELP_TEXT = `
Transcript Trimmer Batch -- Headless CLI

Usage:
  & ".\\Transcript Trimmer Batch.exe" --batch --input <file-or-dir> [options]

Options:
  --input, -i <path>          Input media file, .ttrim project, or folder (repeatable)
  --output, -o <dir>          Output folder (defaults to alongside each source file)
  --mode <mode>               trim-export | prep-ttrim | export-ttrim (default: trim-export)
  --vad-preset <id-or-name>   natural | tight | podcast | aggressive | <custom preset name>
  --start-threshold <0.05-0.95> Silero speech start probability threshold
  --end-threshold <0.05-0.95> Silero speech end (hysteresis) probability threshold
  --min-silence <ms>          Minimum silence duration before trimming (50-4000)
  --min-speech <ms>           Minimum continuous speech burst to keep (30-1500)
  --pre-pad <ms>              Pre-speech padding in ms (0-800)
  --post-pad <ms>             Post-speech padding in ms (0-800)
  --merge-gap <ms>            Merge kept segments separated by less than this (0-1500)
  --crossfade <ms>            Splice crossfade in ms (0-500, default: preset value)
  --transcribe                Enable OpenRouter speech-to-text transcription
  --model <model-id>          OpenRouter STT model (default: openai/whisper-large-v3-turbo)
  --language <code>           Language code or auto (default: auto)
  --diarize                   Enable speaker diarization
  --trim-before-transcribe    Skip VAD-cut silence before sending audio to STT (remaps timestamps)
  --cut-fillers               Automatically cut filler words when transcribing (default: on)
  --no-cut-fillers            Disable automatic filler-word cutting when transcribing
  --fillers <csv>             Comma-separated filler words/phrases (e.g. "um,uh,you know")
  --trim-word-gaps            Also trim pauses between adjacent transcript words
  --format <fmt>              mp3 | wav | m4a | flac | ogg (default: mp3)
  --bitrate <kbps>            Lossy audio bitrate (default: 192)
  --lufs <target>             Enable EBU R128 loudness normalization (e.g. -16, -14, -19)
  --transcripts-only          Skip audio export and write selected transcript files only (--no-audio)
  --transcript-timing <mode>  retimed | original (default: retimed; applies to transcript-only exports)
  --transcripts <list>        Comma-separated: txt,srt,vtt,json
  --save-ttrim                Also save a companion .ttrim project per file
  --pattern <tpl>             Output naming pattern for audio export (default: {name}_trimmed)
  --on-exists <policy>        skip | overwrite | suffix (default: skip)
  --flat                      Do not preserve input subfolder structure
  --workers <1-4>             Parallel local VAD/FFmpeg workers (default: 2)
  --retries <0-8>             OpenRouter HTTP retry attempts (default: 3)
  --api-key <key>             OpenRouter API key override (or use saved DPAPI key / OPENROUTER_API_KEY)
  --help, -h                  Show this help message
`.trim();

function matchPreset(value: string, allPresets: VadPreset[]): VadPreset | undefined {
  const lower = value.trim().toLowerCase();
  return allPresets.find(
    (p) =>
      p.id.toLowerCase() === lower ||
      p.id.replace(/^preset-/, '').toLowerCase() === lower ||
      p.name.toLowerCase() === lower
  );
}

export function parseBatchCliArgs(
  argv: string[],
  customPresets: VadPreset[] = [],
  defaultFillerWords: string[] = DEFAULT_BATCH_CONFIG.fillerWords
): ParsedBatchCli {
  const args = argv.filter((a) => a !== '.');
  const isBatchCli = args.includes('--batch');
  const showHelp = args.includes('--help') || args.includes('-h');

  const config: BatchJobConfig = {
    ...DEFAULT_BATCH_CONFIG,
    vadConfig: { ...DEFAULT_BATCH_CONFIG.vadConfig },
    transcribeOptions: { ...DEFAULT_BATCH_CONFIG.transcribeOptions },
    exportTranscripts: { ...DEFAULT_BATCH_CONFIG.exportTranscripts },
    fillerWords: [...defaultFillerWords],
  };

  const inputs: string[] = [];
  let apiKeyOverride: string | undefined;
  const allPresets = [...BUILTIN_VAD_PRESETS, ...customPresets];

  const readVal = (idx: number, flag: string, allowNegativeNumber = false): string => {
    const val = args[idx + 1];
    const isFlag = val ? val.startsWith('-') && !(allowNegativeNumber && /^-\d+(\.\d+)?$/.test(val)) : true;
    if (!val || isFlag) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case '--batch':
      case '--help':
      case '-h':
      case '--portable':
        break;
      case '--input':
      case '-i':
        inputs.push(readVal(i, arg));
        i++;
        break;
      case '--output':
      case '-o':
        config.outputDir = readVal(i, arg);
        i++;
        break;
      case '--mode': {
        const mode = readVal(i, arg) as BatchWorkflowMode;
        if (mode !== 'trim-export' && mode !== 'prep-ttrim' && mode !== 'export-ttrim') {
          throw new Error(`Invalid --mode "${mode}". Use trim-export, prep-ttrim, or export-ttrim.`);
        }
        config.workflowMode = mode;
        i++;
        break;
      }
      case '--vad-preset': {
        const raw = readVal(i, arg);
        const found = matchPreset(raw, allPresets);
        if (!found) {
          throw new Error(`Unknown VAD preset "${raw}".`);
        }
        config.vadPresetId = found.id;
        config.vadConfig = { ...found.config };
        i++;
        break;
      }
      case '--start-threshold': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 0.05 || v > 0.95) {
          throw new Error(`Invalid --start-threshold "${args[i + 1]}" (must be 0.05-0.95).`);
        }
        config.vadConfig.startThreshold = v;
        if (config.vadConfig.endThreshold > v) config.vadConfig.endThreshold = v;
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--end-threshold': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 0.05 || v > 0.95) {
          throw new Error(`Invalid --end-threshold "${args[i + 1]}" (must be 0.05-0.95).`);
        }
        config.vadConfig.endThreshold = v;
        if (v > config.vadConfig.startThreshold) config.vadConfig.startThreshold = v;
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--min-silence': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 50 || v > 4000) {
          throw new Error(`Invalid --min-silence "${args[i + 1]}" (must be 50-4000 ms).`);
        }
        config.vadConfig.minSilenceMs = Math.round(v);
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--min-speech': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 30 || v > 1500) {
          throw new Error(`Invalid --min-speech "${args[i + 1]}" (must be 30-1500 ms).`);
        }
        config.vadConfig.minSpeechMs = Math.round(v);
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--pre-pad': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 0 || v > 800) {
          throw new Error(`Invalid --pre-pad "${args[i + 1]}" (must be 0-800 ms).`);
        }
        config.vadConfig.prePadMs = Math.round(v);
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--post-pad': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 0 || v > 800) {
          throw new Error(`Invalid --post-pad "${args[i + 1]}" (must be 0-800 ms).`);
        }
        config.vadConfig.postPadMs = Math.round(v);
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--merge-gap': {
        const v = Number(readVal(i, arg));
        if (!Number.isFinite(v) || v < 0 || v > 1500) {
          throw new Error(`Invalid --merge-gap "${args[i + 1]}" (must be 0-1500 ms).`);
        }
        config.vadConfig.mergeGapMs = Math.round(v);
        config.vadPresetId = 'custom';
        i++;
        break;
      }
      case '--transcribe':
        config.transcribeEnabled = true;
        break;
      case '--model':
        config.transcribeOptions.model = readVal(i, arg);
        i++;
        break;
      case '--language':
        config.transcribeOptions.language = readVal(i, arg);
        i++;
        break;
      case '--diarize':
        config.transcribeOptions.diarize = true;
        break;
      case '--trim-before-transcribe':
        config.transcribeOptions.trimSilenceBeforeTranscribe = true;
        break;
      case '--cut-fillers':
        config.autoCutFillers = true;
        break;
      case '--no-cut-fillers':
        config.autoCutFillers = false;
        break;
      case '--fillers': {
        const list = readVal(i, arg)
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        config.fillerWords = list;
        i++;
        break;
      }
      case '--trim-word-gaps':
        config.vadConfig.useTranscriptWordGaps = true;
        break;
      case '--format': {
        const fmt = readVal(i, arg).toLowerCase() as AudioExportFormat;
        if (!['wav', 'mp3', 'm4a', 'flac', 'ogg'].includes(fmt)) {
          throw new Error(`Unsupported --format "${fmt}".`);
        }
        config.audioFormat = fmt;
        i++;
        break;
      }
      case '--bitrate': {
        const br = Number(readVal(i, arg));
        if (!Number.isFinite(br) || br < 32 || br > 512) {
          throw new Error(`Invalid --bitrate "${args[i + 1]}".`);
        }
        config.bitrateKbps = Math.round(br);
        i++;
        break;
      }
      case '--crossfade': {
        const cf = Number(readVal(i, arg));
        if (!Number.isFinite(cf) || cf < 0 || cf > 500) {
          throw new Error(`Invalid --crossfade "${args[i + 1]}".`);
        }
        config.vadConfig.crossfadeMs = Math.round(cf);
        i++;
        break;
      }
      case '--lufs': {
        const lufs = Number(readVal(i, arg, true));
        if (!Number.isFinite(lufs) || lufs < -40 || lufs > -5) {
          throw new Error(`Invalid --lufs "${args[i + 1]}".`);
        }
        config.normalizeLoudness = true;
        config.targetLufs = lufs;
        i++;
        break;
      }
      case '--transcripts-only':
      case '--no-audio':
        config.transcriptsOnly = true;
        break;
      case '--transcript-timing': {
        const timing = readVal(i, arg).toLowerCase() as TranscriptExportTiming;
        if (timing !== 'retimed' && timing !== 'original') {
          throw new Error(
            `Invalid --transcript-timing "${timing}". Use retimed or original.`
          );
        }
        config.transcriptTiming = timing;
        i++;
        break;
      }
      case '--transcripts': {
        const list = readVal(i, arg)
          .toLowerCase()
          .split(',')
          .map((s) => s.trim());
        config.exportTranscripts = {
          txt: list.includes('txt'),
          srt: list.includes('srt'),
          vtt: list.includes('vtt'),
          json: list.includes('json'),
        };
        i++;
        break;
      }
      case '--save-ttrim':
        config.alsoSaveTtrim = true;
        break;
      case '--pattern':
        config.namingPattern = readVal(i, arg);
        i++;
        break;
      case '--on-exists': {
        const pol = readVal(i, arg) as BatchCollisionPolicy;
        if (pol !== 'skip' && pol !== 'overwrite' && pol !== 'suffix') {
          throw new Error(`Invalid --on-exists "${pol}".`);
        }
        config.collisionPolicy = pol;
        i++;
        break;
      }
      case '--flat':
        config.preserveSubfolders = false;
        break;
      case '--workers': {
        const w = Number(readVal(i, arg));
        if (!Number.isFinite(w) || w < 1 || w > 4) {
          throw new Error(`Invalid --workers "${args[i + 1]}" (must be 1-4).`);
        }
        config.maxWorkers = Math.round(w);
        i++;
        break;
      }
      case '--retries': {
        const r = Number(readVal(i, arg));
        if (!Number.isFinite(r) || r < 0 || r > 8) {
          throw new Error(`Invalid --retries "${args[i + 1]}" (must be 0-8).`);
        }
        config.maxRetries = Math.round(r);
        i++;
        break;
      }
      case '--api-key':
        apiKeyOverride = readVal(i, arg);
        i++;
        break;
      default:
        if (arg.startsWith('-')) {
          throw new Error(`Unknown CLI option "${arg}". Run with --help for usage.`);
        }
        break;
    }
  }

  return { isBatchCli, showHelp, inputs, config, apiKeyOverride };
}

export async function runHeadlessBatchCli(
  parsed: ParsedBatchCli,
  deps: { appPath?: string; getApiKey: () => string | null }
): Promise<number> {
  if (parsed.showHelp) {
    console.log(CLI_HELP_TEXT);
    return 0;
  }

  if (parsed.inputs.length === 0) {
    console.error('Error: --batch requires at least one --input <file-or-dir> argument.');
    console.error('Run with --help for usage details.');
    return 1;
  }

  console.log(`[Batch] Scanning ${parsed.inputs.length} input path(s)...`);
  const items = await scanInputPaths(parsed.inputs);
  if (items.length === 0) {
    console.error('No supported audio, video, or .ttrim files found in the specified inputs.');
    return 1;
  }

  console.log(
    `[Batch] Discovered ${items.length} file(s). Mode=${parsed.config.workflowMode}${parsed.config.transcriptsOnly ? ` (transcripts-only, ${parsed.config.transcriptTiming})` : ''}, Workers=${parsed.config.maxWorkers}, Transcribe=${parsed.config.transcribeEnabled ? parsed.config.transcribeOptions.model : 'off'}`
  );

  const runner = new BatchRunner({
    appPath: deps.appPath,
    getApiKey: () => parsed.apiKeyOverride || deps.getApiKey(),
    onLog: (line) => console.log(line),
  });

  runner.setItems(items);

  try {
    const finalState = await runner.start(parsed.config);
    const done = finalState.items.filter((i) => i.status === 'done').length;
    const skipped = finalState.items.filter((i) => i.status === 'skipped').length;
    const warned = finalState.items.filter((i) => i.status === 'warning').length;
    const failed = finalState.items.filter((i) => i.status === 'failed').length;

    console.log(
      `\n[Batch Summary] Done: ${done} | Skipped: ${skipped} | Warnings: ${warned} | Failed: ${failed}`
    );
    return failed > 0 ? 1 : 0;
  } finally {
    await runner.destroy();
  }
}
