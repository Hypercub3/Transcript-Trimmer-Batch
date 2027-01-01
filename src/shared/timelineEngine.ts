import {
  BatchCollisionPolicy,
  BatchJobConfig,
  DEFAULT_FILLER_WORDS,
  ExportTranscriptFormats,
  InlineTimelineItem,
  ManualOverride,
  TimeInterval,
  TranscriptData,
  TranscriptExportTiming,
  TranscriptFormatKey,
  VadAnalysisData,
  VadConfig,
  VadPreset,
  WordToken,
} from './types';

export function vadConfigsEqual(a: VadConfig, b: VadConfig): boolean {
  return (
    a.startThreshold === b.startThreshold &&
    a.endThreshold === b.endThreshold &&
    a.minSilenceMs === b.minSilenceMs &&
    a.minSpeechMs === b.minSpeechMs &&
    a.prePadMs === b.prePadMs &&
    a.postPadMs === b.postPadMs &&
    a.mergeGapMs === b.mergeGapMs &&
    a.crossfadeMs === b.crossfadeMs &&
    a.useTranscriptWordGaps === b.useTranscriptWordGaps
  );
}

export function manualOverridesEqual(
  a: readonly ManualOverride[],
  b: readonly ManualOverride[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const oa = a[i];
    const ob = b[i];
    if (
      oa.start !== ob.start ||
      oa.end !== ob.end ||
      oa.action !== ob.action ||
      oa.reason !== ob.reason
    ) {
      return false;
    }
  }
  return true;
}

