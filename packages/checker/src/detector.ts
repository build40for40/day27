import { generateText, type LanguageModel } from 'ai';
import { z } from 'zod';
import { resolveModelInput } from './provider.js';
import type {
  BlackoutSpan,
  CheckReferenceInput,
  ModelConfig,
  RawAiSpan,
  ResolvedModel,
} from './types.js';

export const aiSpanSchema = z.object({
  quote: z
    .string()
    .min(1)
    .describe('Exact verbatim substring from the reference text to black out.'),
  contextBefore: z
    .string()
    .optional()
    .describe(
      'Short verbatim snippet (up to ~25 characters) immediately before the quote to disambiguate repeated words.',
    ),
  contextAfter: z
    .string()
    .optional()
    .describe(
      'Short verbatim snippet (up to ~25 characters) immediately after the quote to disambiguate repeated words.',
    ),
  kind: z
    .enum(['name', 'gendered'])
    .describe(
      'Use "name" for the applicant name/nickname/initials, or "gendered" for gendered pronouns, titles, or nouns referring to the applicant.',
    ),
  reason: z
    .string()
    .min(1)
    .describe('Short reason explaining why this span identifies the applicant.'),
});

export const aiResponseSchema = z.object({
  spans: z.array(aiSpanSchema),
});

export type AiResponsePayload = z.infer<typeof aiResponseSchema>;

export interface DetectAiSpansOptions {
  model?: LanguageModel | ResolvedModel | ModelConfig;
  abortSignal?: AbortSignal;
}

export const SYSTEM_PROMPT = `You are an anonymisation auditor for university PhD application references.

Your ONLY job is to identify exact verbatim spans in the reference letter that should be blacked out because they reveal:
1. The applicant's name, surname, nickname, or initials (kind: "name").
2. Gendered pronouns, honorifics, or gendered nouns referring to the APPLICANT (kind: "gendered"), such as: she, her, hers, herself, he, him, his, himself, Mr, Mr., Ms, Ms., Mrs, Mrs., Miss, man, woman, young man, young woman, gentleman, lady, female, male.

STRICT EXCLUSIONS — do NOT flag:
- The referee's own name, title, signature, or pronouns referring to the referee.
- Other people's names or gendered pronouns referring to supervisors, professors, PIs, or colleagues (for example, "in his group", "under her supervision", "Dr Smith's lab" when referring to someone other than the applicant).
- Gender-neutral words (they, them, their, the candidate, the applicant, student, researcher).
- Unrelated words that happen to contain the applicant's name as a substring (for example, "award" or "toward" when the applicant's surname is "Ward").
- Institutions, departments, labs, project names, or publications (out of scope).

OUTPUT RULES:
- NEVER rewrite or paraphrase the reference text.
- Every "quote" MUST be an exact, character-for-character substring of the reference text.
- Whenever a quote (such as "her", "his", "she", "he") appears more than once in the text, you MUST include verbatim "contextBefore" and "contextAfter" (10–25 characters) so the exact occurrence can be located unambiguously.
- If the reference is already clean, return { "spans": [] }.
- Respond with ONLY a valid JSON object matching this exact schema (no prose, no markdown fences):
  { "spans": [{ "quote": string, "contextBefore"?: string, "contextAfter"?: string, "kind": "name" | "gendered", "reason": string }] }`;

export function buildUserPrompt(input: CheckReferenceInput): string {
  const lines = [
    `Applicant first name: ${input.applicantFirstName}`,
    `Applicant last name: ${input.applicantLastName}`,
  ];
  if (input.aliases && input.aliases.length > 0) {
    lines.push(`Applicant aliases: ${input.aliases.join(', ')}`);
  }
  if (input.refereeName) {
    lines.push(`Referee name (do NOT flag): ${input.refereeName}`);
  }
  lines.push('', 'Reference text (verbatim):', '<<<', input.text, '>>>');
  return lines.join('\n');
}

function findAllOccurrences(text: string, needle: string, caseInsensitive = false): number[] {
  if (!needle) return [];
  const haystack = caseInsensitive ? text.toLowerCase() : text;
  const query = caseInsensitive ? needle.toLowerCase() : needle;
  const indices: number[] = [];

  let pos = 0;
  while (pos <= haystack.length - query.length) {
    const idx = haystack.indexOf(query, pos);
    if (idx === -1) break;
    indices.push(idx);
    pos = idx + 1;
  }
  return indices;
}

