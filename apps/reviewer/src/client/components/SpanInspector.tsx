import { useEffect, useState, type FormEvent } from 'react';
import { findNearestOccurrence, suggestReplacement } from '../spans';
import { Pencil } from './Pencil';
import type { SpanDecision, SpanKind, WorkingSpan } from '../types';

interface SpanInspectorProps {
  originalText: string;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  editingSpanId: string | null;
  rewritingSpanId: string | null;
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
  onStartRewrite: (spanId: string) => void;
  onCancelRewrite: () => void;
  onSaveRewrite: (spanId: string, replacement: string) => void;
}

export function SpanInspector({
  originalText,
  spans,
  selectedSpanId,
  editingSpanId,
  rewritingSpanId,
  readOnly,
  onSelectSpan,
  onSetDecision,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDeleteSpan,
  onStartRewrite,
  onCancelRewrite,
  onSaveRewrite,
}: SpanInspectorProps) {
  const editingSpan = spans.find((s) => s.id === editingSpanId) ?? null;
  const rewritingSpan = spans.find((s) => s.id === rewritingSpanId) ?? null;
  const [draftReplacement, setDraftReplacement] = useState('');

  useEffect(() => {
    if (rewritingSpan) {
      setDraftReplacement(rewritingSpan.replacement ?? suggestReplacement(rewritingSpan));
    }
    // Only reset the draft when a different span opens, not on every edit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rewritingSpan?.id]);

  const handleSubmitRewrite = (e: FormEvent) => {
    e.preventDefault();
    if (!rewritingSpan || !draftReplacement.trim()) {
      return;
    }
    onSaveRewrite(rewritingSpan.id, draftReplacement.trim());
  };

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
  const rewrittenCount = spans.filter(
    (s) => s.decision === 'accepted' && s.replacement !== undefined,
  ).length;
  const blackedOutCount = acceptedCount - rewrittenCount;
  const rejectedCount = spans.filter((s) => s.decision === 'rejected').length;
  const pendingCount = spans.length - acceptedCount - rejectedCount;

  return (
    <section className="inspector" aria-label="Detected blackout spans">
      <div className="inspector-header">
        <h3 className="inspector-title">Clara's notes</h3>
        <div className="inspector-counts">
          {pendingCount > 0 && (
            <span className="count-chip count-chip-pending">{pendingCount} to decide</span>
          )}
          <span className="count-chip count-chip-accepted">{blackedOutCount} blacked out</span>
          {rewrittenCount > 0 && (
            <span className="count-chip count-chip-accepted">{rewrittenCount} rewritten</span>
          )}
          {rejectedCount > 0 && (
            <span className="count-chip count-chip-rejected">{rejectedCount} kept</span>
          )}
        </div>
      </div>

      {spans.length === 0 ? (
        <div className="inspector-empty">
          I didn't find anything to black out. Select any text to black it out or rewrite it
          yourself, or press <strong>All clear</strong>.
        </div>
      ) : (
        <ul className="span-list">
          {spans.map((span, index) => {
            const isSelected = span.id === selectedSpanId;
            const isEditing = span.id === editingSpanId;
            const isRewriting = span.id === rewritingSpanId;
            const isRewritten = span.decision === 'accepted' && span.replacement !== undefined;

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
                      ? 'Name match'
                      : span.source === 'manual'
                        ? 'Yours'
                        : 'Clara'}
                  </span>
                  <span className={`kind-tag kind-tag-${span.kind}`}>
                    {span.kind === 'name' ? 'name' : 'gendered word'}
                  </span>
                  <span className={`decision-tag decision-tag-${span.decision}`}>
                    {isRewritten
                      ? 'Rewritten'
                      : span.decision === 'accepted'
                        ? 'Blacked out'
                        : span.decision === 'rejected'
                          ? 'Kept'
                          : 'To decide'}
                  </span>
                </div>

                <div className="span-quote">
                  {isRewritten ? (
                    <>
                      <del className="span-quote-was">“{span.text}”</del>{' '}
                      <span className="span-quote-now">“{span.replacement}”</span>
                    </>
                  ) : (
                    <>“{span.text}”</>
                  )}
                </div>
                <div className="span-reason">{span.reason}</div>

                {isRewriting && !readOnly ? (
                  <form
                    className="span-editor span-rewriter"
                    onSubmit={handleSubmitRewrite}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label className="editor-field">
                      <span className="editor-label">
                        Write “{span.text}” as
                      </span>
                      <input
                        type="text"
                        className="editor-input"
                        value={draftReplacement}
                        maxLength={200}
                        onChange={(e) => setDraftReplacement(e.target.value)}
                        autoFocus
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    </label>
                    <p className="editor-hint">
                      Reviewers see your words instead of █████. The original stays in the
                      private note.
                    </p>
                    <div className="editor-actions">
                      <button
                        type="submit"
                        className="btn btn-xs btn-primary"
                        disabled={!draftReplacement.trim()}
                      >
                        Use my words
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        onClick={onCancelRewrite}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : isEditing && !readOnly ? (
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
                          span.decision === 'accepted' && !isRewritten
                            ? 'btn-accept-active'
                            : 'btn-ghost'
                        }`}
                        onClick={() => {
                          onSelectSpan(span.id);
                          onSetDecision(span.id, 'accepted');
                        }}
                      >
                        Black out <kbd>a</kbd>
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
                        Keep <kbd>r</kbd>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-xs ${isRewritten ? 'btn-accept-active' : 'btn-ghost'}`}
                        onClick={() => {
                          onSelectSpan(span.id);
                          onStartRewrite(span.id);
                        }}
                      >
                        <Pencil /> Rewrite <kbd>w</kbd>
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
