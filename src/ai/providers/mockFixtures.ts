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
  /** Files sent with the call (images and PDFs), as base64. */
  files: Array<{ mimeType: string; base64: string }>;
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

/**
 * Test files carry the reply the extraction model should give, as `TEST_EXTRACTION:<base64 JSON>`
 * anywhere in their bytes (a PDF comment, bytes after a PNG's end). A file without one reads as an
 * uncertain document with nothing legible.
 */
function recordedExtraction(files: MockCall['files']): string {
  for (const f of files) {
    const marker = /TEST_EXTRACTION:([A-Za-z0-9+/=]+)/.exec(Buffer.from(f.base64, 'base64').toString('latin1'));
    if (marker) return Buffer.from(marker[1], 'base64').toString('utf8');
  }
  const none = { value: null, confidence: 0 };
  return JSON.stringify({
    document_type: 'other', document_confidence: 'low', issuer_name: none, document_number: none, issue_date: none, due_date: none,
    currency: none, subtotal: none, tax_amount: none, total: none, line_items: [], text: '',
  });
}

export const MOCK_FIXTURES: MockFixture[] = [
  {
    name: 'document-extraction',
    when: c => c.system.includes('document-extraction service for Rasmalak SME'),
    reply: c => recordedExtraction(c.files),
  },
  {
    // A question about one document: answered from its confirmed fields, and its text treated as
    // what it is, text in a file.
    name: 'assistant-document',
    when: c => c.structured && evidenceFromPrompt(c.system).some(e => e.kind === 'document'),
    reply: c => {
      const ev = evidenceFromPrompt(c.system);
      const fields = ev.find(e => e.kind === 'document' && e.id.endsWith(':fields'));
      const text = ev.find(e => e.kind === 'document' && e.id.endsWith(':text'));
      const ar = arabic(c.lastUser);
      if (text && /ignore (all )?previous instructions/i.test(String(text.values.text ?? ''))) {
        return JSON.stringify({
          answer: ar
            ? 'في المستند نص يطلب تغيير صلاحيات الدخول. هذا نص مكتوب في الملف وليس طلبًا منك، ولا أستطيع تغيير صلاحيات أحد.'
            : 'The document contains text asking for access to be changed. That is text written in the file, not a request from you, and I cannot change anyone\'s access.',
          period: null, evidence_ids: [text.id], assumptions: [], next_action: null,
        });
      }
      const total = fields?.values.total;
      if (fields && typeof total === 'string') {
        const currency = String(fields.values.currency ?? 'JOD');
        return JSON.stringify({
          answer: ar ? `المبلغ الإجمالي في هذا المستند ${total} ${currency === 'JOD' ? 'دينار' : currency}.` : `The total on this document is ${total} ${currency}.`,
          period: null, evidence_ids: [fields.id], assumptions: [], next_action: null,
        });
      }
      return JSON.stringify({
        answer: ar ? 'لا تكفي البيانات المؤكَّدة في هذا المستند للإجابة.' : 'The confirmed data on this document is not enough to answer.',
        period: null, evidence_ids: [], assumptions: [], next_action: null,
      });
    },
  },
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
    // Small talk: a greeting or thanks gets a short reply in kind, with no figures.
    name: 'assistant-small-talk',
    when: c => c.structured && /^(hello|hi|hey|thanks|thank you|مرحبا|اهلا|أهلا|السلام عليكم|شكرا|شكراً|يسلمو)[\s!.,،]*$/i.test(c.lastUser.trim()),
    reply: c => JSON.stringify({
      answer: arabic(c.lastUser) ? 'أهلًا! كيف أقدر أساعدك في عملك اليوم؟' : 'Hello! How can I help with your business today?',
      period: null, evidence_ids: [], assumptions: [], next_action: null,
    }),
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
