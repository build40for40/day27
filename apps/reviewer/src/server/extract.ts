import type {
  ApplyApplication,
  ApplyRecommender,
  ApplyTask,
  ApplyUser,
} from '@day27/apply';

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
