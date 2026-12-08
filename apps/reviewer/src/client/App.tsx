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
  reopenReference,
  startScan,
  stopScan,
} from './api';
import type { TextSelectionRange } from './components/AnnotatedText';
import { ReferenceRail } from './components/ReferenceRail';
import { ReviewPane } from './components/ReviewPane';
import { SpanInspector } from './components/SpanInspector';
import { ToastContainer } from './components/Toast';
import { TopBar } from './components/TopBar';
import { applyBlackouts, createManualSpanId, sortSpans, toWorkingSpans } from './spans';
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
  // Clara's notes: the inspector on the right. Starts open where there's room for it
  const [notesOpen, setNotesOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 1100,
  );
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [workingSpansByItem, setWorkingSpansByItem] = useState<
    Record<string, WorkingSpan[]>
  >({});
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  // The admin's own version of a whole reference, written in the editor
  const [editedTextByItem, setEditedTextByItem] = useState<Record<string, string>>({});
  const [isEditingText, setIsEditingText] = useState(false);
  const [sendAllProgress, setSendAllProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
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
        setSelectedItemId(null);
        setSelectedSpanId(null);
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
            : `${res.programName}. Press Read references when you're ready.`,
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
    setIsEditingText(false);
    setPendingSelection(null);
    if (selectedItem) {
      const spans = workingSpansByItem[selectedItem.id] ?? toWorkingSpans(selectedItem);
      setSelectedSpanId(spans[0]?.id ?? null);
    } else {
      setSelectedSpanId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItemId]);

  // Earlier versions of each reference's marks, newest last, for Cmd+Z
  const undoStackRef = useRef<Record<string, WorkingSpan[][]>>({});
  const pushUndo = useCallback((itemId: string, spans: WorkingSpan[]) => {
    const stack = undoStackRef.current[itemId] ?? [];
    undoStackRef.current[itemId] = [...stack.slice(-49), spans];
  }, []);

  const updateCurrentSpans = useCallback(
    (updater: (spans: WorkingSpan[]) => WorkingSpan[]) => {
      if (!selectedItem) return;
      const itemId = selectedItem.id;
      const base = workingSpansByItem[itemId] ?? toWorkingSpans(selectedItem);
      const next = sortSpans(updater(base));
      pushUndo(itemId, base);
      setWorkingSpansByItem((prev) => ({ ...prev, [itemId]: next }));
    },
    [selectedItem, workingSpansByItem, pushUndo],
  );

  const handleUndo = useCallback(() => {
    if (!selectedItem || selectedItem.status !== 'pending') return;
    const stack = undoStackRef.current[selectedItem.id] ?? [];
    const previous = stack[stack.length - 1];
    if (!previous) {
      pushToast('info', 'Nothing to undo here');
      return;
    }
    undoStackRef.current[selectedItem.id] = stack.slice(0, -1);
    setWorkingSpansByItem((prev) => ({ ...prev, [selectedItem.id]: previous }));
    pushToast('info', 'Undone');
  }, [selectedItem, pushToast]);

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

  // Black out and Keep (pills, b and k): pick one, switch, or press again to clear
  const handleSetDecision = useCallback(
    (spanId: string, decision: SpanDecision) => {
      updateCurrentSpans((spans) =>
        spans.map((s) => {
          if (s.id !== spanId) return s;
          // Pressing the same choice again undoes it: back to undecided
          return { ...s, decision: s.decision === decision ? 'pending' : decision };
        }),
      );
    },
    [updateCurrentSpans],
  );

  // Click a mark to flip it: black out, or bring back what's blacked out.
  // A mark the admin added themselves just goes when brought back.
  const handleToggleSpan = useCallback(
    (spanId: string) => {
      setSelectedSpanId(spanId);
      updateCurrentSpans((spans) =>
        spans.flatMap((s) => {
          if (s.id !== spanId) return [s];
          if (s.decision !== 'accepted') return [{ ...s, decision: 'accepted' as const }];
          return s.source === 'manual' ? [] : [{ ...s, decision: 'rejected' as const }];
        }),
      );
    },
    [updateCurrentSpans],
  );

  const handleStartEditText = useCallback(() => {
    if (!selectedItem || selectedItem.status !== 'pending') return;
    const itemId = selectedItem.id;
    // Start from Clara's blacked-out version, or carry on with the admin's own
    setEditedTextByItem((prev) =>
      prev[itemId] !== undefined
        ? prev
        : { ...prev, [itemId]: applyBlackouts(selectedItem.originalText, currentSpans) },
    );
    setPendingSelection(null);
    setIsEditingText(true);
  }, [selectedItem, currentSpans]);

  const handleChangeEditText = useCallback(
    (text: string) => {
      if (!selectedItem) return;
      const itemId = selectedItem.id;
      setEditedTextByItem((prev) => ({ ...prev, [itemId]: text }));
    },
    [selectedItem],
  );

  const handleDiscardEditText = useCallback(() => {
    if (!selectedItem) return;
    const itemId = selectedItem.id;
    setEditedTextByItem((prev) => {
      const { [itemId]: _discarded, ...rest } = prev;
      return rest;
    });
    setIsEditingText(false);
  }, [selectedItem]);

  // Black out every name and gendered word Clara found here. Kept ones stay kept.
  const handleAcceptAllSuggestions = useCallback(() => {
    const pendingCount = currentSpans.filter((s) => s.decision === 'pending').length;
    if (pendingCount === 0) {
      return;
    }

    updateCurrentSpans((spans) =>
      spans.map((s) => (s.decision === 'pending' ? { ...s, decision: 'accepted' } : s)),
    );
    pushToast('info', `Blacked out ${pendingCount} ${pendingCount === 1 ? 'mark' : 'marks'}`);
  }, [currentSpans, updateCurrentSpans, pushToast]);

  const handleDeleteSpan = useCallback(
    (spanId: string) => {
      updateCurrentSpans((spans) => spans.filter((s) => s.id !== spanId));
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
    const editedText = editedTextByItem[selectedItem.id];
    if (accepted.length === 0 && editedText === undefined) {
      pushToast(
        'info',
        'Nothing to send yet',
        'Black out at least one thing, edit the text, or press All clear.',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await approveReference(selectedItem.id, {
        spans: accepted.map(toApproveSpan),
        ...(editedText !== undefined ? { editedText } : {}),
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
      setIsEditingText(false);

      pushToast(
        'success',
        `Sent to Apply (${selectedItem.applicantName})`,
        res.noteId !== undefined
          ? `${editedText !== undefined ? 'Your version went' : describeChanges(accepted)}. The original is in private note #${res.noteId}.`
          : `${editedText !== undefined ? 'Your version went' : describeChanges(accepted)} and saved in Apply.`,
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
    editedTextByItem,
    items,
    pushToast,
    advanceToNextPending,
  ]);

  // References with marks nobody has decided on yet
  const blackOutAllCandidates = useMemo(
    () =>
      items.filter(
        (item) =>
          item.status === 'pending' &&
          editedTextByItem[item.id] === undefined &&
          (workingSpansByItem[item.id] ?? toWorkingSpans(item)).some(
            (s) => s.decision === 'pending',
          ),
      ),
    [items, workingSpansByItem, editedTextByItem],
  );

  // Black out every undecided mark everywhere. Nothing is sent.
  const handleBlackOutAll = useCallback(() => {
    let markCount = 0;
    const next: Record<string, WorkingSpan[]> = {};
    for (const item of blackOutAllCandidates) {
      next[item.id] = (workingSpansByItem[item.id] ?? toWorkingSpans(item)).map((s) => {
        if (s.decision !== 'pending') return s;
        markCount += 1;
        return { ...s, decision: 'accepted' as const };
      });
    }
    if (markCount === 0) return;
    for (const item of blackOutAllCandidates) {
      pushUndo(item.id, workingSpansByItem[item.id] ?? toWorkingSpans(item));
    }
    setWorkingSpansByItem((prev) => ({ ...prev, ...next }));
    const refs = blackOutAllCandidates.length;
    pushToast(
      'info',
      `Blacked out ${markCount} ${markCount === 1 ? 'mark' : 'marks'} in ${refs} ${refs === 1 ? 'reference' : 'references'}`,
      "Nothing's gone to Apply yet. Have a look, then send.",
    );
  }, [blackOutAllCandidates, workingSpansByItem, pushToast]);

  // Ready to send: the admin wrote their own version, or every mark is decided
  // and at least one is blacked out
  const sendAllCandidates = useMemo(
    () =>
      items.filter((item) => {
        if (item.status !== 'pending') return false;
        if (editedTextByItem[item.id] !== undefined) return true;
        const spans = workingSpansByItem[item.id] ?? toWorkingSpans(item);
        return (
          spans.some((s) => s.decision === 'accepted') &&
          !spans.some((s) => s.decision === 'pending')
        );
      }),
    [items, workingSpansByItem, editedTextByItem],
  );

  const handleSendAll = useCallback(async () => {
    const queue = sendAllCandidates;
    if (queue.length === 0 || sendAllProgress) {
      return;
    }

    setSendAllProgress({ done: 0, total: queue.length });
    setIsEditingText(false);

    const sentIds = new Set<string>();
    const failures: string[] = [];
    let changeCount = 0;

    // One at a time, so Apply isn't hit with 150 writes at once
    for (const [index, item] of queue.entries()) {
      const spans = (workingSpansByItem[item.id] ?? toWorkingSpans(item)).filter(
        (s) => s.decision === 'accepted',
      );
      try {
        const editedText = editedTextByItem[item.id];
        await approveReference(item.id, {
          spans: spans.map(toApproveSpan),
          ...(editedText !== undefined ? { editedText } : {}),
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
            ...(prev[item.id] ?? []).filter((s) => s.decision !== 'accepted'),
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
  }, [sendAllCandidates, sendAllProgress, workingSpansByItem, editedTextByItem, pushToast]);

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
      setIsEditingText(false);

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

  // Undo an All clear or a send, so the admin can look again
  const handleReopen = useCallback(async () => {
    if (!selectedItem || selectedItem.status === 'pending') {
      return;
    }
    const wasSent = selectedItem.status === 'approved';
    setIsSubmitting(true);
    try {
      const res = await reopenReference(selectedItem.id);
      setItems((prev) =>
        prev.map((item) =>
          item.id === selectedItem.id ? { ...item, status: 'pending' as const } : item,
        ),
      );
      setFilter('pending');
      pushToast(
        'info',
        `Reopened (${selectedItem.applicantName})`,
        `${wasSent ? 'Apply keeps the version you sent until you send a new one.' : 'Black out what you need, then send.'}${
          res.noteId !== undefined ? ` Private note #${res.noteId} saved.` : ''
        }`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not reopen';
      pushToast('error', "I couldn't reopen it", msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, pushToast]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+Z (Ctrl+Z on Windows) undoes the last change to this reference's marks
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'z' &&
        !isEditableElement(e.target)
      ) {
        e.preventDefault();
        handleUndo();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (e.key === 'Escape') {
        if (isEditingText) {
          // Escape closes the editor; the admin's version is kept
          setIsEditingText(false);
        } else if (pendingSelection) {
          window.getSelection()?.removeAllRanges();
          setPendingSelection(null);
        }
        return;
      }

      if (isEditableElement(e.target)) {
        return;
      }

      // Reference list navigation: ArrowUp / ArrowDown
      if (e.key === 'ArrowUp') {
        if (filteredItems.length === 0) return;
        e.preventDefault();
        const idx = filteredItems.findIndex((item) => item.id === selectedItemId);
        const nextIdx = idx <= 0 ? filteredItems.length - 1 : idx - 1;
        setSelectedItemId(filteredItems[nextIdx].id);
        return;
      }

      if (e.key === 'ArrowDown') {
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

      // Mark navigation: ArrowRight (next) / ArrowLeft (previous)
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (currentSpans.length === 0) return;
        e.preventDefault();
        const idx = currentSpans.findIndex((s) => s.id === selectedSpanId);
        if (e.key === 'ArrowRight') {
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

      // b: black out the highlighted text, or the current mark whatever was decided before
      if (e.key === 'b') {
        if (pendingSelection) {
          e.preventDefault();
          handleAddSelectionSpan(pendingSelection, 'name');
        } else if (selectedSpanId) {
          e.preventDefault();
          handleSetDecision(selectedSpanId, 'accepted');
        }
        return;
      }

      // k: keep the current mark
      if (e.key === 'k' && selectedSpanId) {
        e.preventDefault();
        handleSetDecision(selectedSpanId, 'rejected');
        return;
      }

      // e: edit the whole reference by hand
      if (e.key === 'e') {
        e.preventDefault();
        handleStartEditText();
        return;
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
    isEditingText,
    pendingSelection,
    handleSetDecision,
    handleStartEditText,
    handleAddSelectionSpan,
    handleUndo,
  ]);

  const showNotesSidebar = notesOpen && selectedItem !== null;

  return (
    <div className={`app-shell ${showNotesSidebar ? 'app-shell-notes' : ''}`}>
      <div className="app-main">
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
          showNotesToggle={!showNotesSidebar && selectedItem !== null}
          notesOpen={notesOpen}
          notesPendingCount={currentSpans.filter((s) => s.decision === 'pending').length}
          onToggleNotes={() => setNotesOpen((open) => !open)}
        />

        <div className="app-body">
          <ReferenceRail
            items={items}
            filteredItems={filteredItems}
            selectedId={selectedItemId}
            filter={filter}
            workingSpansByItem={workingSpansByItem}
            isLoading={isLoadingRefs}
            blackOutAllCount={blackOutAllCandidates.length}
            onBlackOutAll={handleBlackOutAll}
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
            editedText={selectedItem ? editedTextByItem[selectedItem.id] : undefined}
            isEditingText={isEditingText}
            isSubmitting={isSubmitting || sendAllProgress !== null}
            isRefreshing={isRefreshingApp}
            pendingSelection={pendingSelection}
            onSelectSpan={setSelectedSpanId}
            onToggleSpan={handleToggleSpan}
            onAcceptAllSuggestions={handleAcceptAllSuggestions}
            onSelectionChange={setPendingSelection}
            onAddSelectionSpan={handleAddSelectionSpan}
            onStartEditText={handleStartEditText}
            onChangeEditText={handleChangeEditText}
            onDoneEditText={() => setIsEditingText(false)}
            onDiscardEditText={handleDiscardEditText}
            onApprove={() => void handleApprove()}
            onSkip={() => void handleSkip()}
            onRefreshApplication={() => void handleRefreshApplication()}
            onReopen={() => void handleReopen()}
          />
        </div>
      </div>

      {showNotesSidebar && (
        <SpanInspector
          spans={currentSpans}
          selectedSpanId={selectedSpanId}
          readOnly={selectedItem.status !== 'pending'}
          onSelectSpan={setSelectedSpanId}
          onSetDecision={handleSetDecision}
          onDeleteSpan={handleDeleteSpan}
          onClose={() => setNotesOpen(false)}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
