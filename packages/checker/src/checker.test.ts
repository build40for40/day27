import { MockLanguageModelV1 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import {
  checkReference,
  checkReferencesBatch,
  isTransientError,
} from './checker.js';

describe('checkReference', () => {
  it('combines exact-name and AI spans, prefers exact-name on duplicates, and applies blackouts', async () => {
    const text =
      'Priya Patel completed her MSc with distinction. Priya also won an award.';

    const mockSdkModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        rawCall: { rawPrompt: null, rawSettings: {} },
        finishReason: 'stop',
        usage: { promptTokens: 40, completionTokens: 25 },
        text: JSON.stringify({
          spans: [
            {
              quote: 'Priya Patel',
              kind: 'name',
              reason: 'Applicant full name',
            },
            {
              quote: 'her',
              contextBefore: 'completed ',
              contextAfter: ' MSc',
              kind: 'gendered',
              reason: 'Gendered pronoun referring to applicant',
            },
          ],
        }),
      }),
    });

    const result = await checkReference(
      {
        id: 'ref-1',
        text,
        applicantFirstName: 'Priya',
        applicantLastName: 'Patel',
      },
      { model: mockSdkModel },
    );

    expect(result.id).toBe('ref-1');
    expect(result.spans.map((s) => ({ text: s.text, source: s.source, kind: s.kind }))).toEqual([
      { text: 'Priya Patel', source: 'exact-name', kind: 'name' },
      { text: 'her', source: 'ai', kind: 'gendered' },
      { text: 'Priya', source: 'exact-name', kind: 'name' },
    ]);
    expect(result.redactedText).toBe(
      '█████ completed █████ MSc with distinction. █████ also won an award.',
    );
  });

  it('works offline in deterministic mock mode', async () => {
    const text =
      'In his group, Marcus Ward showed that he can design robust experiments. The award was well deserved.';
    const result = await checkReference(
      {
        id: 'ref-mock',
        text,
        applicantFirstName: 'Marcus',
        applicantLastName: 'Ward',
      },
      { model: { provider: 'mock' } },
    );

    expect(result.provider).toBe('mock');
    expect(result.spans.map((s) => s.text)).toEqual(['Marcus Ward', 'he']);
    expect(result.redactedText).toBe(
      'In his group, █████ showed that █████ can design robust experiments. The award was well deserved.',
    );
  });
});

describe('isTransientError', () => {
  it('identifies 429, 5xx, and network errors as transient and 400/401 as non-transient', () => {
    expect(isTransientError({ statusCode: 429 })).toBe(true);
    expect(isTransientError({ status: 503 })).toBe(true);
    expect(isTransientError({ isRetryable: true })).toBe(true);
    expect(isTransientError({ code: 'ECONNRESET' })).toBe(true);
    expect(isTransientError({ statusCode: 400 })).toBe(false);
    expect(isTransientError({ statusCode: 401 })).toBe(false);
  });
});

describe('checkReferencesBatch', () => {
  it('enforces concurrency limit and preserves input order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const mockSdkModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return {
          rawCall: { rawPrompt: null, rawSettings: {} },
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 5 },
          text: JSON.stringify({ spans: [] }),
        };
      },
    });

    const inputs = Array.from({ length: 8 }, (_, i) => ({
      id: `ref-${i}`,
      text: `Reference ${i} for Alex Chen.`,
      applicantFirstName: 'Alex',
      applicantLastName: 'Chen',
    }));

    const progressUpdates: number[] = [];
    const results = await checkReferencesBatch(inputs, {
      model: mockSdkModel,
      concurrency: 3,
      onProgress: (completed) => progressUpdates.push(completed),
    });

    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(progressUpdates).toHaveLength(8);
    expect(results.map((r) => r.id)).toEqual(inputs.map((i) => i.id));
    for (const item of results) {
      expect(item.ok).toBe(true);
      if (item.ok) {
        expect(item.result.spans.map((s) => s.text)).toEqual(['Alex Chen']);
      }
    }
  });

  it('retries transient 429/503 errors with backoff and succeeds', async () => {
    let attempts = 0;
    const backoffDelays: number[] = [];

    const flakyModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        attempts += 1;
        if (attempts === 1) {
          const err = Object.assign(new Error('Rate limited'), {
            statusCode: 429,
            responseHeaders: { 'retry-after': '1' },
          });
          throw err;
        }
        if (attempts === 2) {
          throw Object.assign(new Error('Service unavailable'), {
            statusCode: 503,
          });
        }
        return {
          rawCall: { rawPrompt: null, rawSettings: {} },
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 5 },
          text: JSON.stringify({
            spans: [
              {
                quote: 'she',
                kind: 'gendered',
                reason: 'Gendered pronoun',
              },
            ],
          }),
        };
      },
    });

    const results = await checkReferencesBatch(
      [
        {
          id: 'flaky-1',
          text: 'The applicant said she will attend.',
          applicantFirstName: 'Nora',
          applicantLastName: 'Kim',
        },
      ],
      {
        model: flakyModel,
        maxRetries: 3,
        initialBackoffMs: 100,
        sleep: async (ms) => {
          backoffDelays.push(ms);
        },
      },
    );

    expect(attempts).toBe(3);
    expect(backoffDelays).toEqual([1000, 200]);
    expect(results[0]?.ok).toBe(true);
    if (results[0]?.ok) {
      expect(results[0].result.spans.map((s) => s.text)).toEqual(['she']);
    }
  });

  it('does not retry non-transient errors and isolates failure to that item', async () => {
    let attempts = 0;
    const failingModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        attempts += 1;
        throw Object.assign(new Error('Bad request'), { statusCode: 400 });
      },
    });

    const results = await checkReferencesBatch(
      [
        {
          id: 'bad-1',
          text: 'Reference text.',
          applicantFirstName: 'Sam',
          applicantLastName: 'Lee',
        },
      ],
      {
        model: failingModel,
        maxRetries: 3,
        sleep: async () => {},
      },
    );

    expect(attempts).toBe(1);
    expect(results[0]?.ok).toBe(false);
    if (results[0] && !results[0].ok) {
      expect(results[0].error.message).toContain('Bad request');
    }
  });
});
