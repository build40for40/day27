import { useState } from 'react';
import type { ReviewItem, SpanDecision, SpanKind, WorkingSpan } from '../types';
import { AnnotatedText, type TextSelectionRange } from './AnnotatedText';
import { Pencil } from './Pencil';
import { ReferenceEditor } from './ReferenceEditor';
import { SpanInspector } from './SpanInspector';
import { ClaraMark } from './ClaraMark';
import { STATUS_LABELS } from './ReferenceRail';

interface ReviewPaneProps {
  item: ReviewItem | null;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  /** The admin's own version of the whole reference, if they've written one. */
  editedText: string | undefined;
  isEditingText: boolean;
  isSubmitting: boolean;
  isRefreshing: boolean;
  pendingSelection: TextSelectionRange | null;
  onSelectSpan: (spanId: string) => void;
  onToggleSpan: (spanId: string) => void;
  onSetDecision: (spanId: string, decision: SpanDecision) => void;
  onAcceptAllNameMatches: () => void;
  onDeleteSpan: (spanId: string) => void;
  onSelectionChange: (selection: TextSelectionRange | null) => void;
  onAddSelectionSpan: (selection: TextSelectionRange, kind: SpanKind) => void;
  onStartEditText: () => void;
  onChangeEditText: (text: string) => void;
  onDoneEditText: () => void;
  onDiscardEditText: () => void;
  onApprove: () => void;
  onSkip: () => void;
  onRefreshApplication: () => void;
  onReopen: () => void;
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
  editedText,
  isEditingText,
  isSubmitting,
  isRefreshing,
  pendingSelection,
  onSelectSpan,
  onToggleSpan,
  onSetDecision,
  onAcceptAllNameMatches,
  onDeleteSpan,
  onSelectionChange,
  onAddSelectionSpan,
  onStartEditText,
  onChangeEditText,
  onDoneEditText,
  onDiscardEditText,
  onApprove,
  onSkip,
  onRefreshApplication,
  onReopen,
}: ReviewPaneProps) {
  const [notesOpen, setNotesOpen] = useState(true);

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
  const hasOwnVersion = editedText !== undefined;
  const canSend = hasOwnVersion || acceptedSpans.length > 0;
  const pendingNameMatches = spans.filter(
    (s) =>
      s.decision === 'pending' && (s.source === 'exact-name' || s.kind === 'name'),
  );
  const pendingCount = spans.filter((s) => s.decision === 'pending').length;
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
                title="Black out every name I found in this reference"
              >
                Black out every name
                {pendingNameMatches.length > 0 && (
                  <span className="btn-badge">{pendingNameMatches.length}</span>
                )}
              </button>
            )}

            {!notesOpen && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setNotesOpen(true)}
              >
                Clara's notes
                {pendingCount > 0 && <span className="btn-badge">{pendingCount}</span>}
              </button>
            )}

            {!readOnly && !isEditingText && (
              <button type="button" className="btn btn-secondary" onClick={onStartEditText}>
                <Pencil /> {hasOwnVersion ? 'Keep editing' : 'Edit the text'}
                <kbd className="btn-kbd">w</kbd>
              </button>
            )}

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
                disabled={isSubmitting || !canSend}
                title={
                  !canSend
                    ? 'Black out at least one thing first, edit the text, or press All clear'
                    : hasOwnVersion
                      ? 'Send your version of the reference to Apply'
                      : `Send the reference to Apply with ${acceptedSpans.length} blacked out`
                }
              >
                {isSubmitting
                  ? 'Sending…'
                  : hasOwnVersion
                    ? 'Send my version to Apply'
                    : `Send to Apply (${acceptedSpans.length})`}
              </button>
            </div>
          )}
        </div>
      </div>

      {readOnly && (
        <div className={`handled-banner handled-banner-${item.status}`}>
          <span>
            {item.status === 'approved'
              ? 'Sent to Apply. The original is in a private note only admins can see.'
              : "Marked all clear. Nothing changed, and there's a private note saying so."}
          </span>
          <button
            type="button"
            className="btn btn-xs btn-outline handled-reopen"
            onClick={onReopen}
            disabled={isSubmitting}
          >
            {item.status === 'approved' ? 'Reopen to change it' : 'Not clear after all? Reopen'}
          </button>
        </div>
      )}

      <div className={`review-workspace ${notesOpen ? '' : 'review-workspace-notes-hidden'}`}>
        <div className="review-text-col">
          {!readOnly && (isEditingText || hasOwnVersion) ? (
            <ReferenceEditor
              text={editedText ?? ''}
              applicantName={item.applicantName}
              isEditing={isEditingText}
              onChange={onChangeEditText}
              onStartEditing={onStartEditText}
              onDoneEditing={onDoneEditText}
              onDiscard={onDiscardEditText}
            />
          ) : (
          <AnnotatedText
            originalText={item.originalText}
            spans={spans}
            selectedSpanId={selectedSpanId}
            readOnly={readOnly}
            pendingSelection={pendingSelection}
            onSelectSpan={onSelectSpan}
            onToggleSpan={onToggleSpan}
            onSelectionChange={onSelectionChange}
            onAddSelectionSpan={onAddSelectionSpan}
          />
          )}
        </div>

        <div className="review-inspector-col">
          <SpanInspector
            spans={spans}
            selectedSpanId={selectedSpanId}
            readOnly={readOnly}
            isOpen={notesOpen}
            onToggleOpen={() => setNotesOpen((open) => !open)}
            onSelectSpan={onSelectSpan}
            onSetDecision={onSetDecision}
            onDeleteSpan={onDeleteSpan}
          />
        </div>
      </div>

      <footer className="shortcut-bar" aria-label="Keyboard shortcuts">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> previous and next reference
        </span>
        <span>
          <kbd>←</kbd> <kbd>→</kbd> previous and next mark
        </span>
        <span>
          <kbd>a</kbd> black out the mark or highlight
        </span>
        <span>
          <kbd>r</kbd> keep
        </span>
        <span>
          <kbd>w</kbd> edit the text yourself
        </span>
      </footer>
    </main>
  );
}
