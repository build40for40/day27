import { describe, expect, it } from 'vitest';
import {
  AUDIT_NOTE_MARKER,
  formatAuditNote,
  isTaskAlreadyChecked,
  parseAuditNote,
  type AuditNoteMetadata,
} from './audit-note.js';

describe('audit note helpers', () => {
  const sampleMetadata: AuditNoteMetadata = {
    taskId: 123,
    questionId: 'q1',
    taskUpdatedAt: '2026-12-08T12:00:00Z',
    status: 'approved',
    approvedBy: 'Admin',
    approvedAt: '2026-12-08T12:05:00Z',
    blackoutCount: 2,
  };

  it('formats and round-trips a Day 27 audit note', () => {
    const originalText = [
      'Alex showed strong initiative in the lab.',
      '---',
      'She led two independent experiments.',
    ].join('\n');

    const formatted = formatAuditNote({
      metadata: sampleMetadata,
      summary: 'Blacked out 1 name and 1 gendered pronoun.',
      originalText,
    });

    expect(formatted.startsWith(`${AUDIT_NOTE_MARKER}\n`)).toBe(true);
    expect(formatted).toContain(JSON.stringify(sampleMetadata));

    const parsed = parseAuditNote(formatted);
    expect(parsed).toEqual({
      version: 1,
      metadata: sampleMetadata,
      summary: 'Blacked out 1 name and 1 gendered pronoun.',
      originalText,
    });
  });

  it('returns null for non-audit notes or malformed metadata', () => {
    expect(parseAuditNote('Regular admin note about the application.')).toBeNull();
    expect(parseAuditNote(`${AUDIT_NOTE_MARKER}\nnot-json`)).toBeNull();
    expect(parseAuditNote(`${AUDIT_NOTE_MARKER}\n{"taskId":"wrong"}`)).toBeNull();
  });

  it('determines whether a task is already checked based on task.updated_at', () => {
    const noteContent = formatAuditNote({
      metadata: sampleMetadata,
      summary: 'Checked',
      originalText: 'Original reference text.',
    });

    const notes = [{ content: 'Unrelated note' }, { content: noteContent }];

    // Same updated_at -> already checked
    expect(isTaskAlreadyChecked(notes, 123, 'q1', '2026-12-08T12:00:00Z')).toBe(true);
    // Older updated_at -> already checked
    expect(isTaskAlreadyChecked(notes, 123, 'q1', '2026-12-08T11:30:00Z')).toBe(true);
    // Newer updated_at -> must re-check
    expect(isTaskAlreadyChecked(notes, 123, 'q1', '2026-12-08T12:30:00Z')).toBe(false);
    // Different questionId or taskId -> not checked
    expect(isTaskAlreadyChecked(notes, 123, 'q2', '2026-12-08T12:00:00Z')).toBe(false);
    expect(isTaskAlreadyChecked(notes, 999, 'q1', '2026-12-08T12:00:00Z')).toBe(false);
  });

  it('tells the two referees on one task apart by recommendation id', () => {
    const notes = [
      {
        content: formatAuditNote({
          metadata: { ...sampleMetadata, recommendationId: 41 },
          summary: 'Done',
          originalText: 'First referee.',
        }),
      },
    ];
    const at = sampleMetadata.taskUpdatedAt;
    expect(isTaskAlreadyChecked(notes, 123, 'q1', at, 41)).toBe(true);
    expect(isTaskAlreadyChecked(notes, 123, 'q1', at, 42)).toBe(false);
    expect(isTaskAlreadyChecked(notes, 123, 'q1', at)).toBe(false);
    expect(parseAuditNote(notes[0]!.content)?.metadata.recommendationId).toBe(41);
  });
});