export function wordEditsEqual(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export function stringArraysEqual(
  a: readonly string[],
  b: readonly string[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface EditorEditableState {
  hasCustomVad: boolean;
  vadConfig: VadConfig;
  manualOverrides: readonly ManualOverride[];
  wordEdits: Readonly<Record<string, string>>;
}

export function hasCustomEditorEdits(state: {
  hasCustomVad: boolean;
  manualOverrides: readonly ManualOverride[];
  wordEdits: Readonly<Record<string, string>>;
}): boolean {
  return (
    state.hasCustomVad ||
    state.manualOverrides.length > 0 ||
    Object.keys(state.wordEdits).length > 0
  );
}

export function editorStatesEqual(
  a: EditorEditableState,
  b: EditorEditableState
): boolean {
  if (a.hasCustomVad !== b.hasCustomVad) return false;
  if (a.hasCustomVad && !vadConfigsEqual(a.vadConfig, b.vadConfig)) return false;
  if (!manualOverridesEqual(a.manualOverrides, b.manualOverrides)) return false;
  if (!wordEditsEqual(a.wordEdits, b.wordEdits)) return false;
  return true;
}

const EPSILON = 0.001; // 1 ms

export function normalizeIntervals(
  intervals: TimeInterval[],
  totalDuration: number,
  mergeToleranceSec = EPSILON,
  minLenSec = 0.005
): TimeInterval[] {
  if (intervals.length === 0 || totalDuration <= 0) return [];

  const clamped: TimeInterval[] = [];
  for (const iv of intervals) {
    const s = Math.max(0, Math.min(totalDuration, iv.start));
    const e = Math.max(0, Math.min(totalDuration, iv.end));
    if (e - s > EPSILON) {
      clamped.push({ start: s, end: e });
    }
  }
  if (clamped.length === 0) return [];

  clamped.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: TimeInterval[] = [{ ...clamped[0] }];
  for (let i = 1; i < clamped.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = clamped[i];
    if (curr.start <= prev.end + mergeToleranceSec) {
      if (curr.end > prev.end) {
        prev.end = curr.end;
      }
    } else {
      merged.push({ ...curr });
    }
  }

  return merged.filter((iv) => iv.end - iv.start >= minLenSec);
}

export function unionInterval(
  intervals: TimeInterval[],
  add: TimeInterval,
  totalDuration: number
): TimeInterval[] {
  return normalizeIntervals([...intervals, add], totalDuration);
}

export function subtractInterval(
  intervals: TimeInterval[],
  cut: TimeInterval,
  totalDuration: number
): TimeInterval[] {
  if (cut.end <= cut.start + EPSILON) return intervals;
  const out: TimeInterval[] = [];
  for (const iv of intervals) {
    if (iv.end <= cut.start + EPSILON || iv.start >= cut.end - EPSILON) {
      out.push(iv);
    } else {
      if (iv.start < cut.start - EPSILON) {
        out.push({ start: iv.start, end: cut.start });
      }
      if (iv.end > cut.end + EPSILON) {
        out.push({ start: cut.end, end: iv.end });
      }
    }
  }
  return normalizeIntervals(out, totalDuration);
}

/**
 * Invert kept intervals into cut intervals covering [0, totalDuration].
 */
export function invertIntervals(
  kept: TimeInterval[],
  totalDuration: number
): TimeInterval[] {
  if (totalDuration <= 0) return [];
  const norm = normalizeIntervals(kept, totalDuration);
  if (norm.length === 0) return [{ start: 0, end: totalDuration }];

  const cuts: TimeInterval[] = [];
  let cursor = 0;
  for (const iv of norm) {
    if (iv.start - cursor > 0.005) {
      cuts.push({ start: cursor, end: iv.start });
    }
    cursor = iv.end;
  }
  if (totalDuration - cursor > 0.005) {
    cuts.push({ start: cursor, end: totalDuration });
  }
  return cuts;
}

export function computeVadKeptIntervals(
  vad: VadAnalysisData | null,
  config: VadConfig
): TimeInterval[] {
  if (!vad || vad.probabilities.length === 0 || vad.totalDuration <= 0) {
    return vad && vad.totalDuration > 0
      ? [{ start: 0, end: vad.totalDuration }]
      : [];
  }

  const probs = vad.probabilities;
  const hopSec = vad.hopSec;
  const totalDuration = vad.totalDuration;

  const startThresh = Math.max(0.01, Math.min(0.99, config.startThreshold));
  const endThresh = Math.max(0.01, Math.min(startThresh, config.endThreshold));
  const minSilenceSec = Math.max(0, config.minSilenceMs) / 1000;
  const minSpeechSec = Math.max(0, config.minSpeechMs) / 1000;
  const prePadSec = Math.max(0, config.prePadMs) / 1000;
  const postPadSec = Math.max(0, config.postPadMs) / 1000;
  const mergeGapSec = Math.max(0, config.mergeGapMs) / 1000;

  const rawSpeech: TimeInterval[] = [];
  let inSpeech = false;
  let speechStart = 0;
  let silenceStart: number | null = null;

  for (let i = 0; i < probs.length; i++) {
    const p = probs[i];
    const frameStart = i * hopSec;
    const frameEnd = Math.min(totalDuration, (i + 1) * hopSec);

    if (!inSpeech) {
      if (p >= startThresh) {
        inSpeech = true;
        speechStart = frameStart;
        silenceStart = null;
      }
    } else {
      if (p >= endThresh) {
        silenceStart = null;
      } else {
        if (silenceStart === null) {
          silenceStart = frameStart;
        }
        if (frameEnd - silenceStart >= minSilenceSec) {
          rawSpeech.push({ start: speechStart, end: silenceStart });
          inSpeech = false;
          silenceStart = null;
        }
      }
    }
  }

  if (inSpeech) {
    const endPos = silenceStart !== null ? silenceStart : totalDuration;
    rawSpeech.push({ start: speechStart, end: endPos });
  }

  const filtered = rawSpeech.filter((seg) => seg.end - seg.start >= minSpeechSec);
  const padded = filtered.map((seg) => ({
    start: Math.max(0, seg.start - prePadSec),
    end: Math.min(totalDuration, seg.end + postPadSec),
  }));

  return normalizeIntervals(padded, totalDuration, mergeGapSec, 0.01);
}

export function computeTranscriptWordGapCuts(
  words: WordToken[],
  config: VadConfig,
  totalDuration: number
): TimeInterval[] {
  if (!config.useTranscriptWordGaps || words.length === 0) return [];

  const minSilenceSec = Math.max(0, config.minSilenceMs) / 1000;
  const prePadSec = Math.max(0, config.prePadMs) / 1000;
  const postPadSec = Math.max(0, config.postPadMs) / 1000;

  const cuts: TimeInterval[] = [];

  const firstStart = words[0].start;
  if (firstStart >= minSilenceSec) {
    const cutEnd = Math.max(0, firstStart - prePadSec);
    if (cutEnd > 0.02) {
      cuts.push({ start: 0, end: cutEnd });
    }
  }

  for (let i = 0; i < words.length - 1; i++) {
    const prevEnd = words[i].end;
    const nextStart = words[i + 1].start;
    const gap = nextStart - prevEnd;
    if (gap >= minSilenceSec) {
      const cutStart = prevEnd + postPadSec;
      const cutEnd = nextStart - prePadSec;
      if (cutEnd - cutStart > 0.02) {
        cuts.push({ start: cutStart, end: cutEnd });
      }
    }
  }

  const lastEnd = words[words.length - 1].end;
  if (totalDuration - lastEnd >= minSilenceSec) {
    const cutStart = Math.min(totalDuration, lastEnd + postPadSec);
    if (totalDuration - cutStart > 0.02) {
      cuts.push({ start: cutStart, end: totalDuration });
    }
  }

  return normalizeIntervals(cuts, totalDuration);
}

export function normalizeWordForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '')
    .trim();
}

/**
 * Find indices of all transcript words matching any single-word filler or multi-word
 * filler phrase (e.g. "um", "you know"). Shared by both Batch mode and the Interactive Editor.
 */
export function findFillerWordIndices(
  words: readonly WordToken[],
  fillerWords: readonly string[]
): Set<number> {
  const matchedIndices = new Set<number>();
  if (words.length === 0 || fillerWords.length === 0) {
    return matchedIndices;
  }

  const singleFillers = new Set<string>();
  const phraseFillers: string[][] = [];

  for (const raw of fillerWords) {
    const tokens = raw
      .split(/\s+/)
      .map((t) => normalizeWordForMatch(t))
      .filter(Boolean);
    if (tokens.length === 1) {
      singleFillers.add(tokens[0]);
    } else if (tokens.length > 1) {
      phraseFillers.push(tokens);
    }
  }

  const normalizedWords = words.map((w) => normalizeWordForMatch(w.editedText ?? w.text));

  for (let i = 0; i < normalizedWords.length; i++) {
    const norm = normalizedWords[i];
    if (!norm) continue;
    if (singleFillers.has(norm)) {
      matchedIndices.add(i);
      continue;
    }
    for (const phrase of phraseFillers) {
      if (i + phrase.length <= normalizedWords.length) {
        let allMatch = true;
        for (let k = 0; k < phrase.length; k++) {
          if (normalizedWords[i + k] !== phrase[k]) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          for (let k = 0; k < phrase.length; k++) {
            matchedIndices.add(i + k);
          }
        }
      }
    }
  }

  return matchedIndices;
}

/**
 * Match transcript words against a filler-word list (supports single words and multi-word phrases
 * like "you know") and produce padded manual cut overrides identical to the interactive editor.
 */
export function buildFillerWordOverrides(
  words: WordToken[],
  fillerWords: string[],
  totalDuration: number
): { overrides: ManualOverride[]; matchedWordCount: number } {
  if (words.length === 0 || fillerWords.length === 0 || totalDuration <= 0) {
    return { overrides: [], matchedWordCount: 0 };
  }

  const matchedIndices = findFillerWordIndices(words, fillerWords);

  if (matchedIndices.size === 0) {
    return { overrides: [], matchedWordCount: 0 };
  }

  const sortedMatched = [...matchedIndices]
    .sort((a, b) => a - b)
    .map((idx) => words[idx])
    .sort((a, b) => a.start - b.start);

  const overrides: ManualOverride[] = sortedMatched.map((w, idx) => ({
    id: `filler-${idx}-${Math.round(w.start * 1000)}`,
    start: Math.max(0, w.start - 0.015),
    end: Math.min(totalDuration, w.end + 0.015),
    action: 'cut',
    reason: 'filler',
  }));

  return { overrides, matchedWordCount: sortedMatched.length };
}

/**
 * Build manual cut overrides for a set of transcript words.
 * For manual word selections (`reason === 'word'`), bridges across any pause between
 * consecutive selected words as long as there is no unselected word strictly between
 * them in `allWords` (preventing un-cut pause slivers inside a deleted span).
 */
export function buildWordCutOverrides(
  targetWords: readonly WordToken[],
  allWords: readonly WordToken[],
  totalDuration: number,
  reason: 'word' | 'search' | 'filler' = 'word',
  makeId: (index: number, startSec: number) => string = (idx, s) =>
    `${reason}-${idx}-${Math.round(s * 1000)}`
): ManualOverride[] {
  if (targetWords.length === 0 || totalDuration <= 0) return [];

  const sorted = [...targetWords].sort((a, b) => a.start - b.start || a.end - b.end);
  const indexById = new Map<string, number>();
  for (let i = 0; i < allWords.length; i++) {
    indexById.set(allWords[i].id, i);
  }

  const groups: ManualOverride[] = [];
  let curStart = sorted[0].start;
  let curEnd = sorted[0].end;
  let prevIdx = indexById.get(sorted[0].id);

  for (let i = 1; i < sorted.length; i++) {
    const w = sorted[i];
    const currIdx = indexById.get(w.id);
    const isContiguousInTranscript =
      reason === 'word' &&
      prevIdx !== undefined &&
      currIdx !== undefined &&
      currIdx === prevIdx + 1;
    const isCloseWordGap = reason === 'word' && w.start - curEnd <= 0.35;
    const isTouching = w.start - curEnd <= 0.03;

    if (isContiguousInTranscript || isCloseWordGap || isTouching) {
      curEnd = Math.max(curEnd, w.end);
    } else {
      groups.push({
        id: makeId(groups.length, curStart),
        start: Math.max(0, curStart - 0.015),
        end: Math.min(totalDuration, curEnd + 0.015),
        action: 'cut',
        reason,
      });
      curStart = w.start;
      curEnd = w.end;
    }
    prevIdx = currIdx;
  }

  groups.push({
    id: makeId(groups.length, curStart),
    start: Math.max(0, curStart - 0.015),
    end: Math.min(totalDuration, curEnd + 0.015),
    action: 'cut',
    reason,
  });

  return groups;
}

const CUT_ADJACENCY_TOLERANCE_SEC = 0.025;
const MIN_CUT_REMNANT_SEC = 0.05;

function intervalTouchesAny(iv: TimeInterval, cuts: readonly TimeInterval[]): boolean {
  for (const c of cuts) {
    if (
      Math.abs(iv.end - c.start) <= CUT_ADJACENCY_TOLERANCE_SEC ||
      Math.abs(iv.start - c.end) <= CUT_ADJACENCY_TOLERANCE_SEC
    ) {
      return true;
    }
  }
  return false;
}

export function computeEffectiveKeptIntervals(
  totalDuration: number,
  vad: VadAnalysisData | null,
  config: VadConfig,
  manualOverrides: ManualOverride[],
  words: WordToken[] = []
): TimeInterval[] {
  if (totalDuration <= 0) return [];

  let kept: TimeInterval[] = vad
    ? computeVadKeptIntervals(vad, config)
    : [{ start: 0, end: totalDuration }];

  if (config.useTranscriptWordGaps && words.length > 0) {
    const wordGapCuts = computeTranscriptWordGapCuts(words, config, totalDuration);
    for (const cut of wordGapCuts) {
      kept = subtractInterval(kept, cut, totalDuration);
    }
  }

  let explicitKeeps: TimeInterval[] = [];
  let textCutIntervals: TimeInterval[] = [];
  let otherCutIntervals: TimeInterval[] = [];

  for (const ov of manualOverrides) {
    const iv = { start: ov.start, end: ov.end };
    if (ov.action === 'keep') {
      kept = unionInterval(kept, iv, totalDuration);
      explicitKeeps = unionInterval(explicitKeeps, iv, totalDuration);
      textCutIntervals = subtractInterval(textCutIntervals, iv, totalDuration);
      otherCutIntervals = subtractInterval(otherCutIntervals, iv, totalDuration);
    } else {
      kept = subtractInterval(kept, iv, totalDuration);
      explicitKeeps = subtractInterval(explicitKeeps, iv, totalDuration);
      if (TEXT_DELETE_REASONS.has(ov.reason)) {
        textCutIntervals = unionInterval(textCutIntervals, iv, totalDuration);
      } else {
        otherCutIntervals = unionInterval(otherCutIntervals, iv, totalDuration);
      }
    }
  }

  const normalized = normalizeIntervals(kept, totalDuration, 0.002, 0.01);
  if (normalized.length === 0 || (textCutIntervals.length === 0 && otherCutIntervals.length === 0)) {
    return normalized;
  }

  // Prune orphan audio slivers left behind at cut boundaries (e.g., VAD pre/post padding
  // or short wordless gaps adjacent to deleted words) that otherwise sound like clicks/clips.
  const prePadSec = Math.max(0, config.prePadMs) / 1000;
  const postPadSec = Math.max(0, config.postPadMs) / 1000;
  const minSilenceSec = Math.max(0, config.minSilenceMs) / 1000;
  const minSpeechSec = Math.max(0, config.minSpeechMs) / 1000;
  const maxTextOrphanSec = Math.max(minSilenceSec, prePadSec + postPadSec, minSpeechSec) + 0.35;

  const survivingWords =
    words.length > 0
      ? words.filter((w) => getIntervalCutRatio(w.start, w.end, normalized) < 0.5)
      : [];

  return normalized.filter((iv) => {
    if (explicitKeeps.length > 0 && getIntervalOverlapRatio(iv.start, iv.end, explicitKeeps) > 0.01) {
      return true;
    }

    const touchesTextCut = textCutIntervals.length > 0 && intervalTouchesAny(iv, textCutIntervals);
    const touchesOtherCut = otherCutIntervals.length > 0 && intervalTouchesAny(iv, otherCutIntervals);
    if (!touchesTextCut && !touchesOtherCut) {
      return true;
    }

    const containsSurvivingWord =
      survivingWords.length > 0 &&
      survivingWords.some((w) => Math.min(iv.end, w.end) - Math.max(iv.start, w.start) > EPSILON);
    if (containsSurvivingWord) {
      return true;
    }

    const len = iv.end - iv.start;
    if (touchesTextCut && words.length > 0 && len <= maxTextOrphanSec) {
      return false;
    }
    if (len < MIN_CUT_REMNANT_SEC) {
      return false;
    }
    return true;
  });
}

export function getIntervalOverlapRatio(
  start: number,
  end: number,
  intervals: TimeInterval[]
): number {
  const len = end - start;
  if (len <= EPSILON) {
    const mid = (start + end) / 2;
    for (const iv of intervals) {
      if (mid >= iv.start - EPSILON && mid <= iv.end + EPSILON) return 1;
    }
    return 0;
  }

  let overlap = 0;
  for (const iv of intervals) {
    if (iv.end <= start) continue;
    if (iv.start >= end) break;
    const os = Math.max(start, iv.start);
    const oe = Math.min(end, iv.end);
    if (oe > os) overlap += oe - os;
  }

  return Math.max(0, Math.min(1, overlap / len));
}

export function getIntervalCutRatio(
  start: number,
  end: number,
  keptIntervals: TimeInterval[]
): number {
  return Math.max(0, Math.min(1, 1 - getIntervalOverlapRatio(start, end, keptIntervals)));
}

const TEXT_DELETE_REASONS = new Set<ManualOverride['reason']>(['word', 'search', 'filler']);

export function computeManuallyDeletedTextIntervals(
  totalDuration: number,
  manualOverrides: ManualOverride[]
): TimeInterval[] {
  if (totalDuration <= 0 || manualOverrides.length === 0) return [];

  let deleted: TimeInterval[] = [];
  for (const ov of manualOverrides) {
    if (ov.action === 'cut' && TEXT_DELETE_REASONS.has(ov.reason)) {
      deleted = unionInterval(deleted, { start: ov.start, end: ov.end }, totalDuration);
    } else if (ov.action === 'keep') {
      deleted = subtractInterval(deleted, { start: ov.start, end: ov.end }, totalDuration);
    }
  }

  return normalizeIntervals(deleted, totalDuration, 0.002, 0.01);
}

export function buildInlineTimelineItems(
  words: WordToken[],
  keptIntervals: TimeInterval[],
  totalDuration: number,
  minBadgeGapSec = 0.25
): InlineTimelineItem[] {
  const items: InlineTimelineItem[] = [];
  if (words.length === 0) return items;

  const pushGapIfNotable = (start: number, end: number, indexKey: string) => {
    const dur = end - start;
    if (dur < 0.08) return;
    const cutRatio = getIntervalCutRatio(start, end, keptIntervals);
    const isCut = cutRatio >= 0.45;
    if (isCut || dur >= minBadgeGapSec) {
      items.push({
        type: 'gap',
        id: `gap-${indexKey}`,
        start,
        end,
        duration: dur,
        isCut,
      });
    }
  };

  pushGapIfNotable(0, words[0].start, 'lead');

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const cutRatio = getIntervalCutRatio(w.start, w.end, keptIntervals);
    items.push({
      type: 'word',
      word: w,
      isCut: cutRatio >= 0.5,
      cutRatio,
    });

    if (i < words.length - 1) {
      const next = words[i + 1];
      if (next.start > w.end + 0.05) {
        pushGapIfNotable(w.end, next.start, `${i}`);
      }
    }
  }

  pushGapIfNotable(words[words.length - 1].end, totalDuration, 'trail');
  return items;
}

