import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import { AppSettings, StartupBehavior } from '@shared/types';

interface SettingsModalProps {
  settings: AppSettings;
  trimSilenceBeforeTranscribe: boolean;
  onClose: () => void;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onSaveSettings: (patch: {
    defaultFillerWords?: string[];
    theme?: 'dark' | 'light';
    startupBehavior?: StartupBehavior;
    autoAnalyzeVadOnAdd?: boolean;
    trimSilenceBeforeTranscribe?: boolean;
  }) => Promise<void>;
  onTestOpenRouter: () => Promise<{ ok: boolean; message: string }>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  trimSilenceBeforeTranscribe: initialTrimSilenceBeforeTranscribe,
  onClose,
  onSaveApiKey,
  onSaveSettings,
  onTestOpenRouter,
}) => {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [fillerText, setFillerText] = useState(settings.defaultFillerWords.join(', '));
  const [theme, setTheme] = useState<'dark' | 'light'>(settings.theme);
  const [startupBehavior, setStartupBehavior] = useState<StartupBehavior>(
    settings.startupBehavior
  );
  const [autoAnalyzeVadOnAdd, setAutoAnalyzeVadOnAdd] = useState<boolean>(
    settings.autoAnalyzeVadOnAdd
  );
  const [trimSilenceBeforeTranscribe, setTrimSilenceBeforeTranscribe] = useState<boolean>(
    initialTrimSilenceBeforeTranscribe
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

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

  const handleSaveKey = async () => {
    if (!apiKeyInput.trim()) return;
    setSaving(true);
    try {
      await onSaveApiKey(apiKeyInput.trim());
      setApiKeyInput('');
      setTestResult({ ok: true, message: 'API key encrypted and saved with Windows DPAPI.' });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    try {
      await onSaveApiKey('');
      setTestResult(null);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await onTestOpenRouter();
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleSavePrefs = async () => {
    const parsedFillers = fillerText
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    await onSaveSettings({
      defaultFillerWords: parsedFillers.length > 0 ? parsedFillers : settings.defaultFillerWords,
      theme,
      startupBehavior,
      autoAnalyzeVadOnAdd,
      trimSilenceBeforeTranscribe,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">
            <KeyRound size={16} style={{ color: 'var(--accent)' }} />
            Settings & OpenRouter API
          </span>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="form-field">
            <span className="form-label">OpenRouter API Key</span>
            <div className="status-box">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck
                  size={15}
                  style={{ color: settings.hasApiKey ? 'var(--kept)' : 'var(--warn)' }}
                />
                {settings.apiKeySource === 'stored' &&
                  'Stored securely (encrypted via Windows DPAPI)'}
                {settings.apiKeySource === 'env' &&
                  'Loaded from OPENROUTER_API_KEY environment variable'}
                {settings.apiKeySource === 'none' && 'Not configured (offline VAD works without a key)'}
              </span>
              {settings.apiKeySource === 'stored' && (
                <button className="btn btn-danger btn-sm" disabled={saving} onClick={handleClearKey}>
                  <Trash2 size={12} />
                  Clear
                </button>
              )}
            </div>

            <div className="row-gap" style={{ marginTop: 4 }}>
              <input
                className="input"
                type="password"
                style={{ flex: 1 }}
                placeholder="sk-or-v1-..."
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveKey();
                }}
              />
              <button
                className="btn btn-primary"
                disabled={saving || !apiKeyInput.trim()}
                onClick={handleSaveKey}
              >
                Save Key
              </button>
              <button className="btn" disabled={testing} onClick={handleTest}>
                <RefreshCw size={13} />
                {testing ? 'Testing...' : 'Test'}
              </button>
            </div>

            {testResult && (
              <div className={`alert-banner ${testResult.ok ? 'alert-ok' : 'alert-err'}`}>
                {testResult.ok && <CheckCircle2 size={13} />}
                {testResult.message}
              </div>
            )}
          </div>

          <div className="form-field">
            <label className="form-label">Default Filler Words (comma-separated)</label>
            <input
              className="input"
              value={fillerText}
              onChange={(e) => setFillerText(e.target.value)}
              placeholder="um, uh, er, ah, hmm, you know"
            />
          </div>

          <div className="form-field">
            <label className="form-label">On Startup</label>
            <select
              className="select"
              value={startupBehavior}
              onChange={(e) => setStartupBehavior(e.target.value as StartupBehavior)}
            >
              <option value="restore-prompt">
                Show &quot;Restore Previous Session&quot; when opening (Default)
              </option>
              <option value="clean-canvas">Always start with a clean queue</option>
            </select>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              {startupBehavior === 'restore-prompt'
                ? 'Shows a prompt on launch to restore your last batch queue, settings, and per-file edits.'
                : 'Skips the restore prompt and opens directly to a clean empty batch queue.'}
            </div>
          </div>

          <div className="form-field">
            <label className="check-row boxed">
              <input
                type="checkbox"
                checked={autoAnalyzeVadOnAdd}
                onChange={(e) => setAutoAnalyzeVadOnAdd(e.target.checked)}
              />
              <div>
                <div className="check-title">Run Silero VAD automatically when files are added</div>
                <div className="check-sub">
                  Pre-analyzes newly added files offline so trimmed duration estimates and cut maps
                  appear immediately without exporting audio.
                </div>
              </div>
            </label>
          </div>

          <div className="form-field">
            <label className="check-row boxed">
              <input
                type="checkbox"
                checked={trimSilenceBeforeTranscribe}
                onChange={(e) => setTrimSilenceBeforeTranscribe(e.target.checked)}
              />
              <div>
                <div className="check-title">Skip VAD-cut silence before transcribing</div>
                <div className="check-sub">
                  Sends only VAD-kept speech to OpenRouter STT and remaps timestamps back to the
                  original timeline (reduces cost and silence hallucinations; un-cutting silence
                  later will require re-transcribing).
                </div>
              </div>
            </label>
          </div>

          <div className="form-field">
            <label className="form-label">Appearance</label>
            <select
              className="select"
              value={theme}
              onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}
            >
              <option value="dark">Dark Studio (Default)</option>
              <option value="light">Light Theme</option>
            </select>
          </div>

          <div className="form-field">
            <span className="form-label">Local Media Engines</span>
            <div className="engine-box">
              <div>FFmpeg: {settings.ffmpegPath ?? 'NOT FOUND (install ffmpeg or run prepare:ffmpeg)'}</div>
              <div>FFprobe: {settings.ffprobePath ?? 'NOT FOUND'}</div>
              <div>VAD Engine: Silero VAD v5 ONNX (reusable CPU worker pool)</div>
              <div>
                Storage: {settings.isPortable ? 'Portable (self-contained)' : 'Standard'}
                {settings.dataDir ? ` — ${settings.dataDir}` : ''}
              </div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={handleSavePrefs}>
            Save Preferences
          </button>
        </div>
      </div>
    </div>
  );
};
