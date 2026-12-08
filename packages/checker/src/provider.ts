import { createAnthropic } from '@ai-sdk/anthropic';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type { AiProviderName, ModelConfig, ResolvedModel } from './types.js';

export const DEFAULT_AI_PROVIDER: AiProviderName = 'anthropic';
export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

export const DEFAULT_MODELS_BY_PROVIDER: Record<AiProviderName, string> = {
  anthropic: DEFAULT_AI_MODEL,
  mistral: 'mistral-large-latest',
  openai: 'gpt-4o',
  mock: 'mock-deterministic',
};

const SUPPORTED_PROVIDERS = new Set<AiProviderName>([
  'anthropic',
  'mistral',
  'openai',
  'mock',
]);

export function isAiProviderName(value: string): value is AiProviderName {
  return SUPPORTED_PROVIDERS.has(value as AiProviderName);
}

/**
 * Wraps any caller-provided Vercel AI SDK `LanguageModel` so it can be passed
 * directly into the checker without touching checker logic.
 */
export function wrapLanguageModel(
  languageModel: LanguageModel,
  provider: AiProviderName | 'custom' = 'custom',
  modelId?: string,
): ResolvedModel {
  const inferredModelId =
    modelId ??
    (typeof languageModel === 'object' &&
    languageModel !== null &&
    'modelId' in languageModel &&
    typeof languageModel.modelId === 'string'
      ? languageModel.modelId
      : 'custom-model');

  return {
    provider,
    modelId: inferredModelId,
    languageModel,
  };
}

/**
 * Type guard to detect whether a value is a `ResolvedModel` rather than a
 * raw Vercel AI SDK `LanguageModel` or `ModelConfig`.
 */
export function isResolvedModel(value: unknown): value is ResolvedModel {
  return (
    typeof value === 'object' &&
    value !== null &&
    'provider' in value &&
    'modelId' in value &&
    'languageModel' in value
  );
}

/**
 * Type guard to detect a Vercel AI SDK `LanguageModel` instance.
 */
export function isLanguageModel(value: unknown): value is LanguageModel {
  return (
    typeof value === 'object' &&
    value !== null &&
    'specificationVersion' in value &&
    'doGenerate' in value
  );
}

/**
 * Creates a provider-agnostic `ResolvedModel` from explicit configuration.
 * Defaults to Anthropic `claude-opus-5-5`.
 */
export function createModel(config: ModelConfig = {}): ResolvedModel {
  const rawProvider = (config.provider ?? DEFAULT_AI_PROVIDER)
    .trim()
    .toLowerCase();

  if (!isAiProviderName(rawProvider)) {
    throw new Error(
      `Unsupported AI provider "${rawProvider}". Supported providers: anthropic, mistral, openai, mock.`,
    );
  }

  const provider: AiProviderName = rawProvider;
  const modelId =
    config.model?.trim() || DEFAULT_MODELS_BY_PROVIDER[provider];

  if (provider === 'mock') {
    return {
      provider: 'mock',
      modelId,
      languageModel: null,
    };
  }

  if (provider === 'anthropic') {
    const anthropic = createAnthropic({
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.baseURL ? { baseURL: config.baseURL } : {}),
    });
    return {
      provider: 'anthropic',
      modelId,
      languageModel: anthropic(modelId),
    };
  }

  if (provider === 'mistral') {
    const mistral = createMistral({
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.baseURL ? { baseURL: config.baseURL } : {}),
    });
    return {
      provider: 'mistral',
      modelId,
      languageModel: mistral(modelId),
    };
  }

  const openai = createOpenAI({
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    ...(config.baseURL ? { baseURL: config.baseURL } : {}),
  });
  return {
    provider: 'openai',
    modelId,
    languageModel: openai(modelId),
  };
}

/**
 * Creates a `ResolvedModel` from environment variables:
 * - `AI_PROVIDER`: 'anthropic' (default) | 'mistral' | 'openai' | 'mock'
 * - `AI_MODEL`: defaults to 'claude-opus-5-5' for Anthropic (or provider default)
 * - `ANTHROPIC_API_KEY` / `MISTRAL_API_KEY` / `OPENAI_API_KEY`
 */
export function createModelFromEnv(
  env: Record<string, string | undefined> = process.env,
): ResolvedModel {
  const rawProvider = (env.AI_PROVIDER ?? DEFAULT_AI_PROVIDER)
    .trim()
    .toLowerCase();

  if (!isAiProviderName(rawProvider)) {
    throw new Error(
      `Unsupported AI_PROVIDER "${rawProvider}". Supported providers: anthropic, mistral, openai, mock.`,
    );
  }

  const model = env.AI_MODEL?.trim() || DEFAULT_MODELS_BY_PROVIDER[rawProvider];

  let apiKey: string | undefined;
  if (rawProvider === 'anthropic') {
    apiKey = env.ANTHROPIC_API_KEY;
  } else if (rawProvider === 'mistral') {
    apiKey = env.MISTRAL_API_KEY;
  } else if (rawProvider === 'openai') {
    apiKey = env.OPENAI_API_KEY;
  }

  return createModel({
    provider: rawProvider,
    model,
    apiKey,
  });
}

/**
 * Normalizes any supported model input (raw `LanguageModel`, `ResolvedModel`,
 * `ModelConfig`, or undefined -> `createModelFromEnv()`) into a `ResolvedModel`.
 */
export function resolveModelInput(
  input?: LanguageModel | ResolvedModel | ModelConfig,
): ResolvedModel {
  if (!input) {
    return createModelFromEnv();
  }
  if (isResolvedModel(input)) {
    return input;
  }
  if (isLanguageModel(input)) {
    return wrapLanguageModel(input);
  }
  return createModel(input);
}
