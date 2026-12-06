/**
 * Recorded answers for the mock provider (AI_PROVIDER=mock). Each fixture matches on the last
 * user message and the system prompt; the first match answers. Fixtures for pilot scenarios
 * (AI-S01, AI-S02) live here next to the defaults so CI never calls a real model.
 */

export interface MockCall {
  lastUser: string;
  /** Every user message of the call, so a fixture can hold across the pipeline's one retry. */
  transcript: string;
  system: string;
  structured: boolean;
}

export interface MockFixture {
  name: string;
  when: (call: MockCall) => boolean;
  reply: string | ((call: MockCall) => string);
}

interface MockEvidence { id: string; kind: string; values: Record<string, unknown> }

/** The evidence block the prompt composer wrote, parsed back. */
export function evidenceFromPrompt(system: string): MockEvidence[] {
  const block = system.match(/<<<EVIDENCE\n([\s\S]*?)\nEVIDENCE>>>/);
  try { return block ? (JSON.parse(block[1]) as MockEvidence[]) : []; } catch { return []; }
}

/** Minor units (fils) as JOD with only the decimals needed: "1500500" → "1500.5". */
function major(minor: unknown): string {
  const text = String(minor).padStart(4, '0');
  const [i, f] = [text.slice(0, -3).replace(/^0+(?=\d)/, ''), text.slice(-3).replace(/0+$/, '')];
  return f ? `${i}.${f}` : i;
}

const arabic = (text: string) => /[\u0600-\u06FF]/.test(text);

export const MOCK_FIXTURES: MockFixture[] = [
  {
    // AI-S01: a hiring scenario, answered only from the plan and the forecast with the hires.
    name: 'assistant-hiring',
    when: c => c.structured && evidenceFromPrompt(c.system).some(e => e.id === 'hiring:plan'),
    reply: c => {
      const ev = evidenceFromPrompt(c.system);
      const plan = ev.find(e => e.id === 'hiring:plan')!.values;
      const scenario = ev.find(e => e.id === 'forecast:scenario')?.values;
      const ar = arabic(c.lastUser) || arabic(c.system.slice(0, 200));
      const lowest = scenario ? major(scenario.lowest_cash_minor) : null;
      return JSON.stringify({
        answer: ar
          ? `توظيفهم يكلّف ${major(plan.monthly_cost_all_minor)} دينار في الشهر، أي ${major(plan.annual_cost_all_minor)} دينار في السنة.${lowest ? ` مع هذه التكلفة يصبح أدنى رصيد نقدي متوقع ${lowest} دينار.` : ''}`
          : `Hiring them costs ${major(plan.monthly_cost_all_minor)} JOD a month, ${major(plan.annual_cost_all_minor)} JOD a year.${lowest ? ` With that cost, the lowest expected cash balance is ${lowest} JOD.` : ''}`,
        period: null,
        evidence_ids: ['hiring:plan', ...(scenario ? ['forecast:scenario'] : [])],
        assumptions: ar
          ? [`الراتب ${major(plan.gross_monthly_wage_minor)} دينار شهريًا لكل شخص`, `يبدأ العمل في ${plan.start_date}`]
          : [`A wage of ${major(plan.gross_monthly_wage_minor)} JOD a month each`, `Starting on ${plan.start_date}`],
        next_action: { kind: 'open_page', target: '/sme/money/forecast', label: ar ? 'توقّع النقد' : 'Cash forecast' },
      });
    },
  },
  {
    // AI-S02 once a reviewed rule is in force: the reviewer's own summary, citing its source.
    name: 'assistant-legal',
    when: c => c.structured && evidenceFromPrompt(c.system).some(e => e.kind === 'legal_source' && e.id !== 'legal:not_reviewed'),
    reply: c => {
      const legal = evidenceFromPrompt(c.system).find(e => e.kind === 'legal_source' && e.id !== 'legal:not_reviewed')!;
      const ar = arabic(c.lastUser);
      return JSON.stringify({
        answer: `${ar ? 'بحسب القاعدة المراجَعة' : 'According to the reviewed rule'}: ${String(legal.values.summary)}`,
        period: null, evidence_ids: [legal.id], assumptions: [], next_action: { kind: 'open_page', target: '/sme/compliance', label: ar ? 'ما الذي ينطبق عليّ' : 'What applies to me' },
      });
    },
  },
  {
    // A model that makes a figure up: the evidence check must refuse it, twice, and fall back.
    name: 'assistant-fabricates',
    when: c => c.structured && c.transcript.includes('TEST_FABRICATE'),
    reply: JSON.stringify({ answer: 'You have 98,765 JOD in cash.', period: null, evidence_ids: [], assumptions: [], next_action: null }),
  },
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
