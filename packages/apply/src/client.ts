import { resolveApplyConfig, updateEnvFile, type ApplyConfigInput } from './env.js';
import {
  ApplyAuthError,
  ApplyHttpError,
  ApplyProgramGuardError,
  ApplyReadOnlyError,
} from './errors.js';
import {
  getProgramId,
  getProgramName,
  type ApplyApplication,
  type ApplyNote,
  type ApplyProgram,
  type ApplyTask,
  type ApplyUser,
  type CreateApplicationInput,
  type CreateNoteInput,
  type CreateUserInput,
  type PaginatedResponse,
  type RefreshedTokens,
  type TokenRefreshResponse,
  type WriteGuardContext,
} from './types.js';

export interface ApplyClientOptions extends ApplyConfigInput {
  /** Path to `.env` file where rotated OAuth tokens will be persisted. */
  envFilePath?: string;
  /** Optional callback invoked whenever OAuth tokens are refreshed. */
  onTokenRefresh?: (tokens: RefreshedTokens) => Promise<void> | void;
  /** When true, refuses all non-GET requests AND refuses OAuth token refresh. */
  readOnly?: boolean;
  /** Restricts write operations to these SurveyMonkey Apply program IDs. */
  allowedProgramIds?: readonly number[];
  /** Restricts write operations to the program matching this name (case-insensitive). */
  allowedProgramName?: string;
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof globalThis.fetch;
  /** Maximum retry attempts on HTTP 429 (default: 4). */
  maxRetries?: number;
  /** Initial backoff delay in milliseconds for HTTP 429 (default: 500). */
  initialRetryDelayMs?: number;
  /** Maximum exponential backoff delay in milliseconds (default: 30000). */
  maxRetryDelayMs?: number;
  /** Custom sleep function for testability. */
  sleep?: (ms: number) => Promise<void>;
  /** Default `per_page` query parameter for paginated endpoints (default: 100). */
  perPage?: number;
}

const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;
const DEFAULT_PER_PAGE = 100;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function normalizeProgramName(name: string): string {
  return name.trim().toLowerCase();
}

export class ApplyClient {
  readonly baseUrl: string;
  readonly readOnly: boolean;

  private accessToken: string;
  private refreshToken?: string;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly envFilePath?: string;
  private readonly onTokenRefresh?: (tokens: RefreshedTokens) => Promise<void> | void;
  private readonly allowedProgramIds?: ReadonlySet<number>;
  private readonly allowedProgramName?: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly maxRetries: number;
  private readonly initialRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly perPage: number;

  private inFlightRefresh: Promise<RefreshedTokens> | null = null;
  private resolvedAllowedNameProgramIds: ReadonlySet<number> | null = null;
  private readonly applicationProgramCache = new Map<
    number,
    { programId: number; programName?: string }
  >();

  constructor(options: ApplyClientOptions = {}) {
    const config = resolveApplyConfig(options);
    this.baseUrl = config.baseUrl;
    this.accessToken = config.accessToken;
    this.refreshToken = config.refreshToken;
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;

    this.readOnly = options.readOnly ?? false;
    this.envFilePath = options.envFilePath;
    this.onTokenRefresh = options.onTokenRefresh;
    this.allowedProgramIds =
      options.allowedProgramIds !== undefined
        ? new Set(options.allowedProgramIds)
        : undefined;
    this.allowedProgramName = options.allowedProgramName?.trim() || undefined;

    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.initialRetryDelayMs = options.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_DELAY_MS;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.perPage = options.perPage ?? DEFAULT_PER_PAGE;
  }

  private get hasProgramGuard(): boolean {
    return this.allowedProgramIds !== undefined || this.allowedProgramName !== undefined;
  }

  /**
   * Refreshes the OAuth2 access token via `POST /api/o/token/` (`grant_type=refresh_token`)
   * and persists rotated tokens back to `.env` (if configured) and/or `onTokenRefresh`.
   */
  async refreshAccessToken(): Promise<RefreshedTokens> {
    if (this.readOnly) {
      throw new ApplyReadOnlyError(
        'Token refresh is disabled in readOnly mode because refreshing rotates the refresh token.',
      );
    }

    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    const promise = this.performTokenRefresh();
    this.inFlightRefresh = promise;
    try {
      return await promise;
    } finally {
      this.inFlightRefresh = null;
    }
  }

