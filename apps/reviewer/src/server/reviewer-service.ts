import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createApplyClient,
  formatAuditNote,
  getApplicantId,
  isTaskAlreadyChecked,
  parseAuditNote,
  type ApplyApplication,
  type ApplyNote,
  type ApplyProgram,
  type ApplyTask,
  type ApplyUser,
  type CreateNoteInput,
  type WriteGuardContext,
} from '@day27/apply';
import {
  applyBlackouts,
  checkReferencesBatch,
  type BlackoutSpan,
  type CheckReferenceInput,
  type ResolvedModel,
} from '@day27/checker';
import {
  ReviewerDb,
  type ApplicationRow,
  type ReferenceDbStatus,
  type ReferenceWithAppRow,
  type ScanRow,
} from './db.js';
import {
  buildPatchedTaskData,
  extractApplicantFromUser,
  extractCompletedReferences,
  extractInlineApplicantName,
  formatPersonName,
  type TaskAnswerShape,
} from './extract.js';
import {
  HttpError,
  type ApproveRequestBody,
  type ApproveResponse,
  type ApproveSpanInput,
  type FixtureReference,
  type HealthResponse,
  type ProgramOption,
  type ProgramsResponse,
  type ReferencesResponse,
  type RefreshApplicationResponse,
  type ReviewItem,
  type ReviewStatus,
  type ScanErrorEntry,
  type ScanStartResponse,
  type ScanStatusResponse,
  type ScanStopResponse,
  type SelectProgramResponse,
  type ServerConfig,
  type SkipRequestBody,
  type SkipResponse,
  type ReopenResponse,
} from './types.js';

export interface ApplyClientLike {
  listPrograms(): Promise<ApplyProgram[]>;
  listApplications(
    programId: number,
    params?: Record<string, string | number | boolean | undefined>,
  ): Promise<ApplyApplication[]>;
  listApplicationTasks(applicationId: number): Promise<ApplyTask[]>;
  getUser(userId: number): Promise<ApplyUser>;
  listNotes(applicationId: number): Promise<ApplyNote[]>;
  patchTask(
    applicationId: number,
    taskId: number,
    data: Record<string, unknown>,
    status?: number,
    guardContext?: WriteGuardContext,
  ): Promise<ApplyTask>;
  createNote(
    applicationId: number,
    input: CreateNoteInput,
    guardContext?: WriteGuardContext,
  ): Promise<ApplyNote>;
}

interface StoredReviewItem extends ReviewItem {
  recommendationId?: number;
  answerShape: TaskAnswerShape;
  rawTaskData?: Record<string, unknown> | null;
  programId?: number;
  programName?: string;
}

interface PendingCheckCandidate {
  id: string;
  applicationId: number;
  applicationRef?: string;
  taskId: number;
  recommendationId?: number;
  questionId: string;
  taskUpdatedAt: string;
  applicantFirstName: string;
  applicantLastName: string;
  applicantName: string;
  refereeName?: string;
  text: string;
  answerShape: TaskAnswerShape;
  rawTaskData?: Record<string, unknown> | null;
  programId?: number;
  programName?: string;
}

export interface ReviewerServiceOptions {
  config: ServerConfig;
  dbPath?: string;
  applyClient?: ApplyClientLike;
  model?: ResolvedModel;
  checkBatch?: typeof checkReferencesBatch;
  loadFixtures?: () => Promise<FixtureReference[]>;
  now?: () => Date;
}

const MOCK_TASK_UPDATED_AT = '2026-12-08T12:00:00Z';

function toPublicReviewItem(item: StoredReviewItem): ReviewItem {
  return {
    id: item.id,
    applicationId: item.applicationId,
    ...(item.applicationRef !== undefined
      ? { applicationRef: item.applicationRef }
      : {}),
    taskId: item.taskId,
    questionId: item.questionId,
    taskUpdatedAt: item.taskUpdatedAt,
    ...(item.lastSyncedAt !== undefined
      ? { lastSyncedAt: item.lastSyncedAt }
      : {}),
    applicantName: item.applicantName,
    ...(item.refereeName !== undefined ? { refereeName: item.refereeName } : {}),
    originalText: item.originalText,
    spans: item.spans,
    status: item.status,
  };
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function dbRowToStoredReviewItem(row: ReferenceWithAppRow): StoredReviewItem {
  const status: ReviewStatus =
    row.status === 'approved' || row.status === 'cleared'
      ? row.status
      : 'pending';
  const spans = parseJsonSafe<BlackoutSpan[]>(row.spans_json, []);
  const rawTaskData = parseJsonSafe<Record<string, unknown> | null>(
    row.raw_task_data_json,
    null,
  );
  const answerShape: TaskAnswerShape =
    row.answer_shape === 'string' ||
    row.answer_shape === 'response-object' ||
    row.answer_shape === 'value-object'
      ? row.answer_shape
      : 'string';

  return {
    id: row.id,
    applicationId: row.application_id,
    ...(row.application_ref ? { applicationRef: row.application_ref } : {}),
    taskId: row.task_id,
    ...(row.recommendation_id !== null
      ? { recommendationId: row.recommendation_id }
      : {}),
    questionId: row.question_id,
    taskUpdatedAt: row.apply_updated_at ?? '',
    lastSyncedAt: row.last_synced_at,
    applicantName: formatPersonName(
      row.applicant_first_name,
      row.applicant_last_name,
      row.applicant_id !== null
        ? `Applicant #${row.applicant_id}`
        : `Application #${row.application_id}`,
    ),
    ...(row.referee_name ? { refereeName: row.referee_name } : {}),
    originalText: row.original_text,
    spans,
    status,
    answerShape,
    rawTaskData,
    programId: row.program_id,
    ...(row.program_name ? { programName: row.program_name } : {}),
  };
}

function appRowToApplyApplication(row: ApplicationRow): ApplyApplication {
  const hasName =
    row.applicant_first_name.trim().length > 0 ||
    row.applicant_last_name.trim().length > 0;
  return {
    id: row.application_id,
    ...(row.reference_id ? { reference_id: row.reference_id } : {}),
    program: row.program_id,
    applicant: hasName
      ? {
          id: row.applicant_id ?? 0,
          first_name: row.applicant_first_name,
          last_name: row.applicant_last_name,
        }
      : (row.applicant_id ?? 0),
    ...(row.apply_updated_at ? { updated_at: row.apply_updated_at } : {}),
  };
}

function findMatchingAuditNote(
  notes: readonly ApplyNote[],
  taskId: number,
  questionId: string,
  taskUpdatedAt?: string,
  recommendationId?: number,
): { status: 'approved' | 'cleared'; noteId: string | null } | null {
  if (
    !isTaskAlreadyChecked(
      notes,
      taskId,
      questionId,
      taskUpdatedAt,
      recommendationId,
    )
  ) {
    return null;
  }

  let matchedStatus: 'approved' | 'cleared' = 'approved';
  let matchedNoteId: string | null = null;
  const taskTime = taskUpdatedAt ? Date.parse(taskUpdatedAt) : Number.NaN;

  for (const note of notes) {
    const parsed = parseAuditNote(note.content);
    if (
      !parsed ||
      parsed.metadata.taskId !== taskId ||
      parsed.metadata.questionId !== questionId ||
      parsed.metadata.recommendationId !== recommendationId
    ) {
      continue;
    }

    let isRecent = true;
    if (taskUpdatedAt && parsed.metadata.taskUpdatedAt !== taskUpdatedAt) {
      const noteTime = Date.parse(parsed.metadata.taskUpdatedAt);
      isRecent =
        !Number.isNaN(taskTime) &&
        !Number.isNaN(noteTime) &&
        noteTime >= taskTime;
    }

    if (isRecent) {
      matchedStatus =
        parsed.metadata.status === 'clear' ? 'cleared' : 'approved';
      matchedNoteId = note.id !== undefined ? String(note.id) : null;
    }
  }

  return { status: matchedStatus, noteId: matchedNoteId };
}

/** Longest hand-written replacement accepted for one span. */
const MAX_REPLACEMENT_LENGTH = 200;

/** Longest reference the admin can write by hand (a long reference is ~6,000). */
const MAX_EDITED_TEXT_LENGTH = 30000;

function summarizeBlackouts(spans: readonly ApproveSpanInput[]): string {
  if (spans.length === 0) {
    return 'No blackouts applied.';
  }
  const preview = spans
    .slice(0, 12)
    .map((span) =>
      span.replacement !== undefined
        ? `"${span.text}" rewritten as "${span.replacement}" (${span.kind})`
        : `"${span.text}" (${span.kind})`,
    )
    .join(', ');
  const suffix =
    spans.length > 12 ? `, and ${spans.length - 12} more` : '';
  const rewrites = spans.filter((span) => span.replacement !== undefined).length;
  const label =
    rewrites > 0
      ? `${spans.length} change${spans.length === 1 ? '' : 's'} (${rewrites} rewritten by hand)`
      : `${spans.length} blackout${spans.length === 1 ? '' : 's'}`;
  return `${label}: ${preview}${suffix}`;
}

function validateApproveBody(
  body: unknown,
  originalTextLength: number,
): ApproveRequestBody {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.spans)) {
    throw new HttpError(400, 'Request body must include a "spans" array.');
  }

  const spans: ApproveSpanInput[] = [];
  for (let i = 0; i < record.spans.length; i += 1) {
    const raw = record.spans[i];
    if (typeof raw !== 'object' || raw === null) {
      throw new HttpError(400, `spans[${i}] must be an object.`);
    }
    const span = raw as Record<string, unknown>;
    if (
      typeof span.start !== 'number' ||
      !Number.isInteger(span.start) ||
      typeof span.end !== 'number' ||
      !Number.isInteger(span.end) ||
      span.start < 0 ||
      span.end <= span.start ||
      span.end > originalTextLength
    ) {
      throw new HttpError(
        400,
        `spans[${i}] has invalid start/end offsets for text length ${originalTextLength}.`,
      );
    }
    if (typeof span.text !== 'string') {
      throw new HttpError(400, `spans[${i}].text must be a string.`);
    }
    if (span.kind !== 'name' && span.kind !== 'gendered') {
      throw new HttpError(
        400,
        `spans[${i}].kind must be "name" or "gendered".`,
      );
    }
    if (span.reason !== undefined && typeof span.reason !== 'string') {
      throw new HttpError(400, `spans[${i}].reason must be a string.`);
    }
    if (
      span.replacement !== undefined &&
      (typeof span.replacement !== 'string' ||
        span.replacement.length > MAX_REPLACEMENT_LENGTH)
    ) {
      throw new HttpError(
        400,
        `spans[${i}].replacement must be a string of at most ${MAX_REPLACEMENT_LENGTH} characters.`,
      );
    }

    spans.push({
      start: span.start,
      end: span.end,
      text: span.text,
      kind: span.kind,
      ...(span.reason !== undefined ? { reason: span.reason } : {}),
      ...(span.replacement !== undefined ? { replacement: span.replacement } : {}),
    });
  }

  if (record.adminName !== undefined && typeof record.adminName !== 'string') {
    throw new HttpError(400, 'adminName must be a string.');
  }

  if (
    record.editedText !== undefined &&
    (typeof record.editedText !== 'string' ||
      record.editedText.trim().length === 0 ||
      record.editedText.length > MAX_EDITED_TEXT_LENGTH)
  ) {
    throw new HttpError(
      400,
      `editedText must be non-empty text of at most ${MAX_EDITED_TEXT_LENGTH} characters.`,
    );
  }

  return {
    spans,
    ...(record.adminName !== undefined ? { adminName: record.adminName } : {}),
    ...(typeof record.editedText === 'string' ? { editedText: record.editedText } : {}),
  };
}

