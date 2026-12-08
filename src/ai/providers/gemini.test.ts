import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'TEST_key_value';

async function load() {
  vi.resetModules();
  vi.stubEnv('AI_PROVIDER', 'gemini');
  vi.stubEnv('GOOGLE_AI_API_KEY', KEY);
  return import('./gemini');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Gemini error logging', () => {
  it("logs Gemini's status and reason, never the key", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { code: 402, status: 'RESOURCE_EXHAUSTED', message: 'TEST credits are depleted.' } }),
      { status: 402 },
    )));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sendChatCompletion } = await load();

    const result = await sendChatCompletion([{ role: 'user', content: 'TEST' }], { model: 'gemini-test' });

    expect(result.success).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain('gemini-test HTTP 402 RESOURCE_EXHAUSTED: TEST credits are depleted.');
    expect(line).not.toContain(KEY);
  });

  it('logs the status when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sendChatCompletion } = await load();

    const result = await sendChatCompletion([{ role: 'user', content: 'TEST' }], { model: 'gemini-test' });

    expect(result.success).toBe(false);
    expect(String(log.mock.calls[0][0])).toContain('gemini-test HTTP 502');
  });
});
