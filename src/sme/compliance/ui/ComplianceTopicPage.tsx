'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useOrg } from '@/store/orgStore';
import { smeApi, errorText, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Chip, card, muted } from '@/sme/ledger/ui/shared';
import type { LegalSource, PublishedRuleVersion, TopicDetail } from '../api/schemas';
import { versionStatus } from '../domain/timeline';
import { useComplianceText } from './text';

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; data: TopicDetail };
const heading = { fontSize: '14px', fontWeight: 600, margin: 0, color: 'var(--ds-text-heading)' } as const;

/** CMP-03: a topic's reviewed guidance, with its sources, dates, reviewer and history. */
export function ComplianceTopicPage() {
  const C = useComplianceText();
  const { code } = useParams<{ code: string }>();
  const { currentOrg } = useOrg();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!currentOrg) return;
    let ignore = false;
    smeApi<TopicDetail>(`compliance/topics/${encodeURIComponent(code)}`, { orgId: currentOrg.id }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', data: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [currentOrg, code, reloadKey]);

  const onSourceOpened = (source: LegalSource) => {
    if (currentOrg) void smeApi('events', { orgId: currentOrg.id, method: 'POST', body: { event: 'LegalSourceViewed', props: { source_id: source.id, topic: code } } });
  };

  const d = load.status === 'ready' ? load.data : null;
  const history = d ? [d.next, d.current, ...d.others].filter((v): v is PublishedRuleVersion => !!v) : [];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader back={{ href: '/sme/compliance/topics', label: C.t('compliance.topic.back') }}
        title={d ? C.localName(d.topic.title_en, d.topic.title_ar) : C.t('compliance.topics.title')} />
      <SmeGate permission="sme.compliance.read">
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && (load.error.code === 'NOT_FOUND'
          ? <DataState state="empty" message={C.t('compliance.topic.notFound')} />
          : <DataState state="failed" message={errorText(load.error, C.intl.locale)} onRetry={() => { setLoad({ status: 'loading' }); setReloadKey(k => k + 1); }} />)}
        {d && history.length === 0 && <DataState state="review_needed" message={C.t('compliance.topic.noVersion')} />}
        {d && d.next && (
          <div role="status" data-testid="topic-next" style={{ ...card, borderColor: 'var(--ds-warning-border)', background: 'var(--ds-warning-bg)', color: 'var(--ds-warning-text)', fontSize: '14px' }}>
            {C.t(d.current ? 'compliance.topic.nextNotice' : 'compliance.topic.firstNotice', { date: C.date(d.next.effective_from) })}
          </div>
        )}
        {d && !d.current && history.length > 0 && <p style={muted}>{C.t('compliance.topic.notInForce')}</p>}
        {d?.current && <VersionCard version={d.current} sources={d.sources} today={d.today} onSourceOpened={onSourceOpened} testId="topic-current" />}
        {d && history.length > 0 && (
          <section data-testid="topic-history" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <h2 style={heading}>{C.t('compliance.topic.history')}</h2>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {history.map(v => (
                <li key={v.id} data-testid="topic-history-version" data-version={v.version} style={{ ...card, padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                    <strong style={{ fontSize: '13px' }}>{C.t('compliance.topic.version', { n: C.number(v.version) })}</strong>
                    <Chip tone={versionStatus(v, d.today) === 'scheduled' ? 'warning' : versionStatus(v, d.today) === 'in_force' ? 'neutral' : 'info'}>
                      {C.t(`compliance.topic.status.${versionStatus(v, d.today)}`)}
                    </Chip>
                    <span style={muted}>{C.period(v.effective_from, v.effective_to)}</span>
                  </div>
                  {v !== d.current && <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.6 }}>{C.isAr ? v.summary_ar : v.summary_en}</p>}
                  {v.change_note && <p style={muted}>{C.t('compliance.topic.changeNote', { note: v.change_note })}</p>}
                </li>
              ))}
            </ol>
          </section>
        )}
      </SmeGate>
    </div>
  );
}

function VersionCard({ version: v, sources, today, onSourceOpened, testId }: {
  version: PublishedRuleVersion; sources: LegalSource[]; today: string; onSourceOpened: (s: LegalSource) => void; testId: string;
}) {
  const C = useComplianceText();
  const cited = v.source_ids.map(id => sources.find(s => s.id === id)).filter((s): s is LegalSource => !!s);
  const interpretation = C.isAr ? v.interpretation_ar : v.interpretation_en;
  const params = Object.entries(v.parameters);
  return (
    <article data-testid={testId} data-version={v.version} style={{ ...card, display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
        <Chip>{C.t(`compliance.topic.status.${versionStatus(v, today)}`)}</Chip>
        <span style={{ fontSize: '13px', fontWeight: 500 }}>{C.t('compliance.topic.version', { n: C.number(v.version) })}</span>
        <span style={muted}>{C.period(v.effective_from, v.effective_to)}</span>
      </div>
      <p style={{ margin: 0, fontSize: '15px', lineHeight: 1.7, color: 'var(--ds-text-body)' }}>{C.isAr ? v.summary_ar : v.summary_en}</p>
      {interpretation && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <h2 style={heading}>{C.t('compliance.topic.interpretation')}</h2>
          <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.7, whiteSpace: 'pre-line' }}>{interpretation}</p>
        </section>
      )}
      {params.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <h2 style={heading}>{C.t('compliance.topic.parameters')}</h2>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '4px 16px', fontSize: '13px' }}>
            {params.map(([key, p]) => (
              <div key={key} style={{ display: 'contents' }}>
                <dt>{C.paramLabel(key)}</dt>
                <dd style={{ margin: 0, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{C.param(p)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <section style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <h2 style={heading}>{C.t('compliance.topic.sources')}</h2>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {cited.map(s => (
            <li key={s.id} data-testid="topic-source" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <a href={s.official_url} target="_blank" rel="noopener noreferrer" onClick={() => onSourceOpened(s)}
                style={{ fontSize: '14px', fontWeight: 500, color: 'var(--ds-primary)' }}>
                {C.localName(s.title_en, s.title_ar)}
              </a>
              <span style={muted}>
                {C.localName(s.authority_en, s.authority_ar)}
                {s.reviewed_at && ` · ${C.t('compliance.topic.sourceChecked', { date: C.date(s.reviewed_at) })}`}
                {s.review_state === 'archived' && ` · ${C.t('compliance.topic.sourceArchived')}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {v.approved_at && (
        <p style={muted} data-testid="topic-reviewer">
          {v.reviewer_name
            ? C.t('compliance.topic.reviewedBy', { name: v.reviewer_name, date: C.date(v.approved_at) })
            : C.t('compliance.topic.reviewedByRole', { date: C.date(v.approved_at) })}
        </p>
      )}
    </article>
  );
}
