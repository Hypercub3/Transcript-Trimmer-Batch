import { MAX_RECENT_PROJECTS, RecentProjectEntry } from './types';

export function normalizeRecentProjectPathKey(filePath: string): string {
  return filePath.trim().replace(/[\\/]+/g, '/').toLowerCase();
}

function deriveProjectNameFromPath(filePath: string): string {
  const base = filePath.trim().split(/[\\/]/).pop() || filePath.trim();
  return base.replace(/\.(tbatch|ttrim-batch)$/i, '') || base;
}

export function sanitizeRecentProjects(
  entries: unknown,
  maxCount = MAX_RECENT_PROJECTS
): RecentProjectEntry[] {
  if (!Array.isArray(entries) || maxCount <= 0) return [];
  const seen = new Set<string>();
  const result: RecentProjectEntry[] = [];

  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw as Partial<RecentProjectEntry>;
    if (typeof candidate.filePath !== 'string' || !candidate.filePath.trim()) continue;

    const filePath = candidate.filePath.trim();
    const key = normalizeRecentProjectPathKey(filePath);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const projectName =
      typeof candidate.projectName === 'string' && candidate.projectName.trim()
        ? candidate.projectName.trim()
        : deriveProjectNameFromPath(filePath);

    const lastOpenedAt =
      typeof candidate.lastOpenedAt === 'string' && candidate.lastOpenedAt.trim()
        ? candidate.lastOpenedAt.trim()
        : '';

    const entry: RecentProjectEntry = {
      filePath,
      projectName,
      lastOpenedAt,
    };

    if (
      typeof candidate.fileCount === 'number' &&
      Number.isFinite(candidate.fileCount) &&
      candidate.fileCount >= 0
    ) {
      entry.fileCount = Math.floor(candidate.fileCount);
    }

    result.push(entry);
    if (result.length >= maxCount) break;
  }

  return result;
}

export function upsertRecentProject(
  entries: RecentProjectEntry[],
  entry: RecentProjectEntry,
  maxCount = MAX_RECENT_PROJECTS
): RecentProjectEntry[] {
  const sanitized = sanitizeRecentProjects([entry], 1);
  if (sanitized.length === 0) {
    return sanitizeRecentProjects(entries, maxCount);
  }
  const nextEntry = sanitized[0];
  const targetKey = normalizeRecentProjectPathKey(nextEntry.filePath);
  const remaining = sanitizeRecentProjects(entries, maxCount).filter(
    (item) => normalizeRecentProjectPathKey(item.filePath) !== targetKey
  );
  return [nextEntry, ...remaining].slice(0, maxCount);
}

export function removeRecentProject(
  entries: RecentProjectEntry[],
  filePath: string
): RecentProjectEntry[] {
  const targetKey = normalizeRecentProjectPathKey(filePath);
  if (!targetKey) return sanitizeRecentProjects(entries);
  return sanitizeRecentProjects(entries).filter(
    (item) => normalizeRecentProjectPathKey(item.filePath) !== targetKey
  );
}
