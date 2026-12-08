import { useEffect, useMemo, useRef } from 'react';
import { buildPreviewSegments, buildSegments } from '../spans';
import type { SpanKind, WorkingSpan } from '../types';
import { Pencil } from './Pencil';

export interface TextSelectionRange {
  start: number;
  end: number;
  text: string;
}

interface AnnotatedTextProps {
  originalText: string;
  spans: WorkingSpan[];
  selectedSpanId: string | null;
  previewBlackout: boolean;
  readOnly: boolean;
  pendingSelection: TextSelectionRange | null;
  onSelectSpan: (spanId: string) => void;
  onSelectionChange: (selection: TextSelectionRange | null) => void;
  onAddSelectionSpan: (selection: TextSelectionRange, kind: SpanKind) => void;
  onRewriteSelection: (selection: TextSelectionRange) => void;
}

function getOffsetFromNode(
  container: HTMLElement,
  node: Node,
  offset: number,
): number | null {
  let current: Node | null = node;
  while (current && current !== container) {
    if (
      current instanceof HTMLElement &&
      current.dataset.offsetStart !== undefined
    ) {
      const base = Number(current.dataset.offsetStart);
      if (!Number.isNaN(base)) {
        if (node.nodeType === Node.TEXT_NODE) {
          return base + offset;
        }
        return base;
      }
    }
    current = current.parentNode;
  }
  return null;
}

function getSpanClassNames(span: WorkingSpan, isSelected: boolean): string {
  const classes = ['text-span'];

  if (span.source === 'exact-name') {
    classes.push('text-span-exact');
  } else if (span.source === 'manual') {
    classes.push('text-span-manual');
  } else if (span.kind === 'name') {
    classes.push('text-span-ai-name');
  } else {
    classes.push('text-span-ai-gendered');
  }

  classes.push(`text-span-${span.decision}`);
  if (span.decision === 'accepted' && span.replacement !== undefined) {
    classes.push('text-span-rewritten');
  }

  if (isSelected) {
    classes.push('text-span-selected');
  }

  return classes.join(' ');
}

