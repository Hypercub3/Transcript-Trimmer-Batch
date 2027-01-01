import { describe, expect, it } from 'vitest';
import { BatchRunner } from '../src/main/batchRunner';
import { editorStatesEqual, hasCustomEditorEdits } from '../src/shared/timelineEngine';
import {
  BatchFileItem,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_VAD_CONFIG,
  VadAnalysisData,
  VadConfig,
} from '../src/shared/types';

function makeMockItem(id: string, status: BatchFileItem['status'] = 'done'): BatchFileItem {
  return {
    id,
    filePath: `C:\\Audio\\${id}.wav`,
    fileName: `${id}.wav`,
    relativeDir: '',
    ext: 'WAV',
    isProject: false,
    durationSec: 4.0,
    fileSizeBytes: 128000,
    selected: true,
    status,
    stage: status === 'done' ? 'Export complete' : 'Queued',
    percent: status === 'done' ? 100 : 0,
    trimmedDurationSec: null,
    keptSegmentCount: null,
    fillersCutCount: 0,
    outputs: status === 'done' ? [`C:\\Out\\${id}_trimmed.mp3`] : [],
    timelinePreview: null,
    log: '',
    error: null,
    cachedVad: true,
    cachedTranscript: false,
    hasCustomVad: false,
    customVadConfig: null,
    manualOverrideCount: 0,
    wordEditCount: 0,
    hasTranscript: false,
    edited: false,
    projectPath: null,
  };
}

function makeMockVad(): VadAnalysisData {
  // 125 frames @ 0.032s = 4.0s. Quiet speech (0.45) at frames 20..50, loud speech (0.9) at 70..100
  const probs = new Array<number>(125).fill(0.05);
  for (let i = 20; i < 50; i++) probs[i] = 0.45;
  for (let i = 70; i < 100; i++) probs[i] = 0.9;
  return {
    sampleRate: 16000,
    frameSamples: 512,
    hopSec: 0.032,
    totalDuration: 4.0,
    probabilities: probs,
  };
}

