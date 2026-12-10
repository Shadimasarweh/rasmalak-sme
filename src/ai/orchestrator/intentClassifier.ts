/**
 * Rule-Based Intent Classifier
 * ============================
 * Classifies a message without an LLM call: ordered pattern rules with a confidence each.
 * Ported from consumer main @720f174 (structure, greeting and gratitude rules) and extended with
 * the SME intents of playbook W3b-07 step 1, in Jordanian Arabic and English. It reads only the
 * user's own message, never document text (R18).
 *
 * Arabic is matched after normalization (no diacritics or tatweel, one alef, ya for alef maqsura)
 * and as substrings: JS `\b` is ASCII-only and never fires next to Arabic letters.
 */

import type { AIIntent, ConfidenceLevel, IntentClassification } from '../types';

interface PatternRule {
  name: string;
  intent: AIIntent;
  patterns: RegExp[];
  confidence: number;
}

/** Below this, the assistant asks one clarifying question instead of answering. */
export const CLARIFY_BELOW = 0.6;

// Order matters: the first rule that matches wins, so narrower intents come first.
const PATTERN_RULES: PatternRule[] = [
  {
    name: 'greeting',
    intent: 'greeting',
    patterns: [
      /^(مرحبا|السلام|هلا|اهلا|هاي|مسا الخير|مساء الخير|صباح الخير)/i,
      /^(hello|hi|hey|good morning|good evening|greetings)\b/i,
      /^(كيفك|كيف حالك|شلونك)/i,
    ],
    confidence: 0.95,
  },
  {
    name: 'gratitude',
    intent: 'gratitude',
    patterns: [
      /^(شكر|يسلمو|تسلم|مشكور|يعطيك العافيه|يعطيك العافية|الله يعافيك)/i,
      /^(thanks?|thank you|appreciate|thx)\b/i,
    ],
    confidence: 0.95,
  },
  {
    name: 'out_of_scope',
    intent: 'out_of_scope',
    patterns: [
      /(مباراه|مباراة|الكوره|الكورة|الطقس|حالة الجو|طبخه|طبخة|وصفه|وصفة|نكته|نكتة|انتخابات|ابراج|برج)/,
      /\b(football|soccer|weather|recipe|joke|horoscope|election|movie|song)s?\b/i,
    ],
    confidence: 0.85,
  },
  {
    name: 'document_question',
    intent: 'document_question',
    patterns: [
      /(المستند|الوثيقه|الوثيقة|الملف المرفق|المرفق|الصوره|الصورة|هاد الايصال|هذا الايصال|الفاتوره المرفقه|الفاتورة المرفقة)/,
      /\b(this|the|attached) (document|file|receipt|image|scan|photo)\b/i,
      /\battached\b/i,
    ],
    confidence: 0.85,
  },
  {
    name: 'scenario',
    intent: 'scenario_request',
    patterns: [
      /(بقدر|اقدر|بستطيع|استطيع|بنفع|ينفع).{0,20}(اوظف|وظف|اشغل|اشتري|استاجر|افتح فرع|ازيد|ارفع)/,
      /(لو|اذا|افترض|سيناريو).{0,40}(وظفت|اوظف|زدت|رفعت|نزلت|خسرت|تاخر|اشتريت|استاجرت|فتحت)/,
      /\b(can i afford|what if|if i (hire|buy|raise|lower|lose|open)|scenario)\b/i,
      /\b(can|could|should) (i|we) (hire|employ|recruit|take on|open a)\b/i,
    ],
    confidence: 0.85,
  },
  {
    name: 'calculator',
    intent: 'calculator_request',
    patterns: [
      /(احسب|احسبلي|احسب لي|نقطه التعادل|نقطة التعادل|هامش الربح|التسعير|سعر الساعه|سعر الساعة|تكلفه الموظف|تكلفة الموظف|تكلفه التوظيف|تكلفة التوظيف|قديش بكلف|قديش بكلفني)/,
      /\b(calculate|break[- ]?even|margin|pricing|price per|hourly rate|cost of (an )?(employee|hire))\b/i,
    ],
    confidence: 0.85,
  },
  {
    name: 'tax',
    intent: 'tax_info',
    patterns: [
      /(ضريب|ضرائب|المبيعات العامه|المبيعات العامة|اقرار ضريبي|فوتره|فوترة|جو فوتره|جو فوترة|جوفوترة)/,
      /\b(tax(es)?|vat|gst|sales tax|income tax|jofotara|e-?invoic(e|es|ing))\b/i,
    ],
    confidence: 0.85,
  },
  {
    name: 'business_setup',
    intent: 'business_setup',
    patterns: [
      /(سجل تجاري|السجل التجاري|اسجل (شركه|شركة|مؤسسه|مؤسسة|محل|نشاط|مشروع)|افتح شركه|افتح شركة|افتح مؤسسه|افتح مؤسسة|افتح محل|تاسيس|ابلش مشروع|بدي ابلش|مشروع جديد|مؤسسه فرديه|مؤسسة فردية|ذات مسؤوليه محدوده|ذات مسؤولية محدودة|الشكل القانوني)/,
      /\b(start(ing)? a business|set ?up a (company|business)|register (a|my) (company|business)|sole (establishment|proprietor)|llc|trade name|legal form)\b/i,
    ],
    confidence: 0.8,
  },
  {
    name: 'compliance',
    intent: 'compliance_question',
    patterns: [
      /(رخصه|رخصة|ترخيص|رخص|الضمان|ضمان اجتماعي|قانون|قانوني|التزام|امتثال|حمايه البيانات|حماية البيانات|البلديه|البلدية|وزاره العمل|وزارة العمل)/,
      /\b(licen[cs]e|licensing|permit|social security|ssc|labou?r law|complian(ce|t)|regulation|data protection|pdp|municipality)\b/i,
    ],
    confidence: 0.8,
  },
  {
    name: 'collections',
    intent: 'collections_advice',
    patterns: [
      /(تحصيل|احصل|ديون|مستحقات|ذمم|ما دفعوا|ما دفع|متاخر|متاخره|متاخرة|فواتير متاخره|فواتير متأخرة|الزباين|الزبائن)/,
      /\b(collect(ion|ions)?|overdue|late payment|receivables?|chase|unpaid invoices?|owe(s|d)? (me|us))\b/i,
    ],
    confidence: 0.8,
  },
  {
    name: 'learning',
    intent: 'learning_request',
    patterns: [
      /(علمني|اشرح|اشرحلي|شو يعني|شو معنى|ما معنى|ما هو|ما هي|درس|بدي اتعلم|كيف اتعلم)/,
      /\b(explain|what (is|are|does)|teach me|lesson|learn|meaning of)\b/i,
    ],
    confidence: 0.75,
  },
  {
    name: 'financial',
    intent: 'financial_qa',
    patterns: [
      /(قديش|كم|شو|وين).{0,30}(رصيد|الكاش|كاش|نقد|مبيعات|مصاريف|مصروف|دخل|ربح|خساره|خسارة|بالبنك|معي|عندي|ايرادات|راحت|صرفت)/,
      /(رصيدي|التدفق النقدي|الكاش|السيوله|السيولة|الارباح|المصاريف|الايرادات|المبيعات|الفلوس|المصروفات|الميزانيه|الميزانية)/,
      /\b(cash|balance|revenue|sales|expenses?|profit|loss|spend(ing)?|income|how much|cash ?flow|money)\b/i,
    ],
    confidence: 0.75,
  },
];