  private async performTokenRefresh(): Promise<RefreshedTokens> {
    if (!this.refreshToken || !this.clientId || !this.clientSecret) {
      throw new ApplyAuthError(
        'Cannot refresh SurveyMonkey Apply access token: SURVEY_MONKEY_REFRESH_TOKEN, SURVEY_MONKEY_CLIENT_ID, and SURVEY_MONKEY_CLIENT_SECRET are all required.',
        401,
      );
    }

    const tokenUrl = `${this.baseUrl}/api/o/token/`;
    const formBody = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const response = await this.fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formBody.toString(),
    });

    if (!response.ok) {
      throw new ApplyAuthError(
        `SurveyMonkey Apply OAuth token refresh failed with ${response.status} ${response.statusText}`,
        response.status,
      );
    }

    const payload = (await response.json()) as Partial<TokenRefreshResponse>;
    if (!payload.access_token || typeof payload.access_token !== 'string') {
      throw new ApplyAuthError(
        'SurveyMonkey Apply OAuth token refresh response did not contain an access_token.',
        response.status,
      );
    }

    this.accessToken = payload.access_token;
    if (payload.refresh_token && typeof payload.refresh_token === 'string') {
      this.refreshToken = payload.refresh_token;
    }

    const tokens: RefreshedTokens = {
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
    };

    if (this.envFilePath) {
      const updates: Record<string, string> = {
        SURVEY_MONKEY_ACCESS_TOKEN: tokens.accessToken,
      };
      if (tokens.refreshToken) {
        updates.SURVEY_MONKEY_REFRESH_TOKEN = tokens.refreshToken;
      }
      await updateEnvFile(this.envFilePath, updates);
    }

    if (this.onTokenRefresh) {
      await this.onTokenRefresh(tokens);
    }

    return tokens;
  }

  private buildUrl(
    pathOrUrl: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): { url: string; displayPath: string } {
    const base = new URL(this.baseUrl);
    let target: URL;

    if (/^https?:\/\//i.test(pathOrUrl)) {
      const parsed = new URL(pathOrUrl);
      if (parsed.origin !== base.origin) {
        throw new ApplyHttpError({
          status: 0,
          statusText: 'Invalid Redirect Origin',
          method: 'GET',
          path: parsed.pathname,
          message: `Refusing to follow pagination URL on different origin: ${parsed.origin}`,
        });
      }
      target = parsed;
    } else {
      const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
      target = new URL(`${this.baseUrl}${normalizedPath}`);
    }

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          target.searchParams.set(key, String(value));
        }
      }
    }

    return {
      url: target.toString(),
      displayPath: `${target.pathname}${target.search}`,
    };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    pathOrUrl: string,
    options?: {
      params?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      headers?: Record<string, string>;
    },
  ): Promise<T> {
    if (this.readOnly && method !== 'GET') {
      throw new ApplyReadOnlyError(
        `Refusing ${method} ${pathOrUrl} because client is configured in readOnly mode.`,
      );
    }

    const { url, displayPath } = this.buildUrl(pathOrUrl, options?.params);
    let refreshedOnce = false;

    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: 'application/json',
      };

      if (options?.headers) {
        for (const [key, value] of Object.entries(options.headers)) {
          // Never send SurveyMonkey Apply's `apply-automations` header.
          if (key.toLowerCase() === 'apply-automations') {
            continue;
          }
          headers[key] = value;
        }
      }

      let serializedBody: string | undefined;
      if (options?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        serializedBody = JSON.stringify(options.body);
      }

      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: serializedBody,
      });

      if (response.status === 401) {
        if (this.readOnly) {
          throw new ApplyReadOnlyError(
            `Received 401 on ${method} ${displayPath}; token refresh is disabled in readOnly mode.`,
          );
        }
        if (refreshedOnce) {
          throw new ApplyAuthError(
            `SurveyMonkey Apply API ${method} ${displayPath} returned 401 after token refresh.`,
            401,
          );
        }
        refreshedOnce = true;
        await this.refreshAccessToken();
        attempt -= 1; // Do not count the auth retry against 429 retries.
        continue;
      }

      if (response.status === 429) {
        if (attempt >= this.maxRetries) {
          const responseBody = await this.safeReadText(response);
          throw new ApplyHttpError({
            status: response.status,
            statusText: response.statusText,
            method,
            path: displayPath,
            responseBody,
            message: `SurveyMonkey Apply API ${method} ${displayPath} rate-limited (429) after ${this.maxRetries} retries.`,
          });
        }

        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const delayMs =
          retryAfterMs !== null
            ? retryAfterMs
            : Math.min(this.maxRetryDelayMs, this.initialRetryDelayMs * 2 ** attempt);

        await this.sleepFn(delayMs);
        continue;
      }

      if (!response.ok) {
        const responseBody = await this.safeReadText(response);
        throw new ApplyHttpError({
          status: response.status,
          statusText: response.statusText,
          method,
          path: displayPath,
          responseBody,
        });
      }

      if (response.status === 204) {
        return undefined as T;
      }

      const text = await response.text();
      if (!text) {
        return undefined as T;
      }
      return JSON.parse(text) as T;
    }
  }

  private async safeReadText(response: Response): Promise<string | undefined> {
    try {
      const text = await response.text();
      return text.slice(0, 1000);
    } catch {
      return undefined;
    }
  }

  private async listPaginated<T>(
    path: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): Promise<T[]> {
    const items: T[] = [];
    const seenUrls = new Set<string>();

    let nextPathOrUrl: string | null = path;
    let nextParams: Record<string, string | number | boolean | undefined> | undefined = {
      per_page: this.perPage,
      ...params,
    };

    while (nextPathOrUrl) {
      const { url } = this.buildUrl(nextPathOrUrl, nextParams);
      if (seenUrls.has(url)) {
        break;
      }
      seenUrls.add(url);

      const pageData: PaginatedResponse<T> | T[] = await this.request<PaginatedResponse<T> | T[]>(
        'GET',
        nextPathOrUrl,
        { params: nextParams },
      );

      if (Array.isArray(pageData)) {
        items.push(...pageData);
        break;
      }

      if (Array.isArray(pageData.results)) {
        items.push(...pageData.results);
      }

      nextPathOrUrl = pageData.next ?? null;
      nextParams = undefined;
    }

    return items;
  }

  private async resolveAllowedProgramIdsByName(): Promise<ReadonlySet<number>> {
    if (this.resolvedAllowedNameProgramIds) {
      return this.resolvedAllowedNameProgramIds;
    }
    if (!this.allowedProgramName) {
      return new Set<number>();
    }

    const programs = await this.listPrograms();
    const targetName = normalizeProgramName(this.allowedProgramName);
    const matches = programs
      .filter((program) => normalizeProgramName(program.name) === targetName)
      .map((program) => program.id);

    this.resolvedAllowedNameProgramIds = new Set(matches);
    return this.resolvedAllowedNameProgramIds;
  }

  private async assertProgramAllowed(
    operation: string,
    context?: WriteGuardContext,
  ): Promise<void> {
    if (!this.hasProgramGuard) {
      return;
    }

    if (this.allowedProgramIds && this.allowedProgramIds.size === 0) {
      throw new ApplyProgramGuardError(
        `Refusing ${operation}: allowedProgramIds is empty, so all writes are blocked.`,
      );
    }

    if (
      this.allowedProgramName &&
      context?.programName !== undefined &&
      normalizeProgramName(context.programName) !== normalizeProgramName(this.allowedProgramName)
    ) {
      throw new ApplyProgramGuardError(
        `Refusing ${operation}: target program "${context.programName}" does not match allowedProgramName "${this.allowedProgramName}".`,
      );
    }

    if (context?.programId !== undefined) {
      if (this.allowedProgramIds && !this.allowedProgramIds.has(context.programId)) {
        throw new ApplyProgramGuardError(
          `Refusing ${operation}: target program ID ${context.programId} is not in allowedProgramIds.`,
        );
      }

      if (this.allowedProgramName) {
        const allowedByName = await this.resolveAllowedProgramIdsByName();
        if (!allowedByName.has(context.programId)) {
          throw new ApplyProgramGuardError(
            `Refusing ${operation}: target program ID ${context.programId} does not match allowedProgramName "${this.allowedProgramName}".`,
          );
        }
      }
    }
  }

  private async assertApplicationProgramAllowed(
    operation: string,
    applicationId: number,
    guardContext?: WriteGuardContext,
  ): Promise<void> {
    if (!this.hasProgramGuard) {
      return;
    }

    if (guardContext?.programId !== undefined) {
      await this.assertProgramAllowed(operation, guardContext);
      return;
    }

    if (guardContext?.programName !== undefined) {
      await this.assertProgramAllowed(operation, guardContext);
    }

    let cached = this.applicationProgramCache.get(applicationId);
    if (!cached) {
      const app = await this.getApplication(applicationId);
      cached = {
        programId: getProgramId(app),
        programName: getProgramName(app),
      };
      this.applicationProgramCache.set(applicationId, cached);
    }

    await this.assertProgramAllowed(operation, {
      programId: cached.programId,
      programName: guardContext?.programName ?? cached.programName,
    });
  }

  // --- Read operations ---

  async listPrograms(): Promise<ApplyProgram[]> {
    return this.listPaginated<ApplyProgram>('/api/programs/');
  }

  async listApplications(
    programId: number,
    params?: Record<string, string | number | boolean | undefined>,
  ): Promise<ApplyApplication[]> {
    const applications = await this.listPaginated<ApplyApplication>('/api/applications/', {
      ...params,
      program: programId,
    });

    for (const app of applications) {
      this.applicationProgramCache.set(app.id, {
        programId: getProgramId(app),
        programName: getProgramName(app),
      });
    }

    return applications;
  }

  async getApplication(applicationId: number): Promise<ApplyApplication> {
    const app = await this.request<ApplyApplication>('GET', `/api/applications/${applicationId}/`);
    this.applicationProgramCache.set(app.id, {
      programId: getProgramId(app),
      programName: getProgramName(app),
    });
    return app;
  }

  async listApplicationTasks(applicationId: number): Promise<ApplyTask[]> {
    return this.listPaginated<ApplyTask>(`/api/applications/${applicationId}/tasks/`);
  }

  async getTask(applicationId: number, taskId: number): Promise<ApplyTask> {
    return this.request<ApplyTask>('GET', `/api/applications/${applicationId}/tasks/${taskId}/`);
  }

  async getUser(userId: number): Promise<ApplyUser> {
    return this.request<ApplyUser>('GET', `/api/users/${userId}/`);
  }

  async listNotes(applicationId: number): Promise<ApplyNote[]> {
    return this.listPaginated<ApplyNote>(`/api/applications/${applicationId}/notes/`);
  }

  // --- Write operations ---

  async createNote(
    applicationId: number,
    input: CreateNoteInput,
    guardContext?: WriteGuardContext,
  ): Promise<ApplyNote> {
    if (this.readOnly) {
      throw new ApplyReadOnlyError(
        `Refusing createNote on application ${applicationId} because client is configured in readOnly mode.`,
      );
    }

    await this.assertApplicationProgramAllowed(
      `createNote(applicationId=${applicationId})`,
      applicationId,
      guardContext,
    );

    return this.request<ApplyNote>('POST', `/api/applications/${applicationId}/notes/`, {
      body: {
        content: input.content,
        is_private: input.is_private ?? true,
      },
    });
  }

  /**
   * Updates a task's answers and optional status via `PATCH /api/applications/{id}/tasks/{task_id}/`.
   * NEVER sends the `apply-automations` header so SurveyMonkey Apply does not send emails.
   */
  async patchTask(
    applicationId: number,
    taskId: number,
    data: Record<string, unknown>,
    status?: number,
    guardContext?: WriteGuardContext,
  ): Promise<ApplyTask> {
    if (this.readOnly) {
      throw new ApplyReadOnlyError(
        `Refusing patchTask on application ${applicationId} task ${taskId} because client is configured in readOnly mode.`,
      );
    }

    await this.assertApplicationProgramAllowed(
      `patchTask(applicationId=${applicationId}, taskId=${taskId})`,
      applicationId,
      guardContext,
    );

    const body: Record<string, unknown> = { data };
    if (status !== undefined) {
      body.status = status;
    }

    return this.request<ApplyTask>('PATCH', `/api/applications/${applicationId}/tasks/${taskId}/`, {
      body,
    });
  }

  /**
   * Creates a user via `POST /api/users/` (for seeding test data).
   * Gated by `readOnly` and any configured `allowedProgramIds` / `allowedProgramName`.
   */
  async createUser(
    input: CreateUserInput,
    guardContext?: WriteGuardContext,
  ): Promise<ApplyUser> {
    if (this.readOnly) {
      throw new ApplyReadOnlyError(
        'Refusing createUser because client is configured in readOnly mode.',
      );
    }

    await this.assertProgramAllowed('createUser', guardContext);

    return this.request<ApplyUser>('POST', '/api/users/', {
      body: input,
    });
  }

  /**
   * Creates an application via `POST /api/applications/` (for seeding test data).
   * Gated by `readOnly` and any configured `allowedProgramIds` / `allowedProgramName`.
   */
  async createApplication(input: CreateApplicationInput): Promise<ApplyApplication> {
    if (this.readOnly) {
      throw new ApplyReadOnlyError(
        'Refusing createApplication because client is configured in readOnly mode.',
      );
    }

    await this.assertProgramAllowed(`createApplication(program=${input.program})`, {
      programId: input.program,
    });

    const created = await this.request<ApplyApplication>('POST', '/api/applications/', {
      body: input,
    });

    this.applicationProgramCache.set(created.id, {
      programId: getProgramId(created),
      programName: getProgramName(created),
    });

    return created;
  }
}

export function createApplyClient(options?: ApplyClientOptions): ApplyClient {
  return new ApplyClient(options);
}
