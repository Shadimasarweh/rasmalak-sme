import { afterEach, describe, expect, it, vi } from 'vitest';

describe('getProviderApiKey', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('drops spaces and newlines pasted around the Gemini key', async () => {
    vi.stubEnv('AI_PROVIDER', 'gemini');
    vi.stubEnv('GOOGLE_AI_API_KEY', ' TEST_key_value\n');
    const { getProviderApiKey, isProviderConfigured } = await import('./config');
    expect(getProviderApiKey()).toBe('TEST_key_value');
    expect(isProviderConfigured()).toBe(true);
  });

  it('treats a key of only spaces as missing', async () => {
    vi.stubEnv('AI_PROVIDER', 'gemini');
    vi.stubEnv('GOOGLE_AI_API_KEY', '   ');
    const { isProviderConfigured } = await import('./config');
    expect(isProviderConfigured()).toBe(false);
  });
});
