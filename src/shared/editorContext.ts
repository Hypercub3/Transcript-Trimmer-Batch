import { ManualOverride, TimeInterval, TranscriptViewMode, WordToken } from './types';
import { getIntervalCutRatio, normalizeWordForMatch } from './timelineEngine';

/**
 * Find the interval containing `timeSec` (inclusive of boundaries within tolerance).
 */
export function findIntervalAtTime(
  timeSec: number,
  intervals: readonly TimeInterval[],
  toleranceSec = 0.005
): TimeInterval | null {
  for (const iv of intervals) {
    if (timeSec >= iv.start - toleranceSec && timeSec <= iv.end + toleranceSec) {
      return iv;
    }
    if (iv.start - toleranceSec > timeSec) break;
  }
  return null;
}

/**
 * Returns true if `range` is non-trivial (> 20 ms) and contains `timeSec`.
 */
export function isTimeInsideRange(
  timeSec: number,
  range: TimeInterval | null,
  toleranceSec = 0.005
): boolean {
  if (!range) return false;
  const start = Math.min(range.start, range.end);
  const end = Math.max(range.start, range.end);
  if (end - start <= 0.02) return false;
  return timeSec >= start - toleranceSec && timeSec <= end + toleranceSec;
}

/**
 * Desktop-native right-click selection rule for transcript words:
 * - If the right-clicked word is already inside a multi-word selection, keep that selection.
 * - Otherwise, focus selection on the right-clicked word alone.
 */
export function resolveWordContextSelection(
  clickedWordId: string,
  selectedWordIds: ReadonlySet<string>
): { nextSelectedIds: Set<string>; preservedMultiSelect: boolean } {
  if (selectedWordIds.size > 1 && selectedWordIds.has(clickedWordId)) {
    return {
      nextSelectedIds: new Set(selectedWordIds),
      preservedMultiSelect: true,
    };
  }
  return {
    nextSelectedIds: new Set([clickedWordId]),
    preservedMultiSelect: false,
  };
}

/**
 * Find all occurrences (and uncut occurrences) of a word's normalized text in the transcript
 * for the "Cut All '<word>' (N)" context menu action.
 */
export function findMatchingWordOccurrences(
  words: readonly WordToken[],
  targetWord: WordToken,
  keptIntervals: TimeInterval[]
): { all: WordToken[]; uncut: WordToken[]; normalizedLabel: string } {
  const display = (targetWord.editedText ?? targetWord.text).trim();
  const normalizedLabel = normalizeWordForMatch(display);
  if (!normalizedLabel || words.length === 0) {
    return { all: [], uncut: [], normalizedLabel };
  }

  const all: WordToken[] = [];
  const uncut: WordToken[] = [];
  for (const w of words) {
    const norm = normalizeWordForMatch(w.editedText ?? w.text);
    if (norm === normalizedLabel) {
      all.push(w);
      if (getIntervalCutRatio(w.start, w.end, keptIntervals) < 0.5) {
        uncut.push(w);
      }
    }
  }

  return { all, uncut, normalizedLabel };
}

/**
 * Determine which transcript word IDs should be selected by "Select All" in the editor:
 * - In Clean Edited view with cut words hidden, selects only surviving (kept) words
 *   (falling back to all words if none are kept).
 * - In Inline / Diff views or when cut words are shown, selects every word.
 */
export function getSelectableWordIds(
  words: readonly WordToken[],
  keptIntervals: TimeInterval[],
  viewMode: TranscriptViewMode,
  showDeletedWords: boolean
): Set<string> {
  if (words.length === 0) return new Set();
  if (viewMode === 'clean' && !showDeletedWords) {
    const surviving = words.filter(
      (w) => getIntervalCutRatio(w.start, w.end, keptIntervals) < 0.5
    );
    if (surviving.length > 0) {
      return new Set(surviving.map((w) => w.id));
    }
  }
  return new Set(words.map((w) => w.id));
}

/**
 * Normalize a 1-to-4-word selection into a candidate filler phrase (e.g. "basically", "you know"),
 * returning null if empty, too long, or already present in `existingFillers`.
 */
export function buildFillerPhraseCandidate(
  words: readonly WordToken[],
  existingFillers: readonly string[],
  maxWords = 4
): string | null {
  if (words.length === 0 || words.length > maxWords) return null;
  const tokens = words
    .map((w) => normalizeWordForMatch(w.editedText ?? w.text))
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const phrase = tokens.join(' ');
  const normalizedExisting = new Set(
    existingFillers
      .map((f) =>
        f
          .split(/\s+/)
          .map((t) => normalizeWordForMatch(t))
          .filter(Boolean)
          .join(' ')
      )
      .filter(Boolean)
  );
  if (normalizedExisting.has(phrase)) return null;
  return phrase;
}

/**
 * Compute waveform zoom level and viewport start time to fit `[start, end]` snugly
 * with breathing room around both edges.
 */
