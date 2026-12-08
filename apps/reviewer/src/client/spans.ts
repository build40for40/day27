import type { BlackoutSpan, ReviewItem, WorkingSpan } from './types';

export const BLACKOUT_TOKEN = '█████';

export function sortSpans<T extends { start: number; end: number }>(spans: T[]): T[] {
  return [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
}

export function toWorkingSpans(item: ReviewItem): WorkingSpan[] {
  const defaultDecision = item.status === 'approved' ? 'accepted' : 'pending';
  return sortSpans(item.spans).map((span: BlackoutSpan) => ({
    ...span,
    decision: defaultDecision,
  }));
}

export interface TextSegment {
  kind: 'plain' | 'span';
  start: number;
  end: number;
  text: string;
  span?: WorkingSpan;
}

/**
 * Splits originalText into non-overlapping sequential segments for rendering.
 * If two spans overlap, the earlier/longer span owns the overlapping region so
 * every character in originalText is rendered exactly once with accurate offsets.
 */
export function buildSegments(
  originalText: string,
  spans: WorkingSpan[],
): TextSegment[] {
  const ordered = sortSpans(spans).filter(
    (s) => s.start >= 0 && s.end > s.start && s.end <= originalText.length,
  );

  const segments: TextSegment[] = [];
  let cursor = 0;

  for (const span of ordered) {
    if (span.end <= cursor) {
      continue;
    }

    const effectiveStart = Math.max(span.start, cursor);
    if (effectiveStart > cursor) {
      segments.push({
        kind: 'plain',
        start: cursor,
        end: effectiveStart,
        text: originalText.slice(cursor, effectiveStart),
      });
    }

    segments.push({
      kind: 'span',
      start: effectiveStart,
      end: span.end,
      text: originalText.slice(effectiveStart, span.end),
      span,
    });
    cursor = span.end;
  }

  if (cursor < originalText.length) {
    segments.push({
      kind: 'plain',
      start: cursor,
      end: originalText.length,
      text: originalText.slice(cursor),
    });
  }

  return segments;
}

export interface MergedInterval {
  start: number;
  end: number;
  /** The admin's own words, kept only when no other accepted span overlaps. */
  replacement?: string;
}

export function mergeAcceptedIntervals(
  originalText: string,
  spans: WorkingSpan[],
): MergedInterval[] {
  const accepted = sortSpans(
    spans.filter(
      (s) =>
        s.decision === 'accepted' &&
        s.start >= 0 &&
        s.end > s.start &&
        s.end <= originalText.length,
    ),
  );

  const merged: MergedInterval[] = [];
  for (const span of accepted) {
    const prev = merged[merged.length - 1];
    if (prev && span.start < prev.end) {
      // Overlaps merge into one blackout, matching the server.
      prev.end = Math.max(prev.end, span.end);
      delete prev.replacement;
    } else {
      merged.push(
        span.replacement !== undefined
          ? { start: span.start, end: span.end, replacement: span.replacement }
          : { start: span.start, end: span.end },
      );
    }
  }
  return merged;
}

/**
 * Deterministically replaces all accepted spans with BLACKOUT_TOKEN (█████),
 * or with the admin's own words for a rewritten span.
 * Nothing outside accepted spans is altered.
 */
export function applyBlackouts(
  originalText: string,
  spans: WorkingSpan[],
): string {
  const intervals = mergeAcceptedIntervals(originalText, spans);
  if (intervals.length === 0) {
    return originalText;
  }

  let result = '';
  let cursor = 0;
  for (const interval of intervals) {
    if (interval.start > cursor) {
      result += originalText.slice(cursor, interval.start);
    }
    result += interval.replacement ?? BLACKOUT_TOKEN;
    cursor = interval.end;
  }
  if (cursor < originalText.length) {
    result += originalText.slice(cursor);
  }
  return result;
}

export interface PreviewSegment {
  kind: 'plain' | 'blackout' | 'rewrite';
  text: string;
}

export function buildPreviewSegments(
  originalText: string,
  spans: WorkingSpan[],
): PreviewSegment[] {
  const intervals = mergeAcceptedIntervals(originalText, spans);
  if (intervals.length === 0) {
    return [{ kind: 'plain', text: originalText }];
  }

  const segments: PreviewSegment[] = [];
  let cursor = 0;
  for (const interval of intervals) {
    if (interval.start > cursor) {
      segments.push({
        kind: 'plain',
        text: originalText.slice(cursor, interval.start),
      });
    }
    segments.push(
      interval.replacement !== undefined
        ? { kind: 'rewrite', text: interval.replacement }
        : { kind: 'blackout', text: BLACKOUT_TOKEN },
    );
    cursor = interval.end;
  }
  if (cursor < originalText.length) {
    segments.push({
      kind: 'plain',
      text: originalText.slice(cursor),
    });
  }
  return segments;
}

/**
 * Finds the occurrence of `needle` in `originalText` closest to `preferredStart`.
 * Returns null if `needle` is empty or not found in `originalText`.
 */
export function findNearestOccurrence(
  originalText: string,
  needle: string,
  preferredStart: number,
): { start: number; end: number } | null {
  if (!needle) {
    return null;
  }

  let bestStart = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let searchFrom = 0;

  while (searchFrom <= originalText.length - needle.length) {
    const idx = originalText.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const distance = Math.abs(idx - preferredStart);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestStart = idx;
    }
    searchFrom = idx + 1;
  }

  if (bestStart === -1) {
    return null;
  }
  return { start: bestStart, end: bestStart + needle.length };
}

export function createManualSpanId(): string {
  return `manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const NEUTRAL_WORDS: Record<string, string> = {
  he: 'they',
  she: 'they',
  him: 'them',
  her: 'their',
  his: 'their',
  hers: 'theirs',
  himself: 'themselves',
  herself: 'themselves',
  "he's": "they're",
  "she's": "they're",
  man: 'person',
  woman: 'person',
  boy: 'student',
  girl: 'student',
  gentleman: 'person',
  lady: 'person',
};

/**
 * A starting point for the pencil: a gender-neutral word for a pronoun, or
 * "the applicant" for a name. The admin always edits it before it's used.
 */
export function suggestReplacement(span: Pick<WorkingSpan, 'text' | 'kind'>): string {
  const word = span.text.trim();
  const neutral = NEUTRAL_WORDS[word.toLowerCase()];
  if (neutral) {
    return /^[A-Z]/.test(word) ? neutral[0]!.toUpperCase() + neutral.slice(1) : neutral;
  }
  if (span.kind === 'name') {
    return /'s$|’s$/.test(word) ? "the applicant's" : 'the applicant';
  }
  return word;
}

/** True when a gender-neutral word is known for this text. */
export function hasNeutralWord(text: string): boolean {
  return NEUTRAL_WORDS[text.trim().toLowerCase()] !== undefined;
}