export function findNextKeptTime(
  origTime: number,
  keptIntervals: TimeInterval[]
): number | null {
  for (const iv of keptIntervals) {
    if (origTime < iv.start) {
      return iv.start;
    }
    if (origTime >= iv.start && origTime < iv.end - 0.005) {
      return origTime;
    }
  }
  return null;
}

export function effectiveCrossfadeSec(
  segA: TimeInterval,
  segB: TimeInterval,
  requestedCrossfadeSec: number
): number {
  if (requestedCrossfadeSec <= 0) return 0;
  const lenA = segA.end - segA.start;
  const lenB = segB.end - segB.start;
  return Math.max(0, Math.min(requestedCrossfadeSec, lenA * 0.4, lenB * 0.4));
}

export function computeTrimmedDuration(
  keptIntervals: TimeInterval[],
  crossfadeSec = 0
): number {
  if (keptIntervals.length === 0) return 0;
  let total = keptIntervals[0].end - keptIntervals[0].start;
  for (let i = 1; i < keptIntervals.length; i++) {
    const cf = effectiveCrossfadeSec(keptIntervals[i - 1], keptIntervals[i], crossfadeSec);
    total += keptIntervals[i].end - keptIntervals[i].start - cf;
  }
  return Math.max(0, total);
}

export function mapOriginalToTrimmedTime(
  origTime: number,
  keptIntervals: TimeInterval[],
  crossfadeSec = 0
): number {
  if (keptIntervals.length === 0) return 0;
  let acc = 0;

  for (let i = 0; i < keptIntervals.length; i++) {
    const iv = keptIntervals[i];
    const cf = i > 0 ? effectiveCrossfadeSec(keptIntervals[i - 1], iv, crossfadeSec) : 0;
    const segStartTrimmed = acc - cf;

    if (origTime < iv.start) {
      return Math.max(0, segStartTrimmed);
    }
    if (origTime <= iv.end) {
      return Math.max(0, segStartTrimmed + (origTime - iv.start));
    }
    acc = segStartTrimmed + (iv.end - iv.start);
  }

  return Math.max(0, acc);
}