export function computeZoomViewportForRange(
  start: number,
  end: number,
  totalDuration: number,
  maxZoom = 80,
  paddingRatio = 0.08
): { zoom: number; viewStart: number } {
  if (totalDuration <= 0) return { zoom: 1, viewStart: 0 };
  const lo = Math.max(0, Math.min(totalDuration, Math.min(start, end)));
  const hi = Math.max(0, Math.min(totalDuration, Math.max(start, end)));
  const span = Math.max(0.05, hi - lo);
  const pad = Math.max(0.08, span * paddingRatio);
  const desiredVisible = Math.min(totalDuration, span + pad * 2);
  const zoom = Math.max(1, Math.min(maxZoom, totalDuration / Math.max(0.5, desiredVisible)));
  const actualVisible = Math.max(0.5, totalDuration / zoom);
  const center = (lo + hi) / 2;
  const maxViewStart = Math.max(0, totalDuration - actualVisible);
  const viewStart = Math.max(0, Math.min(maxViewStart, center - actualVisible / 2));
  return { zoom, viewStart };
}

/**
 * Update a waveform range selection when the user sets either the Start or End endpoint
 * from the right-click context menu.
 * - Setting Start with no range (or past the current end) spans `[timeSec, duration]`.
 * - Setting End with no range (or before the current start) spans `[0, timeSec]`.
 */
export function computeUpdatedRangeSelection(
  currentRange: TimeInterval | null,
  bound: 'start' | 'end',
  timeSec: number,
  totalDuration: number
): TimeInterval | null {
  if (totalDuration <= 0.02) return null;
  const t = Math.max(0, Math.min(totalDuration, timeSec));
  const curStart = currentRange ? Math.min(currentRange.start, currentRange.end) : null;
  const curEnd = currentRange ? Math.max(currentRange.start, currentRange.end) : null;
  const hasCurrent = curStart !== null && curEnd !== null && curEnd - curStart > 0.02;

  if (bound === 'start') {
    if (totalDuration - t <= 0.02) return currentRange;
    const nextEnd = hasCurrent && curEnd! > t + 0.02 ? curEnd! : totalDuration;
    return { start: t, end: nextEnd };
  }

  if (t <= 0.02) return currentRange;
  const nextStart = hasCurrent && curStart! < t - 0.02 ? curStart! : 0;
  return { start: nextStart, end: t };
}

const OVERRIDE_OVERLAP_EPSILON_SEC = 0.001;
const MIN_REMAINING_OVERRIDE_SEC = 0.03;

/**
 * Count how many manual overrides overlap the given `[start, end]` span.
 */
export function countManualOverridesInRange(
  overrides: readonly ManualOverride[],
  range: TimeInterval | null
): number {
  if (!range || overrides.length === 0) return 0;
  const lo = Math.min(range.start, range.end);
  const hi = Math.max(range.start, range.end);
  if (hi - lo <= OVERRIDE_OVERLAP_EPSILON_SEC) return 0;

  let count = 0;
  for (const ov of overrides) {
    const overlap = Math.min(ov.end, hi) - Math.max(ov.start, lo);
    if (overlap > OVERRIDE_OVERLAP_EPSILON_SEC) {
      count++;
    }
  }
  return count;
}

/**
 * Remove or trim only the manual overrides overlapping `[range.start, range.end]`,
 * leaving overrides outside the selected text span untouched. Drops tiny leftover
 * padding stubs (<= 30 ms) created by ±15–20 ms word cut/keep padding.
 */
export function clearManualOverridesInRange(
  overrides: readonly ManualOverride[],
  range: TimeInterval,
  makeId: (baseId: string, side: 'l' | 'r') => string = (baseId, side) => `${baseId}-${side}`
): { nextOverrides: ManualOverride[]; affectedCount: number } {
  const lo = Math.min(range.start, range.end);
  const hi = Math.max(range.start, range.end);
  if (overrides.length === 0 || hi - lo <= OVERRIDE_OVERLAP_EPSILON_SEC) {
    return { nextOverrides: [...overrides], affectedCount: 0 };
  }

  const nextOverrides: ManualOverride[] = [];
  let affectedCount = 0;

  for (const ov of overrides) {
    const overlap = Math.min(ov.end, hi) - Math.max(ov.start, lo);
    if (overlap <= OVERRIDE_OVERLAP_EPSILON_SEC) {
      nextOverrides.push(ov);
      continue;
    }

    affectedCount++;
    const leftLen = lo - ov.start;
    const rightLen = ov.end - hi;

    if (leftLen > MIN_REMAINING_OVERRIDE_SEC) {
      nextOverrides.push({
        ...ov,
        id: rightLen > MIN_REMAINING_OVERRIDE_SEC ? makeId(ov.id, 'l') : ov.id,
        end: lo,
      });
    }
    if (rightLen > MIN_REMAINING_OVERRIDE_SEC) {
      nextOverrides.push({
        ...ov,
        id: leftLen > MIN_REMAINING_OVERRIDE_SEC ? makeId(ov.id, 'r') : ov.id,
        start: hi,
      });
    }
  }

  return { nextOverrides, affectedCount };
}
