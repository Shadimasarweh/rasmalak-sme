import type { EvidenceItem, EvidenceValue } from '@/ai/context/sliceTypes';
import type { ValidationResult } from '@/ai/validation/pipeline';
import { canonicalDecimal, findNumbers, numberWords } from './numbers';

// W3b-07 step 5: every number in an answer must come from the evidence (as minor units, major
// units, rounded to the precision shown, or a percentage) or from the user's own message. Anything
// else is a violation. JOD amounts are three-decimal minor units (fils).

const MINOR_DIGITS = 3;

function addDecimal(set: Set<string>, text: string): void {
  if (/^-?\d+(\.\d+)?$/.test(text)) set.add(canonicalDecimal(text.replace(/^-/, '')));
}

function minorToMajor(minor: string): string {
  const neg = minor.startsWith('-');
  const digits = (neg ? minor.slice(1) : minor).padStart(MINOR_DIGITS + 1, '0');
  return canonicalDecimal(`${digits.slice(0, -MINOR_DIGITS)}.${digits.slice(-MINOR_DIGITS)}`);
}

function collect(set: Set<string>, key: string, value: EvidenceValue | EvidenceValue[]): void {
  if (Array.isArray(value)) { value.forEach(v => collect(set, key, v)); return; }
  if (value === null || typeof value === 'boolean') return;
  const text = String(value);
  addDecimal(set, text);
  if (/_minor$/.test(key) && /^-?\d+$/.test(text)) addDecimal(set, minorToMajor(text));
  // Digits inside text (dates, references, labels) may be repeated as they are.
  for (const n of findNumbers(text)) set.add(n.value);
}

export function supportedNumbers(evidence: EvidenceItem[], userMessage: string): Set<string> {
  const set = new Set<string>();
  for (const item of evidence) {
    for (const [key, value] of Object.entries(item.values)) collect(set, key, value);
    for (const text of [item.label, item.as_of ?? '']) for (const n of findNumbers(text)) set.add(n.value);
  }
  for (const n of findNumbers(userMessage)) set.add(n.value);
  for (const n of numberWords(userMessage)) set.add(String(n));
  return set;
}

/** Whether a supported value, rounded half away from zero to the shown precision, gives the shown number. */
function matches(shown: string, supported: Set<string>): boolean {
  if (supported.has(shown)) return true;
  const decimals = shown.includes('.') ? shown.split('.')[1].length : 0;
  for (const s of supported) {
    if (!s.includes('.')) continue;
    const [i, f] = s.split('.');
    if (f.length <= decimals) continue;
    const scaled = BigInt(i + f.slice(0, decimals).padEnd(decimals, '0'));
    const rounded = Number(f[decimals]) >= 5 ? scaled + 1n : scaled;
    const text = rounded.toString().padStart(decimals + 1, '0');
    const candidate = decimals ? canonicalDecimal(`${text.slice(0, -decimals)}.${text.slice(-decimals)}`) : text;
    if (candidate === shown) return true;
  }
  return false;
}

export function checkEvidence(answer: string, evidence: EvidenceItem[], userMessage: string): ValidationResult {
  const supported = supportedNumbers(evidence, userMessage);
  const unsupported = findNumbers(answer).filter(n => !matches(n.value, supported));
  return {
    passed: unsupported.length === 0,
    stage: 'evidence',
    errors: unsupported.map(n => ({ code: 'UNSUPPORTED_NUMBER', message: `"${n.raw}" is not in the evidence or the question`, severity: 'error' as const })),
  };
}
