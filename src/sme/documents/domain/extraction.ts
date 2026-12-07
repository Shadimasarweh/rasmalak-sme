/**
 * What the extraction model returned, made safe to store (W3b-09 steps 1 and 3). Ported from
 * consumer main @720f174 (src/ai/extractDocument.ts: fence stripping, server-side vendor
 * normalization), with field-level confidence instead of one document-level label.
 *
 * The model reads; it never computes (R15). Here, amounts are converted from the printed decimal
 * to minor units with the money module, every value is checked for its shape, and a value that
 * fails is dropped rather than guessed. Where the figures disagree with each other, their
 * confidence is lowered so a person must look at them. The text is kept as untrusted data (R18).
 */

import { MoneyError, isCurrencyCode, minorUnits, parseMajor, type CurrencyCode } from '@/sme/money';
import {
  AMOUNT_FIELDS, DOCUMENT_CONFIDENCE, DOCUMENT_KINDS, FIELD_NAMES,
  type DocumentConfidence, type DocumentKind, type FieldName, type FieldReading, type LineItem,
} from './fields';
import { lookupVendor } from './vendors';

export const EXTRACTION_VERSION = 'sme-doc/1';
export const MAX_TEXT = 20_000;
export const MAX_LINE_ITEMS = 20;
/** A confidence a field is capped at when the figures disagree, so it always needs a person. */
const DOUBTFUL = 0.5;

export type ExtractionCheck =
  | 'totals_disagree' | 'subtotal_above_total' | 'due_before_issue' | 'currency_assumed'
  | `invalid_${FieldName}`;

export interface NormalizedExtraction {
  kind: DocumentKind;
  document_confidence: DocumentConfidence;
  fields: Record<FieldName, FieldReading>;
  line_items: LineItem[];
  vendor_canonical: string | null;
  checks: ExtractionCheck[];
  text: string;
}

/** The JSON object in a model's reply, tolerating code fences and a stray line around it. */
export function parseModelJson(text: string): unknown {
  const cleaned = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  const json = first !== -1 && last > first ? cleaned.slice(first, last + 1) : cleaned;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function toAsciiDigits(s: string): string {
  return s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0));
}

