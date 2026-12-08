import type { ReviewItem, SpanDecision, SpanKind, WorkingSpan } from '../types';
import { AnnotatedText, type TextSelectionRange } from './AnnotatedText';
import { SpanInspector } from './SpanInspector';
import { ClaraMark } from './ClaraMark';
import { STATUS_LABELS } from './ReferenceRail';

interface ReviewPaneProps {
  item: ReviewItem | null;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  editingSpanId: string | null;
  rewritingSpanId: string | null;
  previewBlackout: boolean;
  isSubmitting: boolean;
  pendingSelection: TextSelectionRange | null;
  onSelectSpan: (spanId: string) => void;
  onSetDecision: (spanId: string, decision: SpanDecision) => void;
  onAcceptAllNameMatches: () => void;
  onTogglePreview: () => void;
  onStartEdit: (spanId: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (
    spanId: string,
    updates: { start: number; end: number; text: string; kind: SpanKind; reason: string },
  ) => void;
  onDeleteSpan: (spanId: string) => void;
  onSelectionChange: (selection: TextSelectionRange | null) => void;
  onAddSelectionSpan: (selection: TextSelectionRange, kind: SpanKind) => void;
  onRewriteSelection: (selection: TextSelectionRange) => void;
  onStartRewrite: (spanId: string) => void;
  onCancelRewrite: () => void;
  onSaveRewrite: (spanId: string, replacement: string) => void;
  onApprove: () => void;
  onSkip: () => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const uk = date.toLocaleString('en-GB', {
    timeZone: 'Europe/London',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${uk} (UK)`;
}

export function ReviewPane({
  item,
  spans,
  selectedSpanId,
  editingSpanId,
  rewritingSpanId,
  previewBlackout,
  isSubmitting,
  pendingSelection,
  onSelectSpan,
  onSetDecision,
  onAcceptAllNameMatches,
  onTogglePreview,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDeleteSpan,
  onSelectionChange,
  onAddSelectionSpan,
  onRewriteSelection,
  onStartRewrite,
  onCancelRewrite,
  onSaveRewrite,
  onApprove,
  onSkip,
}: ReviewPaneProps) {
  if (!item) {
    return (
      <main className="review-pane review-pane-empty">
        <div className="empty-state">
          <ClaraMark size={56} className="empty-mark" />
          <h2>Pick a reference</h2>
          <p>
            I'll show you what I'd black out and why. You make the call, and nothing goes
            back to Apply until you say so.
          </p>
        </div>
      </main>
    );
  }

  const readOnly = item.status !== 'pending';
  const acceptedSpans = spans.filter((s) => s.decision === 'accepted');
  const pendingNameMatches = spans.filter(
    (s) =>
      s.decision === 'pending' && (s.source === 'exact-name' || s.kind === 'name'),
  );
  const refLabel = item.applicationRef || `Application #${item.applicationId}`;

  return (
    <main className="review-pane">
      <div className="review-header">
        <div className="review-identity">
          <div className="review-title-row">
            <h2 className="review-applicant">{item.applicantName}</h2>
            <span className={`status-pill status-pill-${item.status}`}>
              {STATUS_LABELS[item.status]}
            </span>
          </div>
          <div className="review-meta">
            <span>{refLabel}</span>
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span>Task #{item.taskId}</span>
            {item.refereeName && (
              <>
                <span className="dot-sep" aria-hidden="true">
                  ·
                </span>
                <span>Referee: {item.refereeName}</span>
              </>
            )}
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span>Updated {formatTimestamp(item.taskUpdatedAt)}</span>
          </div>
        </div>

        <div className="review-toolbar">
          <div className="toolbar-group">
            {!readOnly && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onAcceptAllNameMatches}
                disabled={pendingNameMatches.length === 0 || isSubmitting}
                title="Black out every name I found in this reference"
              >
                Black out every name
                {pendingNameMatches.length > 0 && (
                  <span className="btn-badge">{pendingNameMatches.length}</span>
                )}
              </button>
            )}

            <button
              type="button"
              className={`btn ${previewBlackout ? 'btn-toggle-active' : 'btn-secondary'}`}
              onClick={onTogglePreview}
              aria-pressed={previewBlackout}
            >
              {previewBlackout ? 'Back to my notes' : 'Preview █████'}
              <kbd className="btn-kbd">p</kbd>
            </button>
          </div>

          {!readOnly && (
            <div className="toolbar-group toolbar-actions-primary">
              <button
                type="button"
                className="btn btn-outline"
                onClick={onSkip}
                disabled={isSubmitting}
                title="Nothing to black out. Saves a private note so I skip it next time"
              >
                All clear, no changes
              </button>

              <button
                type="button"
                className="btn btn-approve"
                onClick={onApprove}
                disabled={isSubmitting || acceptedSpans.length === 0}
                title={
                  acceptedSpans.length === 0
                    ? 'Black out at least one thing first, or press All clear'
                    : `Send the reference to Apply with ${acceptedSpans.length} ${acceptedSpans.length === 1 ? 'change' : 'changes'}`
                }
              >
                {isSubmitting
                  ? 'Sending…'
                  : `Send to Apply (${acceptedSpans.length})`}
              </button>
            </div>
          )}
        </div>
      </div>

      {readOnly && (
        <div className={`handled-banner handled-banner-${item.status}`}>
          {item.status === 'approved'
            ? 'Sent to Apply. The original is in a private note only admins can see.'
            : "Marked all clear. Nothing changed, and there's a private note saying so."}
        </div>
      )}

      <div className="review-workspace">
        <div className="review-text-col">
          <AnnotatedText
            originalText={item.originalText}
            spans={spans}
            selectedSpanId={selectedSpanId}
            previewBlackout={previewBlackout}
            readOnly={readOnly}
            pendingSelection={pendingSelection}
            onSelectSpan={onSelectSpan}
            onSelectionChange={onSelectionChange}
            onAddSelectionSpan={onAddSelectionSpan}
            onRewriteSelection={onRewriteSelection}
          />
        </div>

        <div className="review-inspector-col">
          <SpanInspector
            originalText={item.originalText}
            spans={spans}
            selectedSpanId={selectedSpanId}
            editingSpanId={editingSpanId}
            rewritingSpanId={rewritingSpanId}
            readOnly={readOnly}
            onSelectSpan={onSelectSpan}
            onSetDecision={onSetDecision}
            onStartEdit={onStartEdit}
            onCancelEdit={onCancelEdit}
            onSaveEdit={onSaveEdit}
            onDeleteSpan={onDeleteSpan}
            onStartRewrite={onStartRewrite}
            onCancelRewrite={onCancelRewrite}
            onSaveRewrite={onSaveRewrite}
          />
        </div>
      </div>

      <footer className="shortcut-bar" aria-label="Keyboard shortcuts">
        <span>
          <kbd>j</kbd> <kbd>k</kbd> next and previous mark
        </span>
        <span>
          <kbd>a</kbd> black out
        </span>
        <span>
          <kbd>r</kbd> keep
        </span>
        <span>
          <kbd>w</kbd> rewrite in your words
        </span>
        <span>
          <kbd>e</kbd> edit, or black out a selection
        </span>
        <span>
          <kbd>p</kbd> preview
        </span>
        <span>
          <kbd>[</kbd> <kbd>]</kbd> previous and next reference
        </span>
      </footer>
    </main>
  );
}
