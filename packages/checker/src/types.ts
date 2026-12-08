import type { LanguageModel } from 'ai';

/** Fixed-width blackout replacement string: 5 U+2588 full-block characters. */
export const BLACKOUT_TOKEN = '\u2588\u2588\u2588\u2588\u2588';

export type SpanKind = 'name' | 'gendered';
export type SpanSource = 'exact-name' | 'ai';

export interface BlackoutSpan {
  id: string;
  /** 0-based UTF-16 code unit offset in original text */
  start: number;
  /** Exclusive end offset in original text */
  end: number;
  /** Exact substring original.slice(start, end) */
  text: string;
  kind: SpanKind;
  source: SpanSource;
  reason: string;
}

export interface SpanRange {
  start: number;
  end: number;
  /**
   * Words the admin wrote in by hand to use instead of `█████` (the pencil).
   * Clara never suggests one: only a person writes a replacement.
   */
  replacement?: string;
}

export interface ApplicantInfo {
  firstName: string;
  lastName: string;
  /** Optional extra name variants or nicknames */
  aliases?: string[];
}

export type AiProviderName = 'anthropic' | 'mistral' | 'openai' | 'mock';

export interface ModelConfig {
  provider?: AiProviderName;
  model?: string;
  apiKey?: string;
  baseURL?: string;
}

export interface ResolvedModel {
  provider: AiProviderName | 'custom';
  modelId: string;
  /** Present for real Vercel AI SDK providers; null for deterministic mock mode */
  languageModel: LanguageModel | null;
}

export interface RawAiSpan {
  quote: string;
  contextBefore?: string;
  contextAfter?: string;
  kind: SpanKind;
  reason: string;
}

export interface CheckReferenceInput {
  id?: string;
  text: string;
  applicantFirstName: string;
  applicantLastName: string;
  refereeName?: string;
  aliases?: string[];
}

export interface CheckReferenceResult {
  id?: string;
  originalText: string;
  spans: BlackoutSpan[];
  redactedText: string;
  provider: string;
  model: string;
}

export type BatchCheckItemResult =
  | {
      ok: true;
      index: number;
      id?: string;
      result: CheckReferenceResult;
    }
  | {
      ok: false;
      index: number;
      id?: string;
      error: Error;
    };