export interface RetimedWord {
  id: string;
  text: string;
  start: number;
  end: number;
  originalStart: number;
  originalEnd: number;
  speaker?: string;
}

export interface RetimedCue {
  index: number;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words: RetimedWord[];
}

export function getEnabledTranscriptFormats(
  formats: ExportTranscriptFormats
): TranscriptFormatKey[] {
  const out: TranscriptFormatKey[] = [];
  if (formats.txt) out.push('txt');
  if (formats.srt) out.push('srt');
  if (formats.vtt) out.push('vtt');
  if (formats.json) out.push('json');
  return out;
}

export function computeRetimedWords(
  words: WordToken[],
  keptIntervals: TimeInterval[],
  crossfadeSec = 0
): RetimedWord[] {
  const out: RetimedWord[] = [];
  for (const w of words) {
    const cutRatio = getIntervalCutRatio(w.start, w.end, keptIntervals);
    if (cutRatio >= 0.5) continue;

    const newStart = mapOriginalToTrimmedTime(w.start, keptIntervals, crossfadeSec);
    const newEnd = Math.max(
      newStart + 0.02,
      mapOriginalToTrimmedTime(w.end, keptIntervals, crossfadeSec)
    );
    out.push({
      id: w.id,
      text: (w.editedText ?? w.text).trim(),
      start: Number(newStart.toFixed(3)),
      end: Number(newEnd.toFixed(3)),
      originalStart: w.start,
      originalEnd: w.end,
      speaker: w.speaker,
    });
  }
  return out;
}

