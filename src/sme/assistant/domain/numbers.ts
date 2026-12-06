// Numbers as people write them in Arabic and English: Arabic-Indic and Persian digits, the
// Arabic decimal (٫) and thousands (٬) separators, percent signs and number words.

const ARABIC_INDIC = /[٠-٩]/g;
const PERSIAN = /[۰-۹]/g;

export function asciiDigits(text: string): string {
  return text
    .replace(ARABIC_INDIC, d => String(d.charCodeAt(0) - 0x0660))
    .replace(PERSIAN, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}

export interface FoundNumber {
  raw: string;
  /** Canonical decimal: no thousands separators, no leading or trailing zeros. */
  value: string;
  percent: boolean;
}

/** "1,500.50" → "1500.5"; "007" → "7"; "2.000" → "2". */
export function canonicalDecimal(text: string): string {
  const [int, frac = ''] = text.replace(/,/g, '').split('.');
  const i = int.replace(/^0+(?=\d)/, '');
  const f = frac.replace(/0+$/, '');
  return f ? `${i}.${f}` : i;
}

const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(\s*[%٪])?/g;

export function findNumbers(text: string): FoundNumber[] {
  const ascii = asciiDigits(text);
  const out: FoundNumber[] = [];
  for (const m of ascii.matchAll(NUMBER)) {
    const raw = m[0].trim();
    out.push({ raw, value: canonicalDecimal(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]), percent: Boolean(m[3]) });
  }
  return out;
}

// Counts people say in words, so "two employees" in a question supports a "2" in the answer.
const WORDS: Record<string, number> = {
  واحد: 1, واحده: 1, واحدة: 1, اثنين: 2, اثنان: 2, ثنين: 2, تنين: 2, ثلاث: 3, ثلاثه: 3, ثلاثة: 3, تلات: 3, تلاته: 3, اربع: 4, اربعه: 4, أربعة: 4, أربع: 4,
  خمس: 5, خمسه: 5, خمسة: 5, ست: 6, سته: 6, ستة: 6, سبع: 7, سبعه: 7, سبعة: 7, ثمان: 8, ثماني: 8, ثمانية: 8, تسع: 9, تسعه: 9, تسعة: 9, عشر: 10, عشره: 10, عشرة: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
};

/** Numbers stated in words, including the Arabic dual («موظفين» after a count reads as two). */
export function numberWords(text: string): number[] {
  const out: number[] = [];
  for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) {
    if (w in WORDS) out.push(WORDS[w]);
  }
  return out;
}