function createIdleScanStatus(): ScanStatusResponse {
  return {
    state: 'idle',
    phase: 'idle',
    canResume: false,
    scanned: 0,
    total: 0,
    flagged: 0,
    skipped: 0,
    errors: [],
  };
}

export class ReviewerService {
  private readonly config: ServerConfig;
  private readonly resolvedModel: ResolvedModel;
  private readonly checkBatchFn: typeof checkReferencesBatch;
  private readonly loadFixturesFn: () => Promise<FixtureReference[]>;
  private readonly now: () => Date;
  private readonly db: ReviewerDb;

  private readonly injectedApplyClient: ApplyClientLike | null;
  private applyClient: ApplyClientLike | null;
  private selectedProgramName: string;
  private selectedProgramId?: number;
  private cachedPrograms: ProgramOption[] | null = null;
  private readonly items = new Map<string, StoredReviewItem>();
  private readonly mockNotesByApp = new Map<number, ApplyNote[]>();
  private mockNoteSeq = 0;

  private jobSeq = 0;
  private activeJobId: string | null = null;
  private activeScanPromise: Promise<void> | null = null;
  private activeAbortController: AbortController | null = null;
  private resumableScanId: number | null = null;
  private liveSession: {
    scanId: number;
    programId: number;
    programName: string;
    totalApps: number;
    applications: ApplyApplication[];
    nextAppIndex: number;
    retryAppIndices: number[];
    userCache: Map<number, { firstName: string; lastName: string }>;
    checkedRefIds: Set<string>;
  } | null = null;
  private mockSession: {
    fixtures: FixtureReference[];
    nextFixtureIndex: number;
    retryFixtureIndices: number[];
  } | null = null;
  private scanStatus: ScanStatusResponse = createIdleScanStatus();

  constructor(options: ReviewerServiceOptions) {
    this.config = options.config;
    this.resolvedModel = options.model ?? options.config.resolvedModel;
    this.checkBatchFn = options.checkBatch ?? checkReferencesBatch;
    this.injectedApplyClient = options.applyClient ?? null;
    this.applyClient = options.applyClient ?? null;
    this.selectedProgramName = options.config.programName;
    this.now = options.now ?? (() => new Date());
    this.loadFixturesFn =
      options.loadFixtures ??
      (async () => {
        const raw = await readFile(this.config.fixturesPath, 'utf8');
        return JSON.parse(raw) as FixtureReference[];
      });

    const dbPath =
      options.dbPath ??
      options.config.dbPath ??
      (options.config.mockMode
        ? ':memory:'
        : path.join(options.config.repoRoot, 'data', 'clara.db'));
    this.db = new ReviewerDb(dbPath, this.now);

    this.hydrateFromDb();
  }

  close(): void {
    this.db.close();
  }

  private hydrateFromDb(): void {
    this.items.clear();
    this.resumableScanId = null;

    const programRow =
      this.selectedProgramId !== undefined
        ? this.db.getProgram(this.selectedProgramId)
        : this.db.findProgramByName(this.selectedProgramName);

    if (!programRow) {
      this.scanStatus = createIdleScanStatus();
      return;
    }

    this.selectedProgramId = programRow.program_id;

    const refRows = this.db.listReferencesForProgram(programRow.program_id, {
      includeClean: false,
    });
    for (const row of refRows) {
      this.items.set(row.id, dbRowToStoredReviewItem(row));
    }

    const latestScan = this.db.getLatestScanForProgram(programRow.program_id);
    if (!latestScan) {
      this.scanStatus = createIdleScanStatus();
      return;
    }

    const errorRows = this.db.listScanErrors(latestScan.id, 50);
    const errors: ScanErrorEntry[] = errorRows.map((err) => ({
      ...(err.reference_id
        ? { id: err.reference_id }
        : err.application_id !== null
          ? { id: String(err.application_id) }
          : {}),
      message: err.message,
      at: err.created_at,
    }));

    this.scanStatus = this.scanRowToStatus(latestScan, errors);
    if (latestScan.status === 'paused') {
      this.resumableScanId = latestScan.id;
    }
  }

  private scanRowToStatus(
    scan: ScanRow,
    errors: ScanErrorEntry[],
  ): ScanStatusResponse {
    const base = {
      applicationsFetched: scan.applications_processed,
      applicationsTotal: scan.applications_total,
      referencesFound: scan.references_checked,
      scanned: scan.references_checked,
      total: scan.references_checked,
      flagged: scan.references_flagged,
      skipped: scan.references_skipped,
      errors,
    };

    if (scan.status === 'paused') {
      return {
        ...base,
        state: 'paused',
        phase: 'paused',
        canResume: true,
        detail: `Paused at ${scan.applications_processed} / ${scan.applications_total} apps · ${scan.references_checked} checked (${scan.references_flagged} flagged, ${scan.references_skipped} skipped).`,
      };
    }

    if (scan.status === 'error') {
      return {
        ...base,
        state: 'error',
        phase: 'error',
        canResume: scan.applications_processed < scan.applications_total,
        error: scan.last_error ?? 'Scan failed.',
        detail: scan.last_error ?? 'Scan failed.',
      };
    }

    if (scan.status === 'done') {
      const totalErrors = errors.length;
      return {
        ...base,
        state: 'done',
        phase: 'done',
        canResume: false,
        detail:
          totalErrors > 0
            ? `Scan complete: ${scan.references_checked} checked, ${scan.references_flagged} flagged, ${scan.references_skipped} skipped (${totalErrors} warning${totalErrors === 1 ? '' : 's'}).`
            : `Scan complete: ${scan.references_checked} checked, ${scan.references_flagged} flagged, ${scan.references_skipped} skipped.`,
      };
    }

    return {
      ...base,
      state: 'paused',
      phase: 'paused',
      canResume: true,
      detail: `Paused at ${scan.applications_processed} / ${scan.applications_total} apps · ${scan.references_checked} checked (${scan.references_flagged} flagged, ${scan.references_skipped} skipped).`,
    };
  }

