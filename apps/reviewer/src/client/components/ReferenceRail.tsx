import { useEffect, useRef, useState } from 'react';
import type { FilterTab, ReviewItem, WorkingSpan } from '../types';

interface ReferenceRailProps {
  items: ReviewItem[];
  filteredItems: ReviewItem[];
  selectedId: string | null;
  filter: FilterTab;
  workingSpansByItem: Record<string, WorkingSpan[]>;
  isLoading: boolean;
  /** References with marks nobody has decided on yet. */
  blackOutAllCount: number;
  onBlackOutAll: () => void;
  /** References that are fully decided and ready to send. */
  sendAllCount: number;
  sendAllProgress: { done: number; total: number } | null;
  onSendAll: () => void;
  onSelectFilter: (tab: FilterTab) => void;
  onSelectItem: (id: string) => void;
}

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'pending', label: 'To look at' },
  { id: 'approved', label: 'Blacked out' },
  { id: 'cleared', label: 'All clear' },
  { id: 'all', label: 'All' },
];

export const STATUS_LABELS: Record<ReviewItem['status'], string> = {
  pending: 'To look at',
  approved: 'Blacked out',
  cleared: 'All clear',
};

export function ReferenceRail({
  items,
  filteredItems,
  selectedId,
  filter,
  workingSpansByItem,
  isLoading,
  blackOutAllCount,
  onBlackOutAll,
  sendAllCount,
  sendAllProgress,
  onSendAll,
  onSelectFilter,
  onSelectItem,
}: ReferenceRailProps) {
  const activeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isConfirmingSendAll, setIsConfirmingSendAll] = useState(false);

  useEffect(() => {
    if (sendAllCount === 0) setIsConfirmingSendAll(false);
  }, [sendAllCount]);

  useEffect(() => {
    activeButtonRef.current?.scrollIntoView({
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [selectedId]);

  const counts: Record<FilterTab, number> = {
    pending: items.filter((i) => i.status === 'pending').length,
    approved: items.filter((i) => i.status === 'approved').length,
    cleared: items.filter((i) => i.status === 'cleared').length,
    all: items.length,
  };

  return (
    <aside className="rail" aria-label="Flagged references">
      <div className="rail-header">
        <div className="rail-tabs" role="tablist" aria-label="Filter references">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`rail-tab ${filter === tab.id ? 'rail-tab-active' : ''}`}
              onClick={() => onSelectFilter(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="rail-tab-count">{counts[tab.id]}</span>
            </button>
          ))}
        </div>

        {sendAllProgress ? (
          <div className="send-all send-all-running" role="status">
            <span>
              Sending {sendAllProgress.done} of {sendAllProgress.total} to Apply…
            </span>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${Math.round((sendAllProgress.done / sendAllProgress.total) * 100)}%`,
                }}
              />
            </div>
          </div>
        ) : isConfirmingSendAll ? (
          <div className="send-all send-all-confirm" role="alertdialog" aria-label="Send all to Apply">
            <p>
              I'll send {sendAllCount} {sendAllCount === 1 ? 'reference' : 'references'} to
              Apply exactly as you see {sendAllCount === 1 ? 'it' : 'them'} now. Reviewers
              will read these versions, and each original lands in a private note.
              {blackOutAllCount > 0 &&
                ` ${blackOutAllCount} with marks still to decide stay in To look at.`}
            </p>
            <div className="send-all-actions">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => {
                  setIsConfirmingSendAll(false);
                  onSendAll();
                }}
                autoFocus
              >
                Send all {sendAllCount}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setIsConfirmingSendAll(false)}
              >
                Not yet
              </button>
            </div>
          </div>
        ) : (
          (blackOutAllCount > 0 || sendAllCount > 0) && (
            <div className="bulk-actions">
              {blackOutAllCount > 0 && (
                <button
                  type="button"
                  className="btn btn-primary send-all-button"
                  onClick={onBlackOutAll}
                  title="Black out every mark you haven't decided on. Nothing is sent"
                >
                  Black out all ({blackOutAllCount})
                </button>
              )}
              {sendAllCount > 0 && (
                <button
                  type="button"
                  className="btn btn-outline send-all-button"
                  onClick={() => setIsConfirmingSendAll(true)}
                >
                  Send {sendAllCount} to Apply…
                </button>
              )}
            </div>
          )
        )}
      </div>

      <div className="rail-list" role="listbox" aria-label="References list">
        {isLoading && items.length === 0 ? (
          <div className="rail-empty">Fetching references…</div>
        ) : filteredItems.length === 0 ? (
          <div className="rail-empty">
            {items.length === 0
              ? "Nothing here yet. Press Read references and I'll go through Apply."
              : 'Nothing in this pile.'}
          </div>
        ) : (
          filteredItems.map((item) => {
            const isSelected = item.id === selectedId;
            const spans = workingSpansByItem[item.id] ?? item.spans;
            const acceptedCount = workingSpansByItem[item.id]
              ? workingSpansByItem[item.id].filter((s) => s.decision === 'accepted').length
              : 0;
            const spanTotal = spans.length;
            const refLabel = item.applicationRef || `App #${item.applicationId}`;

            return (
              <button
                key={item.id}
                ref={isSelected ? activeButtonRef : null}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`rail-item ${isSelected ? 'rail-item-active' : ''} rail-item-${item.status}`}
                onClick={() => onSelectItem(item.id)}
              >
                <div className="rail-item-top">
                  <span className="rail-item-name">{item.applicantName}</span>
                  <span
                    className={`span-count-badge ${
                      item.status === 'approved'
                        ? 'span-count-approved'
                        : item.status === 'cleared'
                          ? 'span-count-cleared'
                          : ''
                    }`}
                  >
                    {item.status === 'pending' && acceptedCount > 0
                      ? `${acceptedCount} of ${spanTotal}`
                      : `${spanTotal} ${spanTotal === 1 ? 'mark' : 'marks'}`}
                  </span>
                </div>
                <div className="rail-item-meta">
                  <span className="rail-item-ref">{refLabel}</span>
                  <span className={`status-pill status-pill-${item.status}`}>
                    {STATUS_LABELS[item.status]}
                  </span>
                </div>
                {item.refereeName && (
                  <div className="rail-item-referee">Referee: {item.refereeName}</div>
                )}
              </button>
            );
          })
        )}
      </div>

      <div className="rail-footer">
        <span className="shortcut-hint">
          <kbd>[</kbd> / <kbd>]</kbd> or <kbd>↑</kbd> <kbd>↓</kbd> switch reference
        </span>
      </div>
    </aside>
  );
}
