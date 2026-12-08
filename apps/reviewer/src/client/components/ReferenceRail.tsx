import { useEffect, useRef } from 'react';
import type { FilterTab, ReviewItem, WorkingSpan } from '../types';

interface ReferenceRailProps {
  items: ReviewItem[];
  filteredItems: ReviewItem[];
  selectedId: string | null;
  filter: FilterTab;
  workingSpansByItem: Record<string, WorkingSpan[]>;
  isLoading: boolean;
  onSelectFilter: (tab: FilterTab) => void;
  onSelectItem: (id: string) => void;
}

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'cleared', label: 'Cleared' },
  { id: 'all', label: 'All' },
];

export function ReferenceRail({
  items,
  filteredItems,
  selectedId,
  filter,
  workingSpansByItem,
  isLoading,
  onSelectFilter,
  onSelectItem,
}: ReferenceRailProps) {
  const activeButtonRef = useRef<HTMLButtonElement | null>(null);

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
      </div>

      <div className="rail-list" role="listbox" aria-label="References list">
        {isLoading && items.length === 0 ? (
          <div className="rail-empty">Loading references...</div>
        ) : filteredItems.length === 0 ? (
          <div className="rail-empty">
            {items.length === 0
              ? 'No flagged references yet. Click "Scan References" to check applications.'
              : `No ${filter} references.`}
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
                      ? `${acceptedCount}/${spanTotal}`
                      : `${spanTotal} ${spanTotal === 1 ? 'span' : 'spans'}`}
                  </span>
                </div>
                <div className="rail-item-meta">
                  <span className="rail-item-ref">{refLabel}</span>
                  <span className={`status-pill status-pill-${item.status}`}>
                    {item.status}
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
