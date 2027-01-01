import { describe, expect, it } from 'vitest';
import {
  buildFillerPhraseCandidate,
  clearManualOverridesInRange,
  computeUpdatedRangeSelection,
  computeZoomViewportForRange,
  countManualOverridesInRange,
  findIntervalAtTime,
  findMatchingWordOccurrences,
  getSelectableWordIds,
  isTimeInsideRange,
  resolveWordContextSelection,
} from '../src/shared/editorContext';
import { ManualOverride, TimeInterval, WordToken } from '../src/shared/types';

describe('editorContext helpers', () => {
  it('finds intervals containing a clicked time with boundary tolerance', () => {
    const intervals: TimeInterval[] = [
      { start: 1.0, end: 3.5 },
      { start: 5.0, end: 7.2 },
    ];

    expect(findIntervalAtTime(2.0, intervals)).toEqual({ start: 1.0, end: 3.5 });
    expect(findIntervalAtTime(0.998, intervals)).toEqual({ start: 1.0, end: 3.5 });
    expect(findIntervalAtTime(4.2, intervals)).toBeNull();
    expect(findIntervalAtTime(7.202, intervals)).toEqual({ start: 5.0, end: 7.2 });
    expect(findIntervalAtTime(8.0, intervals)).toBeNull();
  });

  it('detects whether a waveform click falls inside a non-trivial range selection', () => {
    expect(isTimeInsideRange(2.5, { start: 1.0, end: 4.0 })).toBe(true);
    expect(isTimeInsideRange(2.5, { start: 4.0, end: 1.0 })).toBe(true);
    expect(isTimeInsideRange(5.0, { start: 1.0, end: 4.0 })).toBe(false);
    expect(isTimeInsideRange(2.0, { start: 2.0, end: 2.01 })).toBe(false);
    expect(isTimeInsideRange(2.0, null)).toBe(false);
  });

  it('preserves multi-word selection on right-click inside it and focuses single word otherwise', () => {
    const multi = new Set(['w2', 'w3', 'w4']);

    const inside = resolveWordContextSelection('w3', multi);
    expect(inside.preservedMultiSelect).toBe(true);
    expect([...inside.nextSelectedIds]).toEqual(['w2', 'w3', 'w4']);

    const outside = resolveWordContextSelection('w1', multi);
    expect(outside.preservedMultiSelect).toBe(false);
    expect([...outside.nextSelectedIds]).toEqual(['w1']);

    const fromSingle = resolveWordContextSelection('w2', new Set(['w2']));
    expect(fromSingle.preservedMultiSelect).toBe(false);
    expect([...fromSingle.nextSelectedIds]).toEqual(['w2']);
  });

  it('finds all and uncut normalized word occurrences including editedText', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'Basically,', start: 0.5, end: 0.9 },
      { id: 'w2', text: 'we', start: 1.0, end: 1.2 },
      { id: 'w3', text: 'basicly', editedText: 'basically', start: 2.0, end: 2.4 },
      { id: 'w4', text: 'basically.', start: 4.0, end: 4.5 },
    ];
    // w4 at [4.0, 4.5] is cut; w1 and w3 are kept
    const kept: TimeInterval[] = [{ start: 0.0, end: 3.0 }];

    const res = findMatchingWordOccurrences(words, words[0], kept);
    expect(res.normalizedLabel).toBe('basically');
    expect(res.all.map((w) => w.id)).toEqual(['w1', 'w3', 'w4']);
    expect(res.uncut.map((w) => w.id)).toEqual(['w1', 'w3']);
  });

  it('selects surviving words in Clean view (cuts hidden) and all words in Inline/Diff or when cuts are shown', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'Hello', start: 0.2, end: 0.6 },
      { id: 'w2', text: 'um', start: 1.0, end: 1.3 },
      { id: 'w3', text: 'world', start: 2.0, end: 2.5 },
    ];
    const kept: TimeInterval[] = [
      { start: 0.0, end: 0.8 },
      { start: 1.8, end: 2.8 },
    ];

    expect([...getSelectableWordIds(words, kept, 'clean', false)]).toEqual(['w1', 'w3']);
    expect([...getSelectableWordIds(words, kept, 'clean', true)]).toEqual(['w1', 'w2', 'w3']);
    expect([...getSelectableWordIds(words, kept, 'inline', false)]).toEqual(['w1', 'w2', 'w3']);
    expect([...getSelectableWordIds(words, kept, 'diff', false)]).toEqual(['w1', 'w2', 'w3']);
    // Fallback to all words in Clean view if 0 words are kept
    expect([...getSelectableWordIds(words, [], 'clean', false)]).toEqual(['w1', 'w2', 'w3']);
  });

  it('builds normalized filler phrase candidates and rejects duplicates or overly long selections', () => {
    const words: WordToken[] = [
      { id: 'w1', text: 'You', start: 0.1, end: 0.2 },
      { id: 'w2', text: 'know,', start: 0.25, end: 0.4 },
      { id: 'w3', text: 'basically.', start: 0.5, end: 0.8 },
      { id: 'w4', text: 'right', start: 0.9, end: 1.1 },
      { id: 'w5', text: 'now', start: 1.2, end: 1.4 },
    ];

    expect(buildFillerPhraseCandidate([words[2]], ['um', 'uh'])).toBe('basically');
    expect(buildFillerPhraseCandidate([words[0], words[1]], ['um', 'uh'])).toBe('you know');
    // Already exists (case/punctuation-insensitive)
    expect(buildFillerPhraseCandidate([words[0], words[1]], ['You Know'])).toBeNull();
    // Over 4 words rejected
    expect(buildFillerPhraseCandidate(words, ['um'])).toBeNull();
  });

  it('computes waveform zoom viewport snugly centered around a target range', () => {
    const res = computeZoomViewportForRange(20, 30, 100);
    expect(res.zoom).toBeGreaterThan(7);
    expect(res.zoom).toBeLessThan(10);
    const vis = 100 / res.zoom;
    expect(res.viewStart).toBeLessThan(20);
    expect(res.viewStart + vis).toBeGreaterThan(30);

    // Clamps cleanly at start of file and caps at maxZoom
    const nearStart = computeZoomViewportForRange(0.1, 0.2, 100, 80);
    expect(nearStart.zoom).toBeLessThanOrEqual(80);
    expect(nearStart.viewStart).toBe(0);
  });

  it('updates waveform range selection cleanly via Set Range Start and Set Range End', () => {
    // Start with no range -> spans [t, duration]
    const r1 = computeUpdatedRangeSelection(null, 'start', 12, 60);
    expect(r1).toEqual({ start: 12, end: 60 });

    // Refine end -> tightens to [12, 28]
    const r2 = computeUpdatedRangeSelection(r1, 'end', 28, 60);
    expect(r2).toEqual({ start: 12, end: 28 });

    // Setting end first with no range -> spans [0, t]
    const r3 = computeUpdatedRangeSelection(null, 'end', 15, 60);
    expect(r3).toEqual({ start: 0, end: 15 });

    // Setting start past existing end resets end to duration
    const r4 = computeUpdatedRangeSelection({ start: 5, end: 10 }, 'start', 20, 60);
    expect(r4).toEqual({ start: 20, end: 60 });

    // Setting end before existing start resets start to 0
    const r5 = computeUpdatedRangeSelection({ start: 20, end: 40 }, 'end', 8, 60);
    expect(r5).toEqual({ start: 0, end: 8 });
  });

  it('counts and clears manual overrides strictly within the selected text span', () => {
    const overrides: ManualOverride[] = [
      // Outside before selection
      { id: 'ov-before', start: 0.2, end: 0.6, action: 'cut', reason: 'filler' },
      // Single-word padded cut right around selected word [1.0, 1.4]
      { id: 'ov-word', start: 0.985, end: 1.415, action: 'cut', reason: 'word' },
      // Wider cut spanning [2.0, 5.0] partially overlapping a sub-selection [3.0, 3.8]
      { id: 'ov-wide', start: 2.0, end: 5.0, action: 'cut', reason: 'word' },
      // Outside after selection
      { id: 'ov-after', start: 7.0, end: 8.0, action: 'keep', reason: 'waveform' },
    ];

    // Selecting only [1.0, 1.4] removes ov-word completely (drops <=30ms padding stubs) and leaves all others intact
    expect(countManualOverridesInRange(overrides, { start: 1.0, end: 1.4 })).toBe(1);
    const clearedSingle = clearManualOverridesInRange(overrides, { start: 1.0, end: 1.4 });
    expect(clearedSingle.affectedCount).toBe(1);
    expect(clearedSingle.nextOverrides.map((o) => o.id)).toEqual([
      'ov-before',
      'ov-wide',
      'ov-after',
    ]);

    // Selecting middle [3.0, 3.8] inside ov-wide splits ov-wide into [2.0, 3.0] and [3.8, 5.0]
    expect(countManualOverridesInRange(overrides, { start: 3.0, end: 3.8 })).toBe(1);
    const splitWide = clearManualOverridesInRange(overrides, { start: 3.0, end: 3.8 });
    expect(splitWide.affectedCount).toBe(1);
    expect(splitWide.nextOverrides).toEqual([
      overrides[0],
      overrides[1],
      { id: 'ov-wide-l', start: 2.0, end: 3.0, action: 'cut', reason: 'word' },
      { id: 'ov-wide-r', start: 3.8, end: 5.0, action: 'cut', reason: 'word' },
      overrides[3],
    ]);

    // Selecting a range with no overrides leaves everything untouched
    expect(countManualOverridesInRange(overrides, { start: 5.5, end: 6.5 })).toBe(0);
    const untouched = clearManualOverridesInRange(overrides, { start: 5.5, end: 6.5 });
    expect(untouched.affectedCount).toBe(0);
    expect(untouched.nextOverrides).toEqual(overrides);
  });
});
