export {
  BLACKOUT_TOKEN,
  type AiProviderName,
  type ApplicantInfo,
  type BatchCheckItemResult,
  type BlackoutSpan,
  type CheckReferenceInput,
  type CheckReferenceResult,
  type ModelConfig,
  type RawAiSpan,
  type ResolvedModel,
  type SpanKind,
  type SpanRange,
  type SpanSource,
} from './types.js';

export { findExactNameSpans } from './exact-name.js';

export { applyBlackouts, mergeSpans } from './spans.js';

export {
  DEFAULT_AI_MODEL,
  DEFAULT_AI_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  createModel,
  createModelFromEnv,
  isAiProviderName,
  isLanguageModel,
  isResolvedModel,
  resolveModelInput,
  wrapLanguageModel,
} from './provider.js';

export {
  SYSTEM_PROMPT,
  aiResponseSchema,
  aiSpanSchema,
  buildUserPrompt,
  detectAiSpans,
  detectMockSpans,
  resolveQuoteToOffsets,
  resolveRawAiSpans,
  type AiResponsePayload,
  type DetectAiSpansOptions,
} from './detector.js';

export {
  checkReference,
  checkReferencesBatch,
  isTransientError,
  type BatchCheckOptions,
  type CheckReferenceOptions,
} from './checker.js';
