import { BLACKOUT_TOKEN, type BlackoutSpan, type SpanRange } from './types.js';

/**
 * Deduplicates and merges overlapping BlackoutSpans.
 *
 * Rules:
 * - Identical (start, end) spans deduplicate, preferring source === 'exact-name'.
 * - Overlapping spans merge into [min(start), max(end)] preserving exact text.
 * - Returned spans are sorted by start ascending and strictly non-overlapping.
 */
export function mergeSpans(spans: ReadonlyArray<BlackoutSpan>): BlackoutSpan[] {
  const valid = spans
    .filter((s) => Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start)
    .map((s) => ({ ...s }));

  if (valid.length === 0) return [];

  // Sort by start ascending, then end descending, then exact-name before ai
  valid.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return b.end - a.end;
    if (a.source === b.source) return 0;
    return a.source === 'exact-name' ? -1 : 1;
  });

  const merged: BlackoutSpan[] = [];

  for (const next of valid) {
    const current = merged[merged.length - 1];
    if (!current) {
      merged.push(next);
      continue;
    }

    // Identical range: keep current (which already prefers 'exact-name' via sort)
    if (next.start === current.start && next.end === current.end) {
      if (current.source !== 'exact-name' && next.source === 'exact-name') {
        merged[merged.length - 1] = next;
      }
      continue;
    }

    // Strictly non-overlapping
    if (next.start >= current.end) {
      merged.push(next);
      continue;
    }

    // Overlapping spans: merge ranges and reconstruct exact combined substring
    const mergedEnd = Math.max(current.end, next.end);
    const mergedText =
      next.end <= current.end
        ? current.text
        : current.text + next.text.slice(current.end - next.start);

    const mergedKind =
      current.kind === 'name' || next.kind === 'name' ? 'name' : 'gendered';

    // Prefer 'exact-name' when exact-name covers the merged span or both are exact-name
    const mergedSource =
      current.source === 'exact-name' && next.end <= current.end
        ? 'exact-name'
        : current.source === 'exact-name' && next.source === 'exact-name'
          ? 'exact-name'
          : 'ai';

    const mergedReason =
      current.reason === next.reason
        ? current.reason
        : next.end <= current.end
          ? current.reason
          : `${current.reason}; ${next.reason}`;

    merged[merged.length - 1] = {
      id: `${mergedSource === 'exact-name' ? 'exact' : 'merged'}-${current.start}-${mergedEnd}`,
      start: current.start,
      end: mergedEnd,
      text: mergedText,
      kind: mergedKind,
      source: mergedSource,
      reason: mergedReason,
    };
  }

  return merged;
}

/**
 * Deterministically replaces each accepted span in `text` with `█████`
 * (5 U+2588 full-block characters) without altering a single other character.
 * A span with a `replacement` gets the admin's own words instead, unless it
 * overlaps another span, when it falls back to `█████` so nothing leaks.
 */
export function applyBlackouts(
  text: string,
  spans: ReadonlyArray<SpanRange>,
): string {
  if (!text || spans.length === 0) return text;

  // Filter and clamp valid ranges
  const ranges: SpanRange[] = [];
  for (const span of spans) {
    if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) continue;
    const start = Math.max(0, Math.min(text.length, span.start));
    const end = Math.max(0, Math.min(text.length, span.end));
    if (end > start) {
      ranges.push(
        typeof span.replacement === 'string'
          ? { start, end, replacement: span.replacement }
          : { start, end },
      );
    }
  }

  if (ranges.length === 0) return text;

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);

  // Collapse any overlapping ranges so we never corrupt or duplicate text
  const collapsed: SpanRange[] = [];
  for (const range of ranges) {
    const prev = collapsed[collapsed.length - 1];
    if (!prev || range.start >= prev.end) {
      collapsed.push({ ...range });
    } else {
      // Overlapping ranges merge into one blackout: a rewrite can't safely
      // cover only part of the merged range.
      prev.end = Math.max(prev.end, range.end);
      delete prev.replacement;
    }
  }

  let output = '';
  let cursor = 0;
  for (const range of collapsed) {
    output += text.slice(cursor, range.start);
    output += range.replacement ?? BLACKOUT_TOKEN;
    cursor = range.end;
  }
  output += text.slice(cursor);

  return output;
}
