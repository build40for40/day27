import type { SpanDecision, WorkingSpan } from '../types';

interface SpanInspectorProps {
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  readOnly: boolean;
  isOpen: boolean;
  onToggleOpen: () => void;
  onSelectSpan: (spanId: string) => void;
  onSetDecision: (spanId: string, decision: SpanDecision) => void;
  onDeleteSpan: (spanId: string) => void;
}

/** Clara's notes: a slim margin, one line per mark. */
export function SpanInspector({
  spans,
  selectedSpanId,
  readOnly,
  isOpen,
  onToggleOpen,
  onSelectSpan,
  onSetDecision,
  onDeleteSpan,
}: SpanInspectorProps) {
  const acceptedCount = spans.filter((s) => s.decision === 'accepted').length;
  const rejectedCount = spans.filter((s) => s.decision === 'rejected').length;
  const pendingCount = spans.length - acceptedCount - rejectedCount;

  if (!isOpen) {
    return (
      <button
        type="button"
        className="notes-collapsed"
        onClick={onToggleOpen}
        aria-label={`Show Clara's notes, ${pendingCount} to decide`}
      >
        <span className="notes-collapsed-label">Clara's notes</span>
        {pendingCount > 0 && <span className="notes-collapsed-count">{pendingCount}</span>}
      </button>
    );
  }

  return (
    <section className="inspector" aria-label="Clara's notes">
      <div className="inspector-header">
        <h3 className="inspector-title">Clara's notes</h3>
        <button
          type="button"
          className="btn btn-xs btn-ghost inspector-hide"
          onClick={onToggleOpen}
          aria-label="Hide Clara's notes"
        >
          Hide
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
    </section>
  );
}