describe('BatchRunner per-file VAD override & edit state', () => {
  it('pins Custom VAD on edited file, re-queues already-exported file, and protects it from Batch VAD updates', () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const itemA = makeMockItem('a', 'done');
    const itemB = makeMockItem('b', 'done');
    runner.setItems([itemA, itemB]);

    const vad = makeMockVad();

    // Seed item B as inheriting Batch VAD (startThreshold 0.50 -> keeps only loud burst = 1 segment)
    runner.saveEditorState({
      itemId: 'b',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    // Edit item A with Custom VAD (lower startThreshold 0.35 -> keeps BOTH bursts = 2 segments) + 1 manual cut
    const customVad: VadConfig = { ...DEFAULT_VAD_CONFIG, startThreshold: 0.35, endThreshold: 0.25 };
    let snap = runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [{ id: 'm1', start: 0.0, end: 0.2, action: 'cut', reason: 'waveform' }],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: true,
      customVadConfig: customVad,
      effectiveVadConfig: customVad,
      projectPath: null,
      markEdited: true,
    });

    const aAfterEdit = snap.items.find((i) => i.id === 'a')!;
    expect(aAfterEdit.hasCustomVad).toBe(true);
    expect(aAfterEdit.customVadConfig?.startThreshold).toBe(0.35);
    expect(aAfterEdit.edited).toBe(true);
    expect(aAfterEdit.status).toBe('queued'); // re-queued for Run Batch!
    expect(aAfterEdit.manualOverrideCount).toBe(1);
    expect(aAfterEdit.keptSegmentCount).toBe(2);

    // Now change the global Batch VAD to aggressive (0.95 -> 0 segments)
    const aggressiveBatch: VadConfig = { ...DEFAULT_VAD_CONFIG, startThreshold: 0.95, endThreshold: 0.85 };
    snap = runner.recomputeInheritedPreviews(aggressiveBatch);

    const aAfterBatchChange = snap.items.find((i) => i.id === 'a')!;
    const bAfterBatchChange = snap.items.find((i) => i.id === 'b')!;

    // Item A stays protected with its Custom VAD (still 2 segments)
    expect(aAfterBatchChange.hasCustomVad).toBe(true);
    expect(aAfterBatchChange.keptSegmentCount).toBe(2);

    // Item B inherited the new Batch VAD (drops to 0 segments)
    expect(bAfterBatchChange.hasCustomVad).toBe(false);
    expect(bAfterBatchChange.keptSegmentCount).toBe(0);

    // Resetting item A back to Batch VAD re-attaches it to aggressiveBatch (0 segments)
    snap = runner.resetItemVadToBatch('a', aggressiveBatch);
    const aAfterReset = snap.items.find((i) => i.id === 'a')!;
    expect(aAfterReset.hasCustomVad).toBe(false);
    expect(aAfterReset.customVadConfig).toBeNull();
    expect(aAfterReset.keptSegmentCount).toBe(0);
  });

  it('skips .ttrim project items cleanly in prep-ttrim mode and supports resetSelectedToQueued', async () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const projItem: BatchFileItem = {
      ...makeMockItem('proj', 'queued'),
      filePath: 'C:\\Audio\\episode.ttrim',
      fileName: 'episode.ttrim',
      ext: 'TTRIM',
      isProject: true,
      projectPath: 'C:\\Audio\\episode.ttrim',
    };
    const doneItem = makeMockItem('done-item', 'done');
    doneItem.selected = false;

    runner.setItems([projItem, doneItem]);

    const afterPrep = await runner.start({
      ...DEFAULT_BATCH_CONFIG,
      workflowMode: 'prep-ttrim',
    });
    const p = afterPrep.items.find((i) => i.id === 'proj')!;
    expect(p.status).toBe('skipped');
    expect(p.stage).toContain('.ttrim');

    // Only checked items are re-queued by resetSelectedToQueued
    const requeued = runner.resetSelectedToQueued();
    expect(requeued).toBe(1);
    const snap = runner.getSnapshot();
    expect(snap.items.find((i) => i.id === 'proj')!.status).toBe('queued');
    expect(snap.items.find((i) => i.id === 'done-item')!.status).toBe('done');
  });

  it('supports batch custom VAD presets, filler cuts, phrase cuts, and item removal by ID', () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const itemA = makeMockItem('a', 'done');
    const itemB = makeMockItem('b', 'done');
    runner.setItems([itemA, itemB]);

    const vad = makeMockVad();
    runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript: {
        model: 'test',
        diarized: false,
        estimatedWordTimings: false,
        createdAt: '2026-01-01T00:00:00Z',
        words: [
          { id: 'w1', text: 'Um', start: 0.6, end: 0.8 },
          { id: 'w2', text: 'you', start: 1.0, end: 1.2 },
          { id: 'w3', text: 'know,', start: 1.2, end: 1.5 },
          { id: 'w4', text: 'hello', start: 2.3, end: 2.8 },
        ],
        segments: [],
      },
      manualOverrides: [],
      wordEdits: {},
      fillerWords: ['um'],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    // Apply a custom VAD preset to both items at once
    const tightVad: VadConfig = { ...DEFAULT_VAD_CONFIG, startThreshold: 0.35, endThreshold: 0.25 };
    let snap = runner.applyCustomVadToItems(['a', 'b'], tightVad, 'Tight');
    expect(snap.items.every((i) => i.hasCustomVad && i.status === 'queued')).toBe(true);

    // Apply filler cuts across selection
    const fillerRes = runner.applyFillerCutsToItems(['a', 'b'], ['um'], DEFAULT_VAD_CONFIG);
    expect(fillerRes.filesUpdated).toBe(1);
    expect(fillerRes.wordsCut).toBe(1);
    expect(fillerRes.snapshot.items.find((i) => i.id === 'a')!.fillersCutCount).toBe(1);

    // Count & cut a multi-word phrase across selection
    const countRes = runner.countPhraseMatchesInItems(['a', 'b'], 'you know');
    expect(countRes).toEqual({ matchedFiles: 1, matchedWords: 2 });

    const cutRes = runner.cutPhraseInItems(['a', 'b'], 'you know', DEFAULT_VAD_CONFIG);
    expect(cutRes.filesUpdated).toBe(1);
    expect(cutRes.wordsCut).toBe(2);
    expect(cutRes.snapshot.items.find((i) => i.id === 'a')!.manualOverrideCount).toBe(3);

    // Remove item B by ID
    runner.removeItems(['b']);
    snap = runner.getSnapshot();
    expect(snap.items.map((i) => i.id)).toEqual(['a']);
  });

  it('clears Edited badge and restores stage when Custom VAD is reset back to Batch default', () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const vad = makeMockVad();
    const transcript = {
      model: 'test-model',
      diarized: false,
      estimatedWordTimings: false,
      createdAt: '2026-01-01T00:00:00Z',
      words: [
        { id: 'w1', text: 'Hello', start: 0.6, end: 0.9 },
        { id: 'w2', text: 'world', start: 2.3, end: 2.7 },
      ],
      segments: [],
    };
    const itemA: BatchFileItem = {
      ...makeMockItem('a', 'queued'),
      stage: 'Transcribed (2 words) · ready',
      cachedTranscript: true,
      hasTranscript: true,
    };
    runner.setItems([itemA]);

    // Seed initial transcribed state (unedited, inheriting Batch VAD)
    runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    // 1. User changes preset in editor (debounced auto-save marks item Edited)
    const customVad: VadConfig = { ...DEFAULT_VAD_CONFIG, startThreshold: 0.35, endThreshold: 0.25 };
    let snap = runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: true,
      customVadConfig: customVad,
      effectiveVadConfig: customVad,
      projectPath: null,
      markEdited: true,
    });
    expect(snap.items[0].edited).toBe(true);
    expect(snap.items[0].hasCustomVad).toBe(true);
    expect(snap.items[0].stage).toBe('Edited · ready to export');

    // 2. User clicks "Reset to Batch" -> reverts to inheriting Batch VAD -> Edited clears & stage restores
    snap = runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });
    expect(snap.items[0].edited).toBe(false);
    expect(snap.items[0].hasCustomVad).toBe(false);
    expect(snap.items[0].stage).toBe('Transcribed (2 words) · ready');

    // 3. Same via queue context menu "Reset Custom VAD to Batch" when item was edited solely by Custom VAD
    runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: true,
      customVadConfig: customVad,
      effectiveVadConfig: customVad,
      projectPath: null,
      markEdited: true,
    });
    snap = runner.resetItemsVadToBatch(['a'], DEFAULT_VAD_CONFIG);
    expect(snap.items[0].edited).toBe(false);
    expect(snap.items[0].hasCustomVad).toBe(false);
    expect(snap.items[0].stage).toBe('Transcribed (2 words) · ready');

    // 4. If item also has manual overrides, resetting VAD to Batch keeps Edited = true
    runner.saveEditorState({
      itemId: 'a',
      vad,
      waveform: null,
      transcript,
      manualOverrides: [{ id: 'c1', start: 0.6, end: 0.9, action: 'cut', reason: 'word' }],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: true,
      customVadConfig: customVad,
      effectiveVadConfig: customVad,
      projectPath: null,
      markEdited: true,
    });
    snap = runner.resetItemsVadToBatch(['a'], DEFAULT_VAD_CONFIG);
    expect(snap.items[0].hasCustomVad).toBe(false);
    expect(snap.items[0].edited).toBe(true);
  });

  it('restores done status when edits to an exported file are reset/undone back to baseline', () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const vad = makeMockVad();
    const doneItem = makeMockItem('done1', 'done');
    runner.setItems([doneItem]);

    // Edit VAD on an already-exported file -> marks Edited and queues
    const customVad: VadConfig = { ...DEFAULT_VAD_CONFIG, startThreshold: 0.35, endThreshold: 0.25 };
    let snap = runner.saveEditorState({
      itemId: 'done1',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: true,
      customVadConfig: customVad,
      effectiveVadConfig: customVad,
      projectPath: null,
      markEdited: true,
    });
    expect(snap.items[0].edited).toBe(true);
    expect(snap.items[0].status).toBe('queued');

    // Reset back to baseline -> restores done status and clears Edited
    snap = runner.saveEditorState({
      itemId: 'done1',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });
    expect(snap.items[0].edited).toBe(false);
    expect(snap.items[0].status).toBe('done');
    expect(snap.items[0].stage).toBe('Export complete');
    expect(snap.items[0].percent).toBe(100);
  });

  it('compares editable editor states cleanly for baseline and custom-edit checks', () => {
    const base = {
      hasCustomVad: false,
      vadConfig: { ...DEFAULT_VAD_CONFIG },
      manualOverrides: [],
      wordEdits: {},
    };
    const altBatchVad: VadConfig = { ...DEFAULT_VAD_CONFIG, minSilenceMs: 250 };

    // Inheriting Batch VAD ignores vadConfig values when both have hasCustomVad = false
    expect(
      editorStatesEqual(base, { ...base, vadConfig: altBatchVad })
    ).toBe(true);
    expect(hasCustomEditorEdits(base)).toBe(false);

    // Pinning custom VAD differs from baseline even with identical numbers
    const pinned = { ...base, hasCustomVad: true };
    expect(editorStatesEqual(base, pinned)).toBe(false);
    expect(hasCustomEditorEdits(pinned)).toBe(true);

    // Manual overrides and word edits are detected
    const withWordEdit = { ...base, wordEdits: { w1: 'fixed' } };
    expect(editorStatesEqual(base, withWordEdit)).toBe(false);
    expect(hasCustomEditorEdits(withWordEdit)).toBe(true);
  });

  it('clears manual overrides across selected queue items while restoring baseline or queueing done items', () => {
    const runner = new BatchRunner({ getApiKey: () => null });
    const vad = makeMockVad();
    const unexportedItem: BatchFileItem = {
      ...makeMockItem('q1', 'queued'),
      outputs: [],
      stage: 'VAD analyzed · ready',
    };
    const doneItem = makeMockItem('d1', 'done');
    runner.setItems([unexportedItem, doneItem]);

    // Seed unexported item with only manual overrides (no Custom VAD, no word edits)
    runner.saveEditorState({
      itemId: 'q1',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [
        { id: 'c1', start: 0.6, end: 0.9, action: 'cut', reason: 'filler' },
        { id: 'c2', start: 2.3, end: 2.6, action: 'cut', reason: 'waveform' },
      ],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: true,
    });

    // Seed already-exported item with 1 override, then pretend it was exported (done)
    runner.saveEditorState({
      itemId: 'd1',
      vad,
      waveform: null,
      transcript: null,
      manualOverrides: [{ id: 'c3', start: 2.3, end: 2.7, action: 'cut', reason: 'word' }],
      wordEdits: {},
      fillerWords: [],
      hasCustomVad: false,
      customVadConfig: null,
      effectiveVadConfig: { ...DEFAULT_VAD_CONFIG },
      projectPath: null,
      markEdited: false,
    });

    expect(runner.getSnapshot().items.find((i) => i.id === 'q1')!.edited).toBe(true);

    const res = runner.clearManualOverridesInItems(['q1', 'd1'], DEFAULT_VAD_CONFIG);
    expect(res.filesUpdated).toBe(2);
    expect(res.overridesCleared).toBe(3);

    const q1 = res.snapshot.items.find((i) => i.id === 'q1')!;
    const d1 = res.snapshot.items.find((i) => i.id === 'd1')!;

    expect(q1.manualOverrideCount).toBe(0);
    expect(q1.fillersCutCount).toBe(0);
    expect(q1.edited).toBe(false);
    expect(q1.status).toBe('queued');

    expect(d1.manualOverrideCount).toBe(0);
    expect(d1.edited).toBe(true);
    expect(d1.status).toBe('queued');
    expect(d1.stage).toContain('overrides cleared');
  });
});
