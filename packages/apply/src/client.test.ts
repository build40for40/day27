import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ApplyClient } from './client.js';
import {
  ApplyAuthError,
  ApplyHttpError,
  ApplyProgramGuardError,
  ApplyReadOnlyError,
} from './errors.js';
import { ApplyTaskStatus, ApplyTaskType } from './types.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('ApplyClient', () => {
  it('follows pagination across multiple pages for list endpoints', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url === 'https://ucl.smapply.org/api/applications/?per_page=2&program=42') {
        return jsonResponse({
          count: 3,
          next: 'https://ucl.smapply.org/api/applications/?page=2&per_page=2&program=42',
          previous: null,
          results: [
            { id: 101, program: 42, applicant: 1 },
            { id: 102, program: 42, applicant: 2 },
          ],
        });
      }
      if (url === 'https://ucl.smapply.org/api/applications/?page=2&per_page=2&program=42') {
        return jsonResponse({
          count: 3,
          next: null,
          previous: 'https://ucl.smapply.org/api/applications/?page=1&per_page=2&program=42',
          results: [{ id: 103, program: 42, applicant: 3 }],
        });
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    const client = new ApplyClient({
      domain: 'ucl.smapply.org',
      accessToken: 'test-token',
      perPage: 2,
      fetch: fetchMock,
    });

    const apps = await client.listApplications(42);
    expect(apps.map((a) => a.id)).toEqual([101, 102, 103]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstInit = fetchMock.mock.calls[0]?.[1];
    const headers = firstInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');
  });

  it('retries on HTTP 429 using Retry-After and exponential backoff', async () => {
    const sleepCalls: number[] = [];
    let attempt = 0;

    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse({ detail: 'rate limited' }, 429, { 'Retry-After': '2' });
      }
      if (attempt === 2) {
        return jsonResponse({ detail: 'rate limited' }, 429);
      }
      return jsonResponse({ id: 7, first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' });
    });

    const client = new ApplyClient({
      baseUrl: 'https://example.smapply.org',
      accessToken: 'test-token',
      initialRetryDelayMs: 100,
      maxRetries: 3,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      fetch: fetchMock,
    });

    const user = await client.getUser(7);
    expect(user.first_name).toBe('Ada');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Attempt 0 used Retry-After: 2 (2000ms), Attempt 1 used 100 * 2^1 = 200ms
    expect(sleepCalls).toEqual([2000, 200]);
  });

  it('throws ApplyHttpError after exhausting 429 retries', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ detail: 'still rate limited' }, 429),
    );

    const client = new ApplyClient({
      domain: 'example.smapply.org',
      accessToken: 'test-token',
      maxRetries: 2,
      sleep: async () => {},
      fetch: fetchMock,
    });

    await expect(client.getUser(1)).rejects.toThrow(ApplyHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(3); // initial + 2 retries
  });

  it('refreshes token on 401, writes rotated tokens back to .env, and retries request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'day27-apply-refresh-'));
    const envPath = join(dir, '.env');

    try {
      await writeFile(
        envPath,
        [
          '# Keep this comment',
          'SURVEY_MONKEY_DOMAIN=example.smapply.org',
          'SURVEY_MONKEY_ACCESS_TOKEN=expired_access',
          'SURVEY_MONKEY_REFRESH_TOKEN=old_refresh',
          'REVIEWER_ADMIN_NAME=Admin',
          '',
        ].join('\n'),
        'utf8',
      );

      let resourceCalls = 0;
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url === 'https://example.smapply.org/api/o/token/') {
          expect(init?.method).toBe('POST');
          const body = String(init?.body ?? '');
          expect(body).toContain('grant_type=refresh_token');
          expect(body).toContain('refresh_token=old_refresh');
          expect(body).toContain('client_id=cid');
          expect(body).toContain('client_secret=csec');
          return jsonResponse({
            access_token: 'fresh_access',
            refresh_token: 'rotated_refresh',
            token_type: 'Bearer',
          });
        }

        resourceCalls += 1;
        const headers = init?.headers as Record<string, string>;
        if (headers.Authorization === 'Bearer expired_access') {
          return jsonResponse({ detail: 'Invalid token' }, 401);
        }
        if (headers.Authorization === 'Bearer fresh_access') {
          return jsonResponse({ results: [{ id: 10, name: 'UCL Doc School - Test' }], next: null, previous: null });
        }
        return jsonResponse({ detail: 'Unexpected auth' }, 403);
      });

      const onTokenRefresh = vi.fn();

      const client = new ApplyClient({
        domain: 'example.smapply.org',
        accessToken: 'expired_access',
        refreshToken: 'old_refresh',
        clientId: 'cid',
        clientSecret: 'csec',
        envFilePath: envPath,
        onTokenRefresh,
        fetch: fetchMock,
      });

      const programs = await client.listPrograms();
      expect(programs).toEqual([{ id: 10, name: 'UCL Doc School - Test' }]);
      expect(resourceCalls).toBe(2);
      expect(onTokenRefresh).toHaveBeenCalledWith({
        accessToken: 'fresh_access',
        refreshToken: 'rotated_refresh',
      });

      const envContents = await readFile(envPath, 'utf8');
      expect(envContents).toContain('# Keep this comment');
      expect(envContents).toContain('REVIEWER_ADMIN_NAME=Admin');
      expect(envContents).toContain('SURVEY_MONKEY_ACCESS_TOKEN=fresh_access');
      expect(envContents).toContain('SURVEY_MONKEY_REFRESH_TOKEN=rotated_refresh');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('throws ApplyAuthError if 401 persists after refresh', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      if (String(input).endsWith('/api/o/token/')) {
        return jsonResponse({ access_token: 'still_bad', refresh_token: 'r2' });
      }
      return jsonResponse({ detail: 'Unauthorized' }, 401);
    });

    const client = new ApplyClient({
      domain: 'example.smapply.org',
      accessToken: 'bad',
      refreshToken: 'r1',
      clientId: 'cid',
      clientSecret: 'csec',
      fetch: fetchMock,
    });

    await expect(client.getUser(1)).rejects.toThrow(ApplyAuthError);
  });

  it('enforces readOnly mode: blocks all writes AND refuses token refresh on 401', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ detail: 'Unauthorized' }, 401),
    );

    const client = new ApplyClient({
      domain: 'example.smapply.org',
      accessToken: 'readonly_token',
      refreshToken: 'should_never_be_used',
      clientId: 'cid',
      clientSecret: 'csec',
      readOnly: true,
      fetch: fetchMock,
    });

    await expect(client.createNote(1, { content: 'hi' })).rejects.toThrow(ApplyReadOnlyError);
    await expect(client.patchTask(1, 2, { q1: 'text' }, 3)).rejects.toThrow(ApplyReadOnlyError);
    await expect(
      client.createUser({ first_name: 'A', last_name: 'B', email: 'a@example.com' }),
    ).rejects.toThrow(ApplyReadOnlyError);
    await expect(client.createApplication({ program: 1, applicant: 2 })).rejects.toThrow(
      ApplyReadOnlyError,
    );
    await expect(client.refreshAccessToken()).rejects.toThrow(ApplyReadOnlyError);

    // None of the blocked write/refresh calls should have touched fetch
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // GET that receives 401 must NOT trigger token refresh in readOnly mode
    await expect(client.getUser(1)).rejects.toThrow(ApplyReadOnlyError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://example.smapply.org/api/users/1/');
  });

  it('enforces allowedProgramIds and allowedProgramName guards on writes', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://example.smapply.org/api/programs/')) {
        return jsonResponse({
          results: [
            { id: 10, name: 'UELA 27-28 Real Program' },
            { id: 99, name: 'UCL Doc School - Test' },
          ],
          next: null,
          previous: null,
        });
      }
      if (url === 'https://example.smapply.org/api/applications/500/') {
        return jsonResponse({ id: 500, program: 10, applicant: 1 });
      }
      if (url === 'https://example.smapply.org/api/applications/501/') {
        return jsonResponse({ id: 501, program: 99, applicant: 2 });
      }
      if (url === 'https://example.smapply.org/api/applications/' && init?.method === 'POST') {
        return jsonResponse({ id: 502, program: 99, applicant: 2 }, 201);
      }
      if (url === 'https://example.smapply.org/api/applications/501/notes/' && init?.method === 'POST') {
        return jsonResponse({ id: 77, content: 'ok', is_private: true }, 201);
      }
      return jsonResponse({ detail: 'unexpected' }, 500);
    });

    const client = new ApplyClient({
      domain: 'example.smapply.org',
      accessToken: 'tok',
      allowedProgramIds: [99],
      allowedProgramName: 'UCL Doc School - Test',
      fetch: fetchMock,
    });

    // Disallowed program ID for createApplication
    await expect(
      client.createApplication({ program: 10, applicant: 1 }),
    ).rejects.toThrow(ApplyProgramGuardError);

    // Disallowed program on createUser when guardContext specifies disallowed program
    await expect(
      client.createUser(
        { first_name: 'Test', last_name: 'User', email: 'test@example.com' },
        { programId: 10 },
      ),
    ).rejects.toThrow(ApplyProgramGuardError);

    // Disallowed program discovered via GET /api/applications/500/ on patchTask & createNote
    await expect(client.patchTask(500, 1, { q1: 'redacted' }, 3)).rejects.toThrow(
      ApplyProgramGuardError,
    );
    await expect(client.createNote(500, { content: 'audit' })).rejects.toThrow(
      ApplyProgramGuardError,
    );

    // Allowed program succeeds for createApplication and createNote
    const createdApp = await client.createApplication({ program: 99, applicant: 2 });
    expect(createdApp.id).toBe(502);

    const note = await client.createNote(501, { content: 'audit note' });
    expect(note.is_private).toBe(true);
  });

  it('never sends apply-automations header on patchTask and defaults createNote to is_private: true', async () => {
    const capturedCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];

    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      capturedCalls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });

      if (init?.method === 'PATCH') {
        return jsonResponse({
          id: 300,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { q1: '█████ is a great researcher.' },
        });
      }
      return jsonResponse({ id: 400, content: 'private audit', is_private: true }, 201);
    });

    const client = new ApplyClient({
      domain: 'example.smapply.org',
      accessToken: 'tok',
      fetch: fetchMock,
    });

    const patched = await client.patchTask(
      200,
      300,
      { q1: '█████ is a great researcher.' },
      ApplyTaskStatus.COMPLETED,
    );
    expect(patched.id).toBe(300);

    await client.createNote(200, { content: 'private audit' });

    const patchCall = capturedCalls[0]!;
    expect(patchCall.method).toBe('PATCH');
    expect(patchCall.url).toBe('https://example.smapply.org/api/applications/200/tasks/300/');
    expect(patchCall.body).toEqual({
      data: { q1: '█████ is a great researcher.' },
      status: 3,
    });

    const headerNames = Object.keys(patchCall.headers).map((h) => h.toLowerCase());
    expect(headerNames).not.toContain('apply-automations');

    const noteCall = capturedCalls[1]!;
    expect(noteCall.method).toBe('POST');
    expect(noteCall.url).toBe('https://example.smapply.org/api/applications/200/notes/');
    expect(noteCall.body).toEqual({
      content: 'private audit',
      is_private: true,
    });
  });
});
