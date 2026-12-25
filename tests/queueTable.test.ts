import { describe, expect, it } from 'vitest';
import {
  clampColumnWidth,
  DEFAULT_QUEUE_COLUMN_WIDTHS,
  MAX_QUEUE_COLUMN_WIDTHS,
  MIN_QUEUE_COLUMN_WIDTHS,
  nextSortState,
  sanitizeColumnWidths,
  sanitizeSortState,
  sortQueueItems,
} from '../src/shared/queueTable';
import { BatchFileItem } from '../src/shared/types';

function makeItem(overrides: Partial<BatchFileItem> & { id: string }): BatchFileItem {
  return {
    id: overrides.id,
    filePath: overrides.filePath ?? `C:\\Audio\\${overrides.fileName ?? `${overrides.id}.m4a`}`,
    fileName: overrides.fileName ?? `${overrides.id}.m4a`,
    relativeDir: overrides.relativeDir ?? 'C:\\Audio',
    ext: overrides.ext ?? 'M4A',
    isProject: overrides.isProject ?? false,
    durationSec: overrides.durationSec ?? 60,
    fileSizeBytes: overrides.fileSizeBytes ?? 1024,
    selected: overrides.selected ?? true,
    status: overrides.status ?? 'queued',
    stage: overrides.stage ?? 'Queued',
    percent: overrides.percent ?? 0,
    trimmedDurationSec: overrides.trimmedDurationSec ?? null,
    keptSegmentCount: overrides.keptSegmentCount ?? null,
    fillersCutCount: overrides.fillersCutCount ?? 0,
    outputs: overrides.outputs ?? [],
    timelinePreview: overrides.timelinePreview ?? null,
    log: overrides.log ?? '',
    error: overrides.error ?? null,
    cachedVad: overrides.cachedVad ?? false,
    cachedTranscript: overrides.cachedTranscript ?? false,
    hasCustomVad: overrides.hasCustomVad ?? false,
    customVadConfig: overrides.customVadConfig ?? null,
    manualOverrideCount: overrides.manualOverrideCount ?? 0,
    wordEditCount: overrides.wordEditCount ?? 0,
    hasTranscript: overrides.hasTranscript ?? false,
    edited: overrides.edited ?? false,
    projectPath: overrides.projectPath ?? null,
  };
}

describe('nextSortState', () => {
  it('cycles asc -> desc -> null for the same column', () => {
    const s1 = nextSortState(null, 'fileName');
    expect(s1).toEqual({ field: 'fileName', direction: 'asc' });

    const s2 = nextSortState(s1, 'fileName');
    expect(s2).toEqual({ field: 'fileName', direction: 'desc' });

    const s3 = nextSortState(s2, 'fileName');
    expect(s3).toBeNull();
  });

  it('starts at asc when switching to a different column', () => {
    const next = nextSortState({ field: 'fileName', direction: 'desc' }, 'duration');
    expect(next).toEqual({ field: 'duration', direction: 'asc' });
  });
});

describe('sortQueueItems', () => {
  const items: BatchFileItem[] = [
    makeItem({ id: 'a', fileName: 'clip_10.m4a', durationSec: 120, percent: 50, stage: 'Exporting', status: 'running' }),
    makeItem({ id: 'b', fileName: 'clip_2.m4a', durationSec: 45, percent: 100, stage: 'Done', status: 'done' }),
    makeItem({ id: 'c', fileName: 'Alpha.m4a', durationSec: 300, percent: 0, stage: 'Queued', status: 'queued' }),
    makeItem({ id: 'd', fileName: 'beta.m4a', durationSec: 45, percent: 0, stage: 'Failed: timeout', status: 'failed' }),
  ];

  it('preserves original order when sort is null', () => {
    expect(sortQueueItems(items, null).map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('sorts naturally by fileName ascending and descending', () => {
    expect(sortQueueItems(items, { field: 'fileName', direction: 'asc' }).map((i) => i.id)).toEqual([
      'c',
      'd',
      'b',
      'a',
    ]);
    expect(sortQueueItems(items, { field: 'fileName', direction: 'desc' }).map((i) => i.id)).toEqual([
      'a',
      'b',
      'd',
      'c',
    ]);
  });

  it('sorts numerically by duration with fileName tie-breaker', () => {
    expect(sortQueueItems(items, { field: 'duration', direction: 'asc' }).map((i) => i.id)).toEqual([
      'd', // 45s, beta.m4a
      'b', // 45s, clip_2.m4a
      'a', // 120s
      'c', // 300s
    ]);
    expect(sortQueueItems(items, { field: 'duration', direction: 'desc' }).map((i) => i.id)).toEqual([
      'c',
      'a',
      'd',
      'b',
    ]);
  });

  it('sorts by progress percent then stage text', () => {
    expect(sortQueueItems(items, { field: 'progress', direction: 'asc' }).map((i) => i.id)).toEqual([
      'd', // 0%, Failed
      'c', // 0%, Queued
      'a', // 50%
      'b', // 100%
    ]);
    expect(sortQueueItems(items, { field: 'progress', direction: 'desc' }).map((i) => i.id)).toEqual([
      'b', // 100%
      'a', // 50%
      'c', // 0%, Queued
      'd', // 0%, Failed
    ]);
  });

  it('sorts by status rank', () => {
    expect(sortQueueItems(items, { field: 'status', direction: 'asc' }).map((i) => i.id)).toEqual([
      'a', // running
      'c', // queued
      'b', // done
      'd', // failed
    ]);
    expect(sortQueueItems(items, { field: 'status', direction: 'desc' }).map((i) => i.id)).toEqual([
      'd', // failed
      'b', // done
      'c', // queued
      'a', // running
    ]);
  });
});

describe('column width and sort state sanitization', () => {
  it('clamps column widths within min/max bounds', () => {
    expect(clampColumnWidth('source', 20)).toBe(MIN_QUEUE_COLUMN_WIDTHS.source);
    expect(clampColumnWidth('source', 5000)).toBe(MAX_QUEUE_COLUMN_WIDTHS.source);
    expect(clampColumnWidth('duration', 150.6)).toBe(151);
    expect(clampColumnWidth('status', Number.NaN)).toBe(DEFAULT_QUEUE_COLUMN_WIDTHS.status);
  });

  it('sanitizes persisted column widths safely', () => {
    expect(sanitizeColumnWidths(null)).toBeNull();
    expect(sanitizeColumnWidths({})).toBeNull();
    expect(sanitizeColumnWidths({ source: 500, duration: 10 })).toEqual({
      ...DEFAULT_QUEUE_COLUMN_WIDTHS,
      source: 500,
      duration: MIN_QUEUE_COLUMN_WIDTHS.duration,
    });
  });

  it('sanitizes persisted sort state safely', () => {
    expect(sanitizeSortState(null)).toBeNull();
    expect(sanitizeSortState({ field: 'unknown', direction: 'asc' })).toBeNull();
    expect(sanitizeSortState({ field: 'duration', direction: 'desc' })).toEqual({
      field: 'duration',
      direction: 'desc',
    });
  });
});
