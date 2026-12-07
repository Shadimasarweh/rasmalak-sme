import { describe, expect, it } from 'vitest';
import type { FieldName, FieldReading } from './fields';
import { defaultTarget, draftFromFields, editedFields, linesFromDocument, stillToCheck, valuesFromDraft } from './review';

const r = (value: string | null, confidence = 0.95): FieldReading => ({ value, confidence });
const READ: Record<FieldName, FieldReading> = {
  issuer_name: r('Al-Quds Packaging'), document_number: r('AQ-77'), issue_date: r('2026-11-20'), due_date: r(null, 0),
  currency: r('JOD'), subtotal: r('100000'), tax_amount: r('16000'), total: r('116000', 0.6),
};

describe('draft and values', () => {
  it('shows amounts in dinars and sends untouched fields exactly as read', () => {
    const draft = draftFromFields(READ);
    expect(draft).toMatchObject({ subtotal: '100.000', total: '116.000', due_date: '', currency: 'JOD' });
    const { values, errors } = valuesFromDraft(draft, READ);
    expect(errors).toEqual({});
    expect(values).toEqual({ issuer_name: 'Al-Quds Packaging', document_number: 'AQ-77', issue_date: '2026-11-20', due_date: null,
      currency: 'JOD', subtotal: '100000', tax_amount: '16000', total: '116000' });
    expect(editedFields(values, READ)).toEqual([]);
  });

  it('parses an edited amount, Arabic digits included, and counts it as edited', () => {
    const { values } = valuesFromDraft({ ...draftFromFields(READ), total: '١١٦٫٥' }, READ);
    expect(values.total).toBe('116500');
    expect(editedFields(values, READ)).toEqual(['total']);
  });

  it('refuses amounts with more decimals than the currency, bad dates and unknown currencies', () => {
    expect(valuesFromDraft({ ...draftFromFields(READ), total: '1.2345' }, READ).errors).toEqual({ total: 'invalid_amount' });
    expect(valuesFromDraft({ ...draftFromFields(READ), total: '-5' }, READ).errors).toEqual({ total: 'invalid_amount' });
    expect(valuesFromDraft({ ...draftFromFields(READ), due_date: '20/12/2026' }, READ).errors).toEqual({ due_date: 'invalid_date' });
    expect(valuesFromDraft({ ...draftFromFields(READ), currency: 'XYZ' }, READ).errors).toMatchObject({ currency: 'invalid_currency' });
  });

  it('re-reads every amount when the currency changes', () => {
    const { values } = valuesFromDraft({ ...draftFromFields(READ), currency: 'usd' }, READ);
    expect(values).toMatchObject({ currency: 'USD', subtotal: '10000', tax_amount: '1600', total: '11600' });
    expect(editedFields(values, READ)).toEqual(['currency', 'subtotal', 'tax_amount', 'total']);
  });
});

describe('what still needs a check', () => {
  it('is every required field neither ticked nor edited', () => {
    const { values } = valuesFromDraft(draftFromFields(READ), READ);
    expect(stillToCheck(['total', 'currency'], values, READ, new Set())).toEqual(['currency', 'total']);
    expect(stillToCheck(['total', 'currency'], values, READ, new Set(['currency']))).toEqual(['total']);
    const edited = valuesFromDraft({ ...draftFromFields(READ), total: '116.5' }, READ).values;
    expect(stillToCheck(['total'], edited, READ, new Set())).toEqual([]);
  });
});

describe('what a document becomes', () => {
  it('suggests a bill for invoices and utility bills, a transaction for receipts', () => {
    expect(defaultTarget('invoice')).toBe('bill');
    expect(defaultTarget('utility_bill')).toBe('bill');
    expect(defaultTarget('receipt')).toBe('transaction');
    expect(defaultTarget('bank_statement')).toBe('none');
    expect(defaultTarget(null)).toBe('none');
  });

  it('uses the document lines when they add up to its subtotal, and never a tax rate', () => {
    const values = valuesFromDraft(draftFromFields(READ), READ).values;
    const items = [
      { description: 'Boxes', quantity: '2', unit_price_minor: '25000', amount_minor: '50000', confidence: 0.9 },
      { description: 'Tape', quantity: '10', unit_price_minor: '5000', amount_minor: '50000', confidence: 0.9 },
    ];
    expect(linesFromDocument(items, values, 'AQ-77')).toEqual([
      { description: 'Boxes', quantity: '2', unitPrice: '25.000', taxPercent: '0' },
      { description: 'Tape', quantity: '10', unitPrice: '5.000', taxPercent: '0' },
    ]);
  });

  it('falls back to one line for the amount before tax when the lines do not add up', () => {
    const values = valuesFromDraft(draftFromFields(READ), READ).values;
    const items = [{ description: 'Boxes', quantity: '1', unit_price_minor: '90000', amount_minor: '90000', confidence: 0.9 }];
    expect(linesFromDocument(items, values, 'Al-Quds Packaging AQ-77')).toEqual([{ description: 'Al-Quds Packaging AQ-77', quantity: '1', unitPrice: '100.000', taxPercent: '0' }]);
    const noSubtotal = { ...values, subtotal: null, tax_amount: null };
    expect(linesFromDocument([], noSubtotal, 'x')[0].unitPrice).toBe('116.000');
    expect(linesFromDocument([], { ...values, subtotal: null }, 'x')[0].unitPrice).toBe('');
  });
});
