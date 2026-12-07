/**
 * AI-02 review (W3b-09): what a person edits, what still needs their check, and the record a
 * confirmed document becomes. Pure, so the screen and its tests agree; the database decides.
 */
import Decimal from 'decimal.js';
import { isCurrencyCode, money, parseMajor, toMajorString } from '@/sme/money';
import { QUANTITY_PATTERN } from '@/sme/receivables/domain/totals';
import { AMOUNT_FIELDS, FIELD_NAMES, type DocumentKind, type FieldName, type FieldReading, type LineItem } from './fields';

export type FieldDraft = Record<FieldName, string>;
export type ReviewValues = Record<FieldName, string | null>;
export type DraftError = 'invalid_amount' | 'invalid_date' | 'invalid_currency' | 'too_long';
export type ReviewTarget = 'bill' | 'invoice' | 'transaction' | 'none';

const isAmount = (f: FieldName) => (AMOUNT_FIELDS as readonly string[]).includes(f);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT: Partial<Record<FieldName, number>> = { issuer_name: 200, document_number: 60 };

function asciiDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/[٬,\s]/g, '')
    .trim();
}

/** Minor units as major text in the currency, or the minor string when the currency is unknown. */
export function majorText(minor: string | null, currency: string | null): string {
  if (minor === null) return '';
  return currency && isCurrencyCode(currency) ? toMajorString(money(BigInt(minor), currency)) : minor;
}

/** The text a person edits: amounts in major units of the document's currency, the rest as read. */
export function draftFromFields(read: Record<FieldName, FieldReading>): FieldDraft {
  const currency = read.currency?.value ?? null;
  const draft = {} as FieldDraft;
  for (const f of FIELD_NAMES) {
    const v = read[f]?.value ?? null;
    draft[f] = isAmount(f) ? majorText(v, currency) : v ?? '';
  }
  return draft;
}

/**
 * The values to confirm. A field left as it was sends exactly what was read, so it does not count
 * as edited; an edited one is parsed. Amounts follow the currency, so changing the currency
 * re-reads every amount in it.
 */
export function valuesFromDraft(draft: FieldDraft, read: Record<FieldName, FieldReading>): { values: ReviewValues; errors: Partial<Record<FieldName, DraftError>> } {
  const initial = draftFromFields(read);
  const values = {} as ReviewValues;
  const errors: Partial<Record<FieldName, DraftError>> = {};
  const currencyText = draft.currency.trim().toUpperCase();
  const currency = currencyText || null;
  if (currency && !isCurrencyCode(currency)) errors.currency = 'invalid_currency';
  const currencyChanged = currency !== (read.currency?.value ?? null);

  for (const f of FIELD_NAMES) {
    const text = draft[f].trim();
    const unchanged = text === initial[f].trim();
    if (f === 'currency') { values.currency = currency; continue; }
    if (isAmount(f)) {
      if (unchanged && !currencyChanged) { values[f] = read[f]?.value ?? null; continue; }
      if (!text) { values[f] = null; continue; }
      // Zeros after the last significant decimal say nothing: 100.000 is 100 in any currency.
      const ascii = asciiDigits(text).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      if (!currency || errors.currency || !/^[0-9]+(\.[0-9]+)?$/.test(ascii)) { errors[f] = 'invalid_amount'; values[f] = null; continue; }
      try {
        values[f] = parseMajor(ascii, currency as Parameters<typeof parseMajor>[1]).minor.toString();
      } catch {
        errors[f] = 'invalid_amount';
        values[f] = null;
      }
      continue;
    }
    if (unchanged) { values[f] = read[f]?.value ?? null; continue; }
    if (!text) { values[f] = null; continue; }
    if ((f === 'issue_date' || f === 'due_date') && !DATE.test(text)) { errors[f] = 'invalid_date'; values[f] = null; continue; }
    if ((MAX_TEXT[f] ?? Infinity) < text.length) { errors[f] = 'too_long'; values[f] = null; continue; }
    values[f] = text;
  }
  return { values, errors };
}

/** Fields whose value differs from what was read: the database counts these as reviewed. */
export function editedFields(values: ReviewValues, read: Record<FieldName, FieldReading>): FieldName[] {
  return FIELD_NAMES.filter(f => values[f] !== (read[f]?.value ?? null));
}

/** Fields that must be checked and are neither ticked nor edited yet. */
export function stillToCheck(required: readonly string[], values: ReviewValues, read: Record<FieldName, FieldReading>, confirmed: ReadonlySet<FieldName>): FieldName[] {
  const edited = new Set(editedFields(values, read));
  return FIELD_NAMES.filter(f => required.includes(f) && !confirmed.has(f) && !edited.has(f));
}

/** What a document usually becomes; the person can choose otherwise. */
export function defaultTarget(kind: DocumentKind | null): ReviewTarget {
  if (kind === 'invoice' || kind === 'utility_bill') return 'bill';
  if (kind === 'receipt') return 'transaction';
  return 'none';
}

export interface LineDraft { description: string; quantity: string; unitPrice: string; taxPercent: string }

/**
 * The first lines of a draft bill or invoice: the document's own lines when they add up to its
 * subtotal, otherwise one line for the whole amount before tax. Tax is left at 0: the person
 * enters the rate printed on the document; none is suggested.
 */
export function linesFromDocument(items: LineItem[], values: ReviewValues, description: string): LineDraft[] {
  const currency = values.currency;
  const net = values.subtotal ?? (values.tax_amount === null || values.tax_amount === '0' ? values.total : null);
  const usable = items.filter(i => i.description.trim() && i.unit_price_minor !== null && i.quantity !== null && QUANTITY_PATTERN.test(i.quantity));
  if (net !== null && usable.length > 0 && usable.length === items.length) {
    const sum = usable.reduce((s, i) => s.plus(new Decimal(i.quantity!).times(i.unit_price_minor!).toDecimalPlaces(0, Decimal.ROUND_HALF_UP)), new Decimal(0));
    if (sum.equals(net)) {
      return usable.map(i => ({ description: i.description.trim().slice(0, 500), quantity: i.quantity!, unitPrice: majorText(i.unit_price_minor, currency), taxPercent: '0' }));
    }
  }
  return [{ description: description.slice(0, 500), quantity: '1', unitPrice: majorText(net, currency), taxPercent: '0' }];
}
