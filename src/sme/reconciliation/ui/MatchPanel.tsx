'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/authStore';
import { useOrg, useOrgPermission } from '@/store/orgStore';
import { smeApi, errorText, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { isCurrencyCode, money, toMajorString } from '@/sme/money';
import { Chip, Field, FormError, formGrid, input, muted, parseAmount, primaryButton, secondaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import { NO_MATCH_REASONS, canMarkNoMatch, canMatch, validMatchAmount, type NoMatchReason } from '../domain/reconciliation';
import type { MatchOptions, TransactionReconciliation } from '../types';

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; options: MatchOptions };

const panel = { borderTop: '1px solid var(--ds-border)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '12px' } as const;
const subheading = { margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--ds-text-heading)' } as const;

/** FIN-02: what a receipt or payment is matched to, the open records it could match, and the "no invoice or bill needed" mark. */
export function MatchPanel({ orgId, transactionId, reconciliation, onChanged }: {
  orgId: string; transactionId: string; reconciliation: TransactionReconciliation; onChanged: () => void;
}) {
  const L = useLedgerText();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey(k => k + 1);
  const changed = () => { reload(); onChanged(); };

  useEffect(() => {
    let ignore = false;
    smeApi<MatchOptions>(`transactions/${transactionId}/match-options`, { orgId }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', options: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [orgId, transactionId, reloadKey]);

  if (load.status === 'loading') return <div style={panel}><DataState state="loading" /></div>;
  if (load.status === 'failed') return <div style={panel}><DataState state="failed" message={errorText(load.error, L.intl.locale)} onRetry={reload} /></div>;

  const o = load.options;
  if (o.status === null) return <div style={panel}><DataState state="denied" message={L.t('reconcile.panel.hidden')} /></div>;
  if (o.status === 'not_applicable') return <div style={panel}><p style={muted}>{L.t('reconcile.panel.notApplicable')}</p></div>;

  const fmt = (minor: string | bigint) => L.amount(minor, o.currency);
  const unmatched = BigInt(o.unmatched_minor ?? '0');

  return (
    <div style={panel} data-testid="match-panel">
      <p style={{ margin: 0, fontSize: '13px', color: 'var(--ds-text-body)' }}>
        {o.status === 'matched'
          ? L.t('reconcile.panel.fullyMatched')
          : BigInt(o.matched_minor ?? '0') === 0n
          ? L.t('reconcile.panel.none', { amount: fmt(o.amount_minor) })
          : L.t('reconcile.panel.progress', { matched: fmt(o.matched_minor ?? '0'), amount: fmt(o.amount_minor), left: fmt(unmatched) })}
      </p>

      {o.matches.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <h3 style={subheading}>{L.t('reconcile.panel.current')}</h3>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {o.matches.map(m => (
              <li key={`${m.kind}:${m.id}`} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '13px' }}>
                <Link href={`/sme/money/${m.kind === 'invoice' ? 'receivables' : 'payables'}/${m.id}`} style={{ color: 'var(--ds-primary)' }}>
                  {L.t(`reconcile.panel.${m.kind}`, { reference: m.reference ?? L.t('reconcile.panel.noReference') })}
                </Link>
                <span style={{ color: 'var(--ds-text-body)' }}>{fmt(m.matched_minor)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {o.status === 'no_match_needed' && reconciliation.mark && (
        <MarkedNote orgId={orgId} transactionId={transactionId} mark={reconciliation.mark} onDone={changed} />
      )}

      {canMatch(o.status) && unmatched > 0n && <Candidates orgId={orgId} options={o} unmatched={unmatched} onDone={changed} />}

      {canMarkNoMatch(o.status) && <MarkForm orgId={orgId} transactionId={transactionId} onDone={changed} />}
    </div>
  );
}

// ── Open invoices or bills ───────────────────────────────────

function Candidates({ orgId, options: o, unmatched, onDone }: { orgId: string; options: MatchOptions; unmatched: bigint; onDone: () => void }) {
  const L = useLedgerText();
  const inflow = o.direction === 'in';
  const canWrite = useOrgPermission(inflow ? 'sme.receivables.write' : 'sme.payables.write');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <h3 style={subheading}>{L.t(inflow ? 'reconcile.panel.candidatesIn' : 'reconcile.panel.candidatesOut', { currency: o.currency })}</h3>
      {o.candidates.length === 0 ? (
        <p style={muted}>{L.t(inflow ? 'reconcile.panel.noCandidatesIn' : 'reconcile.panel.noCandidatesOut', { currency: o.currency })}</p>
      ) : (
        <>
          <p style={muted}>{L.t('reconcile.panel.rankBasis')}</p>
          {!canWrite && <p style={muted}>{L.t(inflow ? 'reconcile.panel.noWritePermissionIn' : 'reconcile.panel.noWritePermissionOut')}</p>}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {o.candidates.map(c => (
              <CandidateRow key={c.candidate.id} orgId={orgId} transactionId={o.transaction_id} currency={o.currency} inflow={inflow}
                item={c} unmatched={unmatched} canWrite={canWrite} onDone={onDone} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function CandidateRow({ orgId, transactionId, currency, inflow, item, unmatched, canWrite, onDone }: {
  orgId: string; transactionId: string; currency: string; inflow: boolean;
  item: MatchOptions['candidates'][number]; unmatched: bigint; canWrite: boolean; onDone: () => void;
}) {
  const L = useLedgerText();
  const idem = useIdempotencyKey();
  const c = item.candidate;
  const majorOf = (minor: string) => (isCurrencyCode(currency) ? toMajorString(money(BigInt(minor), currency)) : '');
  const [amount, setAmount] = useState(majorOf(item.suggested_minor));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const minor = parseAmount(amount, currency);
    if (!validMatchAmount(minor, unmatched, BigInt(c.outstanding_minor))) return setError(L.t('reconcile.panel.invalidAmount'));
    setBusy(true);
    const r = await smeApi(`${c.kind === 'invoice' ? 'invoices' : 'bills'}/${c.id}/allocations`, {
      orgId, method: 'POST', idempotencyKey: idem.current(), body: { transaction_id: transactionId, amount_minor: minor!.toString() },
    });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error, L.intl.locale));
    idem.rotate();
    onDone();
  };

  return (
    <li data-testid="match-candidate" style={{ border: '1px solid var(--ds-border)', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <Link href={`/sme/money/${c.kind === 'invoice' ? 'receivables' : 'payables'}/${c.id}`} style={{ fontSize: '14px', color: 'var(--ds-primary)', fontWeight: 500 }}>
          {L.t(`reconcile.panel.${c.kind}`, { reference: c.reference ?? L.t('reconcile.panel.noReference') })}
        </Link>
        {c.party_name && <span style={{ fontSize: '13px', color: 'var(--ds-text-body)' }}>{c.party_name}</span>}
        <span style={muted}>{L.t('reconcile.panel.due', { date: L.date(c.due_date) })}</span>
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: '13px', color: 'var(--ds-text-body)' }}>{L.t('reconcile.panel.owed', { amount: L.amount(c.outstanding_minor, currency), total: L.amount(c.total_minor, currency) })}</span>
        {item.exactAmount && <Chip>{L.t('reconcile.panel.exact')}</Chip>}
        {item.sameParty && <Chip>{L.t(inflow ? 'reconcile.panel.sameCustomer' : 'reconcile.panel.sameSupplier')}</Chip>}
      </div>
      {canWrite && (
        <form onSubmit={submit} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '0 1 200px' }}>
            <Field text={L.t('reconcile.panel.amount', { currency })}>
              <input value={amount} inputMode="decimal" dir="ltr" onChange={e => setAmount(e.target.value)} style={input} />
            </Field>
          </div>
          <button type="submit" style={primaryButton} disabled={busy}>{L.t('reconcile.panel.confirm')}</button>
        </form>
      )}
      <FormError message={error} />
    </li>
  );
}

// ── No invoice or bill needed ────────────────────────────────

function MarkForm({ orgId, transactionId, onDone }: { orgId: string; transactionId: string; onDone: () => void }) {
  const L = useLedgerText();
  const canPost = useOrgPermission('sme.ledger.post');
  const idem = useIdempotencyKey();
  const [reason, setReason] = useState<NoMatchReason>('no_document');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canPost) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (reason === 'other' && !note.trim()) return setError(L.t('reconcile.mark.noteRequired'));
    setBusy(true);
    const r = await smeApi(`transactions/${transactionId}/no-match`, {
      orgId, method: 'POST', idempotencyKey: idem.current(), body: { reason_code: reason, note: note.trim() || undefined },
    });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error, L.intl.locale));
    idem.rotate();
    onDone();
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} aria-labelledby={`no-match-${transactionId}`} data-testid="no-match-form">
      <h3 id={`no-match-${transactionId}`} style={subheading}>{L.t('reconcile.mark.title')}</h3>
      <p style={muted}>{L.t('reconcile.mark.help')}</p>
      <div style={formGrid}>
        <Field text={L.t('reconcile.mark.reason')}>
          <select value={reason} onChange={e => setReason(e.target.value as NoMatchReason)} style={input}>
            {NO_MATCH_REASONS.map(r => <option key={r} value={r}>{L.t(`reconcile.reason.${r}`)}</option>)}
          </select>
        </Field>
        <Field text={L.t('reconcile.mark.note')}><input value={note} maxLength={500} onChange={e => setNote(e.target.value)} style={input} /></Field>
      </div>
      <FormError message={error} />
      <button type="submit" style={{ ...secondaryButton, alignSelf: 'flex-start' }} disabled={busy}>{L.t('reconcile.mark.confirm')}</button>
    </form>
  );
}

function MarkedNote({ orgId, transactionId, mark, onDone }: {
  orgId: string; transactionId: string; mark: NonNullable<TransactionReconciliation['mark']>; onDone: () => void;
}) {
  const L = useLedgerText();
  const who = useMemberName();
  const canPost = useOrgPermission('sme.ledger.post');
  const idem = useIdempotencyKey();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const withdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!reason.trim()) return setError(L.t('reconcile.mark.reasonRequired'));
    setBusy(true);
    const r = await smeApi(`transactions/${transactionId}/no-match/withdraw`, { orgId, method: 'POST', idempotencyKey: idem.current(), body: { reason: reason.trim() } });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error, L.intl.locale));
    idem.rotate();
    onDone();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="no-match-mark">
      <p style={{ margin: 0, fontSize: '13px', color: 'var(--ds-text-body)' }}>
        {L.t('reconcile.mark.current', { reason: L.t(`reconcile.reason.${mark.reason_code}`) })}
        {mark.note ? ` ${mark.note}` : ''}
      </p>
      <p style={muted}>{L.t('reconcile.mark.by', { who: who(mark.marked_by), when: L.dateTime(mark.marked_at) })}</p>
      {canPost && (
        <form onSubmit={withdraw} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 240px' }}>
            <Field text={L.t('reconcile.mark.withdrawReason')}><input value={reason} maxLength={500} onChange={e => setReason(e.target.value)} style={input} /></Field>
          </div>
          <button type="submit" style={secondaryButton} disabled={busy}>{L.t('reconcile.mark.withdraw')}</button>
        </form>
      )}
      <FormError message={error} />
    </div>
  );
}

function useMemberName() {
  const L = useLedgerText();
  const { orgMembers } = useOrg();
  const me = useAuthStore(s => s.user?.id);
  return (userId: string) => {
    if (userId === me) return L.t('sme.money.tx.you');
    const m = orgMembers.find(x => x.userId === userId);
    return (m && L.localName(m.displayName, m.displayNameAr)) || L.t('sme.money.tx.teamMember');
  };
}