function commonSuffixLength(a: string, b: string): number {
  let i = a.length - 1;
  let j = b.length - 1;
  let count = 0;
  while (i >= 0 && j >= 0 && a[i] === b[j]) {
    count++;
    i--;
    j--;
  }
  return count;
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let count = 0;
  while (count < max && a[count] === b[count]) {
    count++;
  }
  return count;
}

function normalizeWs(value: string): string {
  return value.replace(/\s+/g, ' ');
}

function scoreContextMatch(
  text: string,
  start: number,
  end: number,
  contextBefore?: string,
  contextAfter?: string,
): number {
  let score = 0;

  if (contextBefore && contextBefore.length > 0) {
    const windowBefore = text.slice(Math.max(0, start - contextBefore.length - 8), start);
    if (windowBefore.endsWith(contextBefore)) {
      score += 100 + contextBefore.length * 2;
    } else if (normalizeWs(windowBefore).trimEnd().endsWith(normalizeWs(contextBefore).trim())) {
      score += 60 + contextBefore.length;
    } else {
      const suffixLen = commonSuffixLength(
        windowBefore.toLowerCase(),
        contextBefore.toLowerCase(),
      );
      score += suffixLen * 2;
    }
  }

  if (contextAfter && contextAfter.length > 0) {
    const windowAfter = text.slice(end, Math.min(text.length, end + contextAfter.length + 8));
    if (windowAfter.startsWith(contextAfter)) {
      score += 100 + contextAfter.length * 2;
    } else if (normalizeWs(windowAfter).trimStart().startsWith(normalizeWs(contextAfter).trim())) {
      score += 60 + contextAfter.length;
    } else {
      const prefixLen = commonPrefixLength(
        windowAfter.toLowerCase(),
        contextAfter.toLowerCase(),
      );
      score += prefixLen * 2;
    }
  }

  return score;
}

/**
 * Resolves a raw LLM quote (with optional contextBefore / contextAfter) to
 * exact 0-based UTF-16 [start, end) offsets in `text`.
 *
 * Returns null if the quote cannot be found verbatim in `text`.
 */
export function resolveQuoteToOffsets(
  text: string,
  rawSpan: RawAiSpan,
  usedRanges?: Set<string>,
): { start: number; end: number } | null {
  const quote = rawSpan.quote;
  if (!text || !quote) return null;

  let occurrences = findAllOccurrences(text, quote, false);
  if (occurrences.length === 0) {
    occurrences = findAllOccurrences(text, quote, true);
  }
  if (occurrences.length === 0) return null;

  const hasContext =
    Boolean(rawSpan.contextBefore?.length) || Boolean(rawSpan.contextAfter?.length);

  if (occurrences.length === 1) {
    const start = occurrences[0]!;
    const end = start + quote.length;
    return { start, end };
  }

  let bestStart = occurrences[0]!;
  let bestScore = -Infinity;

  for (const start of occurrences) {
    const end = start + quote.length;
    const rangeKey = `${start}:${end}`;
    const alreadyUsed = usedRanges?.has(rangeKey) ?? false;

    let score = hasContext
      ? scoreContextMatch(text, start, end, rawSpan.contextBefore, rawSpan.contextAfter)
      : 0;

    // Strongly prefer an unclaimed occurrence when disambiguating duplicates
    if (!alreadyUsed) {
      score += 25;
    } else {
      score -= 1000;
    }

    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }

  return { start: bestStart, end: bestStart + quote.length };
}

/**
 * Resolves an array of raw LLM spans into `BlackoutSpan[]` with exact offsets.
 */
