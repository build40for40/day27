import type { BlackoutSpan, ResolvedModel, SpanKind } from '@day27/checker';

export type ReviewStatus = 'pending' | 'approved' | 'cleared';

export interface ReviewItem {
  id: string;
  applicationId: number;
  applicationRef?: string;
  taskId: number;
  questionId: string;
  taskUpdatedAt: string;
  lastSyncedAt?: string;
  applicantName: string;
  refereeName?: string;
  originalText: string;
  spans: BlackoutSpan[];
  status: ReviewStatus;
}

export interface ProgramOption {
  id: number;
  name: string;
}

export interface ProgramsResponse {
  programs: ProgramOption[];
  selectedProgramName: string;
  selectedProgramId?: number;
}

export interface SelectProgramRequestBody {
  programId?: number;
  programName: string;
}

export interface SelectProgramResponse {
  ok: true;
  programName: string;
  programId?: number;
}

export interface HealthResponse {
  ok: true;
  mode: 'live' | 'mock';
  provider: string;
  model: string;
  programName: string;
  programId?: number;
}

export interface ScanStartResponse {
  jobId: string;
}

export type ScanState = 'idle' | 'running' | 'paused' | 'stopped' | 'done' | 'error';

export type ScanPhase =
  | 'idle'
  | 'loading-programs'
  | 'listing-applications'
  | 'fetching-references'
  | 'checking-references'
  | 'stopping'
  | 'paused'
  | 'stopped'
  | 'done'
  | 'error';

export interface ScanErrorEntry {
  id?: string;
  message: string;
  at: string;
}

export interface ScanStatusResponse {
  state: ScanState;
  phase?: ScanPhase;
  detail?: string;
  canResume?: boolean;
  applicationsFetched?: number;
  applicationsTotal?: number;
  referencesFound?: number;
  scanned: number;
  total: number;
  flagged: number;
  skipped: number;
  error?: string;
  errors?: ScanErrorEntry[];
}

export interface ScanStopResponse {
  ok: true;
  state: ScanState;
}

export interface ReferencesResponse {
  items: ReviewItem[];
}

export interface ApproveSpanInput {
  start: number;
  end: number;
  text: string;
  kind: SpanKind;
  reason?: string;
  /** The admin's own words to use instead of █████ (the pencil). */
  replacement?: string;
}

export interface ApproveRequestBody {
  spans: ApproveSpanInput[];
  adminName?: string;
  /**
   * The admin's own version of the whole reference. When set it's written to
   * Apply as is, and the spans only describe what Clara marked, for the note.
   */
  editedText?: string;
}

export interface ApproveResponse {
  ok: true;
  redactedText: string;
  noteId?: number | string;
}

export interface SkipRequestBody {
  adminName?: string;
}

export interface SkipResponse {
  ok: true;
  noteId?: number | string;
}

export interface RefreshApplicationResponse {
  ok: true;
  applicationId: number;
  lastSyncedAt: string;
  changedCount: number;
  recheckedCount: number;
  items: ReviewItem[];
}

export interface ReopenResponse {
  ok: true;
  noteId?: number | string;
}

export interface FixtureReference {
  id: string;
  applicantFirstName: string;
  applicantLastName: string;
  refereeName: string;
  category: 'name' | 'gendered' | 'both' | 'trap' | 'clean';
  notes: string;
  text: string;
  expectedBlackouts: Array<{
    text: string;
    kind: SpanKind;
  }>;
}

export interface ServerConfig {
  host: string;
  port: number;
  mockMode: boolean;
  programName: string;
  /** Question ids holding the reference letter (see DEFAULT_REFERENCE_FIELD_IDS). */
  referenceFieldIds: readonly string[];
  defaultAdminName: string;
  resolvedModel: ResolvedModel;
  scanConcurrency: number;
  repoRoot: string;
  dbPath?: string;
  envFilePath: string;
  clientDistDir: string;
  fixturesPath: string;
}

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}
