import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectPortableMode } from '../src/main/portable';

describe('detectPortableMode', () => {
  it('detects PORTABLE_EXECUTABLE_DIR', () => {
    const state = detectPortableMode({
      env: { PORTABLE_EXECUTABLE_DIR: 'E:\\Tools' },
      argv: [],
      execPath: 'C:\\Temp\\app.exe',
    });
    expect(state.isPortable).toBe(true);
    expect(state.source).toBe('portable-exe');
    expect(state.dataDir).toBe(path.join('E:\\Tools', 'Transcript Trimmer Batch Data'));
  });

  it('detects portable.flag next to executable', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ttrim-batch-port-'));
    try {
      fs.writeFileSync(path.join(tmp, 'portable.flag'), '1', 'utf8');
      const state = detectPortableMode({
        env: {},
        argv: [],
        execPath: path.join(tmp, 'Transcript Trimmer Batch.exe'),
      });
      expect(state.isPortable).toBe(true);
      expect(state.source).toBe('flag-file');
      expect(state.dataDir).toBe(path.join(tmp, 'data'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('defaults to standard mode when no trigger is present', () => {
    const state = detectPortableMode({
      env: {},
      argv: [],
      execPath: path.join(os.tmpdir(), 'nonexistent-dir', 'app.exe'),
    });
    expect(state.isPortable).toBe(false);
    expect(state.source).toBe('standard');
  });
});
