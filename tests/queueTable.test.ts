import { describe, expect, it } from 'vitest';
import {
  clampColumnWidth,
  DEFAULT_QUEUE_COLUMN_WIDTHS,
  extractContentMatchSnippet,
  filterQueueItems,
  matchesQueueSearch,
  MAX_QUEUE_COLUMN_WIDTHS,
  MIN_QUEUE_COLUMN_WIDTHS,
  nextSortState,
  resizeAdjacentColumns,
  sanitizeColumnWidths,
  sanitizeSortState,
  sortQueueItems,
} from '../src/shared/queueTable';
import { extractTranscriptSearchText } from '../src/main/batchRunner';
import { BatchFileItem, TranscriptData } from '../src/shared/types';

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
    transcriptText: overrides.transcriptText,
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

  it('resizes adjacent columns in-place without changing combined width', () => {
    const start = { source: 500, duration: 172, progress: 280, status: 115 };

    // Dragging duration | progress right widens duration and shrinks progress equally
    const widened = resizeAdjacentColumns(start, 'duration', 40);
    expect(widened.duration).toBe(212);
    expect(widened.progress).toBe(240);
    expect(widened.duration + widened.progress).toBe(start.duration + start.progress);
    expect(widened.source).toBe(start.source);
    expect(widened.status).toBe(start.status);

    // Stops cleanly when the right neighbor hits its minimum width
    const clampedRight = resizeAdjacentColumns(start, 'duration', 500);
    expect(clampedRight.progress).toBe(MIN_QUEUE_COLUMN_WIDTHS.progress);
    expect(clampedRight.duration + clampedRight.progress).toBe(start.duration + start.progress);

    // Dragging source | duration left widens duration and shrinks source down to min
    const leftDrag = resizeAdjacentColumns(start, 'source', -60);
    expect(leftDrag.source).toBe(440);
    expect(leftDrag.duration).toBe(232);
    expect(leftDrag.progress).toBe(start.progress);
    expect(leftDrag.status).toBe(start.status);

    // Dragging progress | status adjusts only progress and status
    const statusDrag = resizeAdjacentColumns(start, 'progress', -30);
    expect(statusDrag.progress).toBe(250);
    expect(statusDrag.status).toBe(145);
    expect(statusDrag.source).toBe(start.source);
    expect(statusDrag.duration).toBe(start.duration);
  });
});

describe('queue filtering by file name and contents', () => {
  const items: BatchFileItem[] = [
    makeItem({
      id: '1',
      fileName: '2026.09.15 Del Paso Blvd.m4a',
      relativeDir: 'Inbox',
      status: 'queued',
      hasTranscript: true,
      transcriptText: 'Walking down the road thinking about resonance and entropy.',
    }),
    makeItem({
      id: '2',
      fileName: '2026.12.12 Self-contradiction.m4a',
      relativeDir: 'Archive',
      status: 'done',
      hasTranscript: true,
      transcriptText: 'Where the dark place gets its mass and how ideas connect.',
    }),
    makeItem({
      id: '3',
      fileName: '2026.12.18 Dark Place Notes.m4a',
      relativeDir: 'Inbox',
      status: 'queued',
      hasTranscript: false,
    }),
  ];

  it('always filters by both filename/folder and transcript contents', () => {
    expect(filterQueueItems(items, 'all', 'dark place').map((i) => i.id)).toEqual(['2', '3']);
    expect(filterQueueItems(items, 'all', 'archive').map((i) => i.id)).toEqual(['2']);
    expect(filterQueueItems(items, 'all', 'resonance   and').map((i) => i.id)).toEqual(['1']);
    expect(filterQueueItems(items, 'done', 'dark place').map((i) => i.id)).toEqual(['2']);
  });

  it('matches all items when query is blank', () => {
    expect(matchesQueueSearch(items[2], '   ')).toBe(true);
    expect(filterQueueItems(items, 'all', '')).toHaveLength(3);
  });

  it('extracts a clean snippet around a transcript content match', () => {
    const snippet = extractContentMatchSnippet(items[1].transcriptText, 'dark place', 12);
    expect(snippet).not.toBeNull();
    expect(snippet!.match).toBe('dark place');
    expect(snippet!.before).toContain('the ');
    expect(snippet!.after).toContain(' gets');
    expect(extractContentMatchSnippet(undefined, 'dark')).toBeNull();
    expect(extractContentMatchSnippet(items[0].transcriptText, 'nonexistent')).toBeNull();
  });

  it('extracts searchable text from transcript words with edits and falls back to segments', () => {
    const tx: TranscriptData = {
      model: 'test',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-01T00:00:00Z',
      words: [
        { id: 'w1', text: 'Hello', start: 0, end: 0.5 },
        { id: 'w2', text: 'wurld', editedText: 'world', start: 0.5, end: 1.0 },
      ],
      segments: [],
    };
    expect(extractTranscriptSearchText(tx)).toBe('Hello world');
    expect(extractTranscriptSearchText(tx, { w2: 'universe' })).toBe('Hello universe');

    const segOnly: TranscriptData = {
      ...tx,
      words: [],
      segments: [{ id: 's1', start: 0, end: 2, text: 'Fallback segment text' }],
    };
    expect(extractTranscriptSearchText(segOnly)).toBe('Fallback segment text');
  });
});
