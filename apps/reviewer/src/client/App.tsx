import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  approveReference,
  fetchHealth,
  fetchPrograms,
  fetchReferences,
  fetchScanStatus,
  refreshApplication,
  selectProgram,
  skipReference,
  startScan,
  stopScan,
} from './api';
import type { TextSelectionRange } from './components/AnnotatedText';
import { ReferenceRail } from './components/ReferenceRail';
import { ReviewPane } from './components/ReviewPane';
import { ToastContainer } from './components/Toast';
import { TopBar } from './components/TopBar';
import { createManualSpanId, sortSpans, toWorkingSpans } from './spans';
import type {
  FilterTab,
  HealthResponse,
  ProgramOption,
  ReviewItem,
  ScanStatusResponse,
  SpanDecision,
  SpanKind,
  ToastMessage,
  WorkingSpan,
} from './types';

const IDLE_SCAN_STATUS: ScanStatusResponse = {
  state: 'idle',
  phase: 'idle',
  scanned: 0,
  total: 0,
  flagged: 0,
  skipped: 0,
  errors: [],
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  const [isLoadingPrograms, setIsLoadingPrograms] = useState(false);
  const [isSwitchingProgram, setIsSwitchingProgram] = useState(false);
  const [scanStatus, setScanStatus] = useState<ScanStatusResponse>(IDLE_SCAN_STATUS);
  const [isStartingScan, setIsStartingScan] = useState(false);
  const [isStoppingScan, setIsStoppingScan] = useState(false);

  const [items, setItems] = useState<ReviewItem[]>([]);
  const [isLoadingRefs, setIsLoadingRefs] = useState(true);
  const [filter, setFilter] = useState<FilterTab>('pending');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [workingSpansByItem, setWorkingSpansByItem] = useState<
    Record<string, WorkingSpan[]>
  >({});
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [editingSpanId, setEditingSpanId] = useState<string | null>(null);
  const [previewBlackout, setPreviewBlackout] = useState(false);
  const [pendingSelection, setPendingSelection] =
    useState<TextSelectionRange | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshingApp, setIsRefreshingApp] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const prevScanStateRef = useRef<ScanStatusResponse['state']>('idle');
  const prevFlaggedRef = useRef<number>(0);

  const pushToast = useCallback(
    (kind: ToastMessage['kind'], title: string, detail?: string) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, kind, title, detail }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5000);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const loadReferences = useCallback(async () => {
    try {
      const data = await fetchReferences();
      setItems(data.items);
      setWorkingSpansByItem((prev) => {
        const next: Record<string, WorkingSpan[]> = { ...prev };
        for (const item of data.items) {
          if (!next[item.id] || item.status !== 'pending') {
            next[item.id] = toWorkingSpans(item);
          }
        }
        return next;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load references';
      pushToast('error', 'Could not load references', msg);
    } finally {
      setIsLoadingRefs(false);
    }
  }, [pushToast]);

  const loadPrograms = useCallback(
    async (refresh = false) => {
      setIsLoadingPrograms(true);
      try {
        const data = await fetchPrograms(refresh);
        setPrograms(data.programs);
        setHealth((prev) =>
          prev
            ? {
                ...prev,
                programName: data.selectedProgramName,
                ...(data.selectedProgramId !== undefined
                  ? { programId: data.selectedProgramId }
                  : {}),
              }
            : prev,
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to load accessible programs';
        pushToast('error', 'Could not load programs', msg);
      } finally {
        setIsLoadingPrograms(false);
      }
    },
    [pushToast],
  );

  const handleSelectProgram = useCallback(
    async (program: ProgramOption) => {
      setIsSwitchingProgram(true);
      try {
        const res = await selectProgram(program);
        setHealth((prev) =>
          prev
            ? {
                ...prev,
                programName: res.programName,
                ...(res.programId !== undefined ? { programId: res.programId } : {}),
              }
            : prev,
        );
        setSelectedItemId(null);
        setSelectedSpanId(null);
        setEditingSpanId(null);
        setPendingSelection(null);
        setWorkingSpansByItem({});
        const [nextStatus] = await Promise.all([
          fetchScanStatus(),
          loadReferences(),
        ]);
        setScanStatus(nextStatus);
        prevScanStateRef.current = nextStatus.state;
        prevFlaggedRef.current = nextStatus.flagged;
        pushToast(
          'info',
          'Switched program',
          nextStatus.canResume
            ? `${res.programName} — paused scan restored. Click "Resume Scan" to continue.`
            : `${res.programName} — click "Scan References" to scan.`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not switch program';
        pushToast('error', 'Program switch failed', msg);
      } finally {
        setIsSwitchingProgram(false);
      }
    },
    [loadReferences, pushToast],
  );

  // Initial bootstrap: health, scan status, accessible programs, and existing references
  useEffect(() => {
    let active = true;

    async function bootstrap() {
      try {
        const [healthData, statusData] = await Promise.all([
          fetchHealth(),
          fetchScanStatus(),
        ]);
        if (!active) return;
        setHealth(healthData);
        setHealthError(null);
        setScanStatus(statusData);
        prevScanStateRef.current = statusData.state;
      } catch (err) {
        if (!active) return;
        setHealthError(
          err instanceof Error ? err.message : 'Unable to connect to reviewer server',
        );
      }

      if (active) {
        await Promise.all([loadReferences(), loadPrograms(false)]);
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [loadReferences, loadPrograms]);

  // Poll scan status while a scan is running
  useEffect(() => {
    if (scanStatus.state !== 'running') {
      return;
    }

    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const nextStatus = await fetchScanStatus();
          const prevState = prevScanStateRef.current;
          prevScanStateRef.current = nextStatus.state;
          setScanStatus(nextStatus);

          if (nextStatus.state === 'done' && prevState === 'running') {
            await loadReferences();
            pushToast(
              'success',
              'Scan complete',
              nextStatus.detail ||
                `Scanned ${nextStatus.scanned} references: ${nextStatus.flagged} flagged, ${nextStatus.skipped} skipped.`,
            );
          } else if (
            (nextStatus.state === 'paused' || nextStatus.state === 'stopped') &&
            prevState === 'running'
          ) {
            await loadReferences();
            pushToast(
              'info',
              'Scan paused',
              nextStatus.detail ||
                `${nextStatus.flagged} flagged reference(s) available to review. Click Resume to continue.`,
            );
          } else if (nextStatus.state === 'error' && prevState === 'running') {
            await loadReferences();
            pushToast('error', 'Scan error', nextStatus.error || nextStatus.detail);
          } else if (nextStatus.flagged > prevFlaggedRef.current) {
            prevFlaggedRef.current = nextStatus.flagged;
            await loadReferences();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Polling failed';
          pushToast('error', 'Lost connection during scan', msg);
        }
      })();
    }, 750);

    return () => window.clearInterval(timer);
  }, [scanStatus.state, loadReferences, pushToast]);

  const filteredItems = useMemo(() => {
    if (filter === 'all') {
      return items;
    }
    return items.filter((item) => item.status === filter);
  }, [items, filter]);

  // Keep selectedItemId valid whenever items or filter changes
  useEffect(() => {
    if (filteredItems.length === 0) {
      setSelectedItemId(null);
      return;
    }
    const stillVisible = filteredItems.some((item) => item.id === selectedItemId);
    if (!stillVisible) {
      setSelectedItemId(filteredItems[0].id);
    }
  }, [filteredItems, selectedItemId]);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedItemId) ?? null,
    [items, selectedItemId],
  );

  const currentSpans = useMemo(() => {
    if (!selectedItem) {
      return [];
    }
    return workingSpansByItem[selectedItem.id] ?? toWorkingSpans(selectedItem);
  }, [selectedItem, workingSpansByItem]);

  // Reset per-item transient UI state when switching items
  useEffect(() => {
    setEditingSpanId(null);
    setPendingSelection(null);
    setPreviewBlackout(false);
    if (selectedItem) {
      const spans = workingSpansByItem[selectedItem.id] ?? toWorkingSpans(selectedItem);
      setSelectedSpanId(spans[0]?.id ?? null);
    } else {
      setSelectedSpanId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItemId]);

  const updateCurrentSpans = useCallback(
    (updater: (spans: WorkingSpan[]) => WorkingSpan[]) => {
      if (!selectedItem) return;
      const itemId = selectedItem.id;
      setWorkingSpansByItem((prev) => {
        const base = prev[itemId] ?? toWorkingSpans(selectedItem);
        return {
          ...prev,
          [itemId]: sortSpans(updater(base)),
        };
      });
    },
    [selectedItem],
  );

  const handleStartScan = useCallback(
    async (resume = false) => {
      setIsStartingScan(true);
      if (!resume) {
        prevFlaggedRef.current = 0;
      }
      try {
        await startScan(resume);
        const nextStatus = await fetchScanStatus();
        prevScanStateRef.current = nextStatus.state;
        setScanStatus(nextStatus);
        if (nextStatus.state === 'done') {
          await loadReferences();
          pushToast(
            'success',
            'Scan complete',
            nextStatus.detail ||
              `Scanned ${nextStatus.scanned} references: ${nextStatus.flagged} flagged, ${nextStatus.skipped} skipped.`,
          );
        } else if (nextStatus.state === 'error') {
          pushToast('error', 'Scan error', nextStatus.error || nextStatus.detail);
        } else {
          pushToast(
            'info',
            resume ? 'Resuming scan' : 'Scan started',
            nextStatus.detail || 'Reading applications and references...',
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start scan';
        pushToast('error', 'Could not start scan', msg);
      } finally {
        setIsStartingScan(false);
      }
    },
    [loadReferences, pushToast],
  );

  const handleStopScan = useCallback(async () => {
    setIsStoppingScan(true);
    try {
      await stopScan();
      const nextStatus = await fetchScanStatus();
      setScanStatus(nextStatus);
      pushToast('info', 'Pausing scan', 'Finishing in-flight check — you can resume anytime.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to pause scan';
      pushToast('error', 'Could not pause scan', msg);
    } finally {
      setIsStoppingScan(false);
    }
  }, [pushToast]);

  const handleSetDecision = useCallback(
    (spanId: string, decision: SpanDecision) => {
      updateCurrentSpans((spans) =>
        spans.map((s) => (s.id === spanId ? { ...s, decision } : s)),
      );
    },
    [updateCurrentSpans],
  );

  const handleAcceptAllNameMatches = useCallback(() => {
    const pendingNameCount = currentSpans.filter(
      (s) =>
        s.decision === 'pending' &&
        (s.source === 'exact-name' || s.kind === 'name'),
    ).length;

    if (pendingNameCount === 0) {
      return;
    }

    updateCurrentSpans((spans) =>
      spans.map((s) =>
        s.decision === 'pending' &&
        (s.source === 'exact-name' || s.kind === 'name')
          ? { ...s, decision: 'accepted' }
          : s,
      ),
    );
    pushToast(
      'info',
      `Accepted ${pendingNameCount} name ${pendingNameCount === 1 ? 'match' : 'matches'}`,
    );
  }, [currentSpans, updateCurrentSpans, pushToast]);

  const handleSaveEdit = useCallback(
    (
      spanId: string,
      updates: { start: number; end: number; text: string; kind: SpanKind; reason: string },
    ) => {
      updateCurrentSpans((spans) =>
        spans.map((s) =>
          s.id === spanId
            ? {
                ...s,
                ...updates,
                decision: 'accepted',
              }
            : s,
        ),
      );
      setEditingSpanId(null);
      setSelectedSpanId(spanId);
    },
    [updateCurrentSpans],
  );

  const handleDeleteSpan = useCallback(
    (spanId: string) => {
      updateCurrentSpans((spans) => spans.filter((s) => s.id !== spanId));
      setEditingSpanId((prev) => (prev === spanId ? null : prev));
      setSelectedSpanId((prev) => (prev === spanId ? null : prev));
    },
    [updateCurrentSpans],
  );

  const handleAddSelectionSpan = useCallback(
    (selection: TextSelectionRange, kind: SpanKind) => {
      const id = createManualSpanId();
      const newSpan: WorkingSpan = {
        id,
        start: selection.start,
        end: selection.end,
        text: selection.text,
        kind,
        source: 'manual',
        reason: kind === 'name' ? 'Added manually (name)' : 'Added manually (gendered wording)',
        decision: 'accepted',
      };
      updateCurrentSpans((spans) => [...spans, newSpan]);
      setSelectedSpanId(id);
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
    },
    [updateCurrentSpans],
  );

  const advanceToNextPending = useCallback(
    (completedId: string, updatedItems: ReviewItem[]) => {
      const currentFiltered =
        filter === 'all'
          ? updatedItems
          : updatedItems.filter((item) => item.status === filter);
      const nextPending = updatedItems.find(
        (item) => item.status === 'pending' && item.id !== completedId,
      );
      if (nextPending && (filter === 'pending' || filter === 'all')) {
        setSelectedItemId(nextPending.id);
        return;
      }
      if (currentFiltered.length > 0) {
        setSelectedItemId(currentFiltered[0].id);
      } else {
        setSelectedItemId(null);
      }
    },
    [filter],
  );

  const handleApprove = useCallback(async () => {
    if (!selectedItem || selectedItem.status !== 'pending') {
      return;
    }
    const accepted = currentSpans.filter((s) => s.decision === 'accepted');
    if (accepted.length === 0) {
      pushToast(
        'info',
        'No spans accepted',
        'Accept at least one blackout span, or click "Mark Clear (no changes)".',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await approveReference(selectedItem.id, {
        spans: accepted.map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          kind: s.kind,
          reason: s.reason,
        })),
      });

      const updatedItems = items.map((item) =>
        item.id === selectedItem.id
          ? {
              ...item,
              status: 'approved' as const,
            }
          : item,
      );
      setItems(updatedItems);
      setEditingSpanId(null);
      setPreviewBlackout(false);

      pushToast(
        'success',
        `Approved & written back (${selectedItem.applicantName})`,
        res.noteId !== undefined
          ? `${accepted.length} blackout(s) saved. Private audit note #${res.noteId} recorded.`
          : `${accepted.length} blackout(s) saved to SurveyMonkey Apply.`,
      );
      advanceToNextPending(selectedItem.id, updatedItems);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Write-back failed';
      pushToast('error', 'Approve & write-back failed', msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    selectedItem,
    currentSpans,
    items,
    pushToast,
    advanceToNextPending,
  ]);

  const handleSkip = useCallback(async () => {
    if (!selectedItem || selectedItem.status !== 'pending') {
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await skipReference(selectedItem.id);
      const updatedItems = items.map((item) =>
        item.id === selectedItem.id
          ? {
              ...item,
              status: 'cleared' as const,
            }
          : item,
      );
      setItems(updatedItems);
      setEditingSpanId(null);
      setPreviewBlackout(false);

      pushToast(
        'success',
        `Marked clear (${selectedItem.applicantName})`,
        res.noteId !== undefined
          ? `Zero changes written. Private audit note #${res.noteId} recorded.`
          : 'Zero changes written; future scans will skip this reference.',
      );
      advanceToNextPending(selectedItem.id, updatedItems);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not mark clear';
      pushToast('error', 'Mark clear failed', msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, items, pushToast, advanceToNextPending]);

  const handleRefreshApplication = useCallback(async () => {
    if (!selectedItem || isRefreshingApp) {
      return;
    }

    setIsRefreshingApp(true);
    try {
      const res = await refreshApplication(selectedItem.applicationId);
      setItems((prev) => {
        const returnedById = new Map(res.items.map((item) => [item.id, item]));
        const next: ReviewItem[] = [];
        for (const existing of prev) {
          if (existing.applicationId !== res.applicationId) {
            next.push(existing);
          } else if (returnedById.has(existing.id)) {
            next.push(returnedById.get(existing.id)!);
            returnedById.delete(existing.id);
          }
        }
        for (const added of returnedById.values()) {
          next.push(added);
        }
        return next;
      });

      if (res.changedCount > 0) {
        setWorkingSpansByItem((prev) => {
          const next = { ...prev };
          for (const item of res.items) {
            next[item.id] = toWorkingSpans(item);
          }
          return next;
        });
        pushToast(
          'info',
          'Updated — reference text changed and re-checked',
          `${res.changedCount} reference(s) updated from SurveyMonkey Apply.`,
        );
      } else {
        pushToast(
          'success',
          'Up to date — reference text unchanged',
          'Synced latest metadata from SurveyMonkey Apply.',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Refresh failed';
      pushToast('error', 'Could not fetch latest', msg);
    } finally {
      setIsRefreshingApp(false);
    }
  }, [selectedItem, isRefreshingApp, pushToast]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (e.key === 'Escape') {
        if (editingSpanId) {
          setEditingSpanId(null);
        } else if (pendingSelection) {
          window.getSelection()?.removeAllRanges();
          setPendingSelection(null);
        }
        return;
      }

      if (isEditableElement(e.target)) {
        return;
      }

      // Reference list navigation: [ / ] or ArrowUp / ArrowDown
      if (e.key === '[' || e.key === 'ArrowUp') {
        if (filteredItems.length === 0) return;
        e.preventDefault();
        const idx = filteredItems.findIndex((item) => item.id === selectedItemId);
        const nextIdx = idx <= 0 ? filteredItems.length - 1 : idx - 1;
        setSelectedItemId(filteredItems[nextIdx].id);
        return;
      }

      if (e.key === ']' || e.key === 'ArrowDown') {
        if (filteredItems.length === 0) return;
        e.preventDefault();
        const idx = filteredItems.findIndex((item) => item.id === selectedItemId);
        const nextIdx = idx === -1 || idx >= filteredItems.length - 1 ? 0 : idx + 1;
        setSelectedItemId(filteredItems[nextIdx].id);
        return;
      }

      if (!selectedItem) {
        return;
      }

      // Preview toggle
      if (e.key === 'p') {
        e.preventDefault();
        setPreviewBlackout((prev) => !prev);
        return;
      }

      // Span navigation: j (next) / k (prev)
      if (e.key === 'j' || e.key === 'k') {
        if (currentSpans.length === 0) return;
        e.preventDefault();
        const idx = currentSpans.findIndex((s) => s.id === selectedSpanId);
        if (e.key === 'j') {
          const nextIdx = idx === -1 || idx >= currentSpans.length - 1 ? 0 : idx + 1;
          setSelectedSpanId(currentSpans[nextIdx].id);
        } else {
          const prevIdx = idx <= 0 ? currentSpans.length - 1 : idx - 1;
          setSelectedSpanId(currentSpans[prevIdx].id);
        }
        return;
      }

      if (selectedItem.status !== 'pending') {
        return;
      }

      // Accept selected span
      if (e.key === 'a' && selectedSpanId) {
        e.preventDefault();
        handleSetDecision(selectedSpanId, 'accepted');
        return;
      }

      // Reject selected span
      if (e.key === 'r' && selectedSpanId) {
        e.preventDefault();
        handleSetDecision(selectedSpanId, 'rejected');
        return;
      }

      // Edit selected span, or turn active text selection into a custom span
      if (e.key === 'e') {
        e.preventDefault();
        if (pendingSelection) {
          const id = createManualSpanId();
          const newSpan: WorkingSpan = {
            id,
            start: pendingSelection.start,
            end: pendingSelection.end,
            text: pendingSelection.text,
            kind: 'name',
            source: 'manual',
            reason: 'Added manually',
            decision: 'accepted',
          };
          updateCurrentSpans((spans) => [...spans, newSpan]);
          setSelectedSpanId(id);
          setEditingSpanId(id);
          setPendingSelection(null);
          window.getSelection()?.removeAllRanges();
        } else if (selectedSpanId) {
          setPreviewBlackout(false);
          setEditingSpanId(selectedSpanId);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    filteredItems,
    selectedItemId,
    selectedItem,
    currentSpans,
    selectedSpanId,
    editingSpanId,
    pendingSelection,
    handleSetDecision,
    updateCurrentSpans,
  ]);

  return (
    <div className="app-shell">
      <TopBar
        health={health}
        healthError={healthError}
        programs={programs}
        isLoadingPrograms={isLoadingPrograms}
        isSwitchingProgram={isSwitchingProgram}
        scanStatus={scanStatus}
        isStartingScan={isStartingScan}
        isStoppingScan={isStoppingScan}
        onSelectProgram={(program) => void handleSelectProgram(program)}
        onRefreshPrograms={() => void loadPrograms(true)}
        onStartScan={() => void handleStartScan(false)}
        onResumeScan={() => void handleStartScan(true)}
        onStopScan={() => void handleStopScan()}
      />

      <div className="app-body">
        <ReferenceRail
          items={items}
          filteredItems={filteredItems}
          selectedId={selectedItemId}
          filter={filter}
          workingSpansByItem={workingSpansByItem}
          isLoading={isLoadingRefs}
          onSelectFilter={setFilter}
          onSelectItem={setSelectedItemId}
        />

        <ReviewPane
          item={selectedItem}
          spans={currentSpans}
          selectedSpanId={selectedSpanId}
          editingSpanId={editingSpanId}
          previewBlackout={previewBlackout}
          isSubmitting={isSubmitting}
          isRefreshing={isRefreshingApp}
          pendingSelection={pendingSelection}
          onSelectSpan={setSelectedSpanId}
          onSetDecision={handleSetDecision}
          onAcceptAllNameMatches={handleAcceptAllNameMatches}
          onTogglePreview={() => setPreviewBlackout((prev) => !prev)}
          onStartEdit={(id) => {
            setPreviewBlackout(false);
            setEditingSpanId(id);
          }}
          onCancelEdit={() => setEditingSpanId(null)}
          onSaveEdit={handleSaveEdit}
          onDeleteSpan={handleDeleteSpan}
          onSelectionChange={setPendingSelection}
          onAddSelectionSpan={handleAddSelectionSpan}
          onApprove={() => void handleApprove()}
          onSkip={() => void handleSkip()}
          onRefreshApplication={() => void handleRefreshApplication()}
        />
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
