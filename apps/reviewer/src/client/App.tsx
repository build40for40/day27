import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  approveReference,
  fetchHealth,
  fetchPrograms,
  fetchReferences,
  fetchScanStatus,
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
import { createManualSpanId, hasNeutralWord, sortSpans, toWorkingSpans } from './spans';
import type {
  ApproveSpanInput,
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

function toApproveSpan(s: WorkingSpan): ApproveSpanInput {
  return {
    start: s.start,
    end: s.end,
    text: s.text,
    kind: s.kind,
    reason: s.reason,
    ...(s.replacement !== undefined ? { replacement: s.replacement } : {}),
  };
}

function describeChanges(spans: WorkingSpan[]): string {
  const rewritten = spans.filter((s) => s.replacement !== undefined).length;
  const blackedOut = spans.length - rewritten;
  return [
    blackedOut > 0 ? `${blackedOut} blacked out` : '',
    rewritten > 0 ? `${rewritten} rewritten` : '',
  ]
    .filter(Boolean)
    .join(', ');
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
  const [rewritingSpanId, setRewritingSpanId] = useState<string | null>(null);
  const [sendAllProgress, setSendAllProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [previewBlackout, setPreviewBlackout] = useState(false);
  const [pendingSelection, setPendingSelection] =
    useState<TextSelectionRange | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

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
      pushToast('error', "I couldn't load the references", msg);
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
        setItems([]);
        setWorkingSpansByItem({});
        setSelectedItemId(null);
        setSelectedSpanId(null);
        setEditingSpanId(null);
        setPendingSelection(null);
        setScanStatus(IDLE_SCAN_STATUS);
        prevScanStateRef.current = 'idle';
        pushToast(
          'info',
          'Switched program',
          `${res.programName}. Press Read references when you're ready.`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not switch program';
        pushToast('error', 'Program switch failed', msg);
      } finally {
        setIsSwitchingProgram(false);
      }
    },
    [pushToast],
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
              'Done reading',
              nextStatus.detail ||
                `I read ${nextStatus.scanned} references. ${nextStatus.flagged} need your eye, ${nextStatus.skipped} were already done.`,
            );
          } else if (
            (nextStatus.state === 'paused' || nextStatus.state === 'stopped') &&
            prevState === 'running'
          ) {
            await loadReferences();
            pushToast(
              'info',
              'Paused reading',
              nextStatus.detail ||
                `${nextStatus.flagged} ${nextStatus.flagged === 1 ? 'reference needs' : 'references need'} your eye so far. Press Resume when you're ready.`,
            );
          } else if (nextStatus.state === 'error' && prevState === 'running') {
            await loadReferences();
            pushToast('error', "I couldn't finish reading", nextStatus.error || nextStatus.detail);
          } else if (nextStatus.flagged > prevFlaggedRef.current) {
            prevFlaggedRef.current = nextStatus.flagged;
            await loadReferences();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Polling failed';
          pushToast('error', 'I lost touch with the app mid-read', msg);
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
    setRewritingSpanId(null);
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
            'Done reading',
            nextStatus.detail ||
              `I read ${nextStatus.scanned} references. ${nextStatus.flagged} need your eye, ${nextStatus.skipped} were already done.`,
          );
        } else if (nextStatus.state === 'error') {
          pushToast('error', "I couldn't finish reading", nextStatus.error || nextStatus.detail);
        } else {
          pushToast(
            'info',
            resume ? 'Picking up where I left off' : 'Reading now',
            nextStatus.detail || 'Reading applications and references...',
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start scan';
        pushToast('error', "I couldn't start reading", msg);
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
      pushToast('info', 'Pausing', "I'll finish the reference I'm on. Resume whenever you like.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to pause scan';
      pushToast('error', "I couldn't pause", msg);
    } finally {
      setIsStoppingScan(false);
    }
  }, [pushToast]);

  const handleSetDecision = useCallback(
    (spanId: string, decision: SpanDecision) => {
      updateCurrentSpans((spans) =>
        spans.map((s) => {
          if (s.id !== spanId) return s;
          // "Black out" and "Keep" both drop any words written with the pencil
          const { replacement: _dropped, ...rest } = s;
          return { ...rest, decision };
        }),
      );
      setRewritingSpanId((prev) => (prev === spanId ? null : prev));
    },
    [updateCurrentSpans],
  );

  const handleStartRewrite = useCallback((spanId: string) => {
    setPreviewBlackout(false);
    setEditingSpanId(null);
    setSelectedSpanId(spanId);
    setRewritingSpanId(spanId);
  }, []);

  const handleSaveRewrite = useCallback(
    (spanId: string, replacement: string) => {
      updateCurrentSpans((spans) =>
        spans.map((s) =>
          s.id === spanId ? { ...s, replacement, decision: 'accepted' } : s,
        ),
      );
      setRewritingSpanId(null);
      setSelectedSpanId(spanId);
    },
    [updateCurrentSpans],
  );

  const handleRewriteSelection = useCallback(
    (selection: TextSelectionRange) => {
      const id = createManualSpanId();
      const kind: SpanKind = hasNeutralWord(selection.text) ? 'gendered' : 'name';
      const newSpan: WorkingSpan = {
        id,
        start: selection.start,
        end: selection.end,
        text: selection.text,
        kind,
        source: 'manual',
        reason: 'Rewritten by hand',
        decision: 'pending',
      };
      updateCurrentSpans((spans) => [...spans, newSpan]);
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
      handleStartRewrite(id);
    },
    [updateCurrentSpans, handleStartRewrite],
  );

  const handleCancelRewrite = useCallback(() => {
    // A selection opened for rewriting that never got words goes away again
    updateCurrentSpans((spans) =>
      spans.filter(
        (s) =>
          !(
            s.id === rewritingSpanId &&
            s.source === 'manual' &&
            s.decision === 'pending' &&
            s.replacement === undefined
          ),
      ),
    );
    setRewritingSpanId(null);
  }, [updateCurrentSpans, rewritingSpanId]);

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
      `Blacked out ${pendingNameCount} ${pendingNameCount === 1 ? 'name' : 'names'}`,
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
        'Nothing to send yet',
        'Black out at least one thing, or press All clear.',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await approveReference(selectedItem.id, {
        spans: accepted.map(toApproveSpan),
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
        `Sent to Apply (${selectedItem.applicantName})`,
        res.noteId !== undefined
          ? `${describeChanges(accepted)}. The original is in private note #${res.noteId}.`
          : `${describeChanges(accepted)} and saved in Apply.`,
      );
      advanceToNextPending(selectedItem.id, updatedItems);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Write-back failed';
      pushToast('error', "I couldn't send it to Apply", msg);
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

  const sendAllCandidates = useMemo(
    () =>
      items.filter(
        (item) =>
          item.status === 'pending' &&
          (workingSpansByItem[item.id] ?? toWorkingSpans(item)).some(
            (s) => s.decision !== 'rejected',
          ),
      ),
    [items, workingSpansByItem],
  );

  const handleSendAll = useCallback(async () => {
    const queue = sendAllCandidates;
    if (queue.length === 0 || sendAllProgress) {
      return;
    }

    setSendAllProgress({ done: 0, total: queue.length });
    setEditingSpanId(null);
    setRewritingSpanId(null);
    setPreviewBlackout(false);

    const sentIds = new Set<string>();
    const failures: string[] = [];
    let changeCount = 0;

    // One at a time, so Apply isn't hit with 150 writes at once
    for (const [index, item] of queue.entries()) {
      const spans = (workingSpansByItem[item.id] ?? toWorkingSpans(item))
        .filter((s) => s.decision !== 'rejected')
        .map((s) => ({ ...s, decision: 'accepted' as const }));
      try {
        await approveReference(item.id, {
          spans: spans.map(toApproveSpan),
        });
        sentIds.add(item.id);
        changeCount += spans.length;
        setItems((prev) =>
          prev.map((i) => (i.id === item.id ? { ...i, status: 'approved' } : i)),
        );
        setWorkingSpansByItem((prev) => ({
          ...prev,
          [item.id]: sortSpans([
            ...spans,
            ...(prev[item.id] ?? []).filter((s) => s.decision === 'rejected'),
          ]),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Write-back failed';
        failures.push(`${item.applicantName}: ${msg}`);
      }
      setSendAllProgress({ done: index + 1, total: queue.length });
    }

    setSendAllProgress(null);

    if (sentIds.size > 0) {
      pushToast(
        'success',
        `Sent ${sentIds.size} ${sentIds.size === 1 ? 'reference' : 'references'} to Apply`,
        `${changeCount} changes in all. Every original is in its own private note.`,
      );
    }
    if (failures.length > 0) {
      pushToast(
        'error',
        `I couldn't send ${failures.length} of them`,
        `${failures.slice(0, 3).join(' · ')}${failures.length > 3 ? ' · and more' : ''}. They're still in To look at.`,
      );
    }
  }, [sendAllCandidates, sendAllProgress, workingSpansByItem, pushToast]);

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
        `All clear (${selectedItem.applicantName})`,
        res.noteId !== undefined
          ? `Nothing changed. Private note #${res.noteId} saved.`
          : "Nothing changed, and I'll skip it next time.",
      );
      advanceToNextPending(selectedItem.id, updatedItems);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not mark clear';
      pushToast('error', "I couldn't mark it all clear", msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, items, pushToast, advanceToNextPending]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (e.key === 'Escape') {
        if (rewritingSpanId) {
          handleCancelRewrite();
        } else if (editingSpanId) {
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

      // Rewrite the selected span, or the active text selection, in your own words
      if (e.key === 'w') {
        e.preventDefault();
        if (pendingSelection) {
          handleRewriteSelection(pendingSelection);
        } else if (selectedSpanId) {
          handleStartRewrite(selectedSpanId);
        }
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
    rewritingSpanId,
    pendingSelection,
    handleSetDecision,
    handleStartRewrite,
    handleRewriteSelection,
    handleCancelRewrite,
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
          sendAllCount={sendAllCandidates.length}
          sendAllProgress={sendAllProgress}
          onSendAll={() => void handleSendAll()}
          onSelectFilter={setFilter}
          onSelectItem={setSelectedItemId}
        />

        <ReviewPane
          item={selectedItem}
          spans={currentSpans}
          selectedSpanId={selectedSpanId}
          editingSpanId={editingSpanId}
          rewritingSpanId={rewritingSpanId}
          previewBlackout={previewBlackout}
          isSubmitting={isSubmitting || sendAllProgress !== null}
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
          onRewriteSelection={handleRewriteSelection}
          onStartRewrite={handleStartRewrite}
          onCancelRewrite={handleCancelRewrite}
          onSaveRewrite={handleSaveRewrite}
          onApprove={() => void handleApprove()}
          onSkip={() => void handleSkip()}
        />
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