export function AnnotatedText({
  originalText,
  spans,
  selectedSpanId,
  previewBlackout,
  readOnly,
  pendingSelection,
  onSelectSpan,
  onSelectionChange,
  onAddSelectionSpan,
  onRewriteSelection,
}: AnnotatedTextProps) {
  const textContainerRef = useRef<HTMLDivElement | null>(null);
  const selectedMarkRef = useRef<HTMLElement | null>(null);

  const segments = useMemo(
    () => buildSegments(originalText, spans),
    [originalText, spans],
  );

  const previewSegments = useMemo(
    () => buildPreviewSegments(originalText, spans),
    [originalText, spans],
  );

  useEffect(() => {
    if (!previewBlackout && selectedMarkRef.current) {
      selectedMarkRef.current.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
    }
  }, [selectedSpanId, previewBlackout]);

  const handleMouseUp = () => {
    if (previewBlackout || readOnly || !textContainerRef.current) {
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      onSelectionChange(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!textContainerRef.current.contains(range.commonAncestorContainer)) {
      return;
    }

    const rawStart = getOffsetFromNode(
      textContainerRef.current,
      range.startContainer,
      range.startOffset,
    );
    const rawEnd = getOffsetFromNode(
      textContainerRef.current,
      range.endContainer,
      range.endOffset,
    );

    if (rawStart === null || rawEnd === null || rawStart === rawEnd) {
      onSelectionChange(null);
      return;
    }

    let start = Math.min(rawStart, rawEnd);
    let end = Math.max(rawStart, rawEnd);

    // Trim leading/trailing whitespace so accidental spaces are not blacked out
    while (start < end && /\s/.test(originalText[start] ?? '')) {
      start += 1;
    }
    while (end > start && /\s/.test(originalText[end - 1] ?? '')) {
      end -= 1;
    }

    if (end <= start) {
      onSelectionChange(null);
      return;
    }

    onSelectionChange({
      start,
      end,
      text: originalText.slice(start, end),
    });
  };

  if (previewBlackout) {
    const accepted = spans.filter((s) => s.decision === 'accepted');
    const rewrittenCount = accepted.filter((s) => s.replacement !== undefined).length;
    const blackedOutCount = accepted.length - rewrittenCount;
    const changes = [
      blackedOutCount > 0 ? `${blackedOutCount} blacked out as █████` : '',
      rewrittenCount > 0 ? `${rewrittenCount} in your words` : '',
    ]
      .filter(Boolean)
      .join(' and ');
    return (
      <div className="text-card text-card-preview">
        <div className="preview-banner">
          <span>
            <strong>What the reviewers will see.</strong>{' '}
            {accepted.length === 0
              ? "Nothing's blacked out yet, so the text is unchanged."
              : `${changes[0]!.toUpperCase()}${changes.slice(1)}. Everything else is exactly as the referee wrote it.`}
          </span>
        </div>
        <div className="reference-body reference-body-preview" aria-label="Blacked-out preview">
          {previewSegments.map((seg, idx) =>
            seg.kind === 'blackout' ? (
              <span key={idx} className="blackout-block" aria-label="Redacted">
                {seg.text}
              </span>
            ) : seg.kind === 'rewrite' ? (
              <span key={idx} className="rewrite-block" title="Your words">
                {seg.text}
              </span>
            ) : (
              <span key={idx}>{seg.text}</span>
            ),
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="text-card">
      <div className="legend-bar" aria-label="Highlight legend">
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-exact" />
          Name match
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-ai-name" />
          Clara: name
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-ai-gendered" />
          Clara: gendered word
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-accepted" />
          Blacked out
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-rewritten" />
          Rewritten
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-rejected" />
          Kept
        </span>
        {!readOnly && (
          <span className="legend-tip">Select any text to black it out or rewrite it</span>
        )}
      </div>

      {pendingSelection && !readOnly && (
        <div className="selection-bar" role="region" aria-label="Add custom blackout">
          <span className="selection-preview">
            Selected: <q>{pendingSelection.text}</q>{' '}
            <span className="selection-offsets">
              ({pendingSelection.start}–{pendingSelection.end})
            </span>
          </span>
          <div className="selection-actions">
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={() => onAddSelectionSpan(pendingSelection, 'name')}
            >
              Black out as a name
            </button>
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => onAddSelectionSpan(pendingSelection, 'gendered')}
            >
              Black out as a gendered word
            </button>
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => onRewriteSelection(pendingSelection)}
            >
              <Pencil /> Rewrite it <kbd>w</kbd>
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => {
                window.getSelection()?.removeAllRanges();
                onSelectionChange(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div
        ref={textContainerRef}
        className="reference-body"
        onMouseUp={handleMouseUp}
        aria-label="Reference text with blackout highlights"
      >
        {segments.map((seg) => {
          if (seg.kind === 'plain' || !seg.span) {
            return (
              <span key={`p-${seg.start}-${seg.end}`} data-offset-start={seg.start}>
                {seg.text}
              </span>
            );
          }

          const span = seg.span;
          const isSelected = span.id === selectedSpanId;
          const isRewritten =
            span.decision === 'accepted' && span.replacement !== undefined;

          return (
            <span key={`s-${span.id}-${seg.start}`} className="text-span-wrap">
            <mark
              ref={isSelected ? selectedMarkRef : null}
              data-offset-start={seg.start}
              data-span-id={span.id}
              tabIndex={0}
              role="button"
              aria-pressed={isSelected}
              title={span.reason}
              className={getSpanClassNames(span, isSelected)}
              onClick={(e) => {
                // Only select span if user didn't drag-select text across it
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed) {
                  return;
                }
                e.stopPropagation();
                onSelectSpan(span.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectSpan(span.id);
                }
              }}
            >
              {seg.text}
            </mark>
            {isRewritten && (
              <span className="text-span-replacement" aria-label={`Rewritten as ${span.replacement}`}>
                {span.replacement}
              </span>
            )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
