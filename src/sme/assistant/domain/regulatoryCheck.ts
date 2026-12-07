import type { EvidenceItem } from '@/ai/context/sliceTypes';
import type { ValidationResult } from '@/ai/validation/pipeline';

// W3b-07 step 6: a sentence that makes a Jordanian tax, legal, social security, licensing or
// e-invoicing claim needs at least one cited legal_source. Matched as substrings after Arabic
// normalisation (JS \b never fires next to Arabic letters); over-matching only costs a retry.

const CLAIMS: RegExp[] = [
  /(ضريب|ضرائب|المبيعات العام|ضمان اجتماعي|الضمان|اشتراك|ترخيص|رخص|فوتر|سجل تجاري|غرام|مخالف|قانون|نظام رقم|تعليمات رقم)/,
  /\b(tax(es|ed)?|vat|gst|social security|ssc|licen[cs]e|permit|jofotara|e-?invoic\w*|penalt(y|ies)|fine[sd]?|legally|the law|regulation)\b/i,
];
const OBLIGATION: RegExp[] = [
  /(يجب|يلزم|لازم|ملزم|إلزامي|الزامي|مطلوب|مستحق|موعد|آخر موعد|اخر موعد|نسبة|بنسبة|حد|رسوم|معفى|معفي|ينطبق)/,
  /\b(must|required|mandatory|obliged|deadline|due (by|on)|rate|threshold|fee|exempt|applies|have to|need to)\b/i,
];

function normalize(text: string): string {
  return text.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا');
}

export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?؟。\n])\s+/).map(s => s.trim()).filter(Boolean);
}

export function regulatorySentences(answer: string): string[] {
  return sentences(answer).filter(s => {
    const n = normalize(s);
    return CLAIMS.some(p => p.test(n)) && OBLIGATION.some(p => p.test(n));
  });
}

export function checkRegulatory(answer: string, cited: string[], evidence: EvidenceItem[]): ValidationResult {
  const claims = regulatorySentences(answer);
  const sourced = evidence.some(e => e.kind === 'legal_source' && cited.includes(e.id));
  const failing = sourced ? [] : claims;
  return {
    passed: failing.length === 0,
    stage: 'regulatory',
    errors: failing.map(s => ({ code: 'UNSOURCED_REGULATORY_CLAIM', message: `"${s.slice(0, 120)}" makes a regulatory claim without a cited legal source`, severity: 'error' as const })),
  };
}
