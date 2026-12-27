import React, { useEffect, useState } from 'react';
import { Scissors, X } from 'lucide-react';
import { BatchFileItem } from '@shared/types';

export interface BatchPhraseCutModalProps {
  items: BatchFileItem[];
  onClose: () => void;
  onCutPhrase: (phrase: string) => Promise<void>;
}

export const BatchPhraseCutModal: React.FC<BatchPhraseCutModalProps> = ({
  items,
  onClose,
  onCutPhrase,
}) => {
  const [phrase, setPhrase] = useState('');
  const [matchStats, setMatchStats] = useState<{ matchedFiles: number; matchedWords: number } | null>(
    null
  );
  const [counting, setCounting] = useState(false);
  const [applying, setApplying] = useState(false);

  const transcribedIds = items.filter((i) => i.hasTranscript).map((i) => i.id);

  useEffect(() => {
    const clean = phrase.trim();
    if (!clean || transcribedIds.length === 0) {
      setMatchStats(null);
      return;
    }
    let cancelled = false;
    setCounting(true);
    const timer = window.setTimeout(() => {
      window.batchApi
        .countPhraseMatches(transcribedIds, clean)
        .then((res) => {
          if (!cancelled) setMatchStats(res);
        })
        .catch(() => {
          if (!cancelled) setMatchStats(null);
        })
        .finally(() => {
          if (!cancelled) setCounting(false);
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phrase, transcribedIds.join(',')]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = phrase.trim();
    if (!clean || applying || !matchStats || matchStats.matchedWords === 0) return;
    setApplying(true);
    try {
      await onCutPhrase(clean);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 460 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Scissors size={15} style={{ color: 'var(--accent)' }} />
            <span>Find &amp; Cut Phrase Across Selection</span>
          </div>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Search across <strong>{transcribedIds.length}</strong> transcribed file
              {transcribedIds.length === 1 ? '' : 's'} in your selection and add cut overrides for
              every occurrence of a word or multi-word phrase (case-insensitive, ignores
              punctuation).
            </div>

            <div className="form-field">
              <label className="form-label">Word or Phrase to Cut</label>
              <input
                className="input"
                autoFocus
                placeholder='e.g. "you know", "basically", "like"'
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
              />
            </div>

            <div className="phrase-match-banner">
              {!phrase.trim() ? (
                <span style={{ color: 'var(--text-muted)' }}>
                  Type a word or phrase to preview matches across the selected transcripts.
                </span>
              ) : counting ? (
                <span style={{ color: 'var(--text-muted)' }}>Searching transcripts...</span>
              ) : matchStats && matchStats.matchedWords > 0 ? (
                <span style={{ color: 'var(--kept)' }}>
                  Found <strong>{matchStats.matchedWords}</strong> matching word
                  {matchStats.matchedWords === 1 ? '' : 's'} across{' '}
                  <strong>{matchStats.matchedFiles}</strong> file
                  {matchStats.matchedFiles === 1 ? '' : 's'}.
                </span>
              ) : (
                <span style={{ color: 'var(--warn)' }}>
                  No matches found in the selected transcripts.
                </span>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-danger"
              disabled={
                applying ||
                counting ||
                !phrase.trim() ||
                !matchStats ||
                matchStats.matchedWords === 0
              }
            >
              <Scissors size={13} />
              <span>
                {applying
                  ? 'Cutting...'
                  : matchStats && matchStats.matchedWords > 0
                    ? `Cut ${matchStats.matchedWords} Match${matchStats.matchedWords === 1 ? '' : 'es'}`
                    : 'Cut All Matches'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