/** Text as data: no control characters but line breaks and tabs, whitespace collapsed per line. */
export function cleanText(raw: string, max: number): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function confidenceOf(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function readField(raw: unknown): { value: unknown; confidence: number } {
  return isRecord(raw) ? { value: raw.value, confidence: confidenceOf(raw.confidence) } : { value: null, confidence: 0 };
}

function isoDate(v: string, today: string): string | null {
  const s = toAsciiDigits(v.trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  const year = Number(s.slice(0, 4));
  return year >= 1990 && s <= `${Number(today.slice(0, 4)) + 2}${today.slice(4)}` ? s : null;
}

/** A printed amount in minor units, or null. Zeros beyond the currency's decimals are dropped, never digits. */
export function amountMinor(v: string, currency: CurrencyCode): string | null {
  let s = toAsciiDigits(v.trim()).replace(/[\s ]/g, '').replace(/٫/g, '.').replace(/٬/g, ',');
  const digits = minorUnits(currency);
  const dot = s.indexOf('.');
  if (dot !== -1) {
    let fraction = s.slice(dot + 1);
    while (fraction.length > digits && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
    s = fraction ? `${s.slice(0, dot)}.${fraction}` : s.slice(0, dot);
  }
  try {
    const minor = parseMajor(s, currency).minor;
    return minor >= 0n ? minor.toString() : null;
  } catch (e) {
    if (e instanceof MoneyError) return null;
    throw e;
  }
}

function plainText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = cleanText(v, max + 1).replace(/\n/g, ' ');
  return s && s.length <= max ? s : null;
}

/**
 * The model's reply as fields the database accepts, or null when the reply is not an extraction
 * at all. `today` (Amman) bounds plausible dates.
 */
export function normalizeExtraction(raw: unknown, today: string): NormalizedExtraction | null {
  if (!isRecord(raw)) return null;
  const checks: ExtractionCheck[] = [];
  const fields = {} as Record<FieldName, FieldReading>;
  const set = (name: FieldName, value: string | null, confidence: number) => { fields[name] = { value, confidence: value === null ? 0 : confidence }; };
  const invalid = (name: FieldName, given: unknown) => { if (given !== null && given !== undefined && given !== '') checks.push(`invalid_${name}`); };

  // Currency first: the amounts are read in it.
  const cur = readField(raw.currency);
  const code = typeof cur.value === 'string' ? cur.value.trim().toUpperCase() : '';
  let currency: CurrencyCode;
  if (isCurrencyCode(code)) {
    currency = code;
    set('currency', code, cur.confidence);
  } else {
    // Unknown or missing: assume the base currency, with no confidence, so a person confirms it.
    invalid('currency', cur.value);
    currency = 'JOD';
    fields.currency = { value: 'JOD', confidence: 0 };
    checks.push('currency_assumed');
  }

  for (const name of ['issuer_name', 'document_number'] as const) {
    const f = readField(raw[name]);
    const value = plainText(f.value, name === 'issuer_name' ? 200 : 60);
    if (value === null) invalid(name, f.value);
    set(name, value, f.confidence);
  }
  for (const name of ['issue_date', 'due_date'] as const) {
    const f = readField(raw[name]);
    const value = typeof f.value === 'string' ? isoDate(f.value, today) : null;
    if (value === null) invalid(name, f.value);
    set(name, value, f.confidence);
  }
  for (const name of AMOUNT_FIELDS) {
    const f = readField(raw[name]);
    const value = typeof f.value === 'string' || typeof f.value === 'number' ? amountMinor(String(f.value), currency) : null;
    if (value === null) invalid(name, f.value);
    set(name, value, f.confidence);
  }

  // Figures that disagree are read wrong somewhere: a person checks all of them.
  const [sub, tax, total] = [fields.subtotal.value, fields.tax_amount.value, fields.total.value].map(v => (v === null ? null : BigInt(v)));
  const doubt = (...names: FieldName[]) => { for (const n of names) fields[n].confidence = Math.min(fields[n].confidence, DOUBTFUL); };
  if (sub !== null && tax !== null && total !== null && sub + tax !== total) {
    checks.push('totals_disagree');
    doubt('subtotal', 'tax_amount', 'total');
  } else if (sub !== null && total !== null && tax === null && sub > total) {
    checks.push('subtotal_above_total');
    doubt('subtotal', 'total');
  }
  if (fields.issue_date.value && fields.due_date.value && fields.due_date.value < fields.issue_date.value) {
    checks.push('due_before_issue');
    doubt('issue_date', 'due_date');
  }

  const items = Array.isArray(raw.line_items) ? raw.line_items.slice(0, MAX_LINE_ITEMS) : [];
  const line_items: LineItem[] = items.filter(isRecord).flatMap(item => {
    const description = plainText(item.description, 500);
    if (!description) return [];
    const quantity = typeof item.quantity === 'string' || typeof item.quantity === 'number' ? toAsciiDigits(String(item.quantity).trim()) : null;
    const money = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? amountMinor(String(v), currency) : null);
    return [{
      description,
      quantity: quantity && /^\d{1,15}(\.\d{1,3})?$/.test(quantity) ? quantity : null,
      unit_price_minor: money(item.unit_price),
      amount_minor: money(item.amount),
      confidence: confidenceOf(item.confidence),
    }];
  });

  const kind = DOCUMENT_KINDS.includes(raw.document_type as DocumentKind) ? (raw.document_type as DocumentKind) : 'other';
  const document_confidence = DOCUMENT_CONFIDENCE.includes(raw.document_confidence as DocumentConfidence)
    ? (raw.document_confidence as DocumentConfidence)
    : 'low';

  return {
    kind,
    document_confidence,
    fields: Object.fromEntries(FIELD_NAMES.map(n => [n, fields[n]])) as Record<FieldName, FieldReading>,
    line_items,
    vendor_canonical: lookupVendor(fields.issuer_name.value)?.canonical ?? null,
    checks,
    text: typeof raw.text === 'string' ? cleanText(raw.text, MAX_TEXT) : '',
  };
}

/**
 * The fields a person must confirm, as the database decides them (sme_document_record_extraction):
 * every field read below the threshold, and every field read when the document is uncertain.
 * The screen uses this only to explain; the database's list is the one enforced.
 */
export function fieldsNeedingReview(fields: Record<FieldName, FieldReading>, documentConfidence: DocumentConfidence, threshold: number): FieldName[] {
  return FIELD_NAMES.filter(n => fields[n].value !== null && (documentConfidence === 'low' || fields[n].confidence < threshold));
}
