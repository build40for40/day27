import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  createModel,
  createModelFromEnv,
  type ResolvedModel,
} from '@day27/checker';
import { DEFAULT_REFERENCE_FIELD_IDS } from './extract.js';
import type { ServerConfig } from './types.js';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4327;
export const DEFAULT_PROGRAM_NAME = 'UCL Doc School - Test';
export const DEFAULT_ADMIN_NAME = 'Admin';
export const DEFAULT_SCAN_CONCURRENCY = 5;

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Walks up from `startDir` looking for `pnpm-workspace.yaml` to locate the
 * repository root reliably whether running via `tsx` (`src/server`) or
 * compiled JS (`dist/server`).
 */
export function findRepoRoot(startDir: string = CURRENT_DIR): string {
  let dir = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return process.cwd();
    }
    dir = parent;
  }
}

export function parseListEnv(
  value: string | undefined,
  fallback: readonly string[],
): readonly string[] {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

export function parseBooleanEnv(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function parsePositiveIntEnv(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function resolveCheckerModel(
  env: Record<string, string | undefined>,
  mockMode: boolean,
): ResolvedModel {
  if (mockMode && !env.AI_PROVIDER?.trim()) {
    return createModel({
      provider: 'mock',
      model: env.AI_MODEL?.trim() || undefined,
    });
  }
  return createModelFromEnv(env);
}

export interface LoadServerConfigOptions {
  env?: Record<string, string | undefined>;
  repoRoot?: string;
  loadDotEnv?: boolean;
}

/**
 * Loads `.env` from the repository root (without logging any secrets) and
 * returns the resolved `ServerConfig`.
 */
export function loadServerConfig(
  options: LoadServerConfigOptions = {},
): ServerConfig {
  const repoRoot = options.repoRoot ?? findRepoRoot();
  const envFilePath = path.join(repoRoot, '.env');

  if (options.loadDotEnv !== false && existsSync(envFilePath)) {
    dotenv.config({ path: envFilePath, quiet: true });
  }

  const env = options.env ?? process.env;
  const mockMode = parseBooleanEnv(env.REVIEWER_MOCK_MODE);
  const port = parsePositiveIntEnv(env.PORT, DEFAULT_PORT);
  const scanConcurrency = parsePositiveIntEnv(
    env.SCAN_CONCURRENCY,
    DEFAULT_SCAN_CONCURRENCY,
  );
  const programName =
    env.SURVEY_MONKEY_PROGRAM_NAME?.trim() || DEFAULT_PROGRAM_NAME;
  const referenceFieldIds = parseListEnv(
    env.SURVEY_MONKEY_REFERENCE_FIELD_IDS,
    DEFAULT_REFERENCE_FIELD_IDS,
  );
  const defaultAdminName =
    env.REVIEWER_ADMIN_NAME?.trim() || DEFAULT_ADMIN_NAME;
  const resolvedModel = resolveCheckerModel(env, mockMode);

  const clientDistDir = path.join(repoRoot, 'apps', 'reviewer', 'dist', 'client');
  const fixturesPath = path.join(repoRoot, 'fixtures', 'references.json');
  const rawDbPath = env.REVIEWER_DB_PATH?.trim();
  const dbPath = rawDbPath
    ? rawDbPath === ':memory:'
      ? ':memory:'
      : path.resolve(repoRoot, rawDbPath)
    : mockMode
      ? ':memory:'
      : path.join(repoRoot, 'data', 'clara.db');

  return {
    host: DEFAULT_HOST,
    port,
    mockMode,
    programName,
    referenceFieldIds,
    defaultAdminName,
    resolvedModel,
    scanConcurrency,
    repoRoot,
    dbPath,
    envFilePath,
    clientDistDir,
    fixturesPath,
  };
}
