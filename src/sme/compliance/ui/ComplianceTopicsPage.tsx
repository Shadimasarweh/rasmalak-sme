'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useOrg } from '@/store/orgStore';
import { smeApi, errorText, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Chip, card, muted } from '@/sme/ledger/ui/shared';
import type { TopicSummary } from '../api/schemas';
import { useComplianceText } from './text';

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; topics: TopicSummary[] };

/** CMP-03 index: the Jordan topics, and whether reviewed guidance is in force for each. */
export function ComplianceTopicsPage() {
  const C = useComplianceText();
  const { currentOrg } = useOrg();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!currentOrg) return;
    let ignore = false;
    smeApi<{ topics: TopicSummary[] }>('compliance/topics', { orgId: currentOrg.id }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', topics: r.data.topics } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [currentOrg, reloadKey]);

  const anyReviewed = load.status === 'ready' && load.topics.some(t => t.current || t.next);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={C.t('compliance.topics.title')} description={C.t('compliance.topics.description')} />
      <SmeGate permission="sme.compliance.read">
        <p style={{ ...muted, fontSize: '13px' }}>{C.t('compliance.topics.disclaimer')}</p>
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && <DataState state="failed" message={errorText(load.error, C.intl.locale)} onRetry={() => { setLoad({ status: 'loading' }); setReloadKey(k => k + 1); }} />}
        {load.status === 'ready' && !anyReviewed && <DataState state="review_needed" message={C.t('compliance.topics.noneReviewed')} />}
        {load.status === 'ready' && (
          <ul data-testid="compliance-topics" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))', gap: '12px' }}>
            {load.topics.map(t => (
              <li key={t.code}>
                <Link href={`/sme/compliance/topics/${t.code}`} className="crm-nav-item" data-testid="compliance-topic" data-code={t.code}
                  style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px', height: '100%', textDecoration: 'none', color: 'inherit' }}>
                  <h2 style={{ fontSize: '15px', fontWeight: 600, margin: 0, color: 'var(--ds-text-heading)' }}>{C.localName(t.title_en, t.title_ar)}</h2>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {t.current ? <Chip>{C.t('compliance.topics.reviewed')}</Chip> : <Chip tone="info">{C.t('compliance.topics.notReviewed')}</Chip>}
                    {t.next && <Chip tone="warning">{C.t(t.current ? 'compliance.topics.changesOn' : 'compliance.topics.startsOn', { date: C.date(t.next.effective_from) })}</Chip>}
                  </div>
                  {t.current && <p style={muted}>{C.t('compliance.topics.inForceSince', { date: C.date(t.current.effective_from) })}</p>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SmeGate>
    </div>
  );
}
