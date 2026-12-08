import { MockLanguageModelV1 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_MODEL,
  DEFAULT_AI_PROVIDER,
  createModel,
  createModelFromEnv,
  resolveModelInput,
  wrapLanguageModel,
} from './provider.js';

describe('provider factory', () => {
  it('defaults to anthropic and claude-opus-5-5 when env is empty', () => {
    const resolved = createModelFromEnv({});
    expect(resolved.provider).toBe(DEFAULT_AI_PROVIDER);
    expect(resolved.provider).toBe('anthropic');
    expect(resolved.modelId).toBe(DEFAULT_AI_MODEL);
    expect(resolved.modelId).toBe('claude-opus-5-5');
    expect(resolved.languageModel).not.toBeNull();
  });

  it('creates models for mistral, openai, and mock via env vars', () => {
    const mistral = createModelFromEnv({
      AI_PROVIDER: 'mistral',
      AI_MODEL: 'mistral-small-latest',
      MISTRAL_API_KEY: 'test-key-placeholder',
    });
    expect(mistral.provider).toBe('mistral');
    expect(mistral.modelId).toBe('mistral-small-latest');
    expect(mistral.languageModel).not.toBeNull();

    const openai = createModelFromEnv({
      AI_PROVIDER: 'openai',
      AI_MODEL: 'gpt-4o-mini',
      OPENAI_API_KEY: 'test-key-placeholder',
    });
    expect(openai.provider).toBe('openai');
    expect(openai.modelId).toBe('gpt-4o-mini');
    expect(openai.languageModel).not.toBeNull();

    const mock = createModelFromEnv({ AI_PROVIDER: 'mock' });
    expect(mock.provider).toBe('mock');
    expect(mock.modelId).toBe('mock-deterministic');
    expect(mock.languageModel).toBeNull();
  });

  it('throws a clear error for unsupported providers', () => {
    expect(() => createModelFromEnv({ AI_PROVIDER: 'unknown-llm' })).toThrow(
      /Unsupported AI_PROVIDER "unknown-llm"/,
    );
    expect(() =>
      createModel({ provider: 'bad' as unknown as 'anthropic' }),
    ).toThrow(/Unsupported AI provider/);
  });

  it('accepts any raw Vercel AI SDK LanguageModel directly', () => {
    const customModel = new MockLanguageModelV1({
      modelId: 'my-custom-local-model',
    });

    const wrapped = wrapLanguageModel(customModel);
    expect(wrapped.provider).toBe('custom');
    expect(wrapped.modelId).toBe('my-custom-local-model');
    expect(wrapped.languageModel).toBe(customModel);

    const resolved = resolveModelInput(customModel);
    expect(resolved.languageModel).toBe(customModel);
    expect(resolved.modelId).toBe('my-custom-local-model');
  });
});
