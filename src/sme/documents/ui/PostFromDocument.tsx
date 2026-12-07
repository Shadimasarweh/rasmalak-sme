'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useOrgPermission } from '@/store/orgStore';
import { errorText, smeApi } from '@/sme/api/client';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import type { AccountSummary } from '@/sme/ledger/types';
import { DataState } from '@/sme/ui/DataState';
import { Field, FormError, card, formGrid, input, muted, primaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import type { DocumentDetail } from './client';

/**
 * A confirmed document kept for a transaction is posted only here, by the person: the amount is
 * the confirmed total, in an account of the confirmed currency. The database checks both.
 */
export function PostFromDocument({ orgId, doc, onPosted }: { orgId: string; doc: DocumentDetail; onPosted: () => void }) {
  const L = useLedgerText();
  const canPost = useOrgPermission('sme.ledger.post');
  const key = useIdempotencyKey();
  const fields = doc.reviewed?.fields;
  const total = fields?.total?.value ?? null;
  const currency = fields?.currency?.value ?? null;
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [valueDate, setValueDate] = useState(fields?.issue_date?.value ?? todayInAmman());
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [description, setDescription] = useState([fields?.issuer_name?.value, fields?.document_number?.value].filter(Boolean).join(' · ').slice(0, 500));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    smeApi<{ items: AccountSummary[] }>('accounts', { orgId }).then(r => {
      if (ignore || !r.ok) return;
      const usable = r.data.items.filter(a => a.status === 'active' && a.currency === currency);
      setAccounts(usable);
      setAccountId(a => a || usable[0]?.id || '');
    });
    return () => { ignore = true; };
  }, [orgId, currency]);

  if (!total || !currency) return <DataState state="partial" message={L.t('sme.doc.post.noTotal')} />;
  if (!canPost) return <DataState state="denied" message={L.t('sme.doc.post.denied')} />;

  const post = async () => {
    if (!accountId || busy) return;
    setBusy(true); setError(null);
    const r = await smeApi<{ transaction_id: string }>('transactions', {
      orgId, method: 'POST', idempotencyKey: key.current(),
      body: { account_id: accountId, value_date: valueDate, amount_minor: direction === 'out' ? `-${total}` : total, description: description.trim() || undefined, document_id: doc.id },
    });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error, L.intl.locale));
    key.rotate();
    onPosted();
  };

  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }} aria-labelledby="doc-post" data-testid="document-post">
      <h2 id="doc-post" style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{L.t('sme.doc.post.title')}</h2>
      <p style={muted}>{L.t('sme.doc.post.help', { amount: L.amount(total, currency) })}</p>
      {accounts === null ? <DataState state="loading" /> : accounts.length === 0 ? (
        <DataState state="empty" message={L.t('sme.doc.post.noAccount', { currency })}
          action={<Link href="/sme/money/accounts" style={{ color: 'var(--ds-primary)', fontSize: '13px' }}>{L.t('sme.money.accounts.add')}</Link>} />
      ) : (
        <>
          <div style={formGrid}>
            <Field text={L.t('sme.money.tx.account')}>
              <select value={accountId} onChange={e => setAccountId(e.target.value)} style={input}>
                {accounts.map(a => <option key={a.id} value={a.id}>{`${L.localName(a.name, a.nameAr)} (${a.currency})`}</option>)}
              </select>
            </Field>
            <Field text={L.t('sme.doc.post.date')}><input type="date" value={valueDate} onChange={e => setValueDate(e.target.value)} style={input} /></Field>
            <Field text={L.t('sme.doc.post.direction')}>
              <select value={direction} onChange={e => setDirection(e.target.value as 'out' | 'in')} style={input}>
                <option value="out">{L.t('sme.doc.post.out')}</option>
                <option value="in">{L.t('sme.doc.post.in')}</option>
              </select>
            </Field>
            <Field text={L.t('sme.money.form.description')}><input value={description} dir="auto" onChange={e => setDescription(e.target.value)} style={input} /></Field>
          </div>
          <FormError message={error} />
          <div>
            <button type="button" style={primaryButton} disabled={busy || !accountId} onClick={() => void post()}>
              {L.t('sme.doc.post.submit', { amount: L.amount(total, currency) })}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
