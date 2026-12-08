import { readFile } from 'node:fs/promises';
import {
  createApplyClient,
  formatAuditNote,
  getApplicantId,
  isTaskAlreadyChecked,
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
  type CheckReferenceInput,
  type ResolvedModel,
} from '@day27/checker';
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
  type ReviewItem,
  type ScanStartResponse,
  type ScanStatusResponse,
  type SelectProgramResponse,
  type ServerConfig,
  type SkipRequestBody,
  type SkipResponse,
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
  applyClient?: ApplyClientLike;
  model?: ResolvedModel;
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
    applicantName: item.applicantName,
    ...(item.refereeName !== undefined ? { refereeName: item.refereeName } : {}),
    originalText: item.originalText,
    spans: item.spans,
    status: item.status,
  };
}

/** Longest hand-written replacement accepted for one span. */
const MAX_REPLACEMENT_LENGTH = 200;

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

  return {
    spans,
    ...(record.adminName !== undefined ? { adminName: record.adminName } : {}),
  };
}

export class ReviewerService {
  private readonly config: ServerConfig;
  private readonly resolvedModel: ResolvedModel;
  private readonly loadFixturesFn: () => Promise<FixtureReference[]>;
  private readonly now: () => Date;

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
  private scanStatus: ScanStatusResponse = {
    state: 'idle',
    scanned: 0,
    total: 0,
    flagged: 0,
    skipped: 0,
  };

  constructor(options: ReviewerServiceOptions) {
    this.config = options.config;
    this.resolvedModel = options.model ?? options.config.resolvedModel;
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

    // Clear stale scan results from the previous program.
    this.items.clear();
    this.activeJobId = null;
    this.activeScanPromise = null;
    this.scanStatus = {
      state: 'idle',
      scanned: 0,
      total: 0,
      flagged: 0,
      skipped: 0,
    };

    return {
      ok: true,
      programName: this.selectedProgramName,
      ...(this.selectedProgramId !== undefined
        ? { programId: this.selectedProgramId }
        : {}),
    };
  }

