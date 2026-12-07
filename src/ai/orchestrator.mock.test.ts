import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabaseServer', () => ({ serviceDb: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));
process.env.AI_PROVIDER = 'mock';
const { complete } = await import('./orchestrator');
const { registerMockFixture, resetMockFixtures } = await import('./providers/mock');
const { composePrompt } = await import('./orchestrator/promptComposer');
const { assistantAgent } = await import('./agents/assistantAgent');
const { AssistantAnswerSchema } = await import('./schemas');

const prompt = (userMessage: string) => composePrompt(assistantAgent, { language: 'en', evidence: [], userMessage, conversationHistory: [] });

afterEach(resetMockFixtures);

describe('complete() with the mock provider (AI_PROVIDER=mock)', () => {
  it('answers a structured call with the recorded default, which states nothing', async () => {
    const r = await complete({ prompt: prompt('How much cash do we have?'), schema: { name: 'assistant_answer', schema: AssistantAnswerSchema } });
    expect(r).toMatchObject({ ok: true, model: 'mock' });
    expect(JSON.parse((r as { text: string }).text)).toMatchObject({ evidence_ids: [], next_action: null });
  });

  it('answers from a registered fixture and strips leaked reasoning', async () => {
    registerMockFixture({ name: 'test', when: c => c.lastUser.includes('hire'), reply: 'Thinking: compute it\nYou have the evidence below.' });
    const r = await complete({ prompt: prompt('Can I hire two people?') });
    expect(r).toEqual({ ok: true, text: 'You have the evidence below.', model: 'mock' });
  });

  it('fails cleanly when no fixture matches', async () => {
    expect(await complete({ prompt: prompt('free text with no fixture') })).toEqual({ ok: false, reason: 'provider_error' });
  });
});
