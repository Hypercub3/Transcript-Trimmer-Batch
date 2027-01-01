export interface VadConfig {
  startThreshold: number;       // 0.05 - 0.95
  endThreshold: number;         // 0.05 - 0.95
  minSilenceMs: number;         // Minimum silence gap (ms) before trimming
  minSpeechMs: number;          // Minimum continuous speech burst (ms) to keep
  prePadMs: number;             // Audio padding (ms) kept before speech start
  postPadMs: number;            // Audio padding (ms) kept after speech end
  mergeGapMs: number;           // Merge kept segments separated by less than this (ms)
  crossfadeMs: number;          // Crossfade duration (ms) at splices
  useTranscriptWordGaps: boolean;
}

export interface VadPreset {
  id: string;
  name: string;
  builtin?: boolean;
  config: VadConfig;
}

export interface TimeInterval {
  start: number; // seconds
  end: number;   // seconds
}

export interface ManualOverride {
  id: string;
  start: number;
  end: number;
  action: 'keep' | 'cut';
  reason?: 'word' | 'gap' | 'waveform' | 'search' | 'filler';
}

export interface WordToken {
  id: string;
  text: string;
  editedText?: string;
  start: number;
  end: number;
  speaker?: string;
  confidence?: number;
  estimated?: boolean;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface TranscriptData {
  model: string;
  language?: string;
  diarized: boolean;
  estimatedWordTimings: boolean;
  createdAt: string;
  words: WordToken[];
  segments: TranscriptSegment[];
}

export interface VadAnalysisData {
  sampleRate: number;
  frameSamples: number;
  hopSec: number;
  totalDuration: number;
  probabilities: number[];
}

export interface WaveformData {
  duration: number;
  samplesPerSecond: number;
  peaks: number[];
}

export interface MediaInfo {
  filePath: string;
  fileName: string;
  duration: number;
  sampleRate: number;
  channels: number;
  codec: string;
  formatName: string;
  hasVideo: boolean;
  fileSizeBytes: number;
}

export interface EditorMediaInfo extends MediaInfo {
  playbackFilePath: string;
  playbackUrl: string;
}

export interface OpenRouterSttModel {
  id: string;
  name: string;
  description?: string;
  supportsWordTimestamps: boolean;
  supportsDiarization: boolean;
  pricingLabel?: string;
  pricingPerMinuteUsd?: number;
  provider?: string;
}

export interface TranscribeOptions {
  model: string;
  language?: string;
  diarize: boolean;
  trimSilenceBeforeTranscribe?: boolean;
}

export interface TranscribeProgress {
  stage: 'chunking' | 'uploading' | 'stitching' | 'done';
  chunkIndex: number;
  totalChunks: number;
  percent: number;
  message: string;
}

export type AudioExportFormat = 'wav' | 'mp3' | 'm4a' | 'flac' | 'ogg';

export type TranscriptFormatKey = 'txt' | 'srt' | 'vtt' | 'json';

export type TranscriptExportTiming = 'retimed' | 'original';

export interface ExportTranscriptFormats {
  txt: boolean;
  srt: boolean;
  vtt: boolean;
  json: boolean;
}

export interface ExportOptions {
  outputPath: string;
  format: AudioExportFormat;
  bitrateKbps?: number;
  crossfadeMs: number;
  normalizeLoudness: boolean;
  targetLufs?: number;
  exportTranscripts: ExportTranscriptFormats;
  transcriptOnly?: boolean;
  transcriptTiming?: TranscriptExportTiming;
  selectionRange?: TimeInterval;
}

export interface SingleExportPreferences {
  format: AudioExportFormat;
  bitrateKbps: number;
  crossfadeMs: number;
  normalizeLoudness: boolean;
  targetLufs: number;
  exportTranscripts: ExportTranscriptFormats;
  transcriptOnly?: boolean;
  transcriptTiming?: TranscriptExportTiming;
  autoCloseOnComplete?: boolean;
}

export interface ExportProgress {
  percent: number;
  message: string;
}

export interface ExportResult {
  audioPath: string | null;
  transcriptPaths: string[];
  trimmedDuration: number;
}

export type TranscriptViewMode = 'inline' | 'clean' | 'diff';

export interface TimelineItemWord {
  type: 'word';
  word: WordToken;
  isCut: boolean;
  cutRatio: number; // 0 = fully kept, 1 = fully cut
}

export interface TimelineItemGap {
  type: 'gap';
  id: string;
  start: number;
  end: number;
  duration: number;
  isCut: boolean;
}

export type InlineTimelineItem = TimelineItemWord | TimelineItemGap;

/**
 * 100% compatible with Transcript Trimmer's .ttrim v1 project schema.
 */
export interface ProjectFileData {
  version: 1;
  savedAt: string;
  sourceFilePath: string;
  sourceFileName: string;
  vadConfig: VadConfig;
  manualOverrides: ManualOverride[];
  vadAnalysis: VadAnalysisData | null;
  waveform: WaveformData | null;
  transcript: TranscriptData | null;
  fillerWords: string[];
  transcribeOptions: TranscribeOptions;
}

export type BatchWorkflowMode = 'trim-export' | 'prep-ttrim' | 'export-ttrim';
export type BatchCollisionPolicy = 'skip' | 'overwrite' | 'suffix';
export type BatchItemStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'warning'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface BatchJobConfig {
  workflowMode: BatchWorkflowMode;
  vadPresetId: string;
  vadConfig: VadConfig;
  transcribeEnabled: boolean;
  transcribeOptions: TranscribeOptions;
  autoCutFillers: boolean;
  fillerWords: string[];
  audioFormat: AudioExportFormat;
  bitrateKbps: number;
  normalizeLoudness: boolean;
  targetLufs: number;
  transcriptsOnly: boolean;
  transcriptTiming: TranscriptExportTiming;
  exportTranscripts: ExportTranscriptFormats;
  alsoSaveTtrim: boolean;
  outputDir: string;
  preserveSubfolders: boolean;
  namingPattern: string;
  collisionPolicy: BatchCollisionPolicy;
  maxWorkers: number;
  maxRetries: number;
}

export interface BatchTranscriptExportOptions {
  exportTranscripts: ExportTranscriptFormats;
  transcriptTiming: TranscriptExportTiming;
  outputDir: string;
  namingPattern: string;
  preserveSubfolders: boolean;
  collisionPolicy: BatchCollisionPolicy;
  batchVadConfig: VadConfig;
}

export interface BatchTranscriptExportResult {
  filesExported: number;
  filesSkipped: number;
  filesMissingTranscript: number;
  filesEmptySpeech: number;
  writtenPaths: string[];
  snapshot: BatchRunnerSnapshot;
}

export interface TimelinePreviewData {
  duration: number;
  keptIntervals: TimeInterval[];
  fillerIntervals: TimeInterval[];
}

export interface BatchFileItem {
  id: string;
  filePath: string;
  fileName: string;
  relativeDir: string;
  ext: string;
  isProject: boolean;
  durationSec: number;
  fileSizeBytes: number;
  selected: boolean;
  status: BatchItemStatus;
  stage: string;
  percent: number;
  trimmedDurationSec: number | null;
  keptSegmentCount: number | null;
  fillersCutCount: number;
  outputs: string[];
  timelinePreview: TimelinePreviewData | null;
  log: string;
  error: string | null;
  cachedVad: boolean;
  cachedTranscript: boolean;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  manualOverrideCount: number;
  wordEditCount: number;
  hasTranscript: boolean;
  transcriptText?: string;
  edited: boolean;
  projectPath: string | null;
}

export interface EditorSessionPayload {
  itemId: string;
  sourceFilePath: string;
  media: EditorMediaInfo;
  waveform: WaveformData;
  vad: VadAnalysisData;
  transcript: TranscriptData | null;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
  fillerWords: string[];
  transcribeOptions: TranscribeOptions | null;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  projectPath: string | null;
  isProject?: boolean;
  hasExportedOutputs?: boolean;
  initialEdited?: boolean;
}

export interface EditorSavePatch {
  itemId: string;
  vad?: VadAnalysisData | null;
  waveform?: WaveformData | null;
  transcript?: TranscriptData | null;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
  fillerWords: string[];
  transcribeOptions?: TranscribeOptions;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  effectiveVadConfig: VadConfig;
  projectPath: string | null;
  markEdited: boolean;
}

export interface BatchRunnerSnapshot {
  running: boolean;
  paused: boolean;
  activeWorkers: number;
  items: BatchFileItem[];
}

export interface RenameItemResult {
  item: BatchFileItem;
  oldPath: string;
  newPath: string;
  snapshot: BatchRunnerSnapshot;
}

export type StartupBehavior = 'restore-prompt' | 'clean-canvas';

export interface PersistedItemWorkState {
  sourceFilePath: string;
  vad: VadAnalysisData | null;
  waveform: WaveformData | null;
  transcript: TranscriptData | null;
  manualOverrides: ManualOverride[];
  wordEdits: Record<string, string>;
  fillerWords: string[] | null;
  transcribeOptions: TranscribeOptions | null;
  durationSec: number;
  hasCustomVad: boolean;
  customVadConfig: VadConfig | null;
  projectPath: string | null;
}

export interface PreviousBatchSessionData {
  version: 1;
  savedAt: string;
  projectPath?: string | null;
  config: BatchJobConfig;
  items: BatchFileItem[];
  workStates: Record<string, PersistedItemWorkState>;
}

export interface BatchProjectFileData {
  version: 1;
  kind: 'transcript-trimmer-batch-project';
  projectName: string;
  savedAt: string;
  config: BatchJobConfig;
  items: BatchFileItem[];
  workStates: Record<string, PersistedItemWorkState>;
}

export interface PreviousBatchSessionSummary {
  savedAt: string;
  fileCount: number;
  existingFileCount: number;
  missingFileCount: number;
  totalDuration: number;
  doneCount: number;
  editedCount: number;
  customVadCount: number;
  transcribedCount: number;
  workflowMode: BatchWorkflowMode;
  sampleFileNames: string[];
}

export interface RecentProjectEntry {
  filePath: string;
  projectName: string;
  lastOpenedAt: string;
  fileCount?: number;
}

export const MAX_RECENT_PROJECTS = 15;

export interface AppSettings {
  hasApiKey: boolean;
  apiKeySource: 'stored' | 'env' | 'none';
  ffmpegPath: string | null;
  ffprobePath: string | null;
  isPortable?: boolean;
  dataDir?: string;
  customPresets: VadPreset[];
  defaultFillerWords: string[];
  lastModel: string;
  theme: 'dark' | 'light';
  startupBehavior: StartupBehavior;
  autoAnalyzeVadOnAdd: boolean;
  lastBatchConfig?: Partial<BatchJobConfig>;
  lastSingleExportPrefs?: SingleExportPreferences;
  recentProjects: RecentProjectEntry[];
}

export const SUPPORTED_MEDIA_EXTENSIONS = new Set([
  '.wav',
  '.mp3',
  '.m4a',
  '.flac',
  '.ogg',
  '.aac',
  '.wma',
  '.opus',
  '.aiff',
  '.webm',
  '.mp4',
  '.mkv',
  '.mov',
  '.avi',
  '.wmv',
]);

export const DEFAULT_VAD_CONFIG: VadConfig = {
  startThreshold: 0.5,
  endThreshold: 0.35,
  minSilenceMs: 500,
  minSpeechMs: 180,
  prePadMs: 120,
  postPadMs: 150,
  mergeGapMs: 150,
  crossfadeMs: 15,
  useTranscriptWordGaps: false,
};

export const BUILTIN_VAD_PRESETS: VadPreset[] = [
  {
    id: 'preset-natural',
    name: 'Natural Conversation',
    builtin: true,
    config: { ...DEFAULT_VAD_CONFIG },
  },
  {
    id: 'preset-tight',
    name: 'Tight / Jump-Cut',
    builtin: true,
    config: {
      startThreshold: 0.52,
      endThreshold: 0.38,
      minSilenceMs: 250,
      minSpeechMs: 120,
      prePadMs: 60,
      postPadMs: 80,
      mergeGapMs: 80,
      crossfadeMs: 12,
      useTranscriptWordGaps: true,
    },
  },
  {
    id: 'preset-podcast',
    name: 'Podcast / Relaxed',
    builtin: true,
    config: {
      startThreshold: 0.45,
      endThreshold: 0.3,
      minSilenceMs: 900,
      minSpeechMs: 220,
      prePadMs: 200,
      postPadMs: 250,
      mergeGapMs: 250,
      crossfadeMs: 20,
      useTranscriptWordGaps: false,
    },
  },
  {
    id: 'preset-aggressive',
    name: 'Aggressive Noise Rejection',
    builtin: true,
    config: {
      startThreshold: 0.68,
      endThreshold: 0.5,
      minSilenceMs: 350,
      minSpeechMs: 250,
      prePadMs: 100,
      postPadMs: 120,
      mergeGapMs: 120,
      crossfadeMs: 15,
      useTranscriptWordGaps: false,
    },
  },
];

export const DEFAULT_FILLER_WORDS = [
  'um',
  'uh',
  'er',
  'ah',
  'hmm',
  'hm',
  'mm',
  'uhh',
  'umm',
];

export interface SttLanguageOption {
  code: string;
  label: string;
}

export const SUPPORTED_STT_LANGUAGES: readonly SttLanguageOption[] = [
  { code: 'auto', label: 'Auto-detect' },
  { code: 'en', label: 'English (en)' },
  { code: 'es', label: 'Spanish (es)' },
  { code: 'fr', label: 'French (fr)' },
  { code: 'de', label: 'German (de)' },
  { code: 'pt', label: 'Portuguese (pt)' },
  { code: 'it', label: 'Italian (it)' },
  { code: 'nl', label: 'Dutch (nl)' },
  { code: 'ja', label: 'Japanese (ja)' },
  { code: 'ko', label: 'Korean (ko)' },
  { code: 'zh', label: 'Chinese (zh)' },
  { code: 'hi', label: 'Hindi (hi)' },
];

export interface VadSliderSpec {
  key: keyof Omit<VadConfig, 'useTranscriptWordGaps'>;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

export const VAD_SLIDER_SPECS: readonly VadSliderSpec[] = [
  {
    key: 'startThreshold',
    label: 'Speech Start Threshold',
    hint: 'Silero probability required to start a speech segment',
    min: 0.05,
    max: 0.95,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'endThreshold',
    label: 'Speech End Threshold',
    hint: 'Hysteresis floor below which speech ends (keeps soft endings)',
    min: 0.05,
    max: 0.95,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'minSilenceMs',
    label: 'Min Silence to Trim',
    hint: 'How long a pause must last before it gets cut',
    min: 50,
    max: 4000,
    step: 25,
    format: (v) => `${v} ms`,
  },
  {
    key: 'minSpeechMs',
    label: 'Min Speech Duration',
    hint: 'Ignore brief non-speech blips/clicks shorter than this',
    min: 30,
    max: 1500,
    step: 10,
    format: (v) => `${v} ms`,
  },
  {
    key: 'prePadMs',
    label: 'Pre-Speech Pad',
    hint: 'Buffer kept before speech onset so first consonants stay crisp',
    min: 0,
    max: 800,
    step: 10,
    format: (v) => `${v} ms`,
  },
  {
    key: 'postPadMs',
    label: 'Post-Speech Pad',
    hint: 'Buffer kept after speech ends so trailing syllables ring out',
    min: 0,
    max: 800,
    step: 10,
    format: (v) => `${v} ms`,
  },
  {
    key: 'mergeGapMs',
    label: 'Merge Gap Threshold',
    hint: 'Merge neighboring kept regions separated by less than this',
    min: 0,
    max: 1500,
    step: 10,
    format: (v) => `${v} ms`,
  },
  {
    key: 'crossfadeMs',
    label: 'Splice Crossfade',
    hint: 'Smooth audio crossfade at every cut point to avoid clicks',
    min: 0,
    max: 120,
    step: 1,
    format: (v) => `${v} ms`,
  },
];

export const DEFAULT_BATCH_CONFIG: BatchJobConfig = {
  workflowMode: 'trim-export',
  vadPresetId: 'preset-natural',
  vadConfig: { ...DEFAULT_VAD_CONFIG },
  transcribeEnabled: false,
  transcribeOptions: {
    model: 'openai/whisper-large-v3-turbo',
    language: 'auto',
    diarize: false,
    trimSilenceBeforeTranscribe: false,
  },
  autoCutFillers: true,
  fillerWords: [...DEFAULT_FILLER_WORDS],
  audioFormat: 'mp3',
  bitrateKbps: 192,
  normalizeLoudness: false,
  targetLufs: -16,
  transcriptsOnly: false,
  transcriptTiming: 'retimed',
  exportTranscripts: {
    txt: true,
    srt: true,
    vtt: false,
    json: false,
  },
  alsoSaveTtrim: false,
  outputDir: '',
  preserveSubfolders: true,
  namingPattern: '{name}_trimmed',
  collisionPolicy: 'skip',
  maxWorkers: 2,
  maxRetries: 3,
};