/**
 * Prepare transcript words for export under either:
 * - `'retimed'` (default): excludes cut words and maps timestamps onto the trimmed timeline.
 * - `'original'`: keeps all words (optionally filtered to `selectionRange`) with typo fixes
 *   applied and original source timestamps preserved.
 */
export function computeTranscriptWordsForExport(
  words: WordToken[],
  keptIntervals: TimeInterval[],
  crossfadeSec = 0,
  timing: TranscriptExportTiming = 'retimed',
  selectionRange?: TimeInterval
): RetimedWord[] {
  if (timing === 'original') {
    const sourceWords = selectionRange ? getWordsInTimeRange(words, selectionRange) : words;
    const out: RetimedWord[] = [];
    for (const w of sourceWords) {
      const text = (w.editedText ?? w.text).trim();
      if (!text) continue;
      const start = Math.max(0, w.start);
      const end = Math.max(start + 0.02, w.end);
      out.push({
        id: w.id,
        text,
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
        originalStart: w.start,
        originalEnd: w.end,
        speaker: w.speaker,
      });
    }
    return out;
  }

  return computeRetimedWords(words, keptIntervals, crossfadeSec);
}

export function buildRetimedCues(
  retimedWords: RetimedWord[],
  maxCharsPerCue = 72,
  maxDurationSec = 5.5
): RetimedCue[] {
  if (retimedWords.length === 0) return [];
  const cues: RetimedCue[] = [];
  let bucket: RetimedWord[] = [];
  let charCount = 0;

  const flush = () => {
    if (bucket.length === 0) return;
    cues.push({
      index: cues.length + 1,
      start: bucket[0].start,
      end: bucket[bucket.length - 1].end,
      text: bucket.map((w) => w.text).join(' '),
      speaker: bucket[0].speaker,
      words: bucket,
    });
    bucket = [];
    charCount = 0;
  };

  for (const w of retimedWords) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const speakerChanged = w.speaker !== prev.speaker;
      const pauseBreak = w.start - prev.end > 0.9;
      const tooLong = charCount + w.text.length + 1 > maxCharsPerCue;
      const tooSlow = w.end - bucket[0].start > maxDurationSec;
      const prevEndedSentence = /[.!?]$/.test(prev.text) && bucket.length >= 4;

      if (speakerChanged || pauseBreak || tooLong || tooSlow || prevEndedSentence) {
        flush();
      }
    }
    bucket.push(w);
    charCount += w.text.length + 1;
  }
  flush();
  return cues;
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n: number): string {
  return String(Math.floor(n)).padStart(3, '0');
}

export function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(Math.min(999, ms))}`;
}

export function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

export function formatClockTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped - Math.floor(clamped)) * 10);
  if (h > 0) {
    return `${h}:${pad2(m)}:${pad2(s)}.${tenths}`;
  }
  return `${pad2(m)}:${pad2(s)}.${tenths}`;
}

export function formatDurationHuman(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${pad2(m)}m`;
  if (m > 0) return `${m}m ${pad2(r)}s`;
  return `${r}s`;
}