  getScanStatus(): ScanStatusResponse {
    return { ...this.scanStatus };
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

  startScan(): ScanStartResponse {
    if (this.scanStatus.state === 'running' && this.activeJobId) {
      return { jobId: this.activeJobId };
    }

    this.jobSeq += 1;
    const jobId = `scan-${this.jobSeq}-${Date.now()}`;
    this.activeJobId = jobId;
    this.scanStatus = {
      state: 'running',
      scanned: 0,
      total: 0,
      flagged: 0,
      skipped: 0,
    };

    const runPromise = this.runScan().catch((err: unknown) => {
      const message =
        err instanceof Error ? err.message : 'Unexpected error during scan.';
      this.scanStatus = {
        ...this.scanStatus,
        state: 'error',
        error: message,
      };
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

  private async runScan(): Promise<void> {
    const candidates = this.config.mockMode
      ? await this.collectMockCandidates()
      : await this.collectLiveCandidates();

    this.scanStatus = {
      ...this.scanStatus,
      total: candidates.length,
    };

    if (candidates.length === 0) {
      this.scanStatus = {
        ...this.scanStatus,
        state: 'done',
      };
      return;
    }

    const inputs: CheckReferenceInput[] = candidates.map((candidate) => ({
      id: candidate.id,
      text: candidate.text,
      applicantFirstName: candidate.applicantFirstName,
      applicantLastName: candidate.applicantLastName,
      ...(candidate.refereeName !== undefined
        ? { refereeName: candidate.refereeName }
        : {}),
    }));

    const candidateById = new Map(
      candidates.map((candidate) => [candidate.id, candidate]),
    );

    const results = await checkReferencesBatch(inputs, {
      model: this.resolvedModel,
      concurrency: this.config.scanConcurrency,
      onProgress: (completed, total, itemResult) => {
        if (itemResult.ok && itemResult.result.spans.length > 0) {
          const candidate = itemResult.id
            ? candidateById.get(itemResult.id)
            : candidates[itemResult.index];
          if (candidate) {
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
              applicantName: candidate.applicantName,
              ...(candidate.refereeName !== undefined
                ? { refereeName: candidate.refereeName }
                : {}),
              originalText: candidate.text,
              spans: itemResult.result.spans,
              status: 'pending',
              answerShape: candidate.answerShape,
              rawTaskData: candidate.rawTaskData,
              programId: candidate.programId,
              programName: candidate.programName,
            });
            this.scanStatus.flagged += 1;
          }
        }
        this.scanStatus.scanned = completed;
        this.scanStatus.total = total;
      },
    });

    const failed = results.filter(
      (r): r is Extract<typeof r, { ok: false }> => !r.ok,
    );

    if (failed.length > 0) {
      const firstError = failed[0]?.error.message ?? 'Checker failed';
      this.scanStatus = {
        ...this.scanStatus,
        state: 'error',
        error: `${failed.length} of ${results.length} reference checks failed: ${firstError}`,
      };
      return;
    }

    this.scanStatus = {
      ...this.scanStatus,
      state: 'done',
    };
  }

  private async collectMockCandidates(): Promise<PendingCheckCandidate[]> {
    const fixtures = await this.loadFixturesFn();
    const candidates: PendingCheckCandidate[] = [];

    for (let i = 0; i < fixtures.length; i += 1) {
      const fixture = fixtures[i]!;
      const applicationId = 1001 + i;
      const taskId = 2001 + i;
      const questionId = 'reference_text';
      const taskUpdatedAt = MOCK_TASK_UPDATED_AT;
      const existingNotes = this.mockNotesByApp.get(applicationId) ?? [];

      if (
        isTaskAlreadyChecked(existingNotes, taskId, questionId, taskUpdatedAt)
      ) {
        this.scanStatus.skipped += 1;
        continue;
      }

      const id = `${applicationId}:${taskId}:${questionId}`;
      candidates.push({
        id,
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
        programId: 0,
        programName: this.config.programName,
      });
    }

    return candidates;
  }

  private async collectLiveCandidates(): Promise<PendingCheckCandidate[]> {
    const client = this.getOrCreateApplyClient();
    const programs = await client.listPrograms();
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

    const applications = await client.listApplications(program.id);
    const userCache = new Map<number, { firstName: string; lastName: string }>();
    const candidates: PendingCheckCandidate[] = [];

    for (const app of applications) {
      const tasks = await client.listApplicationTasks(app.id);
      const references = extractCompletedReferences(
        tasks,
        this.config.referenceFieldIds,
      );

      if (references.length === 0) {
        continue;
      }

      const notes = await client.listNotes(app.id);

      let applicantInfo: { firstName: string; lastName: string } | null = null;
      const resolveApplicant = async () => {
        if (applicantInfo) return applicantInfo;
        const inline = extractInlineApplicantName(app);
        if (inline) {
          applicantInfo = inline;
          return applicantInfo;
        }
        const applicantId = getApplicantId(app);
        const cached = userCache.get(applicantId);
        if (cached) {
          applicantInfo = cached;
          return applicantInfo;
        }
        const user = await client.getUser(applicantId);
        applicantInfo = extractApplicantFromUser(user);
        userCache.set(applicantId, applicantInfo);
        return applicantInfo;
      };

      for (const ref of references) {
        if (
          isTaskAlreadyChecked(
            notes,
            ref.taskId,
            ref.questionId,
            ref.updatedAt || undefined,
            ref.recommendationId,
          )
        ) {
          this.scanStatus.skipped += 1;
          continue;
        }

        const applicant = await resolveApplicant();
        const id =
          ref.recommendationId !== undefined
            ? `${app.id}:${ref.taskId}:${ref.recommendationId}:${ref.questionId}`
            : `${app.id}:${ref.taskId}:${ref.questionId}`;
        candidates.push({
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
          programId: program.id,
          programName: program.name,
        });
      }
    }

    return candidates;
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
    const redactedText = applyBlackouts(item.originalText, body.spans);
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
      summary: summarizeBlackouts(body.spans),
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

      await client.patchTask(
        item.applicationId,
        item.taskId,
        patchedData,
        undefined,
        guardContext,
      );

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

    item.status = 'approved';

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

    return {
      ok: true,
      ...(noteId !== undefined ? { noteId } : {}),
    };
  }
}
