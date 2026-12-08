import type { ApplicantInfo, BlackoutSpan } from './types.js';

/**
 * Common surname particles that should not be matched standalone when splitting
 * multi-part surnames (e.g. "van der Berg" should match "van der Berg" and "Berg",
 * not every standalone "van" or "der").
 */
const IGNORED_STANDALONE_PARTICLES = new Set([
  'al',
  'el',
  'da',
  'de',
  'del',
  'della',
  'der',
  'di',
  'du',
  'la',
  'le',
  'van',
  'von',
  'ben',
  'bin',
  'ibn',
  'mac',
  'mc',
  'st',
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface CandidateTerm {
  pattern: string;
  label: string;
  sortLength: number;
}

function normalizeName(value: string | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ');
}

function buildCandidates(applicant: ApplicantInfo): CandidateTerm[] {
  const firstName = normalizeName(applicant.firstName);
  const lastName = normalizeName(applicant.lastName);
  const aliases = (applicant.aliases ?? []).map(normalizeName).filter(Boolean);

  const seen = new Set<string>();
  const candidates: CandidateTerm[] = [];

  const addCandidate = (raw: string, label: string) => {
    const cleaned = normalizeName(raw);
    if (cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    // Allow flexible whitespace between multi-word names (e.g. newlines or double spaces)
    const parts = cleaned.split(/\s+/).map(escapeRegex);
    const pattern = parts.join('\\s+');
    candidates.push({
      pattern,
      label,
      sortLength: cleaned.length,
    });
  };

  // Full name first (highest priority, longest match)
  if (firstName && lastName) {
    addCandidate(`${firstName} ${lastName}`, 'Exact match for applicant full name');
  }

  // Whole first name and whole last name (including hyphenated/multi-part)
  if (firstName) {
    addCandidate(firstName, 'Exact match for applicant first name');
  }
  if (lastName) {
    addCandidate(lastName, 'Exact match for applicant surname');
  }

  // Explicit aliases / nicknames
  for (const alias of aliases) {
    addCandidate(alias, 'Exact match for applicant alias');
  }

  // Individual parts of hyphenated or multi-word first/last names
  const addSubParts = (full: string, partLabel: string) => {
    const tokens = full.split(/[\s-]+/).map((t) => t.trim()).filter(Boolean);
    if (tokens.length <= 1) return;
    for (const token of tokens) {
      // Strip leading/trailing apostrophes when checking particle/length
      const stripped = token.replace(/^['\u2019]+|['\u2019]+$/g, '');
      if (stripped.length < 2) continue;
      if (IGNORED_STANDALONE_PARTICLES.has(stripped.toLowerCase())) continue;
      addCandidate(token, partLabel);
    }
  };

  if (firstName) {
    addSubParts(firstName, 'Exact match for part of applicant first name');
  }
  if (lastName) {
    addSubParts(lastName, 'Exact match for part of applicant surname');
  }

  // Longest candidates first so "Priya Patel" wins over "Priya" and "Patel"
  candidates.sort((a, b) => b.sortLength - a.sortLength);
  return candidates;
}

/**
 * Deterministic, Unicode-boundary-aware search for the applicant's first name,
 * last name, full name, hyphenated parts, aliases, and possessives ('s / ’s).
 *
 * Does NOT match names embedded inside longer unrelated words
 * (e.g. "Ward" inside "award" or "toward", "Lin" inside "linear").
 */
export function findExactNameSpans(
  text: string,
  applicant: ApplicantInfo,
): BlackoutSpan[] {
  if (!text) return [];

  const candidates = buildCandidates(applicant);
  if (candidates.length === 0) return [];

  const spans: BlackoutSpan[] = [];

  for (const candidate of candidates) {
    // Unicode letter/number/underscore lookbehind & lookahead ensures
    // strict word boundaries without failing on accents or punctuation.
    const regex = new RegExp(
      `(?<![\\p{L}\\p{N}_])(${candidate.pattern}(?:['\\u2019]s)?)(?![\\p{L}\\p{N}_])`,
      'giu',
    );

    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const matchedText = match[1];
      if (!matchedText) continue;

      const start = match.index;
      const end = start + matchedText.length;

      // Skip if this occurrence overlaps an already-matched longer span
      const overlapsExisting = spans.some(
        (existing) => start < existing.end && end > existing.start,
      );
      if (overlapsExisting) continue;

      spans.push({
        id: `exact-${start}-${end}`,
        start,
        end,
        text: text.slice(start, end),
        kind: 'name',
        source: 'exact-name',
        reason: candidate.label,
      });
    }
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return spans;
}