  getHealth(): HealthResponse {
    return {
      ok: true,
      mode: this.config.mockMode ? 'mock' : 'live',
      provider: this.resolvedModel.provider,
      model: this.resolvedModel.modelId,
      programName: this.selectedProgramName,
      ...(this.selectedProgramId !== undefined
        ? { programId: this.selectedProgramId }
        : {}),
    };
  }

  async listPrograms(forceRefresh = false): Promise<ProgramsResponse> {
    if (this.config.mockMode) {
      const mockPrograms: ProgramOption[] = [
        { id: 0, name: this.config.programName },
      ];
      const uelaMockName =
        'UELA 27-28 UCL EPSRC Doctoral Landscape Award - Application portal (Mock)';
      if (this.config.programName !== uelaMockName) {
        mockPrograms.push({ id: 1, name: uelaMockName });
      }
      const match = mockPrograms.find(
        (p) =>
          p.name.trim().toLowerCase() ===
          this.selectedProgramName.trim().toLowerCase(),
      );
      if (match) {
        this.selectedProgramId = match.id;
      }
      return {
        programs: mockPrograms,
        selectedProgramName: this.selectedProgramName,
        ...(this.selectedProgramId !== undefined
          ? { selectedProgramId: this.selectedProgramId }
          : {}),
      };
    }

    if (!this.cachedPrograms || forceRefresh) {
      const client = this.getOrCreateApplyClient();
      const rawPrograms = await client.listPrograms();
      this.cachedPrograms = rawPrograms
        .filter((p) => typeof p.id === 'number' && typeof p.name === 'string')
        .map((p) => ({ id: p.id, name: p.name.trim() }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }

    if (this.selectedProgramId === undefined) {
      const normalized = this.selectedProgramName.trim().toLowerCase();
      const matched = this.cachedPrograms.find(
        (p) => p.name.trim().toLowerCase() === normalized,
      );
      if (matched) {
        this.selectedProgramId = matched.id;
      }
    }

    return {
      programs: this.cachedPrograms,
      selectedProgramName: this.selectedProgramName,
      ...(this.selectedProgramId !== undefined
        ? { selectedProgramId: this.selectedProgramId }
        : {}),
    };
  }

  selectProgram(body: unknown): SelectProgramResponse {
    if (this.scanStatus.state === 'running') {
      throw new HttpError(409, 'Cannot switch programs while a scan is running.');
    }
    if (typeof body !== 'object' || body === null) {
      throw new HttpError(400, 'Request body must be a JSON object.');
    }
    const record = body as Record<string, unknown>;
    if (
      typeof record.programName !== 'string' ||
      !record.programName.trim()
    ) {
      throw new HttpError(400, 'programName must be a non-empty string.');
    }
    if (
      record.programId !== undefined &&
      (typeof record.programId !== 'number' ||
        !Number.isInteger(record.programId))
    ) {
      throw new HttpError(400, 'programId must be an integer when provided.');
    }

    const nextName = record.programName.trim();
    const nextId = record.programId as number | undefined;

    this.selectedProgramName = nextName;
    this.selectedProgramId = nextId;

    // Recreate non-injected Apply client so its allowedProgramName tracks the new program.
    if (!this.injectedApplyClient) {
      this.applyClient = null;
    }

    // Clear in-memory session state and hydrate the selected program from SQLite.
    this.liveSession = null;
    this.mockSession = null;
    this.activeJobId = null;
    this.activeScanPromise = null;
    this.activeAbortController = null;
    this.hydrateFromDb();

    return {
      ok: true,
      programName: this.selectedProgramName,
      ...(this.selectedProgramId !== undefined
        ? { programId: this.selectedProgramId }
        : {}),
    };
  }

  getScanStatus(): ScanStatusResponse {
    return {
      ...this.scanStatus,
      ...(this.scanStatus.errors ? { errors: [...this.scanStatus.errors] } : {}),
    };
  }

  private recordScanError(
    message: string,
    opts?: { id?: string; applicationId?: number; scanId?: number },
  ): void {
    const at = this.now().toISOString();
    const entry: ScanErrorEntry = {
      ...(opts?.id !== undefined ? { id: opts.id } : {}),
      message,
      at,
    };
    const next = [...(this.scanStatus.errors ?? []), entry].slice(-50);
    this.scanStatus.errors = next;

    const scanId = opts?.scanId ?? this.liveSession?.scanId;
    if (scanId !== undefined) {
      this.db.addScanError(scanId, message, at, {
        applicationId: opts?.applicationId ?? null,
        referenceId: opts?.id ?? null,
      });
    }
  }

  stopScan(): ScanStopResponse {
    if (this.scanStatus.state === 'running' && this.activeAbortController) {
      this.activeAbortController.abort();
      this.scanStatus = {
        ...this.scanStatus,
        phase: 'stopping',
        detail: 'Pausing scan — finishing in-flight request...',
      };
    }
    return {
      ok: true,
      state: this.scanStatus.state,
    };
  }

  listReferences(): ReferencesResponse {
    return {
      items: Array.from(this.items.values()).map(toPublicReviewItem),
    };
  }

  /**
   * Returns any in-memory audit notes recorded in mock mode (useful for tests).
   */
  getMockNotes(applicationId: number): ApplyNote[] {
    return [...(this.mockNotesByApp.get(applicationId) ?? [])];
  }

  startScan(options: { resume?: boolean } = {}): ScanStartResponse {
    if (this.scanStatus.state === 'running' && this.activeJobId) {
      return { jobId: this.activeJobId };
    }

    const canResumeLive =
      !this.config.mockMode &&
      ((this.liveSession !== null &&
        this.liveSession.programName.trim().toLowerCase() ===
          this.selectedProgramName.trim().toLowerCase()) ||
        this.resumableScanId !== null);
    const canResumeMock = this.config.mockMode && this.mockSession !== null;
    const shouldResume = Boolean(options.resume) && (canResumeLive || canResumeMock);

    this.jobSeq += 1;
    const jobId = `scan-${this.jobSeq}-${Date.now()}`;
    this.activeJobId = jobId;
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    if (shouldResume) {
      this.scanStatus = {
        ...this.scanStatus,
        state: 'running',
        phase: 'checking-references',
        canResume: false,
        error: undefined,
        detail: `Resuming scan from app ${(this.scanStatus.applicationsFetched ?? 0) + 1} / ${this.scanStatus.applicationsTotal ?? 0}...`,
      };
    } else {
      this.liveSession = null;
      this.mockSession = null;
      this.resumableScanId = null;
      this.scanStatus = {
        state: 'running',
        phase: 'loading-programs',
        canResume: false,
        detail: `Starting scan for "${this.selectedProgramName}"...`,
        applicationsFetched: 0,
        applicationsTotal: 0,
        referencesFound: 0,
        scanned: 0,
        total: 0,
        flagged: 0,
        skipped: 0,
        errors: [],
      };
    }

    const runPromise = this.runScan(abortController.signal)
      .catch((err: unknown) => {
        if (abortController.signal.aborted) {
          const hasSession =
            this.liveSession !== null ||
            this.mockSession !== null ||
            this.resumableScanId !== null;
          if (this.liveSession) {
            this.persistScanCounters(this.liveSession.scanId, {
              status: 'paused',
              pausedAt: this.now().toISOString(),
            });
            this.resumableScanId = this.liveSession.scanId;
          }
          this.scanStatus = {
            ...this.scanStatus,
            state: 'paused',
            phase: 'paused',
            canResume: hasSession,
            detail: `Paused at ${this.scanStatus.applicationsFetched ?? 0} / ${this.scanStatus.applicationsTotal ?? 0} apps · ${this.scanStatus.scanned} checked (${this.scanStatus.flagged} flagged).`,
          };
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Unexpected error during scan.';
        this.recordScanError(message);
        console.error(`[reviewer] Scan failed: ${message}`);
        if (this.liveSession) {
          this.persistScanCounters(this.liveSession.scanId, {
            status: 'error',
            completedAt: this.now().toISOString(),
            lastError: message,
          });
        }
        this.scanStatus = {
          ...this.scanStatus,
          state: 'error',
          phase: 'error',
          canResume: this.liveSession !== null || this.mockSession !== null,
          detail: message,
          error: message,
        };
      })
      .finally(() => {
        if (this.activeAbortController === abortController) {
          this.activeAbortController = null;
        }
      });

    this.activeScanPromise = runPromise;
    return { jobId };
  }

  /**
   * Resolves when the most recently started scan finishes (primarily for tests).
   */
  async waitForScan(): Promise<void> {
    if (this.activeScanPromise) {
      await this.activeScanPromise;
    }
  }

  private getOrCreateApplyClient(): ApplyClientLike {
    if (!this.applyClient) {
      this.applyClient = createApplyClient({
        envFilePath: this.config.envFilePath,
        allowedProgramName: this.selectedProgramName,
      });
    }
    return this.applyClient;
  }

  private persistScanCounters(
    scanId: number,
    extra: {
      status?: 'running' | 'paused' | 'done' | 'error';
      pausedAt?: string | null;
      completedAt?: string | null;
      lastError?: string | null;
    } = {},
  ): void {
    this.db.updateScanProgress(scanId, {
      ...extra,
      applicationsTotal: this.scanStatus.applicationsTotal ?? 0,
      applicationsProcessed: this.scanStatus.applicationsFetched ?? 0,
      referencesChecked: this.scanStatus.scanned,
      referencesFlagged: this.scanStatus.flagged,
      referencesSkipped: this.scanStatus.skipped,
    });
  }

  private async checkSingleCandidate(
    candidate: PendingCheckCandidate,
    signal: AbortSignal,
  ): Promise<{
    aborted: boolean;
    ok: boolean;
    spans?: BlackoutSpan[];
    error?: string;
  }> {
    const input: CheckReferenceInput = {
      id: candidate.id,
      text: candidate.text,
      applicantFirstName: candidate.applicantFirstName,
      applicantLastName: candidate.applicantLastName,
      ...(candidate.refereeName !== undefined
        ? { refereeName: candidate.refereeName }
        : {}),
    };

    const [itemResult] = await this.checkBatchFn([input], {
      model: this.resolvedModel,
      concurrency: 1,
      abortSignal: signal,
    });

    if (signal.aborted) {
      return { aborted: true, ok: false };
    }

    if (!itemResult) {
      return { aborted: false, ok: false, error: 'Checker returned no result' };
    }

    if (itemResult.ok) {
      const nowIso = this.now().toISOString();
      const spans = itemResult.result.spans;
      const status: ReferenceDbStatus = spans.length > 0 ? 'pending' : 'clean';

      if (candidate.programId !== undefined) {
        this.db.upsertReference({
          id: candidate.id,
          applicationId: candidate.applicationId,
          programId: candidate.programId,
          taskId: candidate.taskId,
          recommendationId: candidate.recommendationId ?? null,
          questionId: candidate.questionId,
          refereeName: candidate.refereeName ?? null,
          applyUpdatedAt: candidate.taskUpdatedAt || null,
          originalText: candidate.text,
          answerShape: candidate.answerShape,
          rawTaskDataJson: candidate.rawTaskData
            ? JSON.stringify(candidate.rawTaskData)
            : null,
          status,
          spansJson: JSON.stringify(spans),
          checkedAt: nowIso,
          checkedProvider: this.resolvedModel.provider,
          checkedModel: this.resolvedModel.modelId,
          lastSyncedAt: nowIso,
        });
      }

      if (spans.length > 0) {
        this.items.set(candidate.id, {
          id: candidate.id,
          applicationId: candidate.applicationId,
          ...(candidate.applicationRef !== undefined
            ? { applicationRef: candidate.applicationRef }
            : {}),
          taskId: candidate.taskId,
          ...(candidate.recommendationId !== undefined
            ? { recommendationId: candidate.recommendationId }
            : {}),
          questionId: candidate.questionId,
          taskUpdatedAt: candidate.taskUpdatedAt,
          lastSyncedAt: nowIso,
          applicantName: candidate.applicantName,
          ...(candidate.refereeName !== undefined
            ? { refereeName: candidate.refereeName }
            : {}),
          originalText: candidate.text,
          spans,
          status: 'pending',
          answerShape: candidate.answerShape,
          rawTaskData: candidate.rawTaskData,
          programId: candidate.programId,
          programName: candidate.programName,
        });
        this.scanStatus.flagged += 1;
      } else {
        this.items.delete(candidate.id);
      }
      this.scanStatus.scanned += 1;
      return { aborted: false, ok: true, spans };
    }

    this.recordScanError(itemResult.error.message, {
      id: candidate.id,
      applicationId: candidate.applicationId,
    });
    this.scanStatus.scanned += 1;
    return { aborted: false, ok: false, error: itemResult.error.message };
  }

  private async runScan(signal: AbortSignal): Promise<void> {
    if (this.config.mockMode) {
      await this.runMockScan(signal);
    } else {
      await this.runLiveScan(signal);
    }
  }

  private async runMockScan(signal: AbortSignal): Promise<void> {
    const programId = this.selectedProgramId ?? 0;
    const nowIso = this.now().toISOString();
    this.db.upsertProgram(programId, this.selectedProgramName, nowIso);

    if (!this.mockSession) {
      const fixtures = await this.loadFixturesFn();
      this.mockSession = {
        fixtures,
        nextFixtureIndex: 0,
        retryFixtureIndices: [],
      };
      this.scanStatus.applicationsTotal = fixtures.length;

      this.db.upsertApplications(
        fixtures.map((fixture, i) => ({
          applicationId: 1001 + i,
          programId,
          referenceId: fixture.id,
          applicantId: 5001 + i,
          applicantFirstName: fixture.applicantFirstName,
          applicantLastName: fixture.applicantLastName,
          applyUpdatedAt: MOCK_TASK_UPDATED_AT,
        })),
      );
    }

    const session = this.mockSession;
    let checkFailures = 0;
    let firstCheckError: string | undefined;

    this.scanStatus = {
      ...this.scanStatus,
      phase: 'checking-references',
      detail: `Checking mock fixtures (${this.scanStatus.applicationsFetched ?? 0} / ${session.fixtures.length})...`,
    };

    const nextIdx = (): number | null => {
      if (session.retryFixtureIndices.length > 0) {
        return session.retryFixtureIndices.shift()!;
      }
      if (session.nextFixtureIndex < session.fixtures.length) {
        const i = session.nextFixtureIndex;
        session.nextFixtureIndex += 1;
        return i;
      }
      return null;
    };

    const workerCount = Math.min(
      this.config.scanConcurrency,
      Math.max(1, session.fixtures.length),
    );

    const workers = Array.from({ length: workerCount }, async () => {
      while (!signal.aborted) {
        const i = nextIdx();
        if (i === null) break;
        const fixture = session.fixtures[i]!;
        const applicationId = 1001 + i;
        const taskId = 2001 + i;
        const questionId = 'reference_text';
        const taskUpdatedAt = MOCK_TASK_UPDATED_AT;
        const existingNotes = this.mockNotesByApp.get(applicationId) ?? [];

        if (
          isTaskAlreadyChecked(existingNotes, taskId, questionId, taskUpdatedAt)
        ) {
          this.scanStatus.skipped += 1;
          this.scanStatus.applicationsFetched =
            (this.scanStatus.applicationsFetched ?? 0) + 1;
          continue;
        }

        const candidate: PendingCheckCandidate = {
          id: `${applicationId}:${taskId}:${questionId}`,
          applicationId,
          applicationRef: fixture.id,
          taskId,
          questionId,
          taskUpdatedAt,
          applicantFirstName: fixture.applicantFirstName,
          applicantLastName: fixture.applicantLastName,
          applicantName: formatPersonName(
            fixture.applicantFirstName,
            fixture.applicantLastName,
          ),
          refereeName: fixture.refereeName,
          text: fixture.text,
          answerShape: 'response-object',
          rawTaskData: {
            [questionId]: { response: fixture.text },
          },
          programId,
          programName: this.selectedProgramName,
        };

        this.scanStatus.total += 1;
        this.scanStatus.referencesFound = (this.scanStatus.referencesFound ?? 0) + 1;

        const outcome = await this.checkSingleCandidate(candidate, signal);
        if (outcome.aborted) {
          this.scanStatus.total = Math.max(0, this.scanStatus.total - 1);
          this.scanStatus.referencesFound = Math.max(
            0,
            (this.scanStatus.referencesFound ?? 1) - 1,
          );
          session.retryFixtureIndices.push(i);
          return;
        }
        if (!outcome.ok) {
          checkFailures += 1;
          firstCheckError ??= outcome.error;
        }
        this.db.markApplicationSynced(applicationId, {
          lastSyncedAt: this.now().toISOString(),
          syncError: null,
        });
        this.scanStatus.applicationsFetched =
          (this.scanStatus.applicationsFetched ?? 0) + 1;
        this.scanStatus.detail = `Checking fixtures: ${this.scanStatus.applicationsFetched} / ${session.fixtures.length} (${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped)...`;
      }
    });

    await Promise.all(workers);

    if (signal.aborted) {
      this.scanStatus = {
        ...this.scanStatus,
        state: 'paused',
        phase: 'paused',
        canResume: true,
        detail: `Paused at ${this.scanStatus.applicationsFetched ?? 0} / ${session.fixtures.length} · ${this.scanStatus.scanned} checked (${this.scanStatus.flagged} flagged).`,
      };
      return;
    }

    this.mockSession = null;
    if (checkFailures > 0) {
      const summary = `${checkFailures} of ${this.scanStatus.total} reference checks failed: ${firstCheckError ?? 'Checker failed'}`;
      this.scanStatus = {
        ...this.scanStatus,
        state: 'error',
        phase: 'error',
        canResume: false,
        detail: summary,
        error: summary,
      };
      return;
    }

    this.scanStatus = {
      ...this.scanStatus,
      state: 'done',
      phase: 'done',
      canResume: false,
      detail: `Scan complete: ${this.scanStatus.scanned} checked, ${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped.`,
    };
  }

  private async runLiveScan(signal: AbortSignal): Promise<void> {
    const client = this.getOrCreateApplyClient();

    if (!this.liveSession && this.resumableScanId !== null) {
      const scanRow = this.db.getScan(this.resumableScanId);
      const programRow = scanRow ? this.db.getProgram(scanRow.program_id) : null;
      if (scanRow && programRow) {
        const remainingRows = this.db.listRemainingApplicationsForScan(
          scanRow.program_id,
          scanRow.id,
        );
        const remainingApps = remainingRows.map(appRowToApplyApplication);
        this.db.updateScanProgress(scanRow.id, {
          status: 'running',
          pausedAt: null,
        });
        this.liveSession = {
          scanId: scanRow.id,
          programId: scanRow.program_id,
          programName: programRow.name,
          totalApps: scanRow.applications_total,
          applications: remainingApps,
          nextAppIndex: 0,
          retryAppIndices: [],
          userCache: new Map(),
          checkedRefIds: new Set(),
        };
      } else {
        this.resumableScanId = null;
      }
    } else if (this.liveSession) {
      this.db.updateScanProgress(this.liveSession.scanId, {
        status: 'running',
        pausedAt: null,
      });
    }

    if (!this.liveSession) {
      this.scanStatus = {
        ...this.scanStatus,
        phase: 'loading-programs',
        detail: `Looking up "${this.selectedProgramName}" in SurveyMonkey Apply...`,
      };

      const programs = await client.listPrograms();
      if (signal.aborted) {
        this.scanStatus = {
          ...this.scanStatus,
          state: 'paused',
          phase: 'paused',
          canResume: false,
          detail: 'Scan paused while looking up programs.',
        };
        return;
      }

      const targetNameNormalized = this.selectedProgramName.trim().toLowerCase();
      const program =
        (this.selectedProgramId !== undefined
          ? programs.find((p) => p.id === this.selectedProgramId)
          : undefined) ??
        programs.find(
          (p) => p.name.trim().toLowerCase() === targetNameNormalized,
        );

      if (!program) {
        const available = programs.map((p) => p.name).join(', ') || '(none)';
        throw new Error(
          `SurveyMonkey Apply program "${this.selectedProgramName}" not found. Available programs: ${available}`,
        );
      }

      const nowIso = this.now().toISOString();
      this.selectedProgramId = program.id;
      this.db.upsertProgram(program.id, program.name, nowIso);

      this.scanStatus = {
        ...this.scanStatus,
        phase: 'listing-applications',
        detail: `Listing applications for "${program.name}" (#${program.id})...`,
      };

      const applications = await client.listApplications(program.id);
      if (signal.aborted) {
        this.scanStatus = {
          ...this.scanStatus,
          state: 'paused',
          phase: 'paused',
          canResume: false,
          detail: 'Scan paused while listing applications.',
        };
        return;
      }

      this.db.upsertApplications(
        applications.map((app) => {
          const inline = extractInlineApplicantName(app);
          return {
            applicationId: app.id,
            programId: program.id,
            referenceId: app.reference_id ?? null,
            applicantId: getApplicantId(app) || null,
            applicantFirstName: inline?.firstName ?? '',
            applicantLastName: inline?.lastName ?? '',
            applyUpdatedAt: app.updated_at ?? null,
          };
        }),
      );

      const scanRow = this.db.createScan(
        program.id,
        this.now().toISOString(),
        applications.length,
      );

      this.liveSession = {
        scanId: scanRow.id,
        programId: program.id,
        programName: program.name,
        totalApps: applications.length,
        applications,
        nextAppIndex: 0,
        retryAppIndices: [],
        userCache: new Map(),
        checkedRefIds: new Set(),
      };

      this.scanStatus = {
        ...this.scanStatus,
        applicationsTotal: applications.length,
        applicationsFetched: 0,
        referencesFound: 0,
      };
    }

    const session = this.liveSession;
    const totalApps = session.totalApps;
    const batchAppsCount = session.applications.length;

    this.scanStatus = {
      ...this.scanStatus,
      phase: 'checking-references',
      detail: `Scanning ${totalApps} application${totalApps === 1 ? '' : 's'} (${this.scanStatus.applicationsFetched ?? 0} / ${totalApps} done, ${this.scanStatus.flagged} flagged)...`,
    };

    let checkFailures = 0;
    let firstCheckError: string | undefined;

    const nextIdx = (): number | null => {
      if (session.retryAppIndices.length > 0) {
        return session.retryAppIndices.shift()!;
      }
      if (session.nextAppIndex < batchAppsCount) {
        const i = session.nextAppIndex;
        session.nextAppIndex += 1;
        return i;
      }
      return null;
    };

    const processApplication = async (idx: number, app: ApplyApplication) => {
      if (signal.aborted) {
        session.retryAppIndices.push(idx);
        return;
      }

      let completedApp = false;
      let appSyncError: string | null = null;
      const resolvedApplicantBox: {
        value: { firstName: string; lastName: string } | null;
      } = { value: null };

      try {
        const tasks = await client.listApplicationTasks(app.id);
        if (signal.aborted) {
          session.retryAppIndices.push(idx);
          return;
        }

        const references = extractCompletedReferences(
          tasks,
          this.config.referenceFieldIds,
        );

        if (references.length === 0) {
          completedApp = true;
          return;
        }

        const notes = await client.listNotes(app.id);
        if (signal.aborted) {
          session.retryAppIndices.push(idx);
          return;
        }

        const resolveApplicant = async () => {
          if (resolvedApplicantBox.value) return resolvedApplicantBox.value;
          const inline = extractInlineApplicantName(app);
          if (inline) {
            resolvedApplicantBox.value = inline;
            return resolvedApplicantBox.value;
          }
          const applicantId = getApplicantId(app);
          const cached = session.userCache.get(applicantId);
          if (cached) {
            resolvedApplicantBox.value = cached;
            return resolvedApplicantBox.value;
          }
          const dbApp = this.db.getApplication(app.id);
          if (
            dbApp &&
            (dbApp.applicant_first_name.trim() || dbApp.applicant_last_name.trim())
          ) {
            resolvedApplicantBox.value = {
              firstName: dbApp.applicant_first_name.trim(),
              lastName: dbApp.applicant_last_name.trim(),
            };
            session.userCache.set(applicantId, resolvedApplicantBox.value);
            return resolvedApplicantBox.value;
          }
          const user = await client.getUser(applicantId);
          resolvedApplicantBox.value = extractApplicantFromUser(user);
          session.userCache.set(applicantId, resolvedApplicantBox.value);
          return resolvedApplicantBox.value;
        };

        for (const ref of references) {
          if (signal.aborted) {
            session.retryAppIndices.push(idx);
            return;
          }

          const id =
            ref.recommendationId !== undefined
              ? `${app.id}:${ref.taskId}:${ref.recommendationId}:${ref.questionId}`
              : `${app.id}:${ref.taskId}:${ref.questionId}`;

          if (session.checkedRefIds.has(id)) {
            continue;
          }

          const auditMatch = findMatchingAuditNote(
            notes,
            ref.taskId,
            ref.questionId,
            ref.updatedAt || undefined,
            ref.recommendationId,
          );
          if (auditMatch) {
            const syncAt = this.now().toISOString();
            const existingRef = this.db.getReference(id);
            if (existingRef) {
              this.db.updateReferenceSyncOnly(id, {
                lastSyncedAt: syncAt,
                applyUpdatedAt: ref.updatedAt || null,
                status: auditMatch.status,
                applyNoteId: auditMatch.noteId,
                rawTaskDataJson: ref.rawData ? JSON.stringify(ref.rawData) : null,
                refereeName: ref.refereeName ?? null,
              });
              const stored = this.items.get(id);
              if (stored) {
                stored.status = auditMatch.status;
                stored.lastSyncedAt = syncAt;
              }
            }
            session.checkedRefIds.add(id);
            this.scanStatus.skipped += 1;
            continue;
          }

          // Skip previously checked clean references if the text hasn't changed.
          const cachedRef = this.db.getReference(id);
          if (
            cachedRef &&
            cachedRef.status === 'clean' &&
            cachedRef.original_text.trim() === ref.text.trim()
          ) {
            this.db.updateReferenceSyncOnly(id, {
              lastSyncedAt: this.now().toISOString(),
              applyUpdatedAt: ref.updatedAt || null,
            });
            session.checkedRefIds.add(id);
            this.scanStatus.skipped += 1;
            continue;
          }

          const applicant = await resolveApplicant();
          if (signal.aborted) {
            session.retryAppIndices.push(idx);
            return;
          }

          const candidate: PendingCheckCandidate = {
            id,
            applicationId: app.id,
            applicationRef: app.reference_id,
            taskId: ref.taskId,
            ...(ref.recommendationId !== undefined
              ? { recommendationId: ref.recommendationId }
              : {}),
            questionId: ref.questionId,
            taskUpdatedAt: ref.updatedAt,
            applicantFirstName: applicant.firstName,
            applicantLastName: applicant.lastName,
            applicantName: formatPersonName(
              applicant.firstName,
              applicant.lastName,
              `Applicant #${getApplicantId(app)}`,
            ),
            refereeName: ref.refereeName,
            text: ref.text,
            answerShape: ref.shape,
            rawTaskData: ref.rawData,
            programId: session.programId,
            programName: session.programName,
          };

          this.scanStatus.total += 1;
          this.scanStatus.referencesFound =
            (this.scanStatus.referencesFound ?? 0) + 1;

          const outcome = await this.checkSingleCandidate(candidate, signal);
          if (outcome.aborted) {
            this.scanStatus.total = Math.max(0, this.scanStatus.total - 1);
            this.scanStatus.referencesFound = Math.max(
              0,
              (this.scanStatus.referencesFound ?? 1) - 1,
            );
            session.retryAppIndices.push(idx);
            return;
          }

          session.checkedRefIds.add(id);
          if (!outcome.ok) {
            checkFailures += 1;
            firstCheckError ??= outcome.error;
          }

          if (!signal.aborted) {
            this.scanStatus.detail = `App ${this.scanStatus.applicationsFetched ?? 0} / ${totalApps} · ${this.scanStatus.scanned} checked (${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped)...`;
          }
        }

        completedApp = true;
      } catch (err: unknown) {
        if (signal.aborted) {
          session.retryAppIndices.push(idx);
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Failed reading application';
        appSyncError = message;
        this.recordScanError(`Application #${app.id}: ${message}`, {
          id: String(app.id),
          applicationId: app.id,
          scanId: session.scanId,
        });
        completedApp = true;
      } finally {
        if (completedApp) {
          const syncAt = this.now().toISOString();
          const fetched = (this.scanStatus.applicationsFetched ?? 0) + 1;
          this.scanStatus.applicationsFetched = fetched;

          const resolvedApplicant = resolvedApplicantBox.value;
          this.db.markApplicationSynced(app.id, {
            lastSyncedAt: syncAt,
            lastScanId: session.scanId,
            syncError: appSyncError,
            ...(resolvedApplicant
              ? {
                  applicantFirstName: resolvedApplicant.firstName,
                  applicantLastName: resolvedApplicant.lastName,
                }
              : {}),
          });
          this.persistScanCounters(session.scanId);

          if (!signal.aborted) {
            this.scanStatus.detail = `App ${fetched} / ${totalApps} · ${this.scanStatus.scanned} checked (${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped)...`;
          }
        }
      }
    };

    const workerCount = Math.min(
      this.config.scanConcurrency,
      Math.max(1, batchAppsCount),
    );

    const workers = Array.from({ length: workerCount }, async () => {
      while (!signal.aborted) {
        const idx = nextIdx();
        if (idx === null) break;
        const app = session.applications[idx];
        if (app) {
          await processApplication(idx, app);
        }
      }
    });

    await Promise.all(workers);

    const remaining =
      session.retryAppIndices.length +
      Math.max(0, batchAppsCount - session.nextAppIndex);

    if (signal.aborted && remaining > 0) {
      this.persistScanCounters(session.scanId, {
        status: 'paused',
        pausedAt: this.now().toISOString(),
      });
      this.resumableScanId = session.scanId;
      this.scanStatus = {
        ...this.scanStatus,
        state: 'paused',
        phase: 'paused',
        canResume: true,
        detail: `Paused at ${this.scanStatus.applicationsFetched ?? 0} / ${totalApps} apps · ${this.scanStatus.scanned} checked (${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped).`,
      };
      return;
    }

    const finishedScanId = session.scanId;
    this.liveSession = null;
    this.resumableScanId = null;

    if (checkFailures > 0) {
      const summary = `${checkFailures} of ${this.scanStatus.total} reference checks failed: ${firstCheckError ?? 'Checker failed'}`;
      this.persistScanCounters(finishedScanId, {
        status: 'error',
        completedAt: this.now().toISOString(),
        lastError: summary,
      });
      this.scanStatus = {
        ...this.scanStatus,
        state: 'error',
        phase: 'error',
        canResume: false,
        detail: summary,
        error: summary,
      };
      return;
    }

    this.persistScanCounters(finishedScanId, {
      status: 'done',
      completedAt: this.now().toISOString(),
      lastError: null,
    });

    const totalErrors = this.scanStatus.errors?.length ?? 0;
    this.scanStatus = {
      ...this.scanStatus,
      state: 'done',
      phase: 'done',
      canResume: false,
      detail:
        totalErrors > 0
          ? `Scan complete: ${this.scanStatus.scanned} checked, ${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped (${totalErrors} warning${totalErrors === 1 ? '' : 's'}).`
          : `Scan complete: ${this.scanStatus.scanned} checked, ${this.scanStatus.flagged} flagged, ${this.scanStatus.skipped} skipped.`,
    };
  }

  async refreshApplication(
    applicationId: number,
  ): Promise<RefreshApplicationResponse> {
    if (!Number.isInteger(applicationId) || applicationId <= 0) {
      throw new HttpError(400, 'applicationId must be a positive integer.');
    }

    const nowIso = this.now().toISOString();

    if (this.config.mockMode) {
      const matchingItems: StoredReviewItem[] = [];
      for (const item of this.items.values()) {
        if (item.applicationId === applicationId) {
          item.lastSyncedAt = nowIso;
          this.db.updateReferenceSyncOnly(item.id, { lastSyncedAt: nowIso });
          matchingItems.push(item);
        }
      }
      if (this.db.getApplication(applicationId)) {
        this.db.markApplicationSynced(applicationId, {
          lastSyncedAt: nowIso,
          syncError: null,
        });
      }
      return {
        ok: true,
        applicationId,
        lastSyncedAt: nowIso,
        changedCount: 0,
        recheckedCount: 0,
        items: matchingItems.map(toPublicReviewItem),
      };
    }

    const client = this.getOrCreateApplyClient();
    const [tasks, notes] = await Promise.all([
      client.listApplicationTasks(applicationId),
      client.listNotes(applicationId),
    ]);

    let appRow = this.db.getApplication(applicationId);
    let programId = appRow?.program_id ?? this.selectedProgramId;
    const programName =
      (programId !== undefined ? this.db.getProgram(programId)?.name : null) ??
      this.selectedProgramName;

    if (appRow) {
      this.db.markApplicationSynced(applicationId, {
        lastSyncedAt: nowIso,
        syncError: null,
      });
    } else if (programId !== undefined) {
      this.db.upsertProgram(programId, programName, nowIso);
      this.db.upsertApplication({
        applicationId,
        programId,
        applicantFirstName: '',
        applicantLastName: '',
      });
      this.db.markApplicationSynced(applicationId, {
        lastSyncedAt: nowIso,
        syncError: null,
      });
      appRow = this.db.getApplication(applicationId);
    }

    const references = extractCompletedReferences(
      tasks,
      this.config.referenceFieldIds,
    );

    let resolvedApplicant: { firstName: string; lastName: string } | null = null;
    const resolveApplicant = async (): Promise<{
      firstName: string;
      lastName: string;
    }> => {
      if (resolvedApplicant) return resolvedApplicant;
      if (
        appRow &&
        (appRow.applicant_first_name.trim() || appRow.applicant_last_name.trim())
      ) {
        resolvedApplicant = {
          firstName: appRow.applicant_first_name.trim(),
          lastName: appRow.applicant_last_name.trim(),
        };
        return resolvedApplicant;
      }
      if (appRow?.applicant_id) {
        const user = await client.getUser(appRow.applicant_id);
        resolvedApplicant = extractApplicantFromUser(user);
        this.db.markApplicationSynced(applicationId, {
          lastSyncedAt: nowIso,
          syncError: null,
          applicantFirstName: resolvedApplicant.firstName,
          applicantLastName: resolvedApplicant.lastName,
        });
        appRow = this.db.getApplication(applicationId);
        return resolvedApplicant;
      }
      // Fallback: derive from any existing in-memory item for this application
      const existingItem = Array.from(this.items.values()).find(
        (i) => i.applicationId === applicationId,
      );
      if (existingItem) {
        const parts = existingItem.applicantName.trim().split(/\s+/);
        resolvedApplicant = {
          firstName: parts[0] ?? '',
          lastName: parts.slice(1).join(' '),
        };
        return resolvedApplicant;
      }
      resolvedApplicant = { firstName: '', lastName: '' };
      return resolvedApplicant;
    };

    let changedCount = 0;
    let recheckedCount = 0;

    for (const ref of references) {
      const id =
        ref.recommendationId !== undefined
          ? `${applicationId}:${ref.taskId}:${ref.recommendationId}:${ref.questionId}`
          : `${applicationId}:${ref.taskId}:${ref.questionId}`;

      const auditMatch = findMatchingAuditNote(
        notes,
        ref.taskId,
        ref.questionId,
        ref.updatedAt || undefined,
        ref.recommendationId,
      );
      const cached = this.db.getReference(id);
      const textUnchanged =
        cached !== null && cached.original_text.trim() === ref.text.trim();

      if (textUnchanged) {
        const nextStatus: ReferenceDbStatus = auditMatch
          ? auditMatch.status
          : cached.status;
        this.db.updateReferenceSyncOnly(id, {
          lastSyncedAt: nowIso,
          applyUpdatedAt: ref.updatedAt || cached.apply_updated_at,
          status: nextStatus,
          applyNoteId: auditMatch?.noteId ?? cached.apply_note_id,
          rawTaskDataJson: ref.rawData
            ? JSON.stringify(ref.rawData)
            : cached.raw_task_data_json,
          refereeName: ref.refereeName ?? cached.referee_name,
        });

        if (nextStatus === 'clean') {
          this.items.delete(id);
        } else {
          const existingMem = this.items.get(id);
          if (existingMem) {
            existingMem.status = nextStatus;
            existingMem.lastSyncedAt = nowIso;
            existingMem.taskUpdatedAt =
              ref.updatedAt || existingMem.taskUpdatedAt;
            if (ref.refereeName) {
              existingMem.refereeName = ref.refereeName;
            }
            if (ref.rawData) {
              existingMem.rawTaskData = ref.rawData;
            }
          } else {
            const refreshedRows = this.db.listReferencesForApplication(
              applicationId,
            );
            const matchedRow = refreshedRows.find((r) => r.id === id);
            if (matchedRow) {
              this.items.set(id, dbRowToStoredReviewItem(matchedRow));
            }
          }
        }
        continue;
      }

      // Text changed or newly completed reference
      changedCount += 1;

      if (auditMatch) {
        if (programId !== undefined) {
          this.db.upsertReference({
            id,
            applicationId,
            programId,
            taskId: ref.taskId,
            recommendationId: ref.recommendationId ?? null,
            questionId: ref.questionId,
            refereeName: ref.refereeName ?? null,
            applyUpdatedAt: ref.updatedAt || null,
            originalText: ref.text,
            answerShape: ref.shape,
            rawTaskDataJson: ref.rawData ? JSON.stringify(ref.rawData) : null,
            status: auditMatch.status,
            spansJson: cached?.spans_json ?? '[]',
            lastSyncedAt: nowIso,
            applyNoteId: auditMatch.noteId,
          });
          const refreshedRow = this.db
            .listReferencesForApplication(applicationId)
            .find((r) => r.id === id);
          if (refreshedRow) {
            this.items.set(id, dbRowToStoredReviewItem(refreshedRow));
          }
        }
        continue;
      }

      const applicant = await resolveApplicant();
      const input: CheckReferenceInput = {
        id,
        text: ref.text,
        applicantFirstName: applicant.firstName,
        applicantLastName: applicant.lastName,
        ...(ref.refereeName !== undefined
          ? { refereeName: ref.refereeName }
          : {}),
      };

      recheckedCount += 1;
      const [itemResult] = await this.checkBatchFn([input], {
        model: this.resolvedModel,
        concurrency: 1,
      });

      if (!itemResult || !itemResult.ok) {
        const errMsg =
          itemResult && !itemResult.ok
            ? itemResult.error.message
            : 'Checker returned no result.';
        throw new HttpError(502, `Failed to re-check reference: ${errMsg}`);
      }

      const spans = itemResult.result.spans;
      const nextStatus: ReferenceDbStatus =
        spans.length > 0 ? 'pending' : 'clean';

      if (programId !== undefined) {
        this.db.upsertReference({
          id,
          applicationId,
          programId,
          taskId: ref.taskId,
          recommendationId: ref.recommendationId ?? null,
          questionId: ref.questionId,
          refereeName: ref.refereeName ?? null,
          applyUpdatedAt: ref.updatedAt || null,
          originalText: ref.text,
          answerShape: ref.shape,
          rawTaskDataJson: ref.rawData ? JSON.stringify(ref.rawData) : null,
          status: nextStatus,
          spansJson: JSON.stringify(spans),
          checkedAt: nowIso,
          checkedProvider: this.resolvedModel.provider,
          checkedModel: this.resolvedModel.modelId,
          lastSyncedAt: nowIso,
        });
      }

      if (spans.length > 0) {
        const applicantName = formatPersonName(
          applicant.firstName,
          applicant.lastName,
          appRow?.applicant_id
            ? `Applicant #${appRow.applicant_id}`
            : `Application #${applicationId}`,
        );
        this.items.set(id, {
          id,
          applicationId,
          ...(appRow?.reference_id
            ? { applicationRef: appRow.reference_id }
            : {}),
          taskId: ref.taskId,
          ...(ref.recommendationId !== undefined
            ? { recommendationId: ref.recommendationId }
            : {}),
          questionId: ref.questionId,
          taskUpdatedAt: ref.updatedAt,
          lastSyncedAt: nowIso,
          applicantName,
          ...(ref.refereeName !== undefined
            ? { refereeName: ref.refereeName }
            : {}),
          originalText: ref.text,
          spans,
          status: 'pending',
          answerShape: ref.shape,
          rawTaskData: ref.rawData,
          programId,
          programName,
        });
      } else {
        this.items.delete(id);
      }
    }

    const updatedItems = Array.from(this.items.values())
      .filter((item) => item.applicationId === applicationId)
      .map(toPublicReviewItem);

    return {
      ok: true,
      applicationId,
      lastSyncedAt: nowIso,
      changedCount,
      recheckedCount,
      items: updatedItems,
    };
  }

  async approveReference(
    id: string,
    rawBody: unknown,
  ): Promise<ApproveResponse> {
    const item = this.items.get(id);
    if (!item) {
      throw new HttpError(404, `Reference "${id}" not found.`);
    }

    const body = validateApproveBody(rawBody, item.originalText.length);
    // The admin's own version of the whole reference wins over the marks
    const redactedText =
      body.editedText ?? applyBlackouts(item.originalText, body.spans);
    const approvedBy =
      body.adminName?.trim() || this.config.defaultAdminName;
    const approvedAt = this.now().toISOString();

    const noteContent = formatAuditNote({
      metadata: {
        taskId: item.taskId,
        ...(item.recommendationId !== undefined
          ? { recommendationId: item.recommendationId }
          : {}),
        questionId: item.questionId,
        taskUpdatedAt: item.taskUpdatedAt,
        status: 'approved',
        approvedBy,
        approvedAt,
        blackoutCount: body.spans.length,
      },
      summary:
        body.editedText !== undefined
          ? `Edited by hand. ${summarizeBlackouts(body.spans)}`
          : summarizeBlackouts(body.spans),
      originalText: item.originalText,
    });

    // A referee's answers live in `recommendations[]`, not the task's own
    // `data`, and no documented call writes there. Send only the reference
    // field so a wrong guess can't copy the referee's other answers onto the
    // task. Whether Apply applies this to the referee's answer is still
    // unproven: test it on the Test program before relying on it.
    const patchedData =
      item.recommendationId !== undefined
        ? { [item.questionId]: redactedText }
        : buildPatchedTaskData(
            item.rawTaskData,
            item.questionId,
            redactedText,
            item.answerShape,
          );

    let noteId: number | string | undefined;

    if (this.config.mockMode) {
      this.mockNoteSeq += 1;
      noteId = `mock-note-${this.mockNoteSeq}`;
      const existing = this.mockNotesByApp.get(item.applicationId) ?? [];
      existing.push({
        id: this.mockNoteSeq,
        content: noteContent,
        is_private: true,
        application: item.applicationId,
        created_at: approvedAt,
      });
      this.mockNotesByApp.set(item.applicationId, existing);
    } else {
      const client = this.getOrCreateApplyClient();
      const guardContext: WriteGuardContext = {
        ...(item.programId !== undefined ? { programId: item.programId } : {}),
        ...(item.programName !== undefined
          ? { programName: item.programName }
          : {}),
      };

      // SurveyMonkey Apply's PATCH /applications/{id}/tasks/{task_id}/ only writes
      // to the outer container task and flips its status to 2 without modifying
      // nested recommendations[]. Skip patchTask for nested recommendation items.
      if (item.recommendationId === undefined) {
        await client.patchTask(
          item.applicationId,
          item.taskId,
          patchedData,
          undefined,
          guardContext,
        );
      }

      const note = await client.createNote(
        item.applicationId,
        { content: noteContent, is_private: true },
        guardContext,
      );
      noteId = note?.id;
    }

    // Keep sibling questions on the same task in sync with the patched task data
    for (const stored of this.items.values()) {
      if (
        stored.applicationId === item.applicationId &&
        stored.taskId === item.taskId &&
        stored.recommendationId === item.recommendationId
      ) {
        stored.rawTaskData = patchedData;
      }
    }

    const persistedSpans: BlackoutSpan[] = body.spans.map((span, idx) => {
      const existing = item.spans.find(
        (s) => s.start === span.start && s.end === span.end,
      );
      return {
        id: existing?.id ?? `approved-${idx}`,
        start: span.start,
        end: span.end,
        text: span.text,
        kind: span.kind,
        source: existing?.source ?? 'ai',
        reason: span.reason ?? existing?.reason ?? '',
      };
    });

    item.status = 'approved';
    item.spans = persistedSpans;

    const patchedJson = JSON.stringify(patchedData);
    this.db.updateReferenceStatus(item.id, {
      status: 'approved',
      spansJson: JSON.stringify(persistedSpans),
      applyNoteId: noteId !== undefined ? String(noteId) : null,
      rawTaskDataJson: patchedJson,
    });
    this.db.updateSiblingTaskData(
      item.applicationId,
      item.taskId,
      item.recommendationId ?? null,
      patchedJson,
    );

    return {
      ok: true,
      redactedText,
      ...(noteId !== undefined ? { noteId } : {}),
    };
  }

  async skipReference(
    id: string,
    rawBody?: unknown,
  ): Promise<SkipResponse> {
    const item = this.items.get(id);
    if (!item) {
      throw new HttpError(404, `Reference "${id}" not found.`);
    }

    let adminName: string | undefined;
    if (rawBody !== undefined && rawBody !== null) {
      if (typeof rawBody !== 'object') {
        throw new HttpError(400, 'Request body must be a JSON object.');
      }
      const record = rawBody as SkipRequestBody;
      if (
        record.adminName !== undefined &&
        typeof record.adminName !== 'string'
      ) {
        throw new HttpError(400, 'adminName must be a string.');
      }
      adminName = record.adminName;
    }

    const approvedBy = adminName?.trim() || this.config.defaultAdminName;
    const approvedAt = this.now().toISOString();

    const noteContent = formatAuditNote({
      metadata: {
        taskId: item.taskId,
        ...(item.recommendationId !== undefined
          ? { recommendationId: item.recommendationId }
          : {}),
        questionId: item.questionId,
        taskUpdatedAt: item.taskUpdatedAt,
        status: 'clear',
        approvedBy,
        approvedAt,
        blackoutCount: 0,
      },
      summary: 'Marked clear with no blackouts.',
      originalText: item.originalText,
    });

    let noteId: number | string | undefined;

    if (this.config.mockMode) {
      this.mockNoteSeq += 1;
      noteId = `mock-note-${this.mockNoteSeq}`;
      const existing = this.mockNotesByApp.get(item.applicationId) ?? [];
      existing.push({
        id: this.mockNoteSeq,
        content: noteContent,
        is_private: true,
        application: item.applicationId,
        created_at: approvedAt,
      });
      this.mockNotesByApp.set(item.applicationId, existing);
    } else {
      const client = this.getOrCreateApplyClient();
      const guardContext: WriteGuardContext = {
        ...(item.programId !== undefined ? { programId: item.programId } : {}),
        ...(item.programName !== undefined
          ? { programName: item.programName }
          : {}),
      };

      const note = await client.createNote(
        item.applicationId,
        { content: noteContent, is_private: true },
        guardContext,
      );
      noteId = note?.id;
    }

    item.status = 'cleared';
    this.db.updateReferenceStatus(item.id, {
      status: 'cleared',
      applyNoteId: noteId !== undefined ? String(noteId) : null,
    });

    return {
      ok: true,
      ...(noteId !== undefined ? { noteId } : {}),
    };
  }

  /**
   * Undo an All clear or a send: Clara looks at the reference again. Apply
   * keeps whatever text it has until the admin sends a new version, and a
   * private note records the reopen so the next scan doesn't skip it.
   */
  async reopenReference(id: string): Promise<ReopenResponse> {
    const item = this.items.get(id);
    if (!item) {
      throw new HttpError(404, `Reference "${id}" not found.`);
    }
    if (item.status === 'pending') {
      throw new HttpError(409, 'That reference is already open.');
    }

    const reopenedAt = this.now().toISOString();
    const wasSent = item.status === 'approved';
    const noteContent = formatAuditNote({
      metadata: {
        taskId: item.taskId,
        ...(item.recommendationId !== undefined
          ? { recommendationId: item.recommendationId }
          : {}),
        questionId: item.questionId,
        taskUpdatedAt: item.taskUpdatedAt,
        status: 'reopened',
        approvedBy: this.config.defaultAdminName,
        approvedAt: reopenedAt,
        blackoutCount: 0,
      },
      summary: wasSent
        ? 'Reopened after sending. Apply keeps the sent version until a new one goes.'
        : 'Reopened after All clear. Clara is checking it again.',
      originalText: item.originalText,
    });

    let noteId: number | string | undefined;

    if (this.config.mockMode) {
      this.mockNoteSeq += 1;
      noteId = `mock-note-${this.mockNoteSeq}`;
      const existing = this.mockNotesByApp.get(item.applicationId) ?? [];
      existing.push({
        id: this.mockNoteSeq,
        content: noteContent,
        is_private: true,
        application: item.applicationId,
        created_at: reopenedAt,
      });
      this.mockNotesByApp.set(item.applicationId, existing);
    } else {
      const client = this.getOrCreateApplyClient();
      const guardContext: WriteGuardContext = {
        ...(item.programId !== undefined ? { programId: item.programId } : {}),
        ...(item.programName !== undefined
          ? { programName: item.programName }
          : {}),
      };
      const note = await client.createNote(
        item.applicationId,
        { content: noteContent, is_private: true },
        guardContext,
      );
      noteId = note?.id;
    }

    item.status = 'pending';

    return {
      ok: true,
      ...(noteId !== undefined ? { noteId } : {}),
    };
  }
}
