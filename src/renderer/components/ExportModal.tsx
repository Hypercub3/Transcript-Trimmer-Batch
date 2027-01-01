import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, FileText, FolderOpen, Square, X } from 'lucide-react';
import {
  AudioExportFormat,
  ExportOptions,
  ExportProgress,
  ExportResult,
  SingleExportPreferences,
  TimeInterval,
  TranscriptExportTiming,
} from '@shared/types';
import {
  computeTrimmedDuration,
  formatClockTime,
  getEnabledTranscriptFormats,
} from '@shared/timelineEngine';

interface ExportModalProps {
  fileName: string;
  selectionLabel?: string;
  initialPreferences: SingleExportPreferences;
  defaultCrossfadeMs: number;
  hasTranscript: boolean;
  forceTranscriptOnly?: boolean;
  originalDuration?: number;
  keptIntervals: TimeInterval[];
  exporting: boolean;
  progress: ExportProgress | null;
  result: ExportResult | null;
  error: string | null;
  onClose: () => void;
  onPreferencesChange?: (prefs: SingleExportPreferences) => void;
  onStartExport: (options: Omit<ExportOptions, 'outputPath'>) => void;
  onCancelExport?: () => void;
  onShowInFolder: (filePath: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  fileName,
  selectionLabel,
  initialPreferences,
  defaultCrossfadeMs,
  hasTranscript,
  forceTranscriptOnly,
  originalDuration,
  keptIntervals,
  exporting,
  progress,
  result,
  error,
  onClose,
  onPreferencesChange,
  onStartExport,
  onCancelExport,
  onShowInFolder,
}) => {
  const defaultToTranscriptOnly =
    hasTranscript &&
    (Boolean(forceTranscriptOnly) ||
      Boolean(initialPreferences.transcriptOnly) ||
      keptIntervals.length === 0);
  const [transcriptOnly, setTranscriptOnly] = useState<boolean>(defaultToTranscriptOnly);
  const [transcriptTiming, setTranscriptTiming] = useState<TranscriptExportTiming>(
    initialPreferences.transcriptTiming === 'original' ||
      (defaultToTranscriptOnly && keptIntervals.length === 0)
      ? 'original'
      : 'retimed'
  );
  const [format, setFormat] = useState<AudioExportFormat>(initialPreferences.format);
  const [bitrateKbps, setBitrateKbps] = useState(initialPreferences.bitrateKbps);
  const [crossfadeMs, setCrossfadeMs] = useState(defaultCrossfadeMs);
  const [normalizeLoudness, setNormalizeLoudness] = useState(initialPreferences.normalizeLoudness);
  const [targetLufs, setTargetLufs] = useState(initialPreferences.targetLufs);
  const anyInitialTx = getEnabledTranscriptFormats(initialPreferences.exportTranscripts).length > 0;
  const [exportTxt, setExportTxt] = useState(
    defaultToTranscriptOnly && !anyInitialTx ? true : initialPreferences.exportTranscripts.txt
  );
  const [exportSrt, setExportSrt] = useState(initialPreferences.exportTranscripts.srt);
  const [exportVtt, setExportVtt] = useState(initialPreferences.exportTranscripts.vtt);
  const [exportJson, setExportJson] = useState(initialPreferences.exportTranscripts.json);
  const [autoCloseOnComplete, setAutoCloseOnComplete] = useState(
    initialPreferences.autoCloseOnComplete ?? true
  );

  const keptSegmentCount = keptIntervals.length;
  const liveTrimmedDuration = useMemo(
    () => computeTrimmedDuration(keptIntervals, crossfadeMs / 1000),
    [keptIntervals, crossfadeMs]
  );

  const isLossy = format === 'mp3' || format === 'm4a' || format === 'ogg';
  const enabledTranscriptFormats = useMemo(
    () =>
      getEnabledTranscriptFormats({
        txt: exportTxt,
        srt: exportSrt,
        vtt: exportVtt,
        json: exportJson,
      }),
    [exportTxt, exportSrt, exportVtt, exportJson]
  );

  const canExport = transcriptOnly
    ? hasTranscript &&
      enabledTranscriptFormats.length > 0 &&
      (transcriptTiming === 'original' || keptSegmentCount > 0)
    : keptSegmentCount > 0;

  const handleSelectMode = (nextTranscriptOnly: boolean) => {
    if (nextTranscriptOnly && !hasTranscript) return;
    setTranscriptOnly(nextTranscriptOnly);
    if (nextTranscriptOnly && enabledTranscriptFormats.length === 0) {
      setExportTxt(true);
    }
  };

  const revealTargetPath = result?.audioPath ?? result?.transcriptPaths[0] ?? null;

  return (
    <div className="modal-backdrop" onClick={!exporting ? onClose : undefined}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {transcriptOnly ? (
              <FileText size={16} style={{ color: 'var(--accent)' }} />
            ) : (
              <Download size={16} style={{ color: 'var(--accent)' }} />
            )}
            {transcriptOnly
              ? selectionLabel
                ? 'Export Selection — Transcripts Only'
                : 'Export Transcripts Only'
              : selectionLabel
                ? 'Export Selection — Audio & Transcripts'
                : 'Export Trimmed Audio & Transcripts'}
          </span>
          <button className="btn btn-ghost btn-icon" disabled={exporting} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="mode-toggle-pill export-mode-pill" role="tablist" aria-label="Export mode">
            <button
              type="button"
              role="tab"
              aria-selected={!transcriptOnly}
              className={`mode-toggle-btn ${!transcriptOnly ? 'active' : ''}`}
              disabled={exporting}
              onClick={() => handleSelectMode(false)}
            >
              Audio + Transcripts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={transcriptOnly}
              className={`mode-toggle-btn ${transcriptOnly ? 'active' : ''}`}
              disabled={exporting || !hasTranscript}
              title={
                hasTranscript
                  ? 'Write selected transcript files without rendering audio'
                  : 'Transcribe the recording first to export transcripts'
              }
              onClick={() => handleSelectMode(true)}
            >
              Transcripts Only
            </button>
          </div>

          <div className="stats-card">
            <div className="stat-item">
              <span className="stat-label">{selectionLabel ? 'Selection' : 'Source File'}</span>
              <span
                className="stat-val"
                style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}
                title={selectionLabel ? `${fileName} (${selectionLabel})` : fileName}
              >
                {selectionLabel ?? fileName}
              </span>
            </div>
            <div className="stat-item">
              <span className="stat-label">
                {transcriptOnly && transcriptTiming === 'original'
                  ? 'Timeline'
                  : 'Output Length'}
              </span>
              <span className="stat-val" style={{ color: 'var(--kept)' }}>
                {transcriptOnly && transcriptTiming === 'original'
                  ? originalDuration !== undefined
                    ? `${formatClockTime(originalDuration)} (uncut)`
                    : 'Original (uncut)'
                  : `${formatClockTime(liveTrimmedDuration)} (${keptSegmentCount} clips)`}
              </span>
            </div>
          </div>

          {!transcriptOnly && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="form-field">
                  <label className="form-label">Audio Format</label>
                  <select
                    className="select"
                    value={format}
                    disabled={exporting}
                    onChange={(e) => setFormat(e.target.value as AudioExportFormat)}
                  >
                    <option value="mp3">MP3 (Compatible)</option>
                    <option value="wav">WAV (Lossless PCM)</option>
                    <option value="m4a">M4A (AAC)</option>
                    <option value="flac">FLAC (Lossless Compressed)</option>
                    <option value="ogg">OGG (Vorbis)</option>
                  </select>
                </div>

                <div className="form-field">
                  <label className="form-label">
                    {isLossy ? 'Bitrate (kbps)' : 'Bitrate'}
                  </label>
                  <select
                    className="select"
                    value={bitrateKbps}
                    disabled={exporting || !isLossy}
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

              <div className="slider-control">
                <div className="slider-header">
                  <span className="slider-label">Splice Crossfade</span>
                  <span className="slider-value">{crossfadeMs} ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={120}
                  step={1}
                  disabled={exporting}
                  value={crossfadeMs}
                  onChange={(e) => setCrossfadeMs(Number(e.target.value))}
                />
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={normalizeLoudness}
                  onChange={(e) => setNormalizeLoudness(e.target.checked)}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                    Normalize Audio Loudness (EBU R128 / LUFS)
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                    Levels overall volume using FFmpeg loudnorm filter.
                  </div>
                  {normalizeLoudness && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                      <span style={{ fontSize: 11.5 }}>Target:</span>
                      <select
                        className="select"
                        style={{ height: 26 }}
                        disabled={exporting}
                        value={targetLufs}
                        onChange={(e) => setTargetLufs(Number(e.target.value))}
                      >
                        <option value={-14}>-14 LUFS (YouTube / Streaming)</option>
                        <option value={-16}>-16 LUFS (Podcasts — Recommended)</option>
                        <option value={-19}>-19 LUFS (Mono Speech)</option>
                        <option value={-23}>-23 LUFS (Broadcast)</option>
                      </select>
                    </div>
                  )}
                </div>
              </label>
            </>
          )}

          {transcriptOnly && (
            <div className="form-field">
              <label className="form-label">Transcript Content &amp; Timing</label>
              <select
                className="select"
                value={transcriptTiming}
                disabled={exporting}
                onChange={(e) => setTranscriptTiming(e.target.value as TranscriptExportTiming)}
              >
                <option value="retimed">
                  Edited &amp; Re-timed (cut words removed, timestamps match trimmed audio)
                </option>
                <option value="original">
                  Original Timeline (all words kept with typo fixes, original timestamps)
                </option>
              </select>
            </div>
          )}

          <div className="form-field">
            <span className="form-label">
              {transcriptOnly
                ? 'Transcript Formats (skips audio encoding)'
                : 'Re-timed Transcript Exports (timestamps recalculated to trimmed audio)'}
            </span>
            {!hasTranscript ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Transcribe the recording first to export re-timed TXT, SRT, VTT, or JSON files.
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label className="checkbox-row" style={{ padding: '6px 10px' }}>
                    <input
                      type="checkbox"
                      disabled={exporting}
                      checked={exportTxt}
                      onChange={(e) => setExportTxt(e.target.checked)}
                    />
                    <span>Plain Text (.txt)</span>
                  </label>
                  <label className="checkbox-row" style={{ padding: '6px 10px' }}>
                    <input
                      type="checkbox"
                      disabled={exporting}
                      checked={exportSrt}
                      onChange={(e) => setExportSrt(e.target.checked)}
                    />
                    <span>SubRip Subtitles (.srt)</span>
                  </label>
                  <label className="checkbox-row" style={{ padding: '6px 10px' }}>
                    <input
                      type="checkbox"
                      disabled={exporting}
                      checked={exportVtt}
                      onChange={(e) => setExportVtt(e.target.checked)}
                    />
                    <span>WebVTT (.vtt)</span>
                  </label>
                  <label className="checkbox-row" style={{ padding: '6px 10px' }}>
                    <input
                      type="checkbox"
                      disabled={exporting}
                      checked={exportJson}
                      onChange={(e) => setExportJson(e.target.checked)}
                    />
                    <span>Word-Timed JSON (.json)</span>
                  </label>
                </div>
                {transcriptOnly && enabledTranscriptFormats.length === 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 4 }}>
                    Select at least one transcript format to export.
                  </div>
                )}
                {transcriptOnly && enabledTranscriptFormats.length > 1 && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                    All {enabledTranscriptFormats.length} selected formats will be saved beside each other using the chosen base filename.
                  </div>
                )}
              </>
            )}
          </div>

          <label className="checkbox-row" style={{ padding: '7px 10px', alignItems: 'center' }}>
            <input
              type="checkbox"
              style={{ marginTop: 0 }}
              checked={autoCloseOnComplete}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoCloseOnComplete(next);
                onPreferencesChange?.({
                  ...initialPreferences,
                  autoCloseOnComplete: next,
                });
              }}
            />
            <span style={{ fontSize: 12 }}>Close dialog automatically when export finishes</span>
          </label>

          {exporting && progress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span>{progress.message}</span>
                <span>{progress.percent}%</span>
              </div>
              <div className="progress-bar-track">
                <div className="progress-bar-fill" style={{ width: `${progress.percent}%` }} />
              </div>
            </div>
          )}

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

          {result && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--kept-soft)',
                border: '1px solid rgba(16,185,129,0.35)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--kept)', fontWeight: 600 }}>
                <CheckCircle2 size={15} />
                {result.audioPath
                  ? `Export complete (${formatClockTime(result.trimmedDuration)})`
                  : `Exported ${result.transcriptPaths.length} transcript file${result.transcriptPaths.length === 1 ? '' : 's'}`}
              </div>
              <div style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--text-secondary)' }}>
                {result.audioPath && <div>Audio: {result.audioPath}</div>}
                {result.transcriptPaths.length > 0 && (
                  <div style={{ marginTop: result.audioPath ? 4 : 0 }}>
                    Transcripts: {result.transcriptPaths.map((p) => p.split(/[\\/]/).pop()).join(', ')}
                  </div>
                )}
              </div>
              {revealTargetPath && (
                <div>
                  <button
                    className="btn btn-kept btn-sm"
                    onClick={() => onShowInFolder(revealTargetPath)}
                  >
                    <FolderOpen size={13} />
                    Show in Explorer
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          {exporting && onCancelExport ? (
            <button className="btn btn-danger" onClick={onCancelExport}>
              <Square size={12} />
              Cancel Export
            </button>
          ) : (
            <button className="btn" disabled={exporting} onClick={onClose}>
              Close
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={exporting || !canExport}
            onClick={() => {
              onPreferencesChange?.({
                format,
                bitrateKbps,
                crossfadeMs,
                normalizeLoudness,
                targetLufs,
                exportTranscripts: {
                  txt: exportTxt,
                  srt: exportSrt,
                  vtt: exportVtt,
                  json: exportJson,
                },
                transcriptOnly,
                transcriptTiming,
                autoCloseOnComplete,
              });
              onStartExport({
                format,
                bitrateKbps: isLossy ? bitrateKbps : undefined,
                crossfadeMs,
                normalizeLoudness,
                targetLufs,
                transcriptOnly,
                transcriptTiming: transcriptOnly ? transcriptTiming : 'retimed',
                exportTranscripts: {
                  txt: hasTranscript && exportTxt,
                  srt: hasTranscript && exportSrt,
                  vtt: hasTranscript && exportVtt,
                  json: hasTranscript && exportJson,
                },
              });
            }}
          >
            {transcriptOnly ? <FileText size={14} /> : <Download size={14} />}
            {exporting
              ? 'Exporting...'
              : transcriptOnly
                ? 'Choose Location & Export Transcripts'
                : 'Choose Location & Export'}
          </button>
        </div>
      </div>
    </div>
  );
};
