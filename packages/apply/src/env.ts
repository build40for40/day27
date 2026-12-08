import { readFile, writeFile } from 'node:fs/promises';
import { ApplyConfigError } from './errors.js';

export interface ResolvedApplyConfig {
  baseUrl: string;
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}

export interface ApplyConfigInput {
  domain?: string;
  baseUrl?: string;
  accessToken?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  env?: Record<string, string | undefined>;
}

/**
 * Normalizes a SurveyMonkey Apply domain or base URL into `https://<host>`
 * without trailing slash or trailing `/api`.
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ApplyConfigError(
      'SurveyMonkey Apply domain/base URL is empty. Set SURVEY_MONKEY_DOMAIN or SURVEY_MONKEY_BASE_URL.',
    );
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new ApplyConfigError(`Invalid SurveyMonkey Apply URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ApplyConfigError(`Unsupported protocol in SurveyMonkey Apply URL: "${parsed.protocol}"`);
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '').replace(/\/api$/i, '');
  return `${parsed.origin}${normalizedPath}`;
}

export function resolveApplyConfig(input: ApplyConfigInput = {}): ResolvedApplyConfig {
  const env = input.env ?? process.env;

  const rawDomainOrUrl =
    input.domain ??
    input.baseUrl ??
    env.SURVEY_MONKEY_DOMAIN ??
    env.SURVEY_MONKEY_BASE_URL;

  if (!rawDomainOrUrl || !rawDomainOrUrl.trim()) {
    throw new ApplyConfigError(
      'Missing SurveyMonkey Apply host. Provide domain/baseUrl or set SURVEY_MONKEY_DOMAIN / SURVEY_MONKEY_BASE_URL.',
    );
  }

  const baseUrl = normalizeBaseUrl(rawDomainOrUrl);

  const accessToken = (input.accessToken ?? env.SURVEY_MONKEY_ACCESS_TOKEN ?? '').trim();
  if (!accessToken) {
    throw new ApplyConfigError(
      'Missing SurveyMonkey Apply access token. Provide accessToken or set SURVEY_MONKEY_ACCESS_TOKEN.',
    );
  }

  const refreshToken = (input.refreshToken ?? env.SURVEY_MONKEY_REFRESH_TOKEN ?? '').trim() || undefined;
  const clientId = (input.clientId ?? env.SURVEY_MONKEY_CLIENT_ID ?? '').trim() || undefined;
  const clientSecret = (input.clientSecret ?? env.SURVEY_MONKEY_CLIENT_SECRET ?? '').trim() || undefined;

  return {
    baseUrl,
    accessToken,
    refreshToken,
    clientId,
    clientSecret,
  };
}

function formatEnvValue(value: string): string {
  if (/[\s#"'\\]/.test(value)) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
    return `"${escaped}"`;
  }
  return value;
}

/**
 * Updates keys in a `.env` file in place while preserving comments, blank lines,
 * ordering, and all unrelated entries. Appends keys that do not yet exist.
 */
export async function updateEnvFile(
  envFilePath: string,
  updates: Record<string, string>,
): Promise<void> {
  const keysToUpdate = Object.entries(updates).filter(([, v]) => v !== undefined);
  if (keysToUpdate.length === 0) {
    return;
  }

  let existing = '';
  try {
    existing = await readFile(envFilePath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const hasTrailingNewline = existing.endsWith('\n') || existing.length === 0;
  const lines = existing.length === 0 ? [] : existing.replace(/\r?\n$/, '').split(/\r?\n/);

  const remaining = new Map<string, string>(keysToUpdate);

  const updatedLines = lines.map((line) => {
    const match = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*).*$/);
    if (!match) {
      return line;
    }
    const [, prefix, key, eq] = match;
    if (!remaining.has(key)) {
      return line;
    }
    const nextValue = remaining.get(key)!;
    remaining.delete(key);
    return `${prefix}${key}${eq}${formatEnvValue(nextValue)}`;
  });

  for (const [key, value] of remaining) {
    updatedLines.push(`${key}=${formatEnvValue(value)}`);
  }

  const output = updatedLines.join(eol) + (hasTrailingNewline ? eol : '');
  await writeFile(envFilePath, output, 'utf8');
}
