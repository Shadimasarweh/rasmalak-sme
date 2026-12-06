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
  const text = (m?: { content: unknown }) => (typeof m?.content === 'string' ? m.content : '');
  const call = {
    lastUser: text([...messages].reverse().find(m => m.role === 'user')),
    transcript: messages.filter(m => m.role === 'user').map(m => text(m)).join('\n'),
    system: text(messages.find(m => m.role === 'system')),
    structured: Boolean(options?.responseSchema),
  };
  const fixture = [...registered, ...MOCK_FIXTURES].find(f => f.when(call));
  if (!fixture) return { success: false, error: 'No mock fixture matches this call.' };
  return { success: true, content: typeof fixture.reply === 'function' ? fixture.reply(call) : fixture.reply };
}
