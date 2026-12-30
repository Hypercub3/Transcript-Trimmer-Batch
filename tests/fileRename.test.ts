import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { splitFileName, validateRenamedFileName } from '../src/shared/fileRename';
import { filterShortcuts, KEYBOARD_SHORTCUTS } from '../src/shared/shortcuts';
import { BatchRunner } from '../src/main/batchRunner';
import { BatchFileItem, DEFAULT_VAD_CONFIG } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttrim-rename-'));
  tempDirs.push(dir);
  return dir;
}

function makeItem(filePath: string, isProject = false): BatchFileItem {
  const fileName = path.basename(filePath);
  const ext = path.extname(fileName).slice(1).toUpperCase();
  return {
    id: `item-${Math.random().toString(36).slice(2, 8)}`,
    filePath,
    fileName,
    relativeDir: '',
    ext,
    isProject,
    durationSec: 12.5,
    fileSizeBytes: 1024,
    selected: true,
    status: 'queued',
    stage: 'Queued',
    percent: 0,
    trimmedDurationSec: null,
    keptSegmentCount: null,
    fillersCutCount: 0,
    outputs: [],
    timelinePreview: null,
    log: '',
    error: null,
    cachedVad: false,
    cachedTranscript: false,
    hasCustomVad: false,
    customVadConfig: null,
    manualOverrideCount: 0,
    wordEditCount: 0,
    hasTranscript: false,
    edited: false,
    projectPath: isProject ? filePath : null,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('fileRename validation helpers', () => {
  it('splits base names and extensions accurately', () => {
    expect(splitFileName('interview.mp3')).toEqual({ baseName: 'interview', ext: '.mp3' });
    expect(splitFileName('ep.01.final.wav')).toEqual({ baseName: 'ep.01.final', ext: '.wav' });
    expect(splitFileName('README')).toEqual({ baseName: 'README', ext: '' });
  });

  it('preserves original extension and strips duplicate extension input', () => {
    const res1 = validateRenamedFileName('interview.mp3', 'episode-01');
    expect(res1).toEqual({
      ok: true,
      fileName: 'episode-01.mp3',
      baseName: 'episode-01',
      ext: '.mp3',
      unchanged: false,
    });

    const res2 = validateRenamedFileName('interview.mp3', 'episode-01.MP3');
    expect(res2).toEqual({
      ok: true,
      fileName: 'episode-01.mp3',
      baseName: 'episode-01',
      ext: '.mp3',
      unchanged: false,
    });
  });

  it('distinguishes exact unchanged names from case-only renames', () => {
    const unchanged = validateRenamedFileName('Track.wav', 'Track');
    expect(unchanged.ok && unchanged.unchanged).toBe(true);

    const caseOnly = validateRenamedFileName('track.wav', 'Track');
    expect(caseOnly.ok && caseOnly.unchanged).toBe(false);
  });

  it('rejects empty, illegal, trailing-dot, and reserved Windows names', () => {
    expect(validateRenamedFileName('a.mp3', '   ').ok).toBe(false);
    expect(validateRenamedFileName('a.mp3', 'bad:name').ok).toBe(false);
    expect(validateRenamedFileName('a.mp3', 'bad/name').ok).toBe(false);
    expect(validateRenamedFileName('a.mp3', 'trailing.').ok).toBe(false);
    expect(validateRenamedFileName('a.mp3', 'CON').ok).toBe(false);
    expect(validateRenamedFileName('a.mp3', 'lpt1').ok).toBe(false);
  });
});

describe('BatchRunner.renameItem', () => {
  it('renames a media file on disk and preserves work state and overrides', async () => {
    const dir = makeTempDir();
    const oldPath = path.join(dir, 'clip01.wav');
    fs.writeFileSync(oldPath, 'fake-audio');

    const runner = new BatchRunner({ getApiKey: () => null });
    const item = makeItem(oldPath);
    runner.setItems([item]);
    runner.saveEditorState({
      itemId: item.id,
      vad: null,
      waveform: null,
      transcript: null,
      manualOverrides: [{ id: 'm1', start: 1, end: 2, action: 'cut', reason: 'waveform' }],
      wordEdits: {},
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: true,
    });

    const result = await runner.renameItem(item.id, 'intro_take_2');
    const expectedPath = path.join(dir, 'intro_take_2.wav');

    expect(result.oldPath).toBe(oldPath);
    expect(result.newPath).toBe(expectedPath);
    expect(result.item.fileName).toBe('intro_take_2.wav');
    expect(result.item.filePath).toBe(expectedPath);
    expect(result.item.manualOverrideCount).toBe(1);
    expect(fs.existsSync(oldPath)).toBe(false);
    expect(fs.existsSync(expectedPath)).toBe(true);

    const exported = runner.exportSessionData({
      workflowMode: 'trim-export',
      vadPresetId: 'preset-natural',
      vadConfig: { ...DEFAULT_VAD_CONFIG },
      transcribeEnabled: false,
      transcribeOptions: { model: 'openai/whisper-large-v3-turbo', diarize: false },
      autoCutFillers: false,
      fillerWords: [],
      audioFormat: 'mp3',
      bitrateKbps: 192,
      normalizeLoudness: false,
      targetLufs: -16,
      exportTranscripts: { txt: false, srt: false, vtt: false, json: false },
      alsoSaveTtrim: false,
      outputDir: '',
      preserveSubfolders: false,
      namingPattern: '{name}_trimmed',
      collisionPolicy: 'skip',
      maxWorkers: 1,
      maxRetries: 1,
    });
    expect(exported.workStates[item.id]?.sourceFilePath).toBe(expectedPath);
  });

  it('supports case-only renames and rejects collisions with existing files', async () => {
    const dir = makeTempDir();
    const pathA = path.join(dir, 'alpha.mp3');
    const pathB = path.join(dir, 'beta.mp3');
    fs.writeFileSync(pathA, 'a');
    fs.writeFileSync(pathB, 'b');

    const runner = new BatchRunner({ getApiKey: () => null });
    const itemA = makeItem(pathA);
    runner.setItems([itemA]);

    const caseRes = await runner.renameItem(itemA.id, 'Alpha');
    expect(caseRes.item.fileName).toBe('Alpha.mp3');

    await expect(runner.renameItem(itemA.id, 'beta')).rejects.toThrow(/already exists/i);
  });

  it('updates projectPath when renaming a .ttrim project item', async () => {
    const dir = makeTempDir();
    const oldProj = path.join(dir, 'ep1.ttrim');
    fs.writeFileSync(oldProj, '{}');

    const runner = new BatchRunner({ getApiKey: () => null });
    const item = makeItem(oldProj, true);
    runner.setItems([item]);

    const res = await runner.renameItem(item.id, 'ep1_renamed');
    expect(res.item.fileName).toBe('ep1_renamed.ttrim');
    expect(res.item.projectPath).toBe(path.join(dir, 'ep1_renamed.ttrim'));
    expect(fs.existsSync(path.join(dir, 'ep1_renamed.ttrim'))).toBe(true);
  });

  it('registers rename-file shortcut in KEYBOARD_SHORTCUTS', () => {
    const matches = filterShortcuts(KEYBOARD_SHORTCUTS, 'Shift+F2');
    expect(matches.some((s) => s.id === 'rename-file')).toBe(true);
  });
});