export function generateRetimedTxt(retimedWords: RetimedWord[]): string {
  if (retimedWords.length === 0) return '';
  const paragraphs: string[] = [];
  let currentSpeaker = retimedWords[0].speaker;
  let currentWords: string[] = [];

  for (let i = 0; i < retimedWords.length; i++) {
    const w = retimedWords[i];
    const prev = i > 0 ? retimedWords[i - 1] : null;
    const speakerChanged = w.speaker !== currentSpeaker;
    const longPause = prev ? w.start - prev.end > 2.0 : false;

    if (currentWords.length > 0 && (speakerChanged || longPause)) {
      const prefix = currentSpeaker ? `${currentSpeaker}: ` : '';
      paragraphs.push(`${prefix}${currentWords.join(' ')}`);
      currentWords = [];
      currentSpeaker = w.speaker;
    }
    currentWords.push(w.text);
  }

  if (currentWords.length > 0) {
    const prefix = currentSpeaker ? `${currentSpeaker}: ` : '';
    paragraphs.push(`${prefix}${currentWords.join(' ')}`);
  }

  return paragraphs.join('\n\n') + '\n';
}

export function generateRetimedSrt(retimedWords: RetimedWord[]): string {
  const cues = buildRetimedCues(retimedWords);
  return (
    cues
      .map((c) => {
        const line = c.speaker ? `[${c.speaker}] ${c.text}` : c.text;
        return `${c.index}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${line}`;
      })
      .join('\n\n') + '\n'
  );
}

