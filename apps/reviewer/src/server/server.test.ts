import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  ApplyTaskStatus,
  ApplyTaskType,
  AUDIT_NOTE_MARKER,
  formatAuditNote,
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
  BLACKOUT_TOKEN,
  checkReferencesBatch,
  createModel,
} from '@day27/checker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findRepoRoot, loadServerConfig } from './env.js';
import { buildPatchedTaskData, extractTaskTextAnswers } from './extract.js';
import {
  createReviewerRequestHandler,
  type ReviewerRequestHandler,
} from './http.js';
import {
  ReviewerService,
  type ApplyClientLike,
} from './reviewer-service.js';
import type {
  ApproveResponse,
  HealthResponse,
  ReferencesResponse,
  RefreshApplicationResponse,
  ScanStartResponse,
  ScanStatusResponse,
  ServerConfig,
  SkipResponse,
} from './types.js';

function createTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const repoRoot = findRepoRoot();
  const mockMode = overrides.mockMode ?? true;
  return {
    host: '127.0.0.1',
    port: 0,
    mockMode,
    programName: 'UCL Doc School - Test',
    referenceFieldIds: ['ref_q1', 'reference_text'],
    defaultAdminName: 'Test Admin',
    resolvedModel: createModel({ provider: 'mock' }),
    scanConcurrency: 4,
    repoRoot,
    dbPath: ':memory:',
    envFilePath: path.join(repoRoot, '.env'),
    clientDistDir: path.join(repoRoot, 'apps', 'reviewer', 'dist', 'client'),
    fixturesPath: path.join(repoRoot, 'fixtures', 'references.json'),
    ...overrides,
  };
}

interface InjectedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  json<T = unknown>(): T;
}

async function injectRequest(
  handler: ReviewerRequestHandler,
  options: {
    method?: string;
    url: string;
    body?: unknown;
    rawBody?: string;
  },
): Promise<InjectedResponse> {
  const rawBody =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;

  const stream = Readable.from(
    rawBody !== undefined ? [Buffer.from(rawBody, 'utf8')] : [],
  );
  const req = Object.assign(stream, {
    method: options.method ?? 'GET',
    url: options.url,
    headers: rawBody !== undefined ? { 'content-type': 'application/json' } : {},
  }) as unknown as IncomingMessage;

  let statusCode = 200;
  let headersSent = false;
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];

  const res = {
    get headersSent() {
      return headersSent;
    },
    writeHead(
      code: number,
      hdrs?: Record<string, string | number | readonly string[]>,
    ) {
      statusCode = code;
      headersSent = true;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
        }
      }
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      }
      headersSent = true;
      return res;
    },
  } as unknown as ServerResponse;

  await handler(req, res);
  const body = Buffer.concat(chunks).toString('utf8');

  return {
    status: statusCode,
    headers,
    body,
    json<T = unknown>() {
      return JSON.parse(body) as T;
    },
  };
}

describe('extract helpers', () => {
  it('extracts string, response-object, and value-object answers while preserving shape on patch', () => {
    const rawData = {
      q_str: 'Direct string reference',
      q_resp: { response: 'Response object reference', meta: 42 },
      q_val: { value: 'Value object reference', extra: true },
      q_empty: '   ',
      q_num: 123,
    };

    const extracted = extractTaskTextAnswers(rawData);
    expect(extracted).toEqual([
      { questionId: 'q_str', text: 'Direct string reference', shape: 'string' },
      {
        questionId: 'q_resp',
        text: 'Response object reference',
        shape: 'response-object',
      },
      {
        questionId: 'q_val',
        text: 'Value object reference',
        shape: 'value-object',
      },
    ]);

    const patchedResp = buildPatchedTaskData(
      rawData,
      'q_resp',
      'Redacted text',
      'response-object',
    );
    expect(patchedResp).toEqual({
      ...rawData,
      q_resp: { response: 'Redacted text', meta: 42 },
    });

    const patchedStr = buildPatchedTaskData(
      rawData,
      'q_str',
      'Redacted string',
      'string',
    );
    expect(patchedStr.q_str).toBe('Redacted string');
  });
});

describe('config & env loading', () => {
  it('defaults to mock AI provider when REVIEWER_MOCK_MODE=true and AI_PROVIDER is unset', () => {
    const config = loadServerConfig({
      loadDotEnv: false,
      env: { REVIEWER_MOCK_MODE: 'true' },
    });
    expect(config.mockMode).toBe(true);
    expect(config.resolvedModel.provider).toBe('mock');
    expect(config.programName).toBe('UCL Doc School - Test');
    expect(config.port).toBe(4327);
  });

  it('allows overriding AI_PROVIDER even in mock mode', () => {
    const config = loadServerConfig({
      loadDotEnv: false,
      env: {
        REVIEWER_MOCK_MODE: 'true',
        AI_PROVIDER: 'anthropic',
        AI_MODEL: 'claude-opus-5-5',
      },
    });
    expect(config.mockMode).toBe(true);
    expect(config.resolvedModel.provider).toBe('anthropic');
    expect(config.resolvedModel.modelId).toBe('claude-opus-5-5');
  });
});