export function resolveRawAiSpans(
  text: string,
  rawSpans: ReadonlyArray<RawAiSpan>,
): BlackoutSpan[] {
  const resolved: BlackoutSpan[] = [];
  const usedRanges = new Set<string>();

  for (const raw of rawSpans) {
    const offsets = resolveQuoteToOffsets(text, raw, usedRanges);
    if (!offsets) continue;

    const rangeKey = `${offsets.start}:${offsets.end}`;
    if (usedRanges.has(rangeKey)) continue;
    usedRanges.add(rangeKey);

    resolved.push({
      id: `ai-${offsets.start}-${offsets.end}`,
      start: offsets.start,
      end: offsets.end,
      text: text.slice(offsets.start, offsets.end),
      kind: raw.kind,
      source: 'ai',
      reason: raw.reason,
    });
  }

  resolved.sort((a, b) => a.start - b.start || a.end - b.end);
  return resolved;
}

/**
 * Patterns that indicate a gendered pronoun refers to a supervisor/colleague
 * rather than the applicant (used by deterministic mock mode).
 */
const SUPERVISOR_CONTEXT_PATTERNS: RegExp[] = [
  /\bin\s+(?:his|her)\s+(?:research\s+)?(?:group|lab|laboratory|team|department)\b/i,
  /\bunder\s+(?:his|her)\s+(?:supervision|guidance|mentorship|direction)\b/i,
  /\bwith\s+(?:his|her)\s+(?:group|lab|laboratory|team)\b/i,
  /\bjoined\s+(?:his|her)\s+(?:group|lab|laboratory|team)\b/i,
];

const MOCK_GENDERED_REGEX =
  /(?<![\p{L}\p{N}_])(young\s+(?:man|woman)|she|her|hers|herself|he|him|his|himself|Mr\.?|Mrs\.?|Ms\.?|Miss|woman|man|gentleman|lady|female|male)(?![\p{L}\p{N}_])/giu;

/**
 * Deterministic offline detector used when `AI_PROVIDER=mock`.
 * Finds gendered pronouns/nouns referring to the applicant while skipping
 * common supervisor-context phrases ("in his group", "under her supervision").
 */
export function detectMockSpans(
  text: string,
  _input?: Pick<CheckReferenceInput, 'applicantFirstName' | 'applicantLastName' | 'refereeName'>,
): BlackoutSpan[] {
  if (!text) return [];

  // Precompute excluded ranges for obvious supervisor-context phrases
  const excludedRanges: Array<{ start: number; end: number }> = [];
  for (const pattern of SUPERVISOR_CONTEXT_PATTERNS) {
    const globalPattern = new RegExp(pattern.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = globalPattern.exec(text)) !== null) {
      excludedRanges.push({ start: m.index, end: m.index + m[0].length });
    }
  }

  const spans: BlackoutSpan[] = [];
  const regex = new RegExp(MOCK_GENDERED_REGEX.source, MOCK_GENDERED_REGEX.flags);

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const matched = match[1];
    if (!matched) continue;

    const start = match.index;
    const end = start + matched.length;

    const inExcluded = excludedRanges.some(
      (range) => start >= range.start && end <= range.end,
    );
    if (inExcluded) continue;

    spans.push({
      id: `ai-${start}-${end}`,
      start,
      end,
      text: text.slice(start, end),
      kind: 'gendered',
      source: 'ai',
      reason: `Gendered wording referring to applicant ("${matched}") [mock]`,
    });
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return spans;
}

function parseAiResponseJson(rawText: string): AiResponsePayload {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  const jsonSlice =
    firstBrace !== -1 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;
  const parsed: unknown = JSON.parse(jsonSlice);
  return aiResponseSchema.parse(parsed);
}

/**
 * Runs LLM structured-output detection via Vercel AI SDK `generateText` + Zod validation
 * (or deterministic mock detection when configured with provider `'mock'`).
 */
export async function detectAiSpans(
  input: CheckReferenceInput,
  options: DetectAiSpansOptions = {},
): Promise<BlackoutSpan[]> {
  if (!input.text.trim()) return [];

  const resolvedModel = resolveModelInput(options.model);

  if (resolvedModel.provider === 'mock' || !resolvedModel.languageModel) {
    return detectMockSpans(input.text, input);
  }

  const { text } = await generateText({
    model: resolvedModel.languageModel,
    system: SYSTEM_PROMPT,
    prompt: buildUserPrompt(input),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });

  const payload = parseAiResponseJson(text);
  return resolveRawAiSpans(input.text, payload.spans);
}
