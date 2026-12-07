'use client';

import { PartyPicker, type PartyRef } from '@/sme/parties/ui/PartyPicker';
import { REGISTERS } from '@/sme/registers/ui/config';
import { QUANTITY_PATTERN, invoiceTotals, percentToBp } from '@/sme/receivables/domain/totals';
import { Field, input, muted, parseAmount, secondaryButton, useLedgerText } from '@/sme/ledger/ui/shared';
import type { LineDraft, ReviewValues } from '../domain/review';

export type RecordKind = 'bill' | 'invoice';
export type RecordProblem = 'partyRequired' | 'issueDateMissing' | 'currencyMissing' | 'linesInvalid' | 'dueBeforeIssue' | 'totalDiffers';

/**
 * The draft bill or invoice a confirmed document becomes, or why it cannot be made yet. Its total
 * must equal the document's confirmed total, so the record says what the document says.
 */
export function recordBody(kind: RecordKind, party: PartyRef | null, lines: LineDraft[], values: ReviewValues, note: string):
  { ok: true; body: Record<string, unknown> } | { ok: false; problem: RecordProblem; totals?: { lines: bigint; document: bigint } } {
  const cfg = REGISTERS[kind];
  if (!party) return { ok: false, problem: 'partyRequired' };
  if (!values.issue_date) return { ok: false, problem: 'issueDateMissing' };
  if (!values.currency) return { ok: false, problem: 'currencyMissing' };
  const currency = values.currency;
  const parsed = lines.map(l => ({ description: l.description.trim(), quantity: l.quantity.trim(), unitPriceMinor: parseAmount(l.unitPrice, currency), taxRateBp: percentToBp(l.taxPercent) }));
  const valid = parsed.length > 0 && parsed.every(l => l.description && QUANTITY_PATTERN.test(l.quantity) && Number(l.quantity) > 0 && l.unitPriceMinor !== null && l.unitPriceMinor >= 0n && l.taxRateBp !== null);
  if (!valid) return { ok: false, problem: 'linesInvalid' };
  const totals = invoiceTotals(parsed.map(l => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor!, taxRateBp: l.taxRateBp! })));
  if (totals.total <= 0n) return { ok: false, problem: 'linesInvalid' };
  if (values.total !== null && totals.total !== BigInt(values.total)) return { ok: false, problem: 'totalDiffers', totals: { lines: totals.total, document: BigInt(values.total) } };
  const due = values.due_date ?? values.issue_date;
  if (due < values.issue_date) return { ok: false, problem: 'dueBeforeIssue' };
  return {
    ok: true,
    body: {
      ...('companyId' in party ? { [`${cfg.party}_company_id`]: party.companyId } : { [`${cfg.party}_contact_id`]: party.contactId }),
      [cfg.refField]: values.document_number?.slice(0, 60) || undefined,
      issue_date: values.issue_date, due_date: due, currency, status: 'draft', notes: note.slice(0, 2000),
      lines: parsed.map(l => ({ description: l.description.slice(0, 500), quantity: l.quantity, unit_price_minor: l.unitPriceMinor!.toString(), tax_rate_bp: l.taxRateBp! })),
      expected: { subtotal_minor: totals.subtotal.toString(), tax_minor: totals.tax.toString(), total_minor: totals.total.toString() },
    },
  };
}

export function RecordFromDocument({ kind, party, onParty, lines, onLines, values }: {
  kind: RecordKind; party: PartyRef | null; onParty: (p: PartyRef | null) => void; lines: LineDraft[]; onLines: (l: LineDraft[]) => void; values: ReviewValues;
}) {
  const L = useLedgerText();
  const cfg = REGISTERS[kind];
  const currency = values.currency ?? 'JOD';
  const setLine = (i: number, patch: Partial<LineDraft>) => onLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const parsed = lines.map(l => ({ quantity: l.quantity.trim(), unitPriceMinor: parseAmount(l.unitPrice, currency), taxRateBp: percentToBp(l.taxPercent) }));
  const ready = parsed.every(l => QUANTITY_PATTERN.test(l.quantity) && l.unitPriceMinor !== null && l.taxRateBp !== null);
  const totals = ready ? invoiceTotals(parsed.map(l => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor!, taxRateBp: l.taxRateBp! }))) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }} data-testid="document-record">
      <PartyPicker role={cfg.partyRole} value={party} onChange={onParty} label={L.t(`${cfg.msg}.form.customer`)} />
      <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <legend style={{ fontSize: '14px', fontWeight: 600, color: 'var(--ds-text-heading)', marginBottom: '6px' }}>{L.t(`${cfg.msg}.form.lines`)}</legend>
        {lines.map((l, i) => (
          <div key={i} data-testid="invoice-line" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px', alignItems: 'end' }}>
            <Field text={L.t(`${cfg.msg}.form.lineDescription`)}><input value={l.description} dir="auto" onChange={e => setLine(i, { description: e.target.value })} style={input} /></Field>
            <Field text={L.t(`${cfg.msg}.form.quantity`)}><input value={l.quantity} inputMode="decimal" dir="ltr" onChange={e => setLine(i, { quantity: e.target.value })} style={input} /></Field>
            <Field text={L.t(`${cfg.msg}.form.unitPrice`, { currency })}><input value={l.unitPrice} inputMode="decimal" dir="ltr" onChange={e => setLine(i, { unitPrice: e.target.value })} style={input} /></Field>
            <Field text={L.t(`${cfg.msg}.form.taxPercent`)}><input value={l.taxPercent} inputMode="decimal" dir="ltr" onChange={e => setLine(i, { taxPercent: e.target.value })} style={input} /></Field>
            {lines.length > 1 && <button type="button" style={secondaryButton} onClick={() => onLines(lines.filter((_, j) => j !== i))}>{L.t(`${cfg.msg}.form.removeLine`)}</button>}
          </div>
        ))}
        <button type="button" style={{ ...secondaryButton, alignSelf: 'flex-start' }} onClick={() => onLines([...lines, { description: '', quantity: '1', unitPrice: '', taxPercent: '0' }])}>{L.t(`${cfg.msg}.form.addLine`)}</button>
        <p style={muted}>{L.t('sme.doc.record.taxHelp')}</p>
      </fieldset>
      {totals && (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'max-content max-content', gap: '4px 16px', fontSize: '14px' }} data-testid="document-record-totals">
          <dt style={{ color: 'var(--ds-text-muted)' }}>{L.t(`${cfg.msg}.subtotal`)}</dt><dd style={{ margin: 0 }}>{L.amount(totals.subtotal, currency)}</dd>
          <dt style={{ color: 'var(--ds-text-muted)' }}>{L.t(`${cfg.msg}.tax`)}</dt><dd style={{ margin: 0 }}>{L.amount(totals.tax, currency)}</dd>
          <dt style={{ fontWeight: 600 }}>{L.t(`${cfg.msg}.total`)}</dt><dd style={{ margin: 0, fontWeight: 600 }}>{L.amount(totals.total, currency)}</dd>
          {values.total !== null && (<><dt style={{ color: 'var(--ds-text-muted)' }}>{L.t('sme.doc.record.documentTotal')}</dt><dd style={{ margin: 0 }}>{L.amount(values.total, currency)}</dd></>)}
        </dl>
      )}
    </div>
  );
}
