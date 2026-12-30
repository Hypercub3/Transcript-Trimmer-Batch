import { describe, expect, it } from 'vitest';
import {
  normalizeRecentProjectPathKey,
  removeRecentProject,
  sanitizeRecentProjects,
  upsertRecentProject,
} from '../src/shared/recentProjects';
import { MAX_RECENT_PROJECTS, RecentProjectEntry } from '../src/shared/types';

function makeEntry(index: number, overrides: Partial<RecentProjectEntry> = {}): RecentProjectEntry {
  return {
    filePath: `C:\\Projects\\Episode-${index}.tbatch`,
    projectName: `Episode-${index}`,
    lastOpenedAt: `2026-12-29T10:${String(index).padStart(2, '0')}:00.000Z`,
    fileCount: index,
    ...overrides,
  };
}

describe('recentProjects helpers', () => {
  it('caps recent projects at 15 most recently opened entries', () => {
    expect(MAX_RECENT_PROJECTS).toBe(15);

    let list: RecentProjectEntry[] = [];
    for (let i = 1; i <= 20; i += 1) {
      list = upsertRecentProject(list, makeEntry(i));
    }

    expect(list).toHaveLength(15);
    expect(list[0].projectName).toBe('Episode-20');
    expect(list[14].projectName).toBe('Episode-6');
  });

  it('moves re-opened projects to the top and deduplicates case/slash variants', () => {
    let list: RecentProjectEntry[] = [makeEntry(1), makeEntry(2), makeEntry(3)];
    list = upsertRecentProject(list, {
      filePath: 'c:/projects/episode-2.tbatch',
      projectName: 'Episode-2 Updated',
      lastOpenedAt: '2026-12-29T12:00:00.000Z',
      fileCount: 9,
    });

    expect(list).toHaveLength(3);
    expect(list[0].projectName).toBe('Episode-2 Updated');
    expect(list[0].fileCount).toBe(9);
    expect(list.map((e) => normalizeRecentProjectPathKey(e.filePath))).toEqual([
      'c:/projects/episode-2.tbatch',
      'c:/projects/episode-1.tbatch',
      'c:/projects/episode-3.tbatch',
    ]);
  });

  it('removes a single entry regardless of path casing or slash style', () => {
    const list: RecentProjectEntry[] = [makeEntry(1), makeEntry(2), makeEntry(3)];
    const next = removeRecentProject(list, 'c:/projects/EPISODE-2.TBATCH');
    expect(next.map((e) => e.projectName)).toEqual(['Episode-1', 'Episode-3']);
  });

  it('sanitizes malformed persisted data and derives missing project names', () => {
    const sanitized = sanitizeRecentProjects([
      null,
      { filePath: '' },
      { filePath: 'D:\\Audio\\Show-01.tbatch' },
      { filePath: 'd:/audio/show-01.tbatch', projectName: 'Duplicate' },
      { filePath: 'D:\\Audio\\Show-02.ttrim-batch', fileCount: 4.8 },
    ]);

    expect(sanitized).toEqual([
      {
        filePath: 'D:\\Audio\\Show-01.tbatch',
        projectName: 'Show-01',
        lastOpenedAt: '',
      },
      {
        filePath: 'D:\\Audio\\Show-02.ttrim-batch',
        projectName: 'Show-02',
        lastOpenedAt: '',
        fileCount: 4,
      },
    ]);
  });
});
