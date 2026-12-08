import type { ReviewItem, SpanDecision, SpanKind, WorkingSpan } from '../types';
import { AnnotatedText, type TextSelectionRange } from './AnnotatedText';
import { SpanInspector } from './SpanInspector';

interface ReviewPaneProps {
  item: ReviewItem | null;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  editingSpanId: string | null;
  previewBlackout: boolean;
  isSubmitting: boolean;
  isRefreshing: boolean;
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
  onApprove: () => void;
  onSkip: () => void;
  onRefreshApplication: () => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatLastSynced(iso?: string): string {
  if (!iso) {
    return 'Not yet synced';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 60) {
    return 'Just now';
  }
  if (diffSec >= 60 && diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return `${mins}m ago`;
  }
  return formatTimestamp(iso);
}

export function ReviewPane({
  item,
  spans,
  selectedSpanId,
  editingSpanId,
  previewBlackout,
  isSubmitting,
  isRefreshing,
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
  onApprove,
  onSkip,
  onRefreshApplication,
}: ReviewPaneProps) {
  if (!item) {
    return (
      <main className="review-pane review-pane-empty">
        <div className="empty-state">
          <h2>Select a reference to review</h2>
          <p>
            Run a scan to load flagged references from SurveyMonkey Apply, then pick an
            application from the list to inspect and approve blackouts.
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
              {item.status}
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
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span
              title={
                item.lastSyncedAt ? formatTimestamp(item.lastSyncedAt) : undefined
              }
            >
              Last synced: {formatLastSynced(item.lastSyncedAt)}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onRefreshApplication}
              disabled={isRefreshing || isSubmitting}
              title="Fetch latest tasks and notes for this application from SurveyMonkey Apply"
            >
              {isRefreshing ? 'Fetching...' : 'Fetch latest'}
            </button>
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
                title="Accept all pending exact-name and AI name matches"
              >
                Accept all name matches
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
              {previewBlackout ? 'Exit █████ Preview' : 'Preview █████'}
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
                title="Mark this reference as clear with zero changes and write an audit note"
              >
                Mark Clear (no changes)
              </button>

              <button
                type="button"
                className="btn btn-approve"
                onClick={onApprove}
                disabled={isSubmitting || acceptedSpans.length === 0}
                title={
                  acceptedSpans.length === 0
                    ? 'Accept at least one blackout span, or use Mark Clear'
                    : `Write back ${acceptedSpans.length} blacked-out span(s) to Apply`
                }
              >
                {isSubmitting
                  ? 'Writing back...'
                  : `Approve & Write Back (${acceptedSpans.length})`}
              </button>
            </div>
          )}
        </div>
      </div>

      {readOnly && (
        <div className={`handled-banner handled-banner-${item.status}`}>
          {item.status === 'approved'
            ? 'This reference has been blacked out and written back to SurveyMonkey Apply with a private audit note.'
            : 'This reference was marked clear with no changes and recorded in a private audit note.'}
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
          />
        </div>

        <div className="review-inspector-col">
          <SpanInspector
            originalText={item.originalText}
            spans={spans}
            selectedSpanId={selectedSpanId}
            editingSpanId={editingSpanId}
            readOnly={readOnly}
            onSelectSpan={onSelectSpan}
            onSetDecision={onSetDecision}
            onStartEdit={onStartEdit}
            onCancelEdit={onCancelEdit}
            onSaveEdit={onSaveEdit}
            onDeleteSpan={onDeleteSpan}
          />
        </div>
      </div>

      <footer className="shortcut-bar" aria-label="Keyboard shortcuts">
        <span>
          <kbd>j</kbd>/<kbd>k</kbd> next/prev span
        </span>
        <span>
          <kbd>a</kbd> accept
        </span>
        <span>
          <kbd>r</kbd> reject
        </span>
        <span>
          <kbd>e</kbd> edit span / black out selection
        </span>
        <span>
          <kbd>p</kbd> preview █████
        </span>
        <span>
          <kbd>[</kbd>/<kbd>]</kbd> prev/next reference
        </span>
      </footer>
    </main>
  );
}
