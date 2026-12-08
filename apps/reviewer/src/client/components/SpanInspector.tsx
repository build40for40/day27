import { useEffect, useState, type FormEvent } from 'react';
import { findNearestOccurrence } from '../spans';
import type { SpanDecision, SpanKind, WorkingSpan } from '../types';

interface SpanInspectorProps {
  originalText: string;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  editingSpanId: string | null;
  readOnly: boolean;
  onSelectSpan: (spanId: string) => void;
  onSetDecision: (spanId: string, decision: SpanDecision) => void;
  onStartEdit: (spanId: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (
    spanId: string,
    updates: { start: number; end: number; text: string; kind: SpanKind; reason: string },
  ) => void;
  onDeleteSpan: (spanId: string) => void;
}

export function SpanInspector({
  originalText,
  spans,
  selectedSpanId,
  editingSpanId,
  readOnly,
  onSelectSpan,
  onSetDecision,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDeleteSpan,
}: SpanInspectorProps) {
  const editingSpan = spans.find((s) => s.id === editingSpanId) ?? null;

  const [draftStart, setDraftStart] = useState(0);
  const [draftEnd, setDraftEnd] = useState(0);
  const [draftText, setDraftText] = useState('');
  const [draftKind, setDraftKind] = useState<SpanKind>('name');
  const [draftReason, setDraftReason] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    if (editingSpan) {
      setDraftStart(editingSpan.start);
      setDraftEnd(editingSpan.end);
      setDraftText(editingSpan.text);
      setDraftKind(editingSpan.kind);
      setDraftReason(editingSpan.reason);
      setEditError(null);
    }
  }, [editingSpan]);

  const nudgeBounds = (deltaStart: number, deltaEnd: number) => {
    const nextStart = Math.max(0, Math.min(draftEnd - 1, draftStart + deltaStart));
    const nextEnd = Math.min(
      originalText.length,
      Math.max(nextStart + 1, draftEnd + deltaEnd),
    );
    setDraftStart(nextStart);
    setDraftEnd(nextEnd);
    setDraftText(originalText.slice(nextStart, nextEnd));
    setEditError(null);
  };

  const handleDraftTextChange = (value: string) => {
    setDraftText(value);
    const match = findNearestOccurrence(originalText, value, draftStart);
    if (match) {
      setDraftStart(match.start);
      setDraftEnd(match.end);
      setEditError(null);
    } else if (value.length > 0) {
      setEditError('Text must match an exact substring of the reference.');
    } else {
      setEditError('Span text cannot be empty.');
    }
  };

  const handleSubmitEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingSpan) {
      return;
    }
    const exact = originalText.slice(draftStart, draftEnd);
    if (!exact || exact !== draftText) {
      setEditError('Text must match an exact substring of the reference.');
      return;
    }
    onSaveEdit(editingSpan.id, {
      start: draftStart,
      end: draftEnd,
      text: exact,
      kind: draftKind,
      reason: draftReason.trim() || 'Adjusted by reviewer',
    });
  };

  const acceptedCount = spans.filter((s) => s.decision === 'accepted').length;
  const rejectedCount = spans.filter((s) => s.decision === 'rejected').length;
  const pendingCount = spans.length - acceptedCount - rejectedCount;

  return (
    <section className="inspector" aria-label="Detected blackout spans">
      <div className="inspector-header">
        <h3 className="inspector-title">Spans ({spans.length})</h3>
        <div className="inspector-counts">
          <span className="count-chip count-chip-accepted">{acceptedCount} accepted</span>
          <span className="count-chip count-chip-pending">{pendingCount} pending</span>
          {rejectedCount > 0 && (
            <span className="count-chip count-chip-rejected">{rejectedCount} rejected</span>
          )}
        </div>
      </div>

      {spans.length === 0 ? (
        <div className="inspector-empty">
          No blackout spans flagged. Select any text in the reference to add one manually,
          or click <strong>Mark Clear</strong>.
        </div>
      ) : (
        <ul className="span-list">
          {spans.map((span, index) => {
            const isSelected = span.id === selectedSpanId;
            const isEditing = span.id === editingSpanId;

            return (
              <li
                key={span.id}
                className={`span-card span-card-${span.decision} ${
                  isSelected ? 'span-card-selected' : ''
                }`}
                onClick={() => onSelectSpan(span.id)}
              >
                <div className="span-card-top">
                  <span className="span-index">#{index + 1}</span>
                  <span className={`source-tag source-tag-${span.source}`}>
                    {span.source === 'exact-name'
                      ? 'Exact name'
                      : span.source === 'manual'
                        ? 'Custom'
                        : 'AI'}
                  </span>
                  <span className={`kind-tag kind-tag-${span.kind}`}>{span.kind}</span>
                  <span className={`decision-tag decision-tag-${span.decision}`}>
                    {span.decision}
                  </span>
                </div>

                <div className="span-quote">“{span.text}”</div>
                <div className="span-reason">{span.reason}</div>

                {isEditing && !readOnly ? (
                  <form
                    className="span-editor"
                    onSubmit={handleSubmitEdit}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label className="editor-field">
                      <span className="editor-label">Exact substring to black out</span>
                      <input
                        type="text"
                        className="editor-input"
                        value={draftText}
                        onChange={(e) => handleDraftTextChange(e.target.value)}
                        autoFocus
                      />
                    </label>

                    <div className="editor-nudge-row">
                      <span className="editor-offsets">
                        Offsets: {draftStart}–{draftEnd}
                      </span>
                      <div className="nudge-buttons">
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => nudgeBounds(-1, 0)}
                          title="Expand start left by 1 char"
                        >
                          ← Start
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => nudgeBounds(1, 0)}
                          title="Shrink start right by 1 char"
                        >
                          Start →
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => nudgeBounds(0, -1)}
                          title="Shrink end left by 1 char"
                        >
                          ← End
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => nudgeBounds(0, 1)}
                          title="Expand end right by 1 char"
                        >
                          End →
                        </button>
                      </div>
                    </div>

                    <div className="editor-row">
                      <label className="editor-field">
                        <span className="editor-label">Kind</span>
                        <select
                          className="editor-select"
                          value={draftKind}
                          onChange={(e) => setDraftKind(e.target.value as SpanKind)}
                        >
                          <option value="name">Name</option>
                          <option value="gendered">Gendered wording</option>
                        </select>
                      </label>

                      <label className="editor-field editor-field-grow">
                        <span className="editor-label">Reason</span>
                        <input
                          type="text"
                          className="editor-input"
                          value={draftReason}
                          onChange={(e) => setDraftReason(e.target.value)}
                        />
                      </label>
                    </div>

                    {editError && <div className="editor-error">{editError}</div>}

                    <div className="editor-actions">
                      <button
                        type="submit"
                        className="btn btn-xs btn-primary"
                        disabled={Boolean(editError) || !draftText}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        onClick={onCancelEdit}
                      >
                        Cancel
                      </button>
                      {span.source === 'manual' && (
                        <button
                          type="button"
                          className="btn btn-xs btn-danger-ghost"
                          onClick={() => onDeleteSpan(span.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </form>
                ) : (
                  !readOnly && (
                    <div
                      className="span-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className={`btn btn-xs ${
                          span.decision === 'accepted' ? 'btn-accept-active' : 'btn-ghost'
                        }`}
                        onClick={() => {
                          onSelectSpan(span.id);
                          onSetDecision(span.id, 'accepted');
                        }}
                      >
                        Accept <kbd>a</kbd>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-xs ${
                          span.decision === 'rejected' ? 'btn-reject-active' : 'btn-ghost'
                        }`}
                        onClick={() => {
                          onSelectSpan(span.id);
                          onSetDecision(span.id, 'rejected');
                        }}
                      >
                        Reject <kbd>r</kbd>
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        onClick={() => {
                          onSelectSpan(span.id);
                          onStartEdit(span.id);
                        }}
                      >
                        Edit <kbd>e</kbd>
                      </button>
                    </div>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
