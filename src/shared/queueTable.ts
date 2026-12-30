import { BatchFileItem, BatchItemStatus } from './types';

export type QueueFilterTab = 'all' | 'active' | 'done' | 'issues';

export interface ContentMatchSnippet {
  before: string;
  match: string;
  after: string;
  hasLeadingEllipsis: boolean;
  hasTrailingEllipsis: boolean;
}

export type QueueSortField = 'fileName' | 'duration' | 'progress' | 'status';
export type SortDirection = 'asc' | 'desc';

export interface QueueSortState {
  field: QueueSortField;
  direction: SortDirection;
}

export type ResizableColumnId = 'source' | 'duration' | 'progress' | 'status';
export type QueueColumnWidths = Record<ResizableColumnId, number>;

export const DEFAULT_QUEUE_COLUMN_WIDTHS: QueueColumnWidths = {
  source: 440,
  duration: 172,
  progress: 280,
  status: 115,
};

export const MIN_QUEUE_COLUMN_WIDTHS: QueueColumnWidths = {
  source: 180,
  duration: 85,
  progress: 130,
  status: 80,
};

export const MAX_QUEUE_COLUMN_WIDTHS: QueueColumnWidths = {
  source: 1400,
  duration: 380,
  progress: 700,
  status: 280,
};

export const RESIZABLE_COLUMN_IDS: readonly ResizableColumnId[] = [
  'source',
  'duration',
  'progress',
  'status',
];

const SORT_FIELDS = new Set<QueueSortField>(['fileName', 'duration', 'progress', 'status']);

const STATUS_RANK: Record<BatchItemStatus, number> = {
  running: 0,
  queued: 1,
  done: 2,
  warning: 3,
  skipped: 4,
  failed: 5,
  cancelled: 6,
};

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

export function compareNatural(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

/**
 * Cycles sort state on heading click:
 * - New column: ascending
 * - Same column (asc): descending
 * - Same column (desc): null (default queue order)
 */
export function nextSortState(
  current: QueueSortState | null,
  field: QueueSortField
): QueueSortState | null {
  if (!current || current.field !== field) {
    return { field, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { field, direction: 'desc' };
  }
  return null;
}

/**
 * Returns a new array sorted according to `sort`, or a shallow copy in original
 * queue order when `sort` is null.
 */
export function sortQueueItems(
  items: readonly BatchFileItem[],
  sort: QueueSortState | null
): BatchFileItem[] {
  const copy = [...items];
  if (!sort) return copy;

  const dir = sort.direction === 'asc' ? 1 : -1;

  copy.sort((a, b) => {
    let primary = 0;

    switch (sort.field) {
      case 'fileName': {
        primary = compareNatural(a.fileName, b.fileName);
        if (primary === 0) {
          primary = compareNatural(a.filePath, b.filePath);
        }
        return primary * dir;
      }
      case 'duration': {
        primary = a.durationSec - b.durationSec;
        if (primary !== 0) return primary * dir;
        return compareNatural(a.fileName, b.fileName);
      }
      case 'progress': {
        primary = a.percent - b.percent;
        if (primary === 0) {
          primary = compareNatural(a.stage, b.stage);
        }
        if (primary !== 0) return primary * dir;
        return compareNatural(a.fileName, b.fileName);
      }
      case 'status': {
        primary = (STATUS_RANK[a.status] ?? 99) - (STATUS_RANK[b.status] ?? 99);
        if (primary !== 0) return primary * dir;
        return compareNatural(a.fileName, b.fileName);
      }
    }
  });

  return copy;
}

export function clampColumnWidth(col: ResizableColumnId, width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_QUEUE_COLUMN_WIDTHS[col];
  return Math.round(
    Math.min(MAX_QUEUE_COLUMN_WIDTHS[col], Math.max(MIN_QUEUE_COLUMN_WIDTHS[col], width))
  );
}

/**
 * Resizes the divider between `leftCol` and its immediate right neighbor in-place,
 * keeping the combined width of the pair constant so trailing columns are never
 * pushed out of the table viewport.
 */
export function resizeAdjacentColumns(
  startWidths: QueueColumnWidths,
  leftCol: ResizableColumnId,
  deltaX: number
): QueueColumnWidths {
  const leftIdx = RESIZABLE_COLUMN_IDS.indexOf(leftCol);
  if (leftIdx < 0 || leftIdx >= RESIZABLE_COLUMN_IDS.length - 1 || !Number.isFinite(deltaX)) {
    return { ...startWidths };
  }

  const rightCol = RESIZABLE_COLUMN_IDS[leftIdx + 1];
  const startLeft = startWidths[leftCol];
  const startRight = startWidths[rightCol];

  const minDeltaLeft = MIN_QUEUE_COLUMN_WIDTHS[leftCol] - startLeft;
  // Source column is fluid (auto-fills remaining table width), so don't artificially cap its growth.
  const maxDeltaLeft =
    leftCol === 'source' ? Number.POSITIVE_INFINITY : MAX_QUEUE_COLUMN_WIDTHS[leftCol] - startLeft;
  const minDeltaRight = startRight - MAX_QUEUE_COLUMN_WIDTHS[rightCol];
  const maxDeltaRight = startRight - MIN_QUEUE_COLUMN_WIDTHS[rightCol];

  const minDelta = Math.max(minDeltaLeft, minDeltaRight);
  const maxDelta = Math.min(maxDeltaLeft, maxDeltaRight);
  if (minDelta > maxDelta) {
    return { ...startWidths };
  }

  const appliedDelta = Math.round(Math.min(maxDelta, Math.max(minDelta, deltaX)));
  return {
    ...startWidths,
    [leftCol]: Math.round(startLeft + appliedDelta),
    [rightCol]: Math.round(startRight - appliedDelta),
  };
}

export function sanitizeColumnWidths(raw: unknown): QueueColumnWidths | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const result = { ...DEFAULT_QUEUE_COLUMN_WIDTHS };
  let hasAnyValid = false;

  for (const id of RESIZABLE_COLUMN_IDS) {
    const val = obj[id];
    if (typeof val === 'number' && Number.isFinite(val)) {
      result[id] = clampColumnWidth(id, val);
      hasAnyValid = true;
    }
  }

  return hasAnyValid ? result : null;
}

export function sanitizeSortState(raw: unknown): QueueSortState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.field === 'string' &&
    SORT_FIELDS.has(obj.field as QueueSortField) &&
    (obj.direction === 'asc' || obj.direction === 'desc')
  ) {
    return {
      field: obj.field as QueueSortField,
      direction: obj.direction,
    };
  }
  return null;
}