export function generateRetimedVtt(retimedWords: RetimedWord[]): string {
  const cues = buildRetimedCues(retimedWords);
  const body = cues
    .map((c) => {
      const line = c.speaker ? `<v ${c.speaker}>${c.text}</v>` : c.text;
      return `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${line}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

export function generateRetimedJson(
  transcript: TranscriptData | null,
  retimedWords: RetimedWord[],
  keptIntervals: TimeInterval[],
  crossfadeSec: number,
  timing: TranscriptExportTiming = 'retimed'
): string {
  const payload = {
    model: transcript?.model ?? null,
    language: transcript?.language ?? null,
    diarized: transcript?.diarized ?? false,
    ...(timing === 'original' ? { timing: 'original' as const } : {}),
    trimmedDuration: Number(computeTrimmedDuration(keptIntervals, crossfadeSec).toFixed(3)),
    keptIntervals,
    text: retimedWords.map((w) => w.text).join(' '),
    words: retimedWords,
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function formatBatchOutputFileName(
  baseName: string,
  namingPattern: string,
  extension: string
): string {
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  const cleanPattern = (namingPattern || '{name}_trimmed').trim() || '{name}_trimmed';
  const renderedBase = cleanPattern.includes('{name}')
    ? cleanPattern.replace(/\{name\}/g, baseName)
    : `${baseName}_${cleanPattern}`;
  return `${renderedBase}${ext}`;
}

/**
 * Compute target output file path for a batch item, supporting `{name}` naming patterns,
 * optional subfolder preservation, and skip/overwrite/suffix collision policies.
 */
export function resolveBatchOutputPath(params: {
  outputRootDir: string;
  sourceDir: string;
  relativeDir: string;
  baseName: string;
  extension: string;
  namingPattern: string;
  preserveSubfolders: boolean;
  collisionPolicy: BatchCollisionPolicy;
  existsSync: (p: string) => boolean;
  joinPath: (...parts: string[]) => string;
}): { targetPath: string; skipped: boolean } {
  const ext = params.extension.startsWith('.') ? params.extension : `.${params.extension}`;
  const fileName = formatBatchOutputFileName(params.baseName, params.namingPattern, ext);
  const renderedBase = fileName.slice(0, fileName.length - ext.length);

  const root = params.outputRootDir.trim() || params.sourceDir;
  const targetDir =
    params.preserveSubfolders && params.relativeDir
      ? params.joinPath(root, params.relativeDir)
      : root;

  const initialPath = params.joinPath(targetDir, fileName);

  if (!params.existsSync(initialPath) || params.collisionPolicy === 'overwrite') {
    return { targetPath: initialPath, skipped: false };
  }

  if (params.collisionPolicy === 'skip') {
    return { targetPath: initialPath, skipped: true };
  }

  // Auto-suffix (_1, _2, ...)
  for (let i = 1; i < 10000; i++) {
    const candidate = params.joinPath(targetDir, `${renderedBase}_${i}${ext}`);
    if (!params.existsSync(candidate)) {
      return { targetPath: candidate, skipped: false };
    }
  }

  return {
    targetPath: params.joinPath(targetDir, `${renderedBase}_${Date.now()}${ext}`),
    skipped: false,
  };
}

/**
 * Resolve target output file paths for transcript-only batch exports across one or more
 * enabled transcript extensions (.txt, .srt, .vtt, .json) while keeping multi-format
 * filenames aligned under skip, overwrite, and auto-suffix collision policies.
 */
export function resolveBatchTranscriptOutputPaths(params: {
  outputRootDir: string;
  sourceDir: string;
  relativeDir: string;
  baseName: string;
  formats: ExportTranscriptFormats;
  namingPattern: string;
  preserveSubfolders: boolean;
  collisionPolicy: BatchCollisionPolicy;
  existsSync: (p: string) => boolean;
  joinPath: (...parts: string[]) => string;
}): {
  basePath: string;
  targetPaths: Partial<Record<TranscriptFormatKey, string>>;
  existingPaths: string[];
  skipped: boolean;
} {
  const enabled = getEnabledTranscriptFormats(params.formats);
  const root = params.outputRootDir.trim() || params.sourceDir;
  const targetDir =
    params.preserveSubfolders && params.relativeDir
      ? params.joinPath(root, params.relativeDir)
      : root;

  const placeholderFile = formatBatchOutputFileName(params.baseName, params.namingPattern, '.txt');
  const renderedBase = placeholderFile.slice(0, placeholderFile.length - 4);
  const initialBasePath = params.joinPath(targetDir, renderedBase);

  if (enabled.length === 0) {
    return { basePath: initialBasePath, targetPaths: {}, existingPaths: [], skipped: false };
  }

  const buildPathsForBase = (base: string): Partial<Record<TranscriptFormatKey, string>> => {
    const out: Partial<Record<TranscriptFormatKey, string>> = {};
    for (const fmt of enabled) {
      out[fmt] = `${base}.${fmt}`;
    }
    return out;
  };

  if (params.collisionPolicy === 'overwrite') {
    return {
      basePath: initialBasePath,
      targetPaths: buildPathsForBase(initialBasePath),
      existingPaths: [],
      skipped: false,
    };
  }

  if (params.collisionPolicy === 'skip') {
    const targetPaths: Partial<Record<TranscriptFormatKey, string>> = {};
    const existingPaths: string[] = [];
    for (const fmt of enabled) {
      const candidate = `${initialBasePath}.${fmt}`;
      if (params.existsSync(candidate)) {
        existingPaths.push(candidate);
      } else {
        targetPaths[fmt] = candidate;
      }
    }
    const skipped = Object.keys(targetPaths).length === 0;
    return {
      basePath: initialBasePath,
      targetPaths,
      existingPaths,
      skipped,
    };
  }

  // Auto-suffix (_1, _2, ...): find the first base where none of the enabled formats collide
  const initialCollides = enabled.some((fmt) => params.existsSync(`${initialBasePath}.${fmt}`));
  if (!initialCollides) {
    return {
      basePath: initialBasePath,
      targetPaths: buildPathsForBase(initialBasePath),
      existingPaths: [],
      skipped: false,
    };
  }

  for (let i = 1; i < 10000; i++) {
    const candidateBase = params.joinPath(targetDir, `${renderedBase}_${i}`);
    const collides = enabled.some((fmt) => params.existsSync(`${candidateBase}.${fmt}`));
    if (!collides) {
      return {
        basePath: candidateBase,
        targetPaths: buildPathsForBase(candidateBase),
        existingPaths: [],
        skipped: false,
      };
    }
  }

  const fallbackBase = params.joinPath(targetDir, `${renderedBase}_${Date.now()}`);
  return {
    basePath: fallbackBase,
    targetPaths: buildPathsForBase(fallbackBase),
    existingPaths: [],
    skipped: false,
  };
}

/**
 * Generate a copyable PowerShell CLI invocation synced with the GUI's current batch config.
 */
export function buildCliCommandPreview(
  config: BatchJobConfig,
  sampleInputDir = 'C:\\Recordings',
  customPresets: readonly VadPreset[] = []
): string {
  const isCustomVad = !config.vadPresetId || config.vadPresetId === 'custom';
  const matchedCustomPreset = customPresets.find((p) => p.id === config.vadPresetId);
  const presetSlug = matchedCustomPreset
    ? matchedCustomPreset.name
    : config.vadPresetId.replace(/^preset-/, '') || 'natural';
  const lines: string[] = [
    `& ".\\Transcript Trimmer Batch.exe" --batch`,
    `  --input "${sampleInputDir}"`,
  ];

  if (config.outputDir.trim()) {
    lines.push(`  --output "${config.outputDir.trim()}"`);
  }

  lines.push(`  --mode ${config.workflowMode}`);

  if (config.workflowMode !== 'export-ttrim') {
    if (isCustomVad) {
      const v = config.vadConfig;
      lines.push(
        `  --start-threshold ${v.startThreshold.toFixed(2)} --end-threshold ${v.endThreshold.toFixed(2)} --min-silence ${v.minSilenceMs} --min-speech ${v.minSpeechMs}`
      );
      lines.push(
        `  --pre-pad ${v.prePadMs} --post-pad ${v.postPadMs} --merge-gap ${v.mergeGapMs} --crossfade ${v.crossfadeMs}`
      );
    } else {
      const formattedPreset = /\s/.test(presetSlug) ? `"${presetSlug}"` : presetSlug;
      lines.push(`  --vad-preset ${formattedPreset}`);
    }
    if (config.vadConfig.useTranscriptWordGaps && config.transcribeEnabled) {
      lines.push(`  --trim-word-gaps`);
    }
  }

  if (config.transcribeEnabled && config.workflowMode !== 'export-ttrim') {
    lines.push(`  --transcribe --model "${config.transcribeOptions.model}"`);
    if (config.transcribeOptions.language && config.transcribeOptions.language !== 'auto') {
      lines.push(`  --language ${config.transcribeOptions.language}`);
    }
    if (config.transcribeOptions.diarize) {
      lines.push(`  --diarize`);
    }
    if (config.transcribeOptions.trimSilenceBeforeTranscribe) {
      lines.push(`  --trim-before-transcribe`);
    }
    if (config.autoCutFillers) {
      lines.push(`  --cut-fillers`);
      const normalizedCur = config.fillerWords.map((w) => w.trim().toLowerCase()).filter(Boolean);
      const normalizedDef = DEFAULT_FILLER_WORDS.map((w) => w.toLowerCase());
      if (
        normalizedCur.length > 0 &&
        (normalizedCur.length !== normalizedDef.length ||
          normalizedCur.some((w, idx) => w !== normalizedDef[idx]))
      ) {
        lines.push(`  --fillers "${normalizedCur.join(',')}"`);
      }
    } else {
      lines.push(`  --no-cut-fillers`);
    }
  }

  if (config.workflowMode !== 'prep-ttrim') {
    if (config.transcriptsOnly) {
      lines.push(`  --transcripts-only`);
      if (config.transcriptTiming === 'original') {
        lines.push(`  --transcript-timing original`);
      }
    } else {
      const fmtParts = [`--format ${config.audioFormat}`];
      if (config.audioFormat === 'mp3' || config.audioFormat === 'm4a' || config.audioFormat === 'ogg') {
        fmtParts.push(`--bitrate ${config.bitrateKbps}`);
      }
      if (config.normalizeLoudness) {
        fmtParts.push(`--lufs ${config.targetLufs}`);
      }
      lines.push(`  ${fmtParts.join(' ')}`);
    }

    const tx = getEnabledTranscriptFormats(config.exportTranscripts);
    if (
      tx.length > 0 &&
      (config.transcriptsOnly || config.transcribeEnabled || config.workflowMode === 'export-ttrim')
    ) {
      lines.push(`  --transcripts ${tx.join(',')}`);
    }
    if (config.alsoSaveTtrim) {
      lines.push(`  --save-ttrim`);
    }
    lines.push(`  --pattern "${config.namingPattern || '{name}_trimmed'}" --on-exists ${config.collisionPolicy}`);
    if (!config.preserveSubfolders) {
      lines.push(`  --flat`);
    }
  }

  lines.push(`  --workers ${config.maxWorkers} --retries ${config.maxRetries}`);
  return lines.join(' `\n');
}

/**
 * Intersects a sorted list of kept intervals with a target [start, end] selection range,
 * respecting all existing VAD and manual cuts inside that range.
 */
export function clipIntervalsToRange(
  intervals: readonly TimeInterval[],
  range: TimeInterval,
  minLenSec = 0.005
): TimeInterval[] {
  const rStart = Math.min(range.start, range.end);
  const rEnd = Math.max(range.start, range.end);
  if (rEnd - rStart < minLenSec || intervals.length === 0) return [];

  const clipped: TimeInterval[] = [];
  for (const iv of intervals) {
    if (iv.end <= rStart) continue;
    if (iv.start >= rEnd) break;
    const s = Math.max(iv.start, rStart);
    const e = Math.min(iv.end, rEnd);
    if (e - s >= minLenSec) {
      clipped.push({ start: s, end: e });
    }
  }
  return clipped;
}

/**
 * Computes the bounding time span [minStart, maxEnd] covering all selected transcript words.
 */
export function computeWordSelectionSpan(
  words: readonly WordToken[],
  selectedWordIds: ReadonlySet<string>
): TimeInterval | null {
  if (selectedWordIds.size === 0 || words.length === 0) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  let found = false;

  for (const w of words) {
    if (!selectedWordIds.has(w.id)) continue;
    found = true;
    if (w.start < start) start = w.start;
    if (w.end > end) end = w.end;
  }

  if (!found || end <= start) return null;
  return { start, end };
}

/**
 * Returns transcript words that overlap at least 50% with the given time range.
 */
export function getWordsInTimeRange(
  words: readonly WordToken[],
  range: TimeInterval
): WordToken[] {
  const rStart = Math.min(range.start, range.end);
  const rEnd = Math.max(range.start, range.end);
  if (rEnd <= rStart || words.length === 0) return [];

  const out: WordToken[] = [];
  for (const w of words) {
    const dur = w.end - w.start;
    if (dur <= EPSILON) {
      if (w.start >= rStart && w.start <= rEnd) {
        out.push(w);
      }
      continue;
    }
    const overlap = Math.max(0, Math.min(w.end, rEnd) - Math.max(w.start, rStart));
    if (overlap >= dur * 0.5) {
      out.push(w);
    }
  }
  return out;
}

/**
 * Formats transcript words into clean clipboard text (respecting editedText,
 * paragraph breaks on long pauses, and speaker labels when multiple speakers appear).
 * When `respectCuts` is true, excludes cut words unless every word in the selection is cut.
 */
export function formatWordsForClipboard(
  words: readonly WordToken[],
  options?: { keptIntervals?: TimeInterval[]; respectCuts?: boolean }
): string {
  if (words.length === 0) return '';

  let targetWords: readonly WordToken[] = words;
  if (options?.respectCuts && options.keptIntervals) {
    const kept = words.filter(
      (w) => getIntervalCutRatio(w.start, w.end, options.keptIntervals!) < 0.5
    );
    if (kept.length > 0) {
      targetWords = kept;
    }
  }

  const speakers = new Set<string>();
  for (const w of targetWords) {
    if (w.speaker) speakers.add(w.speaker);
  }
  const includeSpeakerLabels = speakers.size > 1;

  const paragraphs: string[] = [];
  let currentSpeaker = targetWords[0].speaker;
  let currentTokens: string[] = [];

  for (let i = 0; i < targetWords.length; i++) {
    const w = targetWords[i];
    const token = (w.editedText ?? w.text).trim();
    if (!token) continue;

    const prev = i > 0 ? targetWords[i - 1] : null;
    const speakerChanged = includeSpeakerLabels && w.speaker !== currentSpeaker;
    const longPause = prev ? w.start - prev.end > 2.0 : false;

    if (currentTokens.length > 0 && (speakerChanged || longPause)) {
      const prefix = includeSpeakerLabels && currentSpeaker ? `${currentSpeaker}: ` : '';
      paragraphs.push(`${prefix}${currentTokens.join(' ')}`);
      currentTokens = [];
      currentSpeaker = w.speaker;
    }
    currentTokens.push(token);
  }

  if (currentTokens.length > 0) {
    const prefix = includeSpeakerLabels && currentSpeaker ? `${currentSpeaker}: ` : '';
    paragraphs.push(`${prefix}${currentTokens.join(' ')}`);
  }

  return paragraphs.join('\n\n');
}
