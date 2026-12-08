import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import {
  detectAiSpans,
  detectMockSpans,
  resolveQuoteToOffsets,
  resolveRawAiSpans,
} from './detector.js';

describe('resolveQuoteToOffsets & resolveRawAiSpans', () => {
  it('disambiguates repeated pronouns using contextBefore and contextAfter', () => {
    const text =
      'The applicant joined Prof. Chen in her lab last autumn. During her project, she impressed her peers.';

    // First "her" is Prof. Chen's lab (should NOT be flagged).
    // Second and third "her" refer to the applicant.
    const resolved = resolveRawAiSpans(text, [
      {
        quote: 'her',
        contextBefore: 'During ',
        contextAfter: ' project, she',
        kind: 'gendered',
        reason: 'Possessive pronoun referring to applicant',
      },
      {
        quote: 'she',
        contextBefore: 'project, ',
        contextAfter: ' impressed',
        kind: 'gendered',
        reason: 'Subject pronoun referring to applicant',
      },
      {
        quote: 'her',
        contextBefore: 'impressed ',
        contextAfter: ' peers.',
        kind: 'gendered',
        reason: 'Possessive pronoun referring to applicant',
      },
    ]);

    expect(resolved).toHaveLength(3);

    const firstHerIdx = text.indexOf('her');
    const secondHerIdx = text.indexOf('her', firstHerIdx + 1);
    const thirdHerIdx = text.indexOf('her', secondHerIdx + 1);
    const sheIdx = text.indexOf('she');

    expect(resolved.map((s) => s.start)).toEqual([
      secondHerIdx,
      sheIdx,
      thirdHerIdx,
    ]);
    for (const s of resolved) {
      expect(text.slice(s.start, s.end)).toBe(s.text);
      expect(s.source).toBe('ai');
    }
  });

  it('ignores hallucinated quotes not present in the original text', () => {
    const text = 'The candidate performed well in computational chemistry.';
    const offset = resolveQuoteToOffsets(text, {
      quote: 'nonexistent phrase',
      kind: 'name',
      reason: 'Hallucinated',
    });
    expect(offset).toBeNull();
  });
});

describe('detectAiSpans with Vercel AI SDK LanguageModel', () => {
  it('calls generateObject with strict Zod schema and resolves exact offsets', async () => {
    const text =
      'Working in his group, the applicant proved that she can lead experiments independently.';

    const mockSdkModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              spans: [
                {
                  quote: 'she',
                  contextBefore: 'proved that ',
                  contextAfter: ' can lead',
                  kind: 'gendered',
                  reason: 'Gendered pronoun referring to applicant',
                },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        warnings: [],
      }),
    });

    const spans = await detectAiSpans(
      {
        text,
        applicantFirstName: 'Priya',
        applicantLastName: 'Patel',
        refereeName: 'Prof. David Brown',
      },
      { model: mockSdkModel },
    );

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      text: 'she',
      kind: 'gendered',
      source: 'ai',
    });
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe('she');
  });
});

describe('detectMockSpans', () => {
  it('detects applicant gendered words while skipping supervisor-context traps', () => {
    const text =
      'The candidate worked in his group and under her supervision before she published her thesis.';
    const spans = detectMockSpans(text);
    expect(spans.map((s) => s.text)).toEqual(['she', 'her']);
    expect(spans[0]!.start).toBe(text.indexOf('she'));
    expect(spans[1]!.start).toBe(text.lastIndexOf('her'));
  });
});
