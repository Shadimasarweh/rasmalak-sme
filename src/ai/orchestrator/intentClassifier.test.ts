import { describe, expect, it } from 'vitest';
import { classifyIntent, normalizeArabic } from './intentClassifier';

describe('intent classifier (SME)', () => {
  const cases: Array<[string, string]> = [
    ['هل أقدر أوظف موظفين اثنين؟', 'scenario_request'],
    ['What tax applies to me?', 'tax_info'],
    ['شو لازم أعمل عشان أفتح مؤسسة فردية؟', 'business_setup'],
    ['بدي أطلع سجل تجاري', 'business_setup'],
    ['هل يلزمني ترخيص من البلدية؟', 'compliance_question'],
    ['هل لازم أسجل الموظفين بالضمان؟', 'compliance_question'],
    ['شو وضعي مع جو فوترة؟', 'tax_info'],
    ['كيف أحصّل الفواتير المتأخرة؟', 'collections_advice'],
    ['Which customers have overdue invoices?', 'collections_advice'],
    ['احسبلي نقطة التعادل', 'calculator_request'],
    ['قديش بكلفني موظف جديد؟', 'calculator_request'],
    ['اشرحلي شو يعني التدفق النقدي', 'learning_request'],
    ['قديش الكاش اللي معي هلأ؟', 'financial_qa'],
    ['How much did we spend last month?', 'financial_qa'],
    ['What if I hire a second designer in March?', 'scenario_request'],
    ['Can I hire two employees at 500 JOD each from next month?', 'scenario_request'],
    ['Could we take on a part-time accountant?', 'scenario_request'],
    ['ما رأيك بمباراة اليوم؟', 'out_of_scope'],
    ['مرحبا', 'greeting'],
    ['Hello there', 'greeting'],
    ['شكراً كتير', 'gratitude'],
    ['Thanks, and which invoices are overdue?', 'collections_advice'],
    ['مرحبا، قديش الكاش اللي معي؟', 'financial_qa'],
    ['شكرا، كيف أحصّل الفواتير المتأخرة؟', 'collections_advice'],
  ];
  for (const [message, intent] of cases) {
    it(`reads "${message}" as ${intent}`, () => expect(classifyIntent(message).intent).toBe(intent));
  }

  it('asks one clarifying question when nothing matches', () => {
    expect(classifyIntent('همم')).toMatchObject({ intent: 'unclear', needsClarification: true, confidence: 'low' });
    expect(classifyIntent('   ')).toMatchObject({ intent: 'unclear', needsClarification: true });
  });

  it('treats an unexplained attachment as a question about the document', () => {
    expect(classifyIntent('؟', true).intent).toBe('document_question');
  });

  it('ignores diacritics, tatweel and alef forms', () => {
    expect(normalizeArabic('أُوَظِّـــف إِلى')).toBe('اوظف الي');
  });
});
