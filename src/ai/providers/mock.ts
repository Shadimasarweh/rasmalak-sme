/**
 * Mock provider: answers from recorded fixtures (./mockFixtures), so CI is deterministic and
 * needs no key or network (playbook W3b-07 step 11). Selected only when AI_PROVIDER=mock.
 */

import type { ChatCompletionOptions } from './openai';
import { MOCK_FIXTURES, type MockFixture } from './mockFixtures';

const registered: MockFixture[] = [];

/** Unit tests add fixtures ahead of the recorded ones. */
export function registerMockFixture(fixture: MockFixture): void {
  registered.unshift(fixture);
}

export function resetMockFixtures(): void {
  registered.length = 0;
}

export async function sendChatCompletion(
  messages: Array<{ role: string; content: unknown }>,
  options?: ChatCompletionOptions,
): Promise<{ success: true; content: string } | { success: false; error: string }> {
  const parts = (m?: { content: unknown }) => (Array.isArray(m?.content) ? (m.content as Array<Record<string, unknown>>) : []);
  const text = (m?: { content: unknown }) => (typeof m?.content === 'string'
    ? m.content
    : parts(m).filter(p => p.type === 'text').map(p => String(p.text)).join('\n'));
  const files = messages.flatMap(m => parts(m)).flatMap(p => {
    const url = p.type === 'image_url' ? (p.image_url as { url: string }).url : p.type === 'file' ? (p.file as { file_data: string }).file_data : '';
    const match = /^data:([^;]+);base64,(.+)$/.exec(url);
    return match ? [{ mimeType: match[1], base64: match[2] }] : [];
  });
  const call = {
    lastUser: text([...messages].reverse().find(m => m.role === 'user')),
    transcript: messages.filter(m => m.role === 'user').map(m => text(m)).join('\n'),
    system: text(messages.find(m => m.role === 'system')),
    structured: Boolean(options?.responseSchema),
    files,
  };
  const fixture = [...registered, ...MOCK_FIXTURES].find(f => f.when(call));
  if (!fixture) return { success: false, error: 'No mock fixture matches this call.' };
  return { success: true, content: typeof fixture.reply === 'function' ? fixture.reply(call) : fixture.reply };
}
