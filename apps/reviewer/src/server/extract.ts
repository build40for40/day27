import {
  ApplyTaskStatus,
  ApplyTaskType,
  type ApplyApplication,
  type ApplyRecommender,
  type ApplyTask,
  type ApplyUser,
} from '@day27/apply';

/**
 * Question ids of the reference letter itself, per program. Only these fields
 * are checked: the referee form also holds the referee's own name and email.
 * - `OTyPbJnihC`: UELA 27-28, "Comment on the applicants' suitability..."
 * - `DTH7sv69Iu`: UCL Doc School - Test, "Your reference"
 */
export const DEFAULT_REFERENCE_FIELD_IDS: readonly string[] = [
  'OTyPbJnihC',
  'DTH7sv69Iu',
];

/** Question ids of the referee's own name on the referee form (UELA). */
const REFEREE_NAME_FIELD_IDS: readonly string[] = ['LpxyylHRTF'];

export type TaskAnswerShape = 'string' | 'response-object' | 'value-object';

export interface ExtractedTaskAnswer {
  questionId: string;
  text: string;
  shape: TaskAnswerShape;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts non-empty text answers from a SurveyMonkey Apply task's `data` map.
 * Supports:
 * - `{ [questionId]: "text" }`
 * - `{ [questionId]: { response: "text", ... } }`
 * - `{ [questionId]: { value: "text", ... } }`
 */
export function extractTaskTextAnswers(
  data: Record<string, unknown> | null | undefined,
): ExtractedTaskAnswer[] {
  if (!isPlainRecord(data)) {
    return [];
  }

  const answers: ExtractedTaskAnswer[] = [];

  for (const [questionId, rawValue] of Object.entries(data)) {
    if (typeof rawValue === 'string') {
      if (rawValue.trim().length > 0) {
        answers.push({ questionId, text: rawValue, shape: 'string' });
      }
      continue;
    }

    if (isPlainRecord(rawValue)) {
      if (
        typeof rawValue.response === 'string' &&
        rawValue.response.trim().length > 0
      ) {
        answers.push({
          questionId,
          text: rawValue.response,
          shape: 'response-object',
        });
        continue;
      }

      if (
        typeof rawValue.value === 'string' &&
        rawValue.value.trim().length > 0
      ) {
        answers.push({
          questionId,
          text: rawValue.value,
          shape: 'value-object',
        });
      }
    }
  }

  return answers;
}

/**
 * Builds a patched copy of `task.data` with `redactedText` written back in the
 * same shape that was originally read, preserving all other questions/fields.
 */
export function buildPatchedTaskData(
  existingData: Record<string, unknown> | null | undefined,
  questionId: string,
  redactedText: string,
  shape: TaskAnswerShape,
): Record<string, unknown> {
  const nextData: Record<string, unknown> = isPlainRecord(existingData)
    ? { ...existingData }
    : {};

  if (shape === 'string') {
    nextData[questionId] = redactedText;
    return nextData;
  }

  const existingEntry = nextData[questionId];
  const clonedEntry: Record<string, unknown> = isPlainRecord(existingEntry)
    ? { ...existingEntry }
    : {};

  if (shape === 'response-object') {
    clonedEntry.response = redactedText;
  } else {
    clonedEntry.value = redactedText;
  }

  nextData[questionId] = clonedEntry;
  return nextData;
}

export function formatPersonName(
  firstName?: string,
  lastName?: string,
  fallback?: string,
): string {
  const parts = [firstName?.trim(), lastName?.trim()].filter(
    (part): part is string => Boolean(part),
  );
  if (parts.length > 0) {
    return parts.join(' ');
  }
  return fallback?.trim() || 'Unknown';
}

export function extractInlineApplicantName(
  application: ApplyApplication,
): { firstName: string; lastName: string } | null {
  if (typeof application.applicant === 'number') {
    return null;
  }
  const firstName = application.applicant.first_name?.trim() ?? '';
  const lastName = application.applicant.last_name?.trim() ?? '';
  if (!firstName && !lastName) {
    return null;
  }
  return { firstName, lastName };
}

export function extractApplicantFromUser(user: ApplyUser): {
  firstName: string;
  lastName: string;
} {
  return {
    firstName: user.first_name?.trim() ?? '',
    lastName: user.last_name?.trim() ?? '',
  };
}

export function extractRefereeName(task: ApplyTask): string | undefined {
  const rec: ApplyRecommender | null | undefined = task.recommender;
  if (!rec) return undefined;
  const full = [rec.first_name?.trim(), rec.last_name?.trim()]
    .filter((p): p is string => Boolean(p))
    .join(' ');
  if (full) return full;
  if (rec.email?.trim()) return rec.email.trim();
  return undefined;
}

export interface ExtractedReference {
  taskId: number;
  /** Set when the text came from the task's `recommendations[]` entry. */
  recommendationId?: number;
  questionId: string;
  text: string;
  shape: TaskAnswerShape;
  updatedAt: string;
  refereeName?: string;
  /** The `data` map the text was read from. */
  rawData: Record<string, unknown> | null;
}

/**
 * Finds every completed reference in an application's task list.
 *
 * Real Apply data keeps referee answers in an undocumented entry that shares
 * the recommendation task's id and carries a `recommendations` array, one item
 * per referee. A completed type 7 task with answers in its own `data` is also
 * read, for older or mocked data. Either way, only the reference field is
 * returned, never the referee's name, email or other answers.
 */
export function extractCompletedReferences(
  tasks: readonly ApplyTask[],
  referenceFieldIds: readonly string[] = DEFAULT_REFERENCE_FIELD_IDS,
): ExtractedReference[] {
  const fieldIds = new Set(referenceFieldIds);
  const references: ExtractedReference[] = [];

  for (const task of tasks) {
    if (Array.isArray(task.recommendations)) {
      for (const rec of task.recommendations) {
        if (!isPlainRecord(rec) || rec.status !== ApplyTaskStatus.COMPLETED) {
          continue;
        }
        const data = isPlainRecord(rec.data) ? rec.data : null;
        const answers = extractTaskTextAnswers(data);
        const refereeName = answers
          .find((a) => REFEREE_NAME_FIELD_IDS.includes(a.questionId))
          ?.text.trim();
        for (const answer of answers) {
          if (!fieldIds.has(answer.questionId)) continue;
          references.push({
            taskId: task.id,
            recommendationId: rec.id,
            questionId: answer.questionId,
            text: answer.text,
            shape: answer.shape,
            updatedAt: rec.updated_at ?? rec.completed_at ?? rec.created_at ?? '',
            ...(refereeName ? { refereeName } : {}),
            rawData: data,
          });
        }
      }
      continue;
    }

    if (
      task.type !== ApplyTaskType.RECOMMENDATION ||
      task.status !== ApplyTaskStatus.COMPLETED
    ) {
      continue;
    }

    const refereeName = extractRefereeName(task);
    for (const answer of extractTaskTextAnswers(task.data)) {
      if (!fieldIds.has(answer.questionId)) continue;
      references.push({
        taskId: task.id,
        questionId: answer.questionId,
        text: answer.text,
        shape: answer.shape,
        updatedAt: task.updated_at ?? task.completed_at ?? task.created_at ?? '',
        ...(refereeName ? { refereeName } : {}),
        rawData: task.data ?? null,
      });
    }
  }

  return references;
}
