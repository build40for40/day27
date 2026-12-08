import type { ApplyNote } from './types.js';

export const AUDIT_NOTE_MARKER = '[DAY27-ANON-CHECK v1]';

/** `reopened` undoes an earlier approved or clear note, so the next scan checks it again. */
export type AuditNoteStatus = 'approved' | 'clear' | 'reopened';

export interface AuditNoteMetadata {
  taskId: number;
  /** The referee's submission id, when the text came from `recommendations[]`. */
  recommendationId?: number;
  questionId: string;
  taskUpdatedAt: string;
  status: AuditNoteStatus;
  approvedBy: string;
  approvedAt: string;
  blackoutCount: number;
}

export interface FormatAuditNoteInput {
  metadata: AuditNoteMetadata;
  summary: string;
  originalText: string;
}

export interface ParsedAuditNote {
  version: 1;
  metadata: AuditNoteMetadata;
  summary: string;
  originalText: string;
}

const SUMMARY_PREFIX = 'Summary of blackouts:';
const ORIGINAL_TEXT_HEADER = 'Original text:';

export function formatAuditNote(input: FormatAuditNoteInput): string {
  const { metadata, summary, originalText } = input;
  const summaryLine = summary.trim().length > 0
    ? `${SUMMARY_PREFIX} ${summary.trim()}`
    : `${SUMMARY_PREFIX} None`;

  return [
    AUDIT_NOTE_MARKER,
    JSON.stringify(metadata),
    '---',
    summaryLine,
    '---',
    ORIGINAL_TEXT_HEADER,
    originalText,
  ].join('\n');
}

function isValidMetadata(value: unknown): value is AuditNoteMetadata {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.taskId === 'number' &&
    Number.isFinite(obj.taskId) &&
    (obj.recommendationId === undefined ||
      (typeof obj.recommendationId === 'number' &&
        Number.isFinite(obj.recommendationId))) &&
    typeof obj.questionId === 'string' &&
    typeof obj.taskUpdatedAt === 'string' &&
    (obj.status === 'approved' || obj.status === 'clear' || obj.status === 'reopened') &&
    typeof obj.approvedBy === 'string' &&
    typeof obj.approvedAt === 'string' &&
    typeof obj.blackoutCount === 'number' &&
    Number.isFinite(obj.blackoutCount)
  );
}

/**
 * Parses a private note created by `formatAuditNote`.
 * Returns `null` if the note is not a Day 27 audit note or has malformed JSON metadata.
 */
export function parseAuditNote(content: string): ParsedAuditNote | null {
  if (!content) {
    return null;
  }

  const normalized = content.replace(/\r\n/g, '\n');
  const trimmedStart = normalized.trimStart();
  if (!trimmedStart.startsWith(`${AUDIT_NOTE_MARKER}\n`)) {
    return null;
  }

  const afterMarker = trimmedStart.slice(AUDIT_NOTE_MARKER.length + 1);
  const firstNewline = afterMarker.indexOf('\n');
  const jsonLine = firstNewline === -1 ? afterMarker : afterMarker.slice(0, firstNewline);
  const rest = firstNewline === -1 ? '' : afterMarker.slice(firstNewline + 1);

  let parsedMeta: unknown;
  try {
    parsedMeta = JSON.parse(jsonLine);
  } catch {
    return null;
  }

  if (!isValidMetadata(parsedMeta)) {
    return null;
  }

  let summary = '';
  let originalText = '';

  if (rest.startsWith('---\n')) {
    const afterFirstSep = rest.slice(4);
    const secondSepIndex = afterFirstSep.indexOf('\n---\n');
    if (secondSepIndex !== -1) {
      const rawSummary = afterFirstSep.slice(0, secondSepIndex).trim();
      summary = rawSummary.startsWith(SUMMARY_PREFIX)
        ? rawSummary.slice(SUMMARY_PREFIX.length).trim()
        : rawSummary;

      const afterSecondSep = afterFirstSep.slice(secondSepIndex + 5);
      if (afterSecondSep.startsWith(`${ORIGINAL_TEXT_HEADER}\n`)) {
        originalText = afterSecondSep.slice(ORIGINAL_TEXT_HEADER.length + 1);
      } else if (afterSecondSep === ORIGINAL_TEXT_HEADER) {
        originalText = '';
      } else {
        originalText = afterSecondSep;
      }
    }
  }

  return {
    version: 1,
    metadata: parsedMeta,
    summary,
    originalText,
  };
}

/**
 * Returns true if the application's notes already contain a Day 27 audit note
 * for `(taskId, questionId, recommendationId)` whose `taskUpdatedAt` is at least as
 * recent as `taskUpdatedAt`. Both referees share one task id, so the
 * recommendation id tells them apart.
 */
export function isTaskAlreadyChecked(
  notes: readonly Pick<ApplyNote, 'content'>[],
  taskId: number,
  questionId: string,
  taskUpdatedAt?: string,
  recommendationId?: number,
): boolean {
  const matching = notes
    .map((n) => parseAuditNote(n.content))
    .filter(
      (parsed): parsed is ParsedAuditNote =>
        parsed !== null &&
        parsed.metadata.taskId === taskId &&
        parsed.metadata.questionId === questionId &&
        parsed.metadata.recommendationId === recommendationId,
    );

  if (matching.length === 0) {
    return false;
  }

  // The admin reopened it after their last decision: check it again
  const latest = matching.reduce((a, b) =>
    Date.parse(b.metadata.approvedAt) >= Date.parse(a.metadata.approvedAt) ? b : a,
  );
  if (latest.metadata.status === 'reopened') {
    return false;
  }

  if (!taskUpdatedAt) {
    return true;
  }

  const taskTime = Date.parse(taskUpdatedAt);

  return matching.some((note) => {
    if (note.metadata.taskUpdatedAt === taskUpdatedAt) {
      return true;
    }
    const noteTime = Date.parse(note.metadata.taskUpdatedAt);
    if (!Number.isNaN(taskTime) && !Number.isNaN(noteTime)) {
      return noteTime >= taskTime;
    }
    return false;
  });
}
