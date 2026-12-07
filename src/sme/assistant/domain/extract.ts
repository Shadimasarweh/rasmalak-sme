import { normalizeArabic } from '@/ai/orchestrator/intentClassifier';
import { asciiDigits, canonicalDecimal, numberWords } from './numbers';

// What a hiring question says, read by rule from the owner's own words: how many people, the
// monthly wage and the start date. Nothing is guessed; what is not said stays missing, and the
// assistant asks for it (W3b-07 step 4, pilot scenario AI-S01).

export interface HiringParams { count?: number; wage_minor?: string; start_date?: string }

const HIRING = /(اوظف|وظف|توظيف|موظف|موظفين|عامل|عمال|اشغل|hire|hiring|employ|recruit|staff|designer|assistant)/i;

const MONTHS: Array<[RegExp, number]> = [
  [/كانون الثاني|يناير|january|\bjan\b/i, 1], [/شباط|فبراير|february|\bfeb\b/i, 2], [/اذار|مارس|march|\bmar\b/i, 3],
  [/نيسان|ابريل|april|\bapr\b/i, 4], [/ايار|مايو|\bmay\b/i, 5], [/حزيران|يونيو|june|\bjun\b/i, 6], [/تموز|يوليو|july|\bjul\b/i, 7],
  [/(?<![ا-ي])اب(?![ا-ي])|اغسطس|august|\baug\b/i, 8], [/ايلول|سبتمبر|september|\bsep\b/i, 9], [/تشرين الاول|اكتوبر|october|\boct\b/i, 10],
  [/تشرين الثاني|نوفمبر|november|\bnov\b/i, 11], [/كانون الاول|ديسمبر|december|\bdec\b/i, 12],
];

export function isHiring(message: string): boolean {
  return HIRING.test(normalizeArabic(message));
}

function firstOfMonth(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

function majorToMinor(major: string): string | undefined {
  const [i, f = ''] = canonicalDecimal(major).split('.');
  if (f.length > 3) return undefined;
  const minor = BigInt(i + f.padEnd(3, '0'));
  return minor > 0n ? minor.toString() : undefined;
}

export function extractHiring(message: string, today: string): HiringParams {
  const text = asciiDigits(normalizeArabic(message)).toLowerCase();
  const out: HiringParams = {};

  const counted = text.match(/(\d{1,3})\s*(موظف|موظفين|عامل|عمال|اشخاص|شخص|people|persons|employees|staff|hires|workers|designers)/);
  if (counted) out.count = Number(counted[1]);
  else {
    const words = numberWords(text);
    if (words.length && HIRING.test(text)) out.count = words[0];
  }

  // A money amount next to its currency, or after the word for wage or salary.
  const money = text.match(/(\d[\d,]*(?:\.\d+)?)\s*(دينار|د\.?ا|jod|jd)/) ?? text.match(/(راتب|الراتب|رواتب|اجر|الاجر|wage|salary|pay)\D{0,15}(\d[\d,]*(?:\.\d+)?)/);
  if (money) {
    const amount = money[1] && /\d/.test(money[1]) ? money[1] : money[2];
    const minor = majorToMinor(amount);
    if (minor) out.wage_minor = minor;
  }

  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  if (iso) out.start_date = iso[0];
  else if (/(الشهر الجاي|الشهر القادم|الشهر الياي|next month)/.test(text)) out.start_date = month === 12 ? firstOfMonth(year + 1, 1) : firstOfMonth(year, month + 1);
  else if (/(هالشهر|هذا الشهر|this month|من اليوم|from today|right away|فورا)/.test(text)) out.start_date = today;
  else {
    const named = MONTHS.find(([p]) => p.test(text));
    if (named) out.start_date = firstOfMonth(named[1] < month ? year + 1 : year, named[1]);
  }
  return out;
}

export function missingHiring(p: HiringParams): Array<'wage' | 'start_date'> {
  return [...(p.wage_minor ? [] : ['wage' as const]), ...(p.start_date ? [] : ['start_date' as const])];
}
