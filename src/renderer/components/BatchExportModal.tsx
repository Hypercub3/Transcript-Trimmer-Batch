import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileText, X } from 'lucide-react';
import {
  AudioExportFormat,
  BatchCollisionPolicy,
  BatchFileItem,
  BatchJobConfig,
  BatchTranscriptExportOptions,
  ExportTranscriptFormats,
  TranscriptExportTiming,
} from '@shared/types';
import {
  formatBatchOutputFileName,
  formatDurationHuman,
  getEnabledTranscriptFormats,
} from '@shared/timelineEngine';

export interface BatchExportModalProps {
  items: BatchFileItem[];
  config: BatchJobConfig;
  initialTranscriptsOnly?: boolean;
  onClose: () => void;
  onExportBatch: (overrideConfig: BatchJobConfig) => void;
  onExportTranscriptsDirect: (
    options: Omit<BatchTranscriptExportOptions, 'batchVadConfig'>
  ) => Promise<void>;
}

export const BatchExportModal: React.FC<BatchExportModalProps> = ({
  items,
  config,
  initialTranscriptsOnly,
  onClose,
  onExportBatch,
  onExportTranscriptsDirect,
}) => {
  const transcribedItems = useMemo(() => items.filter((i) => i.hasTranscript), [items]);
  const untranscribedCount = items.length - transcribedItems.length;
  const totalDurationSec = useMemo(
    () => items.reduce((acc, i) => acc + i.durationSec, 0),
    [items]
  );
  const canExportTranscriptsOnly = transcribedItems.length > 0;

  const startInTranscriptsOnly =
    canExportTranscriptsOnly &&
    (initialTranscriptsOnly !== undefined ? initialTranscriptsOnly : Boolean(config.transcriptsOnly));

  const [transcriptsOnly, setTranscriptsOnly] = useState<boolean>(startInTranscriptsOnly);
  const [audioFormat, setAudioFormat] = useState<AudioExportFormat>(config.audioFormat);
  const [bitrateKbps, setBitrateKbps] = useState<number>(config.bitrateKbps);
  const [normalizeLoudness, setNormalizeLoudness] = useState<boolean>(config.normalizeLoudness);
  const [targetLufs, setTargetLufs] = useState<number>(config.targetLufs);
  const [alsoSaveTtrim, setAlsoSaveTtrim] = useState<boolean>(config.alsoSaveTtrim);
  const [formats, setFormats] = useState<ExportTranscriptFormats>(() => {
    const initial = { ...config.exportTranscripts };
    if (startInTranscriptsOnly && getEnabledTranscriptFormats(initial).length === 0) {
      initial.txt = true;
    }
    return initial;
  });
  const [timing, setTiming] = useState<TranscriptExportTiming>(
    config.transcriptTiming === 'original' ? 'original' : 'retimed'
  );
  const [outputDir, setOutputDir] = useState(config.outputDir);
  const [namingPattern, setNamingPattern] = useState(() =>
    startInTranscriptsOnly && config.transcriptTiming === 'original'
      ? '{name}'
      : config.namingPattern || '{name}_trimmed'
  );
  const [patternTouched, setPatternTouched] = useState(false);
  const [collisionPolicy, setCollisionPolicy] = useState<BatchCollisionPolicy>(
    config.collisionPolicy
  );
  const [preserveSubfolders, setPreserveSubfolders] = useState(config.preserveSubfolders);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !exporting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [exporting, onClose]);

  const isLossy = audioFormat === 'mp3' || audioFormat === 'm4a' || audioFormat === 'ogg';
  const enabledFormats = useMemo(() => getEnabledTranscriptFormats(formats), [formats]);

  const previewFileNames = useMemo(() => {
    const sample = (transcriptsOnly ? transcribedItems[0] : items[0]) ?? items[0];
    const baseName = (sample?.fileName ?? 'recording.wav').replace(/\.[^.]+$/, '') || 'recording';
    if (transcriptsOnly) {
      const exts = enabledFormats.length > 0 ? enabledFormats : (['txt'] as const);
      return exts.map((ext) => formatBatchOutputFileName(baseName, namingPattern, ext)).join(', ');
    }
    const audioName = formatBatchOutputFileName(baseName, namingPattern, audioFormat);
    if (transcribedItems.length > 0 && enabledFormats.length > 0) {
      return `${audioName} + ${enabledFormats.map((e) => `.${e}`).join(', ')}`;
    }
    return audioName;
  }, [transcriptsOnly, transcribedItems, items, enabledFormats, namingPattern, audioFormat]);

  const handleModeChange = (nextTranscriptsOnly: boolean) => {
    if (nextTranscriptsOnly && !canExportTranscriptsOnly) return;
    setTranscriptsOnly(nextTranscriptsOnly);
    if (nextTranscriptsOnly && enabledFormats.length === 0) {
      setFormats((prev) => ({ ...prev, txt: true }));
    }
    if (!patternTouched) {
      setNamingPattern(
        nextTranscriptsOnly && timing === 'original'
          ? '{name}'
          : config.namingPattern || '{name}_trimmed'
      );
    }
  };

  const handleTimingChange = (next: TranscriptExportTiming) => {
    setTiming(next);
    if (!patternTouched && transcriptsOnly) {
      setNamingPattern(
        next === 'original' ? '{name}' : config.namingPattern || '{name}_trimmed'
      );
    }
  };

  const handleBrowseOutputDir = async () => {
    const picked = await window.batchApi.pickOutputDir(outputDir || undefined);
    if (picked) setOutputDir(picked);
  };

  const canSubmit = transcriptsOnly
    ? enabledFormats.length > 0 && transcribedItems.length > 0
    : items.length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exporting || !canSubmit) return;

    const cleanPattern =
      namingPattern.trim() ||
      (transcriptsOnly && timing === 'original' ? '{name}' : '{name}_trimmed');

    if (transcriptsOnly) {
      setExporting(true);
      setError(null);
      try {
        await onExportTranscriptsDirect({
          exportTranscripts: formats,
          transcriptTiming: timing,
          outputDir,
          namingPattern: cleanPattern,
          preserveSubfolders,
          collisionPolicy,
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setExporting(false);
      }
      return;
    }

    const overrideConfig: BatchJobConfig = {
      ...config,
      workflowMode: 'trim-export',
      transcriptsOnly: false,
      transcriptTiming: 'retimed',
      audioFormat,
      bitrateKbps,
      normalizeLoudness,
      targetLufs,
      exportTranscripts: { ...formats },
      alsoSaveTtrim,
      outputDir,
      namingPattern: cleanPattern,
      preserveSubfolders,
      collisionPolicy,
    };
    onClose();
    onExportBatch(overrideConfig);
  };

  const isSingle = items.length === 1;

  return (
    <div className="modal-backdrop" onClick={!exporting ? onClose : undefined}>
      <div
        className="modal-card"
        style={{ maxWidth: 520 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {transcriptsOnly ? (
              <FileText size={15} style={{ color: 'var(--accent)' }} />
            ) : (
              <Download size={15} style={{ color: 'var(--accent)' }} />
            )}
            <span>
              {transcriptsOnly
                ? `Export Transcript${transcribedItems.length === 1 ? '' : `s (${transcribedItems.length})`}`
                : isSingle
                  ? 'Export Selected File'
                  : `Export Selected (${items.length} files)`}
            </span>
          </div>
          <button className="btn btn-ghost btn-icon btn-sm" disabled={exporting} onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="mode-toggle-pill export-mode-pill" role="tablist" aria-label="Export mode">
              <button
                type="button"
                role="tab"
                aria-selected={!transcriptsOnly}
                className={`mode-toggle-btn ${!transcriptsOnly ? 'active' : ''}`}
                disabled={exporting}
                onClick={() => handleModeChange(false)}
              >
                Audio + Transcripts
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={transcriptsOnly}
                className={`mode-toggle-btn ${transcriptsOnly ? 'active' : ''}`}
                disabled={exporting || !canExportTranscriptsOnly}
                title={
                  canExportTranscriptsOnly
                    ? 'Write selected transcript files directly without rendering audio'
                    : 'Transcribe at least one selected file first to export transcripts only'
                }
                onClick={() => handleModeChange(true)}
              >
                Transcripts Only
              </button>
            </div>

            <div className="stats-card">
              <div className="stat-item">
                <span className="stat-label">Selection</span>
                <span
                  className="stat-val"
                  style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  title={isSingle ? items[0].fileName : `${items.length} selected files`}
                >
                  {isSingle
                    ? items[0].fileName
                    : `${items.length} files (${transcribedItems.length} transcribed)`}
                </span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Total Audio</span>
                <span className="stat-val" style={{ color: 'var(--kept)' }}>
                  {formatDurationHuman(totalDurationSec)}
                </span>
              </div>
            </div>

            {transcriptsOnly && untranscribedCount > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Exporting transcripts for <strong>{transcribedItems.length}</strong> transcribed file
                {transcribedItems.length === 1 ? '' : 's'} ({untranscribedCount} untranscribed file
                {untranscribedCount === 1 ? '' : 's'} in selection will be skipped).
              </div>
            )}

            {!transcriptsOnly ? (
              <>
                <div className="two-col">
                  <div className="form-field">
                    <label className="form-label">Audio Format</label>
                    <select
                      className="select"
                      disabled={exporting}
                      value={audioFormat}
                      onChange={(e) => setAudioFormat(e.target.value as AudioExportFormat)}
                    >
                      <option value="mp3">MP3 (Compatible)</option>
                      <option value="wav">WAV (Lossless PCM)</option>
                      <option value="m4a">M4A (AAC)</option>
                      <option value="flac">FLAC (Lossless)</option>
                      <option value="ogg">OGG (Vorbis)</option>
                    </select>
                  </div>
                  <div className="form-field">
                    <label className="form-label">{isLossy ? 'Bitrate (kbps)' : 'Bitrate'}</label>
                    <select
                      className="select"
                      disabled={exporting || !isLossy}
                      value={bitrateKbps}
                      onChange={(e) => setBitrateKbps(Number(e.target.value))}
                    >
                      <option value={96}>96 kbps (Compact Speech)</option>
                      <option value={128}>128 kbps</option>
                      <option value={192}>192 kbps (Recommended)</option>
                      <option value={256}>256 kbps</option>
                      <option value={320}>320 kbps</option>
                    </select>
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">Loudness Normalization (EBU R128)</label>
                  <select
                    className="select"
                    disabled={exporting}
                    value={normalizeLoudness ? String(targetLufs) : 'off'}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNormalizeLoudness(v !== 'off');
                      if (v !== 'off') setTargetLufs(Number(v));
                    }}
                  >
                    <option value="off">Off (Original gain)</option>
                    <option value="-16">-16 LUFS (Podcasts — Recommended)</option>
                    <option value="-14">-14 LUFS (YouTube / Streaming)</option>
                    <option value="-19">-19 LUFS (Mono Speech)</option>
                    <option value="-23">-23 LUFS (Broadcast)</option>
                  </select>
                </div>

                <div className="form-field">
                  <span className="form-label">Re-timed Transcripts</span>
                  <div className="tx-grid">
                    {(['txt', 'srt', 'vtt', 'json'] as const).map((ext) => (
                      <label key={ext} className="tx-chip">
                        <input
                          type="checkbox"
                          disabled={exporting}
                          checked={formats[ext]}
                          onChange={(e) =>
                            setFormats((prev) => ({ ...prev, [ext]: e.target.checked }))
                          }
                        />
                        <span>{ext.toUpperCase()}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <label className="check-row compact">
                  <input
                    type="checkbox"
                    disabled={exporting}
                    checked={alsoSaveTtrim}
                    onChange={(e) => setAlsoSaveTtrim(e.target.checked)}
                  />
                  <span>Also save companion .ttrim project per file</span>
                </label>
              </>
            ) : (
              <>
                <div className="form-field">
                  <label className="form-label">Transcript Content &amp; Timing</label>
                  <select
                    className="select"
                    disabled={exporting}
                    value={timing}
                    onChange={(e) => handleTimingChange(e.target.value as TranscriptExportTiming)}
                  >
                    <option value="retimed">
                      Edited &amp; Re-timed (cut words removed, timestamps match trimmed audio)
                    </option>
                    <option value="original">
                      Original Timeline (all words kept with typo fixes, original timestamps)
                    </option>
                  </select>
                </div>

                <div className="form-field">
                  <span className="form-label">Transcript Formats (skips audio encoding)</span>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {(
                      [
                        ['txt', 'Plain Text (.txt)'],
                        ['srt', 'SubRip Subtitles (.srt)'],
                        ['vtt', 'WebVTT (.vtt)'],
                        ['json', 'Word-Timed JSON (.json)'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="checkbox-row" style={{ padding: '6px 10px' }}>
                        <input
                          type="checkbox"
                          disabled={exporting}
                          checked={formats[key]}
                          onChange={(e) =>
                            setFormats((prev) => ({ ...prev, [key]: e.target.checked }))
                          }
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  {enabledFormats.length === 0 && (
                    <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 4 }}>
                      Select at least one transcript format.
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="divider" />

            <div className="form-field">
              <label className="form-label">Output Folder (blank = beside each source file)</label>
              <div className="row-gap">
                <input
                  className="input mono"
                  style={{ flex: 1, minWidth: 0 }}
                  placeholder="Same folder as each source file"
                  disabled={exporting}
                  value={outputDir}
                  onChange={(e) => setOutputDir(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={exporting}
                  onClick={() => void handleBrowseOutputDir()}
                >
                  Browse
                </button>
              </div>
            </div>

            <div className="two-col">
              <div className="form-field">
                <label className="form-label">Naming Pattern</label>
                <input
                  className="input mono"
                  disabled={exporting}
                  value={namingPattern}
                  onChange={(e) => {
                    setPatternTouched(true);
                    setNamingPattern(e.target.value);
                  }}
                />
                <div className="naming-preview mono" title={`Preview: ${previewFileNames}`}>
                  → {previewFileNames}
                </div>
              </div>
              <div className="form-field">
                <label className="form-label">If File Exists</label>
                <select
                  className="select"
                  disabled={exporting}
                  value={collisionPolicy}
                  onChange={(e) => setCollisionPolicy(e.target.value as BatchCollisionPolicy)}
                >
                  <option value="skip">Skip (Resume)</option>
                  <option value="overwrite">Overwrite</option>
                  <option value="suffix">Auto-suffix (_1)</option>
                </select>
              </div>
            </div>

            <label className="check-row compact">
              <input
                type="checkbox"
                disabled={exporting}
                checked={preserveSubfolders}
                onChange={(e) => setPreserveSubfolders(e.target.checked)}
              />
              <span>Preserve input subfolder structure</span>
            </label>

            {error && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'var(--cut-soft)',
                  color: 'var(--cut)',
                  fontSize: 12,
                }}
              >
                {error}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" disabled={exporting} onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={exporting || !canSubmit}
            >
              {transcriptsOnly ? <FileText size={13} /> : <Download size={13} />}
              <span>
                {exporting
                  ? 'Exporting...'
                  : transcriptsOnly
                    ? `Export Transcript${transcribedItems.length === 1 && enabledFormats.length === 1 ? '' : 's'}`
                    : isSingle
                      ? 'Export File'
                      : `Export Selected (${items.length})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
