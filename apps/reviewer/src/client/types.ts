export type SpanKind = 'name' | 'gendered';
export type SpanSource = 'exact-name' | 'ai';

export interface BlackoutSpan {
  id: string;
  start: number;
  end: number;
  text: string;
  kind: SpanKind;
  source: SpanSource;
  reason: string;
}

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

export type SpanDecision = 'pending' | 'accepted' | 'rejected';

export interface WorkingSpan {
  id: string;
  start: number;
  end: number;
  text: string;
  kind: SpanKind;
  source: SpanSource | 'manual';
  reason: string;
  decision: SpanDecision;
  /** Set when the admin rewrote these words by hand instead of blacking them out. */
  replacement?: string;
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

export interface SelectProgramResponse {
  ok: boolean;
  programName: string;
  programId?: number;
}

export interface HealthResponse {
  ok: boolean;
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
  ok: boolean;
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
  ok: boolean;
  redactedText: string;
  noteId?: number | string;
}

export interface SkipResponse {
  ok: boolean;
  noteId?: number | string;
}

export interface RefreshApplicationResponse {
  ok: boolean;
  applicationId: number;
  lastSyncedAt: string;
  changedCount: number;
  recheckedCount: number;
  items: ReviewItem[];
}

export interface ReopenResponse {
  ok: boolean;
  noteId?: number | string;
}

export type FilterTab = 'pending' | 'approved' | 'cleared' | 'all';

export interface ToastMessage {
  id: string;
  kind: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
}
