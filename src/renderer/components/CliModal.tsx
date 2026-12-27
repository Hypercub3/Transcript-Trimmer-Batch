import React, { useEffect, useState } from 'react';
import { Check, Copy, Terminal, X } from 'lucide-react';
import { BatchJobConfig, VadPreset } from '@shared/types';
import { buildCliCommandPreview } from '@shared/timelineEngine';

interface CliModalProps {
  config: BatchJobConfig;
  sampleInputPath: string;
  customPresets?: VadPreset[];
  onClose: () => void;
}

export const CliModal: React.FC<CliModalProps> = ({
  config,
  sampleInputPath,
  customPresets = [],
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const command = buildCliCommandPreview(config, sampleInputPath, customPresets);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">
            <Terminal size={16} style={{ color: 'var(--accent)' }} />
            Headless CLI Equivalent
          </span>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p className="muted-note">
            Run <code>Transcript Trimmer Batch.exe --batch</code> from PowerShell or Task Scheduler
            for completely headless processing. It reuses your bundled FFmpeg, Silero VAD v5 model,
            custom presets, and DPAPI-encrypted OpenRouter key without opening a window.
          </p>
          <pre className="cli-pre">{command}</pre>
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn btn-primary" onClick={handleCopy}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied!' : 'Copy PowerShell Command'}
          </button>
        </div>
      </div>
    </div>
  );
};
