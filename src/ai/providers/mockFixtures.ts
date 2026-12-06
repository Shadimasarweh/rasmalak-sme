/**
 * Recorded answers for the mock provider (AI_PROVIDER=mock). Each fixture matches on the last
 * user message and the system prompt; the first match answers. Fixtures for pilot scenarios
 * (AI-S01, AI-S02) live here next to the defaults so CI never calls a real model.
 */

export interface MockCall {
  lastUser: string;
  system: string;
  structured: boolean;
}

export interface MockFixture {
  name: string;
  when: (call: MockCall) => boolean;
  reply: string | ((call: MockCall) => string);
}

export const MOCK_FIXTURES: MockFixture[] = [
  {
    name: 'deal-scoring-default',
    when: c => c.system.includes('deal scoring engine'),
    reply: JSON.stringify({ score: 50, trend: 'stable', reasoning: 'MOCK', riskFactors: [], suggestedActions: [], confidence: 0.5 }),
  },
  {
    name: 'report-default',
    when: c => c.system.includes('Report Generator'),
    reply: 'MOCK report.',
  },
  {
    // A structured answer that states nothing, so it passes every check.
    name: 'assistant-default',
    when: c => c.structured,
    reply: c => JSON.stringify({
      answer: /[؀-ۿ]/.test(c.lastUser) ? 'لا تكفي البيانات المتاحة للإجابة.' : 'The data available is not enough to answer.',
      period: null, evidence_ids: [], assumptions: [], next_action: null,
    }),
  },
];
