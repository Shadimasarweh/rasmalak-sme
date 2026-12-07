'use client';

import { useEffect, useRef } from 'react';
import { useOrg, useOrgPermission } from '@/store/orgStore';
import { smeApi, errorText } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { card } from '@/sme/ledger/ui/shared';
import { RecommendedLessonRow } from './RecommendedLesson';
import { useRecommendations } from './useRecommendations';
import { useLearnText } from './text';

/** LRN-03: lessons picked for this business, each with the reason it is there. */
export function LearningPlanPage() {
  const T = useLearnText();
  const { currentOrg } = useOrg();
  const canLearn = useOrgPermission('sme.learn.use');
  const orgId = canLearn ? currentOrg?.id : undefined;
  const { load, refresh } = useRecommendations(orgId, 10);
  const tracked = useRef<string | null>(null);

  // PathAssigned once per organization per visit, when there is a plan to show. Codes and flags only.
  useEffect(() => {
    if (!orgId || load.status !== 'ready' || load.data.items.length === 0 || tracked.current === orgId) return;
    tracked.current = orgId;
    void smeApi('events', { orgId, method: 'POST', body: { event: 'PathAssigned', props: { version: load.data.version, confidence: load.data.confidence, from_alert: load.data.items.some(i => i.action_ids.length > 0) } } });
  }, [orgId, load]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={T.t('learn.plan.title')} description={T.t('learn.plan.description')} back={{ href: '/sme/learn', label: T.t('learn.back') }} />
      <SmeGate permission="sme.learn.use">
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && <DataState state="failed" message={errorText(load.error, T.intl.locale)} onRetry={refresh} />}
        {load.status === 'ready' && (load.data.items.length === 0
          ? <DataState state="empty" message={T.t('learn.plan.empty')} />
          : (
            <>
              {load.data.confidence === 'low' && <DataState state="partial" message={T.t('learn.plan.lowConfidence')} />}
              <ol data-testid="learning-plan" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {load.data.items.map(item => (
                  <li key={item.item_id} style={card}>
                    <RecommendedLessonRow item={item} from="plan" returnTo="/sme/learn/plan" />
                  </li>
                ))}
              </ol>
            </>
          ))}
      </SmeGate>
    </div>
  );
}
