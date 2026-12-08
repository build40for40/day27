import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApplyConfigError } from './errors.js';
import { normalizeBaseUrl, resolveApplyConfig, updateEnvFile } from './env.js';

describe('normalizeBaseUrl', () => {
  it('normalizes bare hostname to https URL', () => {
    expect(normalizeBaseUrl('ucl.smapply.org')).toBe('https://ucl.smapply.org');
  });

  it('normalizes full URL and strips trailing slashes and /api', () => {
    expect(normalizeBaseUrl('https://ucl.smapply.org/')).toBe('https://ucl.smapply.org');
    expect(normalizeBaseUrl('https://ucl.smapply.org/api/')).toBe('https://ucl.smapply.org');
    expect(normalizeBaseUrl('  https://example.smapply.org/api  ')).toBe(
      'https://example.smapply.org',
    );
  });

  it('throws ApplyConfigError on empty or invalid input', () => {
    expect(() => normalizeBaseUrl('')).toThrow(ApplyConfigError);
    expect(() => normalizeBaseUrl('   ')).toThrow(ApplyConfigError);
    expect(() => normalizeBaseUrl('not a valid url ://')).toThrow(ApplyConfigError);
  });
});

describe('resolveApplyConfig', () => {
  it('prefers SURVEY_MONKEY_DOMAIN and falls back to SURVEY_MONKEY_BASE_URL', () => {
    const fromDomain = resolveApplyConfig({
      env: {
        SURVEY_MONKEY_DOMAIN: 'ucl.smapply.org',
        SURVEY_MONKEY_BASE_URL: 'https://fallback.smapply.org',
        SURVEY_MONKEY_ACCESS_TOKEN: 'tok_1',
      },
    });
    expect(fromDomain.baseUrl).toBe('https://ucl.smapply.org');
    expect(fromDomain.accessToken).toBe('tok_1');

    const fromBaseUrl = resolveApplyConfig({
      env: {
        SURVEY_MONKEY_BASE_URL: 'https://fallback.smapply.org/',
        SURVEY_MONKEY_ACCESS_TOKEN: 'tok_2',
      },
    });
    expect(fromBaseUrl.baseUrl).toBe('https://fallback.smapply.org');
  });

  it('throws ApplyConfigError when host or access token is missing', () => {
    expect(() =>
      resolveApplyConfig({
        env: { SURVEY_MONKEY_ACCESS_TOKEN: 'tok_1' },
      }),
    ).toThrow(ApplyConfigError);

    expect(() =>
      resolveApplyConfig({
        env: { SURVEY_MONKEY_DOMAIN: 'example.smapply.org' },
      }),
    ).toThrow(ApplyConfigError);
  });
});

describe('updateEnvFile', () => {
  it('updates rotated tokens in place while preserving comments, blank lines, and other keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'day27-apply-env-'));
    const envPath = join(dir, '.env');

    try {
      const initial = [
        '# SurveyMonkey Apply credentials',
        'SURVEY_MONKEY_DOMAIN=example.smapply.org',
        'SURVEY_MONKEY_ACCESS_TOKEN=old_access',
        'SURVEY_MONKEY_REFRESH_TOKEN=old_refresh',
        '',
        '# Other settings',
        'PORT=4327',
        '',
      ].join('\n');

      await writeFile(envPath, initial, 'utf8');

      await updateEnvFile(envPath, {
        SURVEY_MONKEY_ACCESS_TOKEN: 'new_access_123',
        SURVEY_MONKEY_REFRESH_TOKEN: 'new_refresh_456',
      });

      const updated = await readFile(envPath, 'utf8');
      expect(updated).toBe(
        [
          '# SurveyMonkey Apply credentials',
          'SURVEY_MONKEY_DOMAIN=example.smapply.org',
          'SURVEY_MONKEY_ACCESS_TOKEN=new_access_123',
          'SURVEY_MONKEY_REFRESH_TOKEN=new_refresh_456',
          '',
          '# Other settings',
          'PORT=4327',
          '',
        ].join('\n'),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('appends keys that were not yet present and preserves CRLF line endings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'day27-apply-env-crlf-'));
    const envPath = join(dir, '.env');

    try {
      await writeFile(envPath, '# Header\r\nPORT=4327\r\n', 'utf8');

      await updateEnvFile(envPath, {
        SURVEY_MONKEY_ACCESS_TOKEN: 'fresh_token',
      });

      const updated = await readFile(envPath, 'utf8');
      expect(updated).toBe('# Header\r\nPORT=4327\r\nSURVEY_MONKEY_ACCESS_TOKEN=fresh_token\r\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
