import type { LanguageModel } from 'ai';
import { detectAiSpans } from './detector.js';
import { findExactNameSpans } from './exact-name.js';
import { resolveModelInput } from './provider.js';
import { applyBlackouts, mergeSpans } from './spans.js';
import type {
  BatchCheckItemResult,
  CheckReferenceInput,
  CheckReferenceResult,
  ModelConfig,
  ResolvedModel,
} from './types.js';

export interface CheckReferenceOptions {
  model?: LanguageModel | ResolvedModel | ModelConfig;
  /** Skip LLM detection and run exact-name matching only */
  skipAi?: boolean;
  abortSignal?: AbortSignal;
}

export interface BatchCheckOptions extends CheckReferenceOptions {
  /** Maximum concurrent reference checks (default: 5) */
  concurrency?: number;
  /** Maximum retries on transient 429/5xx/network errors (default: 3) */
  maxRetries?: number;
  /** Initial backoff delay in ms before first retry (default: 500) */
  initialBackoffMs?: number;
  /** Maximum backoff delay cap in ms (default: 10000) */
  maxBackoffMs?: number;
  /** Injectable sleep function (primarily for unit tests) */
  sleep?: (ms: number) => Promise<void>;
  /** Optional progress callback invoked as each reference completes */
  onProgress?: (completed: number, total: number, item: BatchCheckItemResult) => void;
}

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 10_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function extractStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.statusCode === 'number') return record.statusCode;
  if (typeof record.status === 'number') return record.status;
  if (
    typeof record.response === 'object' &&
    record.response !== null &&
    typeof (record.response as Record<string, unknown>).status === 'number'
  ) {
    return (record.response as Record<string, unknown>).status as number;
  }
  if ('cause' in record && record.cause) {
    return extractStatusCode(record.cause);
  }
  return undefined;
}

function extractRetryAfterMs(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const headers = record.responseHeaders as Record<string, string> | undefined;
  if (headers) {
    const raw = headers['retry-after'] ?? headers['Retry-After'];
    if (raw) {
      const seconds = Number(raw);
      if (!Number.isNaN(seconds) && seconds >= 0) {
        return Math.round(seconds * 1000);
      }
      const dateMs = Date.parse(raw);
      if (!Number.isNaN(dateMs)) {
        return Math.max(0, dateMs - Date.now());
      }
    }
  }
  return undefined;
}

/**
 * Determines whether an error is transient (HTTP 429, 5xx, network timeout,
 * or explicitly marked retryable by Vercel AI SDK).
 */
export function isTransientError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as Record<string, unknown>;

  if (record.isRetryable === true) return true;

  const status = extractStatusCode(error);
  if (status !== undefined) {
    return status === 429 || (status >= 500 && status <= 599);
  }

  if (typeof record.code === 'string' && TRANSIENT_NETWORK_CODES.has(record.code)) {
    return true;
  }

  if ('cause' in record && record.cause) {
    return isTransientError(record.cause);
  }

  return false;
}

/**
 * Checks a single reference letter by combining deterministic exact-name
 * matching and AI detection, merging overlapping spans, and computing the
 * deterministic blacked-out text.
 */
export async function checkReference(
  input: CheckReferenceInput,
  options: CheckReferenceOptions = {},
): Promise<CheckReferenceResult> {
  const resolvedModel = resolveModelInput(options.model);

  const exactSpans = findExactNameSpans(input.text, {
    firstName: input.applicantFirstName,
    lastName: input.applicantLastName,
    aliases: input.aliases,
  });

  const aiSpans = options.skipAi
    ? []
    : await detectAiSpans(input, {
        model: resolvedModel,
        abortSignal: options.abortSignal,
      });

  const spans = mergeSpans([...exactSpans, ...aiSpans]);
  const redactedText = applyBlackouts(input.text, spans);

  return {
    ...(input.id !== undefined ? { id: input.id } : {}),
    originalText: input.text,
    spans,
    redactedText,
    provider: resolvedModel.provider,
    model: resolvedModel.modelId,
  };
}

async function runWithRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number,
  initialBackoffMs: number,
  maxBackoffMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= maxRetries || !isTransientError(error)) {
        throw error;
      }
      const retryAfterMs = extractRetryAfterMs(error);
      const exponentialMs = Math.min(
        maxBackoffMs,
        initialBackoffMs * Math.pow(2, attempt),
      );
      const delayMs =
        retryAfterMs !== undefined
          ? Math.min(maxBackoffMs, retryAfterMs)
          : exponentialMs;

      attempt += 1;
      await sleep(delayMs);
    }
  }
}

/**
 * Runs `checkReference` across a batch of references with bounded concurrency
 * (default 5) and exponential backoff retries on transient 429/5xx errors.
 *
 * Results are returned in the exact same order as `inputs`.
 */
export async function checkReferencesBatch(
  inputs: ReadonlyArray<CheckReferenceInput>,
  options: BatchCheckOptions = {},
): Promise<BatchCheckItemResult[]> {
  if (inputs.length === 0) return [];

  const concurrency = Math.max(
    1,
    Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY),
  );
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const initialBackoffMs = Math.max(
    0,
    options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS,
  );
  const maxBackoffMs = Math.max(
    initialBackoffMs,
    options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
  );
  const sleep = options.sleep ?? defaultSleep;

  // Resolve the model once for the whole batch
  const resolvedModel = resolveModelInput(options.model);

  const results = new Array<BatchCheckItemResult>(inputs.length);
  let nextIndex = 0;
  let completed = 0;

  const worker = async () => {
    while (true) {
      const currentIndex = nextIndex;
      if (currentIndex >= inputs.length) return;
      nextIndex += 1;

      const input = inputs[currentIndex]!;
      let itemResult: BatchCheckItemResult;

      try {
        const result = await runWithRetry(
          () =>
            checkReference(input, {
              model: resolvedModel,
              skipAi: options.skipAi,
              abortSignal: options.abortSignal,
            }),
          maxRetries,
          initialBackoffMs,
          maxBackoffMs,
          sleep,
        );
        itemResult = {
          ok: true,
          index: currentIndex,
          ...(input.id !== undefined ? { id: input.id } : {}),
          result,
        };
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        itemResult = {
          ok: false,
          index: currentIndex,
          ...(input.id !== undefined ? { id: input.id } : {}),
          error,
        };
      }

      results[currentIndex] = itemResult;
      completed += 1;
      options.onProgress?.(completed, inputs.length, itemResult);
    }
  };

  const workerCount = Math.min(concurrency, inputs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
