import { describe, expect, it } from 'vitest';
import { applyBlackouts, mergeSpans } from './spans.js';
import { BLACKOUT_TOKEN, type BlackoutSpan } from './types.js';

describe('mergeSpans', () => {
  it('deduplicates identical spans and prefers exact-name over ai', () => {
    const aiSpan: BlackoutSpan = {
      id: 'ai-0-5',
      start: 0,
      end: 5,
      text: 'Priya',
      kind: 'name',
      source: 'ai',
      reason: 'Applicant name',
    };
    const exactSpan: BlackoutSpan = {
      id: 'exact-0-5',
      start: 0,
      end: 5,
      text: 'Priya',
      kind: 'name',
      source: 'exact-name',
      reason: 'Exact match for applicant first name',
    };

    const merged = mergeSpans([aiSpan, exactSpan]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.source).toBe('exact-name');
    expect(merged[0]?.text).toBe('Priya');
  });

  it('merges overlapping spans and reconstructs exact combined substring', () => {
    const text = 'Priya Patel excelled in her research.';
    const exactFirst: BlackoutSpan = {
      id: 'exact-0-5',
      start: 0,
      end: 5,
      text: 'Priya',
      kind: 'name',
      source: 'exact-name',
      reason: 'First name',
    };
    const aiFull: BlackoutSpan = {
      id: 'ai-0-11',
      start: 0,
      end: 11,
      text: 'Priya Patel',
      kind: 'name',
      source: 'ai',
      reason: 'Full name',
    };
    const aiGender: BlackoutSpan = {
      id: 'ai-24-27',
      start: 24,
      end: 27,
      text: 'her',
      kind: 'gendered',
      source: 'ai',
      reason: 'Gendered pronoun',
    };

    const merged = mergeSpans([aiGender, exactFirst, aiFull]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ start: 0, end: 11, text: 'Priya Patel', kind: 'name' });
    expect(merged[1]).toMatchObject({ start: 24, end: 27, text: 'her', kind: 'gendered' });
    expect(text.slice(merged[0]!.start, merged[0]!.end)).toBe('Priya Patel');
  });

  it('merges partially overlapping spans cleanly', () => {
    const s1: BlackoutSpan = {
      id: 'ai-0-8',
      start: 0,
      end: 8,
      text: 'Ms Priya',
      kind: 'gendered',
      source: 'ai',
      reason: 'Honorific + name',
    };
    const s2: BlackoutSpan = {
      id: 'exact-3-14',
      start: 3,
      end: 14,
      text: 'Priya Patel',
      kind: 'name',
      source: 'exact-name',
      reason: 'Full name',
    };

    const merged = mergeSpans([s1, s2]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      start: 0,
      end: 14,
      text: 'Ms Priya Patel',
      kind: 'name',
    });
  });
});

describe('applyBlackouts', () => {
  it('replaces accepted spans with 5 U+2588 characters without altering any other character', () => {
    expect(BLACKOUT_TOKEN).toBe('█████');
    expect(BLACKOUT_TOKEN.length).toBe(5);

    const original = 'Line 1:\tPriya worked in her lab.\nLine 2: She won 100% — great!\n';
    const priyaStart = original.indexOf('Priya');
    const herStart = original.indexOf('her');
    const sheStart = original.indexOf('She');

    const result = applyBlackouts(original, [
      { start: sheStart, end: sheStart + 3 },
      { start: priyaStart, end: priyaStart + 5 },
      { start: herStart, end: herStart + 3 },
    ]);

    expect(result).toBe(
      'Line 1:\t█████ worked in █████ lab.\nLine 2: █████ won 100% — great!\n',
    );
  });

  it('handles overlapping ranges without duplicating or dropping surrounding text', () => {
    const original = 'Hello Priya Patel!';
    const result = applyBlackouts(original, [
      { start: 6, end: 11 },
      { start: 6, end: 17 },
    ]);
    expect(result).toBe('Hello █████!');
  });

  it('uses the admin\'s own words for a span with a replacement', () => {
    const original = 'Priya finished her thesis early.';
    const result = applyBlackouts(original, [
      { start: 0, end: 5 },
      { start: 15, end: 18, replacement: 'their' },
    ]);
    expect(result).toBe('█████ finished their thesis early.');
  });

  it('falls back to █████ when a rewrite overlaps another span', () => {
    const original = 'Hello Priya Patel!';
    const result = applyBlackouts(original, [
      { start: 6, end: 11, replacement: 'the applicant' },
      { start: 6, end: 17 },
    ]);
    expect(result).toBe('Hello █████!');
  });

  it('returns original text unchanged when spans array is empty', () => {
    const original = 'Completely clean reference.';
    expect(applyBlackouts(original, [])).toBe(original);
  });
});
