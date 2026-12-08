export const ApplyTaskType = {
  FORM: 1,
  ATTACH_FILE: 2,
  EXTERNAL: 5,
  RECOMMENDATION: 7,
  PAYMENT: 10,
  CHARITY_CHECK: 20,
} as const;

export type ApplyTaskTypeValue = (typeof ApplyTaskType)[keyof typeof ApplyTaskType] | number;

export const ApplyTaskStatus = {
  NOT_STARTED: 1,
  IN_PROGRESS: 2,
  COMPLETED: 3,
} as const;

export type ApplyTaskStatusValue = (typeof ApplyTaskStatus)[keyof typeof ApplyTaskStatus] | number;

export interface PaginatedResponse<T> {
  count?: number;
  num_pages?: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface ApplyProgram {
  id: number;
  name: string;
  description?: string | null;
  is_active?: boolean;
  url?: string;
  [key: string]: unknown;
}

export interface ApplyUser {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  is_active?: boolean;
  roles?: string[];
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface ApplyApplicationProgramRef {
  id: number;
  name?: string;
}

export interface ApplyApplicationApplicantRef {
  id: number;
  first_name?: string;
  last_name?: string;
  email?: string;
}

export interface ApplyApplication {
  id: number;
  reference_id?: string;
  title?: string;
  program: number | ApplyApplicationProgramRef;
  applicant: number | ApplyApplicationApplicantRef;
  current_stage?: number | { id: number; title?: string } | null;
  state?: number;
  status?: { id: number; name?: string } | null;
  custom_fields?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface ApplyTaskFile {
  id: number;
  filename: string;
  size?: number;
  url?: string;
  content_type?: string;
  [key: string]: unknown;
}

export interface ApplyRecommender {
  id?: number;
  first_name?: string;
  last_name?: string;
  email?: string;
  [key: string]: unknown;
}

/**
 * One referee's submission. `GET /api/applications/{id}/tasks/` returns the
 * recommendation task (type 7) with empty `data`, plus a second, undocumented
 * entry with the same task `id`, no `type` or `status`, and a `recommendations`
 * array holding each referee's answers as `data[fieldId] = { label, response }`.
 */
export interface ApplyRecommendation {
  id: number;
  name?: string;
  type?: ApplyTaskTypeValue;
  status: ApplyTaskStatusValue;
  data?: Record<string, unknown> | null;
  stage?: number | { id: number; title?: string };
  created_at?: string;
  updated_at?: string;
  completed_at?: string | null;
  [key: string]: unknown;
}

export interface ApplyTask {
  id: number;
  name?: string;
  type: ApplyTaskTypeValue;
  status: ApplyTaskStatusValue;
  stage?: number | { id: number; title?: string };
  application?: number;
  data?: Record<string, unknown> | null;
  files?: ApplyTaskFile[];
  recommender?: ApplyRecommender | null;
  /** Only on the undocumented second entry for a recommendation task. */
  recommendations?: ApplyRecommendation[];
  created_at?: string;
  updated_at?: string;
  completed_at?: string | null;
  [key: string]: unknown;
}

export interface ApplyNote {
  id: number;
  content: string;
  is_private: boolean;
  application?: number;
  author?: number | { id: number; first_name?: string; last_name?: string } | null;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface CreateNoteInput {
  content: string;
  is_private?: boolean;
}

export interface CreateUserInput {
  first_name: string;
  last_name: string;
  email: string;
  password?: string;
  roles?: string[];
  is_active?: boolean;
  [key: string]: unknown;
}

export interface CreateApplicationInput {
  program: number;
  applicant: number;
  title?: string;
  current_stage?: number;
  [key: string]: unknown;
}

export interface WriteGuardContext {
  programId?: number;
  programName?: string;
}

export interface RefreshedTokens {
  accessToken: string;
  refreshToken?: string;
}

export interface TokenRefreshResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

export function getProgramId(application: ApplyApplication): number {
  return typeof application.program === 'number'
    ? application.program
    : application.program.id;
}

export function getProgramName(application: ApplyApplication): string | undefined {
  return typeof application.program === 'number' ? undefined : application.program.name;
}

export function getApplicantId(application: ApplyApplication): number {
  return typeof application.applicant === 'number'
    ? application.applicant
    : application.applicant.id;
}
