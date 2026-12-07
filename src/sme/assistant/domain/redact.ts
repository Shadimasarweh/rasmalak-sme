import { asciiDigits } from './numbers';

// Personal data masked before anything is stored (W3b-07 step 6): emails, IBANs, phone numbers and
// Jordanian national numbers. The reader sees the original; the database keeps the masked text.

export type RedactionKind = 'email' | 'iban' | 'phone' | 'national_id';
export type RedactionLog = Partial<Record<RedactionKind, number>>;

const D = '[0-9٠-٩۰-۹]';
const RULES: Array<{ kind: RedactionKind; pattern: RegExp }> = [
  { kind: 'email', pattern: /[\w.+-]+@[\w-]+(\.[\w-]+)+/g },
  { kind: 'iban', pattern: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g },
  // Jordanian mobiles (07 7/8/9 …) with or without +962 / 00962.
  { kind: 'phone', pattern: new RegExp(`(?:(?:\\+|00)?(?:962|٩٦٢)[\\s-]?)?(?:0|٠)?(?:7|٧)[789٧٨٩](?:[\\s-]?${D}){7}`, 'g') },
  { kind: 'national_id', pattern: new RegExp(`(?<!${D})${D}{10}(?!${D})`, 'g') },
];

export function redact(text: string): { text: string; log: RedactionLog } {
  const log: RedactionLog = {};
  let out = text;
  for (const { kind, pattern } of RULES) {
    out = out.replace(pattern, match => {
      // A run of digits that is really a sum of money (has separators) is not an identifier.
      if (kind === 'national_id' && /[.,٫٬]/.test(asciiDigits(match))) return match;
      log[kind] = (log[kind] ?? 0) + 1;
      return `[${kind}]`;
    });
  }
  return { text: out, log };
}
