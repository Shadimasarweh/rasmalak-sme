'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { smeApi, errorText, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { card, muted, secondaryButton, useLedgerText } from '@/sme/ledger/ui/shared';
import type { ReconciliationSummary as Summary } from '../types';

export interface SummaryScope { account?: string; from?: string; to?: string; batch?: string }

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; summary: Summary };

function scopeQuery(scope: SummaryScope): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(scope)) if (v) params.set(k, v);
  return params.toString();
}

function useSummary(orgId: string, scope: SummaryScope, refreshKey: number) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const query = scopeQuery(scope);
  useEffect(() => {
    let ignore = false;
    smeApi<Summary>(`transactions/reconciliation${query ? `?${query}` : ''}`, { orgId }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', summary: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [orgId, query, refreshKey, retry]);
  return { load, retry: () => setRetry(k => k + 1) };
}

/**
 * What is still to match for the account, dates and import in view (R4: basis, as-of time, and
 * partial data when the caller can't see one of the registers).
 */
export function ReconciliationSummaryCard({ orgId, scope, refreshKey, onShowOutstanding }: {
  orgId: string; scope: SummaryScope; refreshKey: number; onShowOutstanding?: () => void;
}) {
  const L = useLedgerText();
  const { load, retry } = useSummary(orgId, scope, refreshKey);

  if (load.status === 'loading') return <DataState state="loading" />;
  if (load.status === 'failed') return <DataState state="failed" message={errorText(load.error, L.intl.locale)} onRetry={retry} />;
  const s = load.summary;
  if (s.counts.total === 0) return null;
  const outstanding = s.counts.unmatched + s.counts.partly_matched;

  return (
    <DataState state={s.counts.hidden > 0 ? 'partial' : 'validated'} message={s.counts.hidden > 0 ? L.t('reconcile.summary.hidden', { count: s.counts.hidden }) : undefined}>
      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px' }} aria-labelledby="reconciliation-summary-title" data-testid="reconciliation-summary">
        <h2 id="reconciliation-summary-title" style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{L.t('reconcile.summary.title')}</h2>
        {outstanding === 0 ? (
          <p style={{ margin: 0, fontSize: '14px', color: 'var(--ds-text-body)' }}>{L.t('reconcile.summary.allDone')}</p>
        ) : (
          <ul style={{ margin: 0, paddingInlineStart: '18px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '14px', color: 'var(--ds-text-body)' }}>
            {s.outstanding.map(o => (
              <li key={`${o.direction}:${o.currency}`}>
                {L.t(o.direction === 'in' ? 'reconcile.summary.in' : 'reconcile.summary.out', { count: o.count, amount: L.amount(o.open_minor, o.currency) })}
              </li>
            ))}
          </ul>
        )}
        <p style={muted}>{L.t('reconcile.summary.basis', { total: s.counts.total, asOf: L.dateTime(s.as_of) })}</p>
        {outstanding > 0 && onShowOutstanding && (
          <button type="button" style={{ ...secondaryButton, alignSelf: 'flex-start' }} onClick={onShowOutstanding}>{L.t('reconcile.summary.show')}</button>
        )}
      </section>
    </DataState>
  );
}

/** On an import's report: how many of its posted lines still need matching, with a link to them. */
export function ImportMatchingNote({ orgId, batchId }: { orgId: string; batchId: string }) {
  const L = useLedgerText();
  const { load } = useSummary(orgId, { batch: batchId }, 0);
  if (load.status !== 'ready' || load.summary.counts.total === 0) return null;
  const s = load.summary;
  const outstanding = s.counts.unmatched + s.counts.partly_matched;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }} data-testid="import-matching">
      <p style={{ margin: 0, fontSize: '14px', color: 'var(--ds-text-body)' }}>{L.t('reconcile.import.outstanding', { count: outstanding })}</p>
      {s.counts.hidden > 0 && <p style={muted}>{L.t('reconcile.summary.hidden', { count: s.counts.hidden })}</p>}
      {outstanding > 0 && (
        <Link href={`/sme/money/transactions?batch=${batchId}&reconciliation=outstanding`} style={{ fontSize: '13px', color: 'var(--ds-primary)', fontWeight: 500 }}>
          {L.t('reconcile.import.match')}
        </Link>
      )}
    </div>
  );
}
