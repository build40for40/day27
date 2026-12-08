import { describe, expect, it } from 'vitest';
import { findExactNameSpans } from './exact-name.js';

describe('findExactNameSpans', () => {
  it('matches full name, first name, last name, and possessives (ASCII and curly)', () => {
    const text =
      "I strongly recommend Priya Patel for the PhD programme. Priya's lab work is outstanding, and Patel\u2019s dissertation won the department prize. Priya collaborated well.";

    const spans = findExactNameSpans(text, {
      firstName: 'Priya',
      lastName: 'Patel',
    });

    expect(spans.map((s) => s.text)).toEqual([
      'Priya Patel',
      "Priya's",
      'Patel\u2019s',
      'Priya',
    ]);

    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.text);
      expect(span.kind).toBe('name');
      expect(span.source).toBe('exact-name');
    }
  });

  it('does NOT match names embedded inside longer unrelated words (Ward/award, Lin/linear)', () => {
    const wardText =
      'The candidate won an award for moving the project forward toward clinical impact. Ward presented the findings clearly.';
    const wardSpans = findExactNameSpans(wardText, {
      firstName: 'Alex',
      lastName: 'Ward',
    });
    expect(wardSpans.map((s) => s.text)).toEqual(['Ward']);
    expect(wardText.slice(wardSpans[0]!.start, wardSpans[0]!.end)).toBe('Ward');

    const linText =
      'They built a non-linear pipeline and an online clinic tool. Lin also mentored two interns.';
    const linSpans = findExactNameSpans(linText, {
      firstName: 'Mei',
      lastName: 'Lin',
    });
    expect(linSpans.map((s) => s.text)).toEqual(['Lin']);
  });

  it('handles hyphenated and multi-part surnames while ignoring standalone particles', () => {
    const text =
      'Nadia Al-Mansoor led the simulation. Later, Mansoor presented at the workshop. Meanwhile, van der Berg and Al were not mentioned as names.';
    const spans = findExactNameSpans(text, {
      firstName: 'Nadia',
      lastName: 'Al-Mansoor',
    });

    expect(spans.map((s) => s.text)).toEqual(['Nadia Al-Mansoor', 'Mansoor']);
  });

  it('handles multi-word surnames like van der Berg without flagging standalone particles', () => {
    const text =
      'The van arrived early. However, Lukas van der Berg and Berg completed the analysis.';
    const spans = findExactNameSpans(text, {
      firstName: 'Lukas',
      lastName: 'van der Berg',
    });

    expect(spans.map((s) => s.text)).toEqual(['Lukas van der Berg', 'Berg']);
  });

  it('handles accented Unicode names and punctuation boundaries', () => {
    const text = '(José Müller), known to colleagues as "José", wrote clean code.';
    const spans = findExactNameSpans(text, {
      firstName: 'José',
      lastName: 'Müller',
    });

    expect(spans.map((s) => s.text)).toEqual(['José Müller', 'José']);
    for (const s of spans) {
      expect(text.slice(s.start, s.end)).toBe(s.text);
    }
  });

  it('supports optional aliases', () => {
    const text = 'Everyone in the lab calls the candidate Sam, and Sam’s code is solid.';
    const spans = findExactNameSpans(text, {
      firstName: 'Samantha',
      lastName: 'Okafor',
      aliases: ['Sam'],
    });
    expect(spans.map((s) => s.text)).toEqual(['Sam', 'Sam’s']);
  });

  it('returns empty array for clean text', () => {
    const text = 'The applicant demonstrated exceptional rigour throughout the project.';
    expect(
      findExactNameSpans(text, { firstName: 'Priya', lastName: 'Patel' }),
    ).toEqual([]);
  });
});