export function normalizeArabic(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function level(score: number): ConfidenceLevel {
  return score >= 0.85 ? 'high' : score >= CLARIFY_BELOW ? 'medium' : 'low';
}

const OPENERS: AIIntent[] = ['greeting', 'gratitude'];

export function classifyIntent(message: string, hasAttachments = false): IntentClassification {
  const text = normalizeArabic(message);
  if (!text) return { intent: 'unclear', confidence: 'low', confidenceScore: 0, needsClarification: true };

  for (const rule of PATTERN_RULES) {
    const match = rule.patterns.map(p => p.exec(text)).find(m => m !== null);
    if (match) {
      // "Thanks, and which invoices are overdue?" is the question, not the thanks.
      if (OPENERS.includes(rule.intent)) {
        const rest = text.slice(match.index + match[0].length).replace(/^[\s,،.!?؟؛:;-]+/, '');
        const inner = rest ? classifyIntent(rest, hasAttachments) : null;
        if (inner && inner.intent !== 'unclear') return inner;
      }
      // A very short message gives less to go on.
      const score = text.length < 6 && rule.intent !== 'greeting' && rule.intent !== 'gratitude' ? rule.confidence - 0.2 : rule.confidence;
      return { intent: rule.intent, confidence: level(score), confidenceScore: score, needsClarification: score < CLARIFY_BELOW, matchedRule: rule.name };
    }
  }
  if (hasAttachments) {
    return { intent: 'document_question', confidence: 'medium', confidenceScore: 0.7, needsClarification: false, matchedRule: 'attachment' };
  }
  return { intent: 'unclear', confidence: 'low', confidenceScore: 0.3, needsClarification: true };
}