describe('Reviewer HTTP API - mock mode', () => {
  it('runs health, scan, references, approve (with █████ + audit note), skip, and re-scan skipping', async () => {
    const service = new ReviewerService({
      config: createTestConfig({ mockMode: true }),
      now: () => new Date('2026-12-08T14:00:00Z'),
    });
    const handler = createReviewerRequestHandler(service);

    // 1. Health
    const healthRes = await injectRequest(handler, { url: '/api/health' });
    expect(healthRes.status).toBe(200);
    expect(healthRes.json<HealthResponse>()).toEqual({
      ok: true,
      mode: 'mock',
      provider: 'mock',
      model: 'mock-deterministic',
      programName: 'UCL Doc School - Test',
    });

    // 2. Start scan
    const scanRes = await injectRequest(handler, {
      method: 'POST',
      url: '/api/scan',
    });
    expect(scanRes.status).toBe(200);
    expect(scanRes.json<ScanStartResponse>().jobId).toMatch(/^scan-/);

    await service.waitForScan();

    // 3. Check scan status
    const statusRes = await injectRequest(handler, { url: '/api/scan/status' });
    expect(statusRes.status).toBe(200);
    const status = statusRes.json<ScanStatusResponse>();
    expect(status.state).toBe('done');
    expect(status.total).toBeGreaterThan(0);
    expect(status.scanned).toBe(status.total);
    expect(status.flagged).toBeGreaterThan(1);
    expect(status.skipped).toBe(0);

    // 4. Fetch references
    const refsRes = await injectRequest(handler, { url: '/api/references' });
    expect(refsRes.status).toBe(200);
    const refs = refsRes.json<ReferencesResponse>();
    expect(refs.items.length).toBe(status.flagged);

    const first = refs.items[0]!;
    const second = refs.items[1]!;
    expect(first.status).toBe('pending');
    expect(first.spans.length).toBeGreaterThan(0);

    // 5. Approve first reference
    const approveRes = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(first.id)}/approve`,
      body: {
        spans: first.spans.map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          kind: s.kind,
          reason: s.reason,
        })),
        adminName: 'Elizabeth',
      },
    });
    expect(approveRes.status).toBe(200);
    const approveData = approveRes.json<ApproveResponse>();
    expect(approveData.ok).toBe(true);
    expect(approveData.redactedText).toContain(BLACKOUT_TOKEN);
    expect(approveData.noteId).toBeDefined();
    for (const span of first.spans) {
      expect(approveData.redactedText).not.toContain(
        first.originalText.slice(span.start, span.end),
      );
    }

    // Verify private audit note recorded in mock store
    const firstNotes = service.getMockNotes(first.applicationId);
    expect(firstNotes).toHaveLength(1);
    expect(firstNotes[0]!.is_private).toBe(true);
    expect(firstNotes[0]!.content).toContain(AUDIT_NOTE_MARKER);
    const parsedApproved = parseAuditNote(firstNotes[0]!.content);
    expect(parsedApproved).not.toBeNull();
    expect(parsedApproved?.metadata.status).toBe('approved');
    expect(parsedApproved?.metadata.approvedBy).toBe('Elizabeth');
    expect(parsedApproved?.metadata.blackoutCount).toBe(first.spans.length);
    expect(parsedApproved?.originalText).toBe(first.originalText);

    // 6. Skip second reference
    const skipRes = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(second.id)}/skip`,
      body: { adminName: 'Elizabeth' },
    });
    expect(skipRes.status).toBe(200);
    const skipData = skipRes.json<SkipResponse>();
    expect(skipData.ok).toBe(true);
    expect(skipData.noteId).toBeDefined();

    const secondNotes = service.getMockNotes(second.applicationId);
    expect(secondNotes).toHaveLength(1);
    const parsedCleared = parseAuditNote(secondNotes[0]!.content);
    expect(parsedCleared?.metadata.status).toBe('clear');
    expect(parsedCleared?.metadata.blackoutCount).toBe(0);

    // 7. Re-scan should skip the 2 handled references
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    const rescanStatus = (
      await injectRequest(handler, { url: '/api/scan/status' })
    ).json<ScanStatusResponse>();
    expect(rescanStatus.state).toBe('done');
    expect(rescanStatus.skipped).toBe(2);
  });

  it('reopens a reference marked all clear so it can be blacked out and sent', async () => {
    let clock = Date.parse('2026-12-08T14:00:00Z');
    const service = new ReviewerService({
      config: createTestConfig({ mockMode: true }),
      now: () => new Date((clock += 1000)),
    });
    const handler = createReviewerRequestHandler(service);
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    const item = (
      await injectRequest(handler, { url: '/api/references' })
    ).json<ReferencesResponse>().items.find((i) => i.spans.length > 0)!;
    const url = (action: string) =>
      `/api/references/${encodeURIComponent(item.id)}/${action}`;

    // Can't reopen something that's still open
    expect((await injectRequest(handler, { method: 'POST', url: url('reopen') })).status).toBe(409);

    await injectRequest(handler, { method: 'POST', url: url('skip'), body: {} });
    const reopenRes = await injectRequest(handler, { method: 'POST', url: url('reopen') });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.json<{ ok: boolean; noteId?: string }>().noteId).toBeDefined();

    const notes = service.getMockNotes(item.applicationId);
    expect(notes.map((n) => parseAuditNote(n.content)?.metadata.status)).toEqual([
      'clear',
      'reopened',
    ]);

    // Open again, so it can be sent with blackouts
    const after = (
      await injectRequest(handler, { url: '/api/references' })
    ).json<ReferencesResponse>().items.find((i) => i.id === item.id)!;
    expect(after.status).toBe('pending');
    const approveRes = await injectRequest(handler, {
      method: 'POST',
      url: url('approve'),
      body: {
        spans: item.spans.map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          kind: s.kind,
          reason: s.reason,
          source: s.source,
        })),
      },
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.json<ApproveResponse>().redactedText).toContain('█████');
  });
});

