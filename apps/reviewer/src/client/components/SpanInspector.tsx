import type { SpanDecision, WorkingSpan } from '../types';

interface SpanInspectorProps {
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  readOnly: boolean;
  onSelectSpan: (spanId: string) => void;
  onSetDecision: (spanId: string, decision: SpanDecision) => void;
  onDeleteSpan: (spanId: string) => void;
  onClose: () => void;
}

/** Clara's notes: the inspector on the right edge, one row per mark. */
export function SpanInspector({
  spans,
  selectedSpanId,
  readOnly,
  onSelectSpan,
  onSetDecision,
  onDeleteSpan,
  onClose,
}: SpanInspectorProps) {
  const acceptedCount = spans.filter((s) => s.decision === 'accepted').length;
  const rejectedCount = spans.filter((s) => s.decision === 'rejected').length;
  const pendingCount = spans.length - acceptedCount - rejectedCount;

  return (
    <aside className="inspector" aria-label="Clara's notes">
      <div className="inspector-header">
        <h3 className="inspector-title">Clara's notes</h3>
        <button
          type="button"
          className="icon-btn notes-toggle is-on"
          onClick={onClose}
          aria-pressed={true}
          aria-label="Hide Clara's notes"
          title="Hide Clara's notes"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4.5" width="18" height="15" rx="3" stroke="currentColor" strokeWidth="1.6" />
            <path d="M15 4.5v15" stroke="currentColor" strokeWidth="1.6" />
            <path d="M15 4.5h3a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-3z" fill="currentColor" />
          </svg>
        </button>
      </div>
      <div className="inspector-counts">
        {pendingCount > 0 && (
          <span className="count-chip count-chip-pending">{pendingCount} to decide</span>
        )}
        <span className="count-chip count-chip-accepted">{acceptedCount} blacked out</span>
        {rejectedCount > 0 && (
          <span className="count-chip count-chip-rejected">{rejectedCount} kept</span>
        )}
      </div>

      {spans.length === 0 ? (
        <div className="inspector-empty">
          I didn't find anything. Select text to black it out, or press{' '}
          <strong>Edit the text</strong>.
        </div>
      ) : (
        <ul className="note-list">
          {spans.map((span) => {
            const isSelected = span.id === selectedSpanId;
            return (
              <li
                key={span.id}
                className={`note-row note-row-${span.decision} ${
                  isSelected ? 'note-row-selected' : ''
                }`}
                onClick={() => onSelectSpan(span.id)}
              >
                <div className="note-main">
                  <span className="note-quote">“{span.text}”</span>
                  <span className="note-why">
                    {span.source === 'manual' ? 'You marked this' : span.reason}
                  </span>
                </div>
                {!readOnly && (
                  <div className="note-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className={`note-btn ${span.decision === 'accepted' ? 'note-btn-out' : ''}`}
                      aria-pressed={span.decision === 'accepted'}
                      onClick={() => {
                        onSelectSpan(span.id);
                        onSetDecision(span.id, 'accepted');
                      }}
                    >
                      Black out
                    </button>
                    {span.source === 'manual' ? (
                      <button
                        type="button"
                        className="note-btn"
                        onClick={() => onDeleteSpan(span.id)}
                      >
                        Undo
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`note-btn ${span.decision === 'rejected' ? 'note-btn-kept' : ''}`}
                        aria-pressed={span.decision === 'rejected'}
                        onClick={() => {
                          onSelectSpan(span.id);
                          onSetDecision(span.id, 'rejected');
                        }}
                      >
                        Keep
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
