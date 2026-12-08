import { ApplyTaskStatus, ApplyTaskType, type ApplyTask } from '@day27/apply';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REFERENCE_FIELD_IDS,
  extractCompletedReferences,
} from './extract.js';

// The shape `GET /api/applications/{id}/tasks/` returns for a real UELA
// application: the recommendation task with empty `data`, then an untyped
// entry with the same id holding each referee's answers. All values are fake.
const realShapeTasks = [
  { id: 2073826, type: ApplyTaskType.FORM, status: ApplyTaskStatus.COMPLETED, data: { q: 'Form text' } },
  { id: 2074628, type: ApplyTaskType.RECOMMENDATION, status: ApplyTaskStatus.COMPLETED, data: {} },
  {
    id: 2074628,
    name: 'Fake Referee',
    recommendations: [
      {
        id: 41,
        type: 7,
        status: ApplyTaskStatus.COMPLETED,
        updated_at: '2026-12-01T10:00:00',
        data: {
          LpxyylHRTF: { label: 'Your name', response: 'Dr Fake Referee' },
          bxLHS9Lqvm: { label: 'Your email address', response: 'referee@example.com' },
          PAtarSSC82: { label: 'How long have you known the applicant?', response: '3 years' },
          OTyPbJnihC: { label: 'Comment on the applicant', response: 'Alex Example is excellent. She leads.' },
        },
      },
      {
        id: 42,
        type: 7,
        status: ApplyTaskStatus.IN_PROGRESS,
        data: { OTyPbJnihC: { label: 'Comment on the applicant', response: 'Draft about Alex.' } },
      },
      {
        id: 43,
        type: 7,
        status: ApplyTaskStatus.COMPLETED,
        completed_at: '2026-12-02T09:00:00',
        data: { OTyPbJnihC: { label: 'Comment on the applicant', response: 'A clean reference.' } },
      },
    ],
  },
] as unknown as ApplyTask[];

describe('extractCompletedReferences', () => {
  it('reads completed referees from the recommendations entry, reference field only', () => {
    const refs = extractCompletedReferences(realShapeTasks);
    expect(refs).toEqual([
      {
        taskId: 2074628,
        recommendationId: 41,
        questionId: 'OTyPbJnihC',
        text: 'Alex Example is excellent. She leads.',
        shape: 'response-object',
        updatedAt: '2026-12-01T10:00:00',
        refereeName: 'Dr Fake Referee',
        rawData: (realShapeTasks[2]!.recommendations![0]!.data),
      },
      expect.objectContaining({
        taskId: 2074628,
        recommendationId: 43,
        text: 'A clean reference.',
        updatedAt: '2026-12-02T09:00:00',
      }),
    ]);
  });

  it('never returns the referee name, email or other answers', () => {
    const texts = extractCompletedReferences(realShapeTasks).map((r) => r.text);
    expect(texts).not.toContain('Dr Fake Referee');
    expect(texts).not.toContain('referee@example.com');
    expect(texts).not.toContain('3 years');
    expect(texts).not.toContain('Form text');
  });

  it('reads the Test program reference field by default', () => {
    expect(DEFAULT_REFERENCE_FIELD_IDS).toContain('DTH7sv69Iu');
    const refs = extractCompletedReferences([
      {
        id: 2023267,
        recommendations: [
          { id: 7, status: ApplyTaskStatus.COMPLETED, data: { DTH7sv69Iu: { response: 'Test reference.' }, maafAaoyuk: { response: '2 years' } } },
        ],
      },
    ] as unknown as ApplyTask[]);
    expect(refs.map((r) => [r.questionId, r.text])).toEqual([['DTH7sv69Iu', 'Test reference.']]);
  });

  it('still reads a completed type 7 task with its own data, filtered to the reference field', () => {
    const refs = extractCompletedReferences(
      [
        {
          id: 5,
          type: ApplyTaskType.RECOMMENDATION,
          status: ApplyTaskStatus.COMPLETED,
          data: { ref_q1: 'Letter text', referee_email: 'x@example.com' },
        },
      ],
      ['ref_q1'],
    );
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ taskId: 5, questionId: 'ref_q1', text: 'Letter text', shape: 'string' });
    expect(refs[0]!.recommendationId).toBeUndefined();
  });
});