describe('Reviewer HTTP API - live mode with mocked Apply client', () => {
  it('writes the admin\'s own words for a rewritten span and records both in the note', async () => {
    const service = new ReviewerService({
      config: createTestConfig({ mockMode: true }),
      now: () => new Date('2026-12-08T14:00:00Z'),
    });
    const handler = createReviewerRequestHandler(service);
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    const refs = (
      await injectRequest(handler, { url: '/api/references' })
    ).json<ReferencesResponse>();
    const item = refs.items.find((i) => i.spans.length >= 2)!;
    const [rewrite, blackout] = item.spans;

    const res = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(item.id)}/approve`,
      body: {
        spans: [
          { ...rewrite!, replacement: 'the applicant' },
          { start: blackout!.start, end: blackout!.end, text: blackout!.text, kind: blackout!.kind },
        ],
      },
    });
    expect(res.status).toBe(200);
    const data = res.json<ApproveResponse>();
    expect(data.redactedText).toContain('the applicant');
    expect(data.redactedText).toContain(BLACKOUT_TOKEN);

    const note = parseAuditNote(service.getMockNotes(item.applicationId)[0]!.content);
    expect(note?.originalText).toBe(item.originalText);
    expect(note?.summary).toContain('rewritten as "the applicant"');

    const edited = refs.items.find((i) => i.id !== item.id)!;
    const myVersion = 'The applicant was one of the strongest students I have supervised.';
    const editedRes = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(edited.id)}/approve`,
      body: { spans: [], editedText: myVersion },
    });
    expect(editedRes.status).toBe(200);
    expect(editedRes.json<ApproveResponse>().redactedText).toBe(myVersion);
    const editedNote = parseAuditNote(service.getMockNotes(edited.applicationId)[0]!.content);
    expect(editedNote?.summary).toContain('Edited by hand');
    expect(editedNote?.originalText).toBe(edited.originalText);

    const tooLong = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(refs.items[2]!.id)}/approve`,
      body: { spans: [{ ...refs.items[2]!.spans[0]!, replacement: 'x'.repeat(201) }] },
    });
    expect(tooLong.status).toBe(400);
  });

  it('scans only completed recommendations, skips already-checked tasks, and writes back on approve/skip', async () => {
    const programs: ApplyProgram[] = [
      { id: 1, name: 'UELA 27-28 Real Program' },
      { id: 2, name: 'UCL Doc School - Test' },
    ];

    const applications: ApplyApplication[] = [
      { id: 101, reference_id: 'APP-101', program: 2, applicant: 501 },
      { id: 102, reference_id: 'APP-102', program: 2, applicant: 502 },
    ];

    const tasksByApp: Record<number, ApplyTask[]> = {
      101: [
        // Non-recommendation task: must be ignored
        {
          id: 1001,
          type: ApplyTaskType.FORM,
          status: ApplyTaskStatus.COMPLETED,
          data: { q1: 'Form answer mentioning Priya Patel' },
          updated_at: '2026-12-08T10:00:00Z',
        },
        // Incomplete recommendation task: must be ignored
        {
          id: 1002,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.IN_PROGRESS,
          data: { q1: 'Draft mentioning Priya Patel' },
          updated_at: '2026-12-08T10:00:00Z',
        },
        // Completed recommendation task: should be scanned
        {
          id: 1003,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          recommender: { first_name: 'Eleanor', last_name: 'Vance' },
          data: {
            ref_q1: {
              response:
                'Priya Patel is an outstanding student. She led our lab project.',
              keepMe: 'unchanged',
            },
          },
          updated_at: '2026-12-08T11:00:00Z',
        },
      ],
      102: [
        // Already checked task at same updated_at -> should be skipped
        {
          id: 2001,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: {
            ref_q1: 'Tariq Al-Mansoor is great.',
          },
          updated_at: '2026-12-08T09:00:00Z',
        },
        // Task updated AFTER previous audit note -> must be re-scanned!
        {
          id: 2002,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: {
            ref_q1: 'Tariq wrote an impressive thesis.',
          },
          updated_at: '2026-12-08T12:30:00Z',
        },
      ],
    };

    const notesByApp: Record<number, ApplyNote[]> = {
      101: [],
      102: [
        {
          id: 9001,
          is_private: true,
          content: formatAuditNote({
            metadata: {
              taskId: 2001,
              questionId: 'ref_q1',
              taskUpdatedAt: '2026-12-08T09:00:00Z',
              status: 'approved',
              approvedBy: 'Admin',
              approvedAt: '2026-12-08T09:05:00Z',
              blackoutCount: 1,
            },
            summary: '1 blackout',
            originalText: 'Tariq Al-Mansoor is great.',
          }),
        },
        {
          id: 9002,
          is_private: true,
          content: formatAuditNote({
            metadata: {
              taskId: 2002,
              questionId: 'ref_q1',
              taskUpdatedAt: '2026-12-08T09:00:00Z',
              status: 'clear',
              approvedBy: 'Admin',
              approvedAt: '2026-12-08T09:05:00Z',
              blackoutCount: 0,
            },
            summary: 'Clear',
            originalText: 'Old clean text.',
          }),
        },
      ],
    };

    const usersById: Record<number, ApplyUser> = {
      501: {
        id: 501,
        first_name: 'Priya',
        last_name: 'Patel',
        email: 'priya@example.com',
      },
      502: {
        id: 502,
        first_name: 'Tariq',
        last_name: 'Al-Mansoor',
        email: 'tariq@example.com',
      },
    };

    const patchTaskSpy = vi.fn(
      async (
        _appId: number,
        taskId: number,
        data: Record<string, unknown>,
        _status?: number,
        _guard?: WriteGuardContext,
      ): Promise<ApplyTask> => ({
        id: taskId,
        type: ApplyTaskType.RECOMMENDATION,
        status: ApplyTaskStatus.COMPLETED,
        data,
      }),
    );

    let nextNoteId = 9500;
    const createNoteSpy = vi.fn(
      async (
        appId: number,
        input: CreateNoteInput,
        _guard?: WriteGuardContext,
      ): Promise<ApplyNote> => {
        nextNoteId += 1;
        return {
          id: nextNoteId,
          application: appId,
          content: input.content,
          is_private: input.is_private ?? true,
        };
      },
    );

    const mockApplyClient: ApplyClientLike = {
      listPrograms: vi.fn(async () => programs),
      listApplications: vi.fn(async (programId: number) =>
        programId === 2 ? applications : [],
      ),
      listApplicationTasks: vi.fn(async (appId: number) => tasksByApp[appId] ?? []),
      getUser: vi.fn(async (userId: number) => usersById[userId]!),
      listNotes: vi.fn(async (appId: number) => notesByApp[appId] ?? []),
      patchTask: patchTaskSpy,
      createNote: createNoteSpy,
    };

    const service = new ReviewerService({
      config: createTestConfig({ mockMode: false }),
      applyClient: mockApplyClient,
      now: () => new Date('2026-12-08T15:00:00Z'),
    });
    const handler = createReviewerRequestHandler(service);

    // Health reports live mode
    const health = (
      await injectRequest(handler, { url: '/api/health' })
    ).json<HealthResponse>();
    expect(health.mode).toBe('live');

    // Run scan
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();

    const status = (
      await injectRequest(handler, { url: '/api/scan/status' })
    ).json<ScanStatusResponse>();
    expect(status).toMatchObject({
      state: 'done',
      phase: 'done',
      scanned: 2,
      total: 2,
      flagged: 2,
      skipped: 1,
    });

    const refs = (
      await injectRequest(handler, { url: '/api/references' })
    ).json<ReferencesResponse>();
    expect(refs.items).toHaveLength(2);

    const priyaItem = refs.items.find((i) => i.id === '101:1003:ref_q1')!;
    const tariqItem = refs.items.find((i) => i.id === '102:2002:ref_q1')!;
    expect(priyaItem.applicantName).toBe('Priya Patel');
    expect(priyaItem.refereeName).toBe('Eleanor Vance');
    expect(tariqItem.applicantName).toBe('Tariq Al-Mansoor');

    // Approve Priya's reference
    const approveRes = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(priyaItem.id)}/approve`,
      body: {
        spans: priyaItem.spans.map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          kind: s.kind,
          reason: s.reason,
        })),
        adminName: 'Ben',
      },
    });
    expect(approveRes.status).toBe(200);
    const approveData = approveRes.json<ApproveResponse>();
    expect(approveData.ok).toBe(true);
    expect(approveData.redactedText).toBe(
      `${BLACKOUT_TOKEN} is an outstanding student. ${BLACKOUT_TOKEN} led our lab project.`,
    );
    expect(approveData.noteId).toBe(9501);

    expect(patchTaskSpy).toHaveBeenCalledTimes(1);
    expect(patchTaskSpy).toHaveBeenCalledWith(
      101,
      1003,
      {
        ref_q1: {
          response: approveData.redactedText,
          keepMe: 'unchanged',
        },
      },
      undefined,
      { programId: 2, programName: 'UCL Doc School - Test' },
    );

    expect(createNoteSpy).toHaveBeenCalledTimes(1);
    const noteCall = createNoteSpy.mock.calls[0]!;
    expect(noteCall[0]).toBe(101);
    expect(noteCall[1].is_private).toBe(true);
    const parsedNote = parseAuditNote(noteCall[1].content);
    expect(parsedNote?.metadata.status).toBe('approved');
    expect(parsedNote?.metadata.approvedBy).toBe('Ben');
    expect(parsedNote?.originalText).toBe(priyaItem.originalText);

    // Skip Tariq's reference
    const skipRes = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(tariqItem.id)}/skip`,
      body: { adminName: 'Ben' },
    });
    expect(skipRes.status).toBe(200);
    expect(skipRes.json<SkipResponse>()).toEqual({ ok: true, noteId: 9502 });

    // patchTask was NOT called again for skip
    expect(patchTaskSpy).toHaveBeenCalledTimes(1);
    expect(createNoteSpy).toHaveBeenCalledTimes(2);
    const skipNoteCall = createNoteSpy.mock.calls[1]!;
    expect(skipNoteCall[0]).toBe(102);
    expect(skipNoteCall[1].is_private).toBe(true);
    expect(parseAuditNote(skipNoteCall[1].content)?.metadata.status).toBe(
      'clear',
    );
  });
});

describe('HTTP error handling and static SPA serving', () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('serves static files with SPA fallback and returns proper JSON errors for API routes', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'reviewer-dist-'));
    await writeFile(
      path.join(tempDir, 'index.html'),
      '<!doctype html><html><body>Reviewer SPA</body></html>',
      'utf8',
    );
    await writeFile(
      path.join(tempDir, 'app.js'),
      'console.log("ok");',
      'utf8',
    );

    const service = new ReviewerService({
      config: createTestConfig({ mockMode: true, clientDistDir: tempDir }),
    });
    const handler = createReviewerRequestHandler(service, {
      clientDistDir: tempDir,
    });

    // Root serves index.html
    const rootRes = await injectRequest(handler, { url: '/' });
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toContain('text/html');
    expect(rootRes.body).toContain('Reviewer SPA');

    // Static asset serves with JS MIME type
    const jsRes = await injectRequest(handler, { url: '/app.js' });
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers['content-type']).toContain('text/javascript');

    // Unknown non-API route falls back to index.html (SPA routing)
    const spaRes = await injectRequest(handler, { url: '/references/123' });
    expect(spaRes.status).toBe(200);
    expect(spaRes.body).toContain('Reviewer SPA');

    // Unknown API route returns JSON 404
    const api404 = await injectRequest(handler, {
      url: '/api/does-not-exist',
    });
    expect(api404.status).toBe(404);
    expect(api404.json()).toEqual({ error: 'Not found' });

    // Approving missing reference returns 404
    const missingApprove = await injectRequest(handler, {
      method: 'POST',
      url: '/api/references/missing/approve',
      body: { spans: [] },
    });
    expect(missingApprove.status).toBe(404);

    // Invalid JSON returns 400
    const badJson = await injectRequest(handler, {
      method: 'POST',
      url: '/api/references/missing/approve',
      rawBody: '{not-valid-json',
    });
    expect(badJson.status).toBe(400);
  });

  it('scans each referee in the real recommendations shape and writes back only the reference field', async () => {
    const programs: ApplyProgram[] = [{ id: 2, name: 'UCL Doc School - Test' }];
    const applications: ApplyApplication[] = [
      {
        id: 301,
        reference_id: 'APP-301',
        program: 2,
        applicant: { id: 601, first_name: 'Alex', last_name: 'Example' },
      },
    ];
    const recommendationTasks = [
      { id: 2023267, type: ApplyTaskType.RECOMMENDATION, status: ApplyTaskStatus.COMPLETED, data: {} },
      {
        id: 2023267,
        name: 'Fake',
        recommendations: [
          {
            id: 71,
            status: ApplyTaskStatus.COMPLETED,
            updated_at: '2026-12-08T10:00:00Z',
            data: {
              maafAaoyuk: { label: 'How long', response: '2 years' },
              DTH7sv69Iu: { label: 'Your reference', response: 'Alex Example is superb. She ran the lab.' },
            },
          },
          {
            id: 72,
            status: ApplyTaskStatus.COMPLETED,
            updated_at: '2026-12-08T10:30:00Z',
            data: {
              DTH7sv69Iu: { label: 'Your reference', response: 'I taught Alex for two years.' },
            },
          },
        ],
      },
    ] as unknown as ApplyTask[];

    const notes: ApplyNote[] = [];
    const patchTaskSpy = vi.fn(
      async (_appId: number, taskId: number, data: Record<string, unknown>): Promise<ApplyTask> => ({
        id: taskId,
        type: ApplyTaskType.RECOMMENDATION,
        status: ApplyTaskStatus.COMPLETED,
        data,
      }),
    );
    const createNoteSpy = vi.fn(async (appId: number, input: CreateNoteInput): Promise<ApplyNote> => {
      const note = { id: 9700 + notes.length, application: appId, content: input.content, is_private: true };
      notes.push(note);
      return note;
    });
    const client: ApplyClientLike = {
      listPrograms: vi.fn(async () => programs),
      listApplications: vi.fn(async () => applications),
      listApplicationTasks: vi.fn(async () => recommendationTasks),
      getUser: vi.fn(async () => {
        throw new Error('the applicant name is already on the application');
      }),
      listNotes: vi.fn(async () => notes),
      patchTask: patchTaskSpy,
      createNote: createNoteSpy,
    };

    const service = new ReviewerService({
      config: createTestConfig({ mockMode: false, referenceFieldIds: ['DTH7sv69Iu'] }),
      applyClient: client,
      now: () => new Date('2026-12-08T15:00:00Z'),
    });
    const handler = createReviewerRequestHandler(service);

    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    const refs = (await injectRequest(handler, { url: '/api/references' })).json<ReferencesResponse>();
    const ids = refs.items.map((i) => i.id).sort();
    expect(ids).toEqual(['301:2023267:71:DTH7sv69Iu', '301:2023267:72:DTH7sv69Iu']);
    expect(refs.items.every((i) => !i.originalText.includes('2 years'))).toBe(true);

    const first = refs.items.find((i) => i.id === '301:2023267:71:DTH7sv69Iu')!;
    const approve = await injectRequest(handler, {
      method: 'POST',
      url: `/api/references/${encodeURIComponent(first.id)}/approve`,
      body: { spans: first.spans, adminName: 'Elizabeth' },
    });
    expect(approve.status).toBe(200);
    const { redactedText } = approve.json<ApproveResponse>();
    // Nested recommendation tasks must NOT call patchTask (Apply's task PATCH
    // only mutates the outer container task, leaving recommendations[] untouched).
    expect(patchTaskSpy).not.toHaveBeenCalled();
    expect(redactedText).toContain('█████');
    expect(parseAuditNote(notes[0]!.content)?.metadata.recommendationId).toBe(71);

    // A rescan skips the approved referee but still offers the other one.
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    const rescan = (await injectRequest(handler, { url: '/api/scan/status' })).json<ScanStatusResponse>();
    expect(rescan.skipped).toBe(1);
    expect(rescan.total).toBe(1);
  });
});

describe('SQLite persistence, restart recovery, and Fetch latest refresh', () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('defaults dbPath to :memory: in mock mode and data/clara.db in live mode', () => {
    const mockCfg = loadServerConfig({
      loadDotEnv: false,
      env: { REVIEWER_MOCK_MODE: 'true' },
    });
    expect(mockCfg.dbPath).toBe(':memory:');

    const liveCfg = loadServerConfig({
      loadDotEnv: false,
      env: { REVIEWER_MOCK_MODE: 'false', AI_PROVIDER: 'mock' },
    });
    expect(liveCfg.dbPath).toBe(path.join(liveCfg.repoRoot, 'data', 'clara.db'));

    const customCfg = loadServerConfig({
      loadDotEnv: false,
      env: {
        REVIEWER_MOCK_MODE: 'true',
        REVIEWER_DB_PATH: 'custom/test.db',
      },
    });
    expect(customCfg.dbPath).toBe(
      path.join(customCfg.repoRoot, 'custom', 'test.db'),
    );
  });

  it('survives a server restart mid-scan and resumes only the remaining applications', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'clara-restart-test-'));
    const dbPath = path.join(tempDir, 'clara.db');

    const programs: ApplyProgram[] = [{ id: 2, name: 'UCL Doc School - Test' }];
    const applications: ApplyApplication[] = [
      {
        id: 101,
        reference_id: 'APP-101',
        program: 2,
        applicant: { id: 501, first_name: 'Priya', last_name: 'Patel' },
      },
      {
        id: 102,
        reference_id: 'APP-102',
        program: 2,
        applicant: { id: 502, first_name: 'Tariq', last_name: 'Al-Mansoor' },
      },
      {
        id: 103,
        reference_id: 'APP-103',
        program: 2,
        applicant: { id: 503, first_name: 'Alex', last_name: 'Example' },
      },
    ];

    const tasksByApp: Record<number, ApplyTask[]> = {
      101: [
        {
          id: 1001,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { ref_q1: 'Priya Patel is an exceptional researcher.' },
          updated_at: '2026-12-08T10:00:00Z',
        },
      ],
      102: [
        {
          id: 1002,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { ref_q1: 'Tariq Al-Mansoor delivered strong results.' },
          updated_at: '2026-12-08T10:00:00Z',
        },
      ],
      103: [
        {
          id: 1003,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { ref_q1: 'The applicant demonstrated strong analytical skills.' },
          updated_at: '2026-12-08T10:00:00Z',
        },
      ],
    };

    let service1: ReviewerService | null = null;
    const fetchedAppIdsRun1: number[] = [];

    const client1: ApplyClientLike = {
      listPrograms: vi.fn(async () => programs),
      listApplications: vi.fn(async () => applications),
      listApplicationTasks: vi.fn(async (appId: number) => {
        fetchedAppIdsRun1.push(appId);
        // Pause right when app 102 starts, after app 101 has completed (concurrency=1)
        if (appId === 102 && service1) {
          service1.stopScan();
        }
        return tasksByApp[appId] ?? [];
      }),
      getUser: vi.fn(async () => {
        throw new Error('Unexpected getUser call');
      }),
      listNotes: vi.fn(async () => []),
      patchTask: vi.fn(async () => {
        throw new Error('Unexpected patchTask');
      }),
      createNote: vi.fn(async () => {
        throw new Error('Unexpected createNote');
      }),
    };

    service1 = new ReviewerService({
      config: createTestConfig({
        mockMode: false,
        scanConcurrency: 1,
        dbPath,
      }),
      applyClient: client1,
      now: () => new Date('2026-12-08T15:00:00Z'),
    });
    const handler1 = createReviewerRequestHandler(service1);

    await injectRequest(handler1, { method: 'POST', url: '/api/scan' });
    await service1.waitForScan();

    const pausedStatus = (
      await injectRequest(handler1, { url: '/api/scan/status' })
    ).json<ScanStatusResponse>();
    expect(pausedStatus.state).toBe('paused');
    expect(pausedStatus.canResume).toBe(true);
    expect(pausedStatus.applicationsFetched).toBe(1);
    expect(pausedStatus.applicationsTotal).toBe(3);
    expect(pausedStatus.flagged).toBe(1);
    service1.close();

    // Brand-new ReviewerService pointing at the same SQLite DB file (simulating server restart)
    const fetchedAppIdsRun2: number[] = [];
    const client2: ApplyClientLike = {
      listPrograms: vi.fn(async () => programs),
      listApplications: vi.fn(async () => applications),
      listApplicationTasks: vi.fn(async (appId: number) => {
        fetchedAppIdsRun2.push(appId);
        return tasksByApp[appId] ?? [];
      }),
      getUser: vi.fn(async () => {
        throw new Error('Unexpected getUser call');
      }),
      listNotes: vi.fn(async () => []),
      patchTask: vi.fn(async () => {
        throw new Error('Unexpected patchTask');
      }),
      createNote: vi.fn(async () => {
        throw new Error('Unexpected createNote');
      }),
    };

    const service2 = new ReviewerService({
      config: createTestConfig({
        mockMode: false,
        scanConcurrency: 1,
        dbPath,
      }),
      applyClient: client2,
      now: () => new Date('2026-12-08T15:05:00Z'),
    });
    const handler2 = createReviewerRequestHandler(service2);

    // Immediately after restart: paused scan status & previously flagged item are hydrated
    const hydratedStatus = (
      await injectRequest(handler2, { url: '/api/scan/status' })
    ).json<ScanStatusResponse>();
    expect(hydratedStatus.state).toBe('paused');
    expect(hydratedStatus.canResume).toBe(true);
    expect(hydratedStatus.applicationsFetched).toBe(1);
    expect(hydratedStatus.applicationsTotal).toBe(3);

    const hydratedRefs = (
      await injectRequest(handler2, { url: '/api/references' })
    ).json<ReferencesResponse>();
    expect(hydratedRefs.items).toHaveLength(1);
    expect(hydratedRefs.items[0]!.id).toBe('101:1001:ref_q1');
    expect(hydratedRefs.items[0]!.lastSyncedAt).toBe('2026-12-08T15:00:00.000Z');

    // Resume scan -> should ONLY process remaining applications 102 and 103
    const resumeRes = await injectRequest(handler2, {
      method: 'POST',
      url: '/api/scan/resume',
    });
    expect(resumeRes.status).toBe(200);
    await service2.waitForScan();

    expect(fetchedAppIdsRun2).toEqual([102, 103]);
    expect(client2.listPrograms).not.toHaveBeenCalled();
    expect(client2.listApplications).not.toHaveBeenCalled();

    const finalStatus = (
      await injectRequest(handler2, { url: '/api/scan/status' })
    ).json<ScanStatusResponse>();
    expect(finalStatus.state).toBe('done');
    expect(finalStatus.canResume).toBe(false);
    expect(finalStatus.applicationsFetched).toBe(3);
    expect(finalStatus.flagged).toBe(2);

    const finalRefs = (
      await injectRequest(handler2, { url: '/api/references' })
    ).json<ReferencesResponse>();
    expect(finalRefs.items.map((i) => i.id).sort()).toEqual([
      '101:1001:ref_q1',
      '102:1002:ref_q1',
    ]);

    service2.close();
  });

  it('Fetch latest updates lastSyncedAt without re-running AI when text is unchanged, and re-checks when text changes', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'clara-refresh-test-'));
    const dbPath = path.join(tempDir, 'clara.db');

    let currentText = 'Priya Patel is an outstanding student.';
    let currentUpdatedAt = '2026-12-08T10:00:00Z';
    let currentTime = new Date('2026-12-08T12:00:00Z');
    const currentNotes: ApplyNote[] = [];

    const programs: ApplyProgram[] = [{ id: 2, name: 'UCL Doc School - Test' }];
    const applications: ApplyApplication[] = [
      {
        id: 201,
        reference_id: 'APP-201',
        program: 2,
        applicant: { id: 601, first_name: 'Priya', last_name: 'Patel' },
      },
    ];

    const client: ApplyClientLike = {
      listPrograms: vi.fn(async () => programs),
      listApplications: vi.fn(async () => applications),
      listApplicationTasks: vi.fn(async () => [
        {
          id: 2001,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { ref_q1: currentText },
          updated_at: currentUpdatedAt,
        },
      ]),
      getUser: vi.fn(async () => {
        throw new Error('Unexpected getUser');
      }),
      listNotes: vi.fn(async () => currentNotes),
      patchTask: vi.fn(async () => {
        throw new Error('Unexpected patchTask');
      }),
      createNote: vi.fn(async () => {
        throw new Error('Unexpected createNote');
      }),
    };

    const checkSpy = vi.fn(checkReferencesBatch);

    const service = new ReviewerService({
      config: createTestConfig({ mockMode: false, dbPath }),
      applyClient: client,
      checkBatch: checkSpy,
      now: () => currentTime,
    });
    const handler = createReviewerRequestHandler(service);

    // 1. Initial scan checks the reference once
    await injectRequest(handler, { method: 'POST', url: '/api/scan' });
    await service.waitForScan();
    expect(checkSpy).toHaveBeenCalledTimes(1);

    // 2. Fetch latest when text is UNCHANGED -> does NOT call AI checker, updates lastSyncedAt
    currentTime = new Date('2026-12-08T12:15:00Z');
    const unchangedRes = await injectRequest(handler, {
      method: 'POST',
      url: '/api/applications/201/refresh',
    });
    expect(unchangedRes.status).toBe(200);
    const unchangedData = unchangedRes.json<RefreshApplicationResponse>();
    expect(unchangedData.ok).toBe(true);
    expect(unchangedData.applicationId).toBe(201);
    expect(unchangedData.lastSyncedAt).toBe('2026-12-08T12:15:00.000Z');
    expect(unchangedData.changedCount).toBe(0);
    expect(unchangedData.recheckedCount).toBe(0);
    expect(unchangedData.items).toHaveLength(1);
    expect(unchangedData.items[0]!.lastSyncedAt).toBe('2026-12-08T12:15:00.000Z');
    expect(checkSpy).toHaveBeenCalledTimes(1);

    // 3. Fetch latest when text CHANGED -> DOES re-run AI checker and updates item
    currentText = 'Priya Patel is brilliant. She led our lab.';
    currentUpdatedAt = '2026-12-08T12:20:00Z';
    currentTime = new Date('2026-12-08T12:30:00Z');

    const changedRes = await injectRequest(handler, {
      method: 'POST',
      url: '/api/applications/201/refresh',
    });
    expect(changedRes.status).toBe(200);
    const changedData = changedRes.json<RefreshApplicationResponse>();
    expect(changedData.ok).toBe(true);
    expect(changedData.changedCount).toBe(1);
    expect(changedData.recheckedCount).toBe(1);
    expect(changedData.items).toHaveLength(1);
    expect(changedData.items[0]!.originalText).toBe(currentText);
    expect(changedData.items[0]!.lastSyncedAt).toBe('2026-12-08T12:30:00.000Z');
    expect(changedData.items[0]!.spans.length).toBeGreaterThanOrEqual(2);
    expect(checkSpy).toHaveBeenCalledTimes(2);

    service.close();
  });
});

