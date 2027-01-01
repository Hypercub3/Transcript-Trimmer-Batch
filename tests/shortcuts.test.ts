import { describe, expect, it } from 'vitest';
import {
  computeSkipTargetTime,
  filterShortcuts,
  findNextKeptSegmentTime,
  findPreviousKeptSegmentTime,
  KEYBOARD_SHORTCUTS,
} from '../src/shared/shortcuts';

describe('shortcuts registry & smart playback math', () => {
  it('filters shortcuts by title, synonym, and key combo', () => {
    const byKey = filterShortcuts(KEYBOARD_SHORTCUTS, 'Ctrl+Enter');
    expect(byKey.some((s) => s.id === 'run-batch')).toBe(true);

    const bySynonym = filterShortcuts(KEYBOARD_SHORTCUTS, 'rewind');
    expect(bySynonym.some((s) => s.id === 'seek-back-5')).toBe(true);

    const queueNav = filterShortcuts(KEYBOARD_SHORTCUTS, 'PageDown');
    expect(queueNav.some((s) => s.id === 'next-queue-file')).toBe(true);

    const showInFolder = filterShortcuts(KEYBOARD_SHORTCUTS, 'Ctrl+Shift+E');
    expect(showInFolder.some((s) => s.id === 'show-in-folder')).toBe(true);
    expect(filterShortcuts(KEYBOARD_SHORTCUTS, 'explorer').some((s) => s.id === 'show-in-folder')).toBe(true);

    expect(filterShortcuts(KEYBOARD_SHORTCUTS, 'Ctrl+C').some((s) => s.id === 'copy-selection')).toBe(true);
    expect(filterShortcuts(KEYBOARD_SHORTCUTS, 'Ctrl+Alt+E').some((s) => s.id === 'export-selection')).toBe(true);
  });

  it('jumps cleanly across kept segments in Preview Edited mode', () => {
    const kept = [
      { start: 2, end: 6 },
      { start: 12, end: 18 },
      { start: 25, end: 30 },
    ];

    // Forward 5s from t=3 consumes 3s in seg 0 + 2s in seg 1 -> t=14
    expect(computeSkipTargetTime(3, 5, 35, kept, true, true)).toBeCloseTo(14, 3);
    // Backward 5s from t=14 consumes 2s in seg 1 + 3s in seg 0 -> t=3
    expect(computeSkipTargetTime(14, -5, 35, kept, true, true)).toBeCloseTo(3, 3);
    // Play Original mode skips linearly across cuts
    expect(computeSkipTargetTime(3, 5, 35, kept, false, true)).toBeCloseTo(8, 3);

    expect(findNextKeptSegmentTime(3, kept, 35)).toBe(12);
    expect(findPreviousKeptSegmentTime(13, kept)).toBe(12);
    expect(findPreviousKeptSegmentTime(12.05, kept)).toBe(2);
  });
});