function normalizeSearchText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function matchesQueueSearch(
  item: Pick<BatchFileItem, 'fileName' | 'relativeDir' | 'transcriptText'>,
  query: string
): boolean {
  const normalizedQuery = normalizeSearchText(query).toLowerCase();
  if (!normalizedQuery) return true;

  if (
    item.fileName.toLowerCase().includes(normalizedQuery) ||
    item.relativeDir.toLowerCase().includes(normalizedQuery)
  ) {
    return true;
  }

  if (item.transcriptText) {
    return normalizeSearchText(item.transcriptText).toLowerCase().includes(normalizedQuery);
  }

  return false;
}

export function filterQueueItems(
  items: readonly BatchFileItem[],
  tab: QueueFilterTab,
  query: string
): BatchFileItem[] {
  return items.filter((item) => {
    if (tab === 'active' && item.status !== 'running' && item.status !== 'queued') return false;
    if (tab === 'done' && item.status !== 'done' && item.status !== 'skipped') return false;
    if (
      tab === 'issues' &&
      item.status !== 'warning' &&
      item.status !== 'failed' &&
      item.status !== 'cancelled'
    ) {
      return false;
    }
    return matchesQueueSearch(item, query);
  });
}

export function extractContentMatchSnippet(
  transcriptText: string | undefined,
  query: string,
  contextChars = 34
): ContentMatchSnippet | null {
  if (!transcriptText) return null;
  const cleanText = normalizeSearchText(transcriptText);
  const cleanQuery = normalizeSearchText(query);
  if (!cleanText || !cleanQuery) return null;

  const matchIdx = cleanText.toLowerCase().indexOf(cleanQuery.toLowerCase());
  if (matchIdx === -1) return null;

  const matchEnd = matchIdx + cleanQuery.length;
  let snippetStart = Math.max(0, matchIdx - contextChars);
  let snippetEnd = Math.min(cleanText.length, matchEnd + contextChars);

  if (snippetStart > 0) {
    const spaceIdx = cleanText.indexOf(' ', snippetStart);
    if (spaceIdx !== -1 && spaceIdx < matchIdx) {
      snippetStart = spaceIdx + 1;
    }
  }

  if (snippetEnd < cleanText.length) {
    const spaceIdx = cleanText.lastIndexOf(' ', snippetEnd);
    if (spaceIdx > matchEnd) {
      snippetEnd = spaceIdx;
    }
  }

  return {
    before: cleanText.slice(snippetStart, matchIdx),
    match: cleanText.slice(matchIdx, matchEnd),
    after: cleanText.slice(matchEnd, snippetEnd),
    hasLeadingEllipsis: snippetStart > 0,
    hasTrailingEllipsis: snippetEnd < cleanText.length,
  };
}
