'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useOrg, useOrgPermission } from '@/store/orgStore';
import { smeApi, errorText, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { FactValueInput } from '@/sme/profile/ui/ProfileSections';
import { setFact } from '@/sme/profile/client';
import { FACTS, factLabelKey, isValidFactValue, type FactKey } from '@/sme/profile/factKeys';
import { Chip, FormError, card, muted, primaryButton, useIdempotencyKey } from '@/sme/ledger/ui/shared';
import type { ApplicabilityItem, ApplicabilityView, LegalSource } from '../api/schemas';
import type { Reason } from '../domain/evaluate';
import { useComplianceText } from './text';

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; data: ApplicabilityView };
const RESULT_TONE = { applies: 'warning', does_not_apply: 'neutral', needs_confirmation: 'info' } as const;

/** How a fact's value reads to the owner: yes or no, a JoFotara status, a count. */
function useAnswerText() {
  const C = useComplianceText();
  return (fact: FactKey, value: unknown): string => {
    if (Array.isArray(value)) return value.map(v => answer(fact, v)).join(C.isAr ? '، ' : ', ');
    return answer(fact, value);
    function answer(f: FactKey, v: unknown): string {
      const input = FACTS[f].input;
      if (input === 'boolean') return C.t(v ? 'sme.profile.yes' : 'sme.profile.no');
      if (input === 'jofotara') return C.t(`sme.jofotara.${String(v)}`);
      if (input === 'count' && typeof v === 'number') return C.number(v);
      return String(v);
    }
  };
}

/** CMP-01: what applies, does not apply or needs the owner's answers, and why. */
export function ApplicabilityPage() {
  const C = useComplianceText();
  const { currentOrg } = useOrg();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!currentOrg) return;
    let ignore = false;
    smeApi<ApplicabilityView>('compliance/applicability', { orgId: currentOrg.id }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', data: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [currentOrg, reloadKey]);

  const d = load.status === 'ready' ? load.data : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={C.t('compliance.applies.title')} description={C.t('compliance.applies.description')}
        actions={<Link href="/sme/compliance/topics" style={{ fontSize: '13px', color: 'var(--ds-primary)', fontWeight: 500 }}>{C.t('compliance.nav.topics')}</Link>} />
      <SmeGate permission="sme.compliance.read">
        <p style={{ ...muted, fontSize: '13px' }}>{C.t('compliance.applies.disclaimer')}</p>
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && <DataState state="failed" message={errorText(load.error, C.intl.locale)} onRetry={() => { setLoad({ status: 'loading' }); setReloadKey(k => k + 1); }} />}
        {d && d.items.length === 0 && <DataState state="review_needed" message={C.t('compliance.applies.none')} />}
        {d && d.items.map(item => (
          <TopicResult key={item.topic.code} item={item} view={d} onAnswered={() => setReloadKey(k => k + 1)} />
        ))}
        {d && d.items.length > 0 && d.not_reviewed.length > 0 && (
          <p style={muted}>{C.t('compliance.applies.notReviewed', { topics: d.not_reviewed.map(t => C.localName(t.title_en, t.title_ar)).join(C.isAr ? '، ' : ', ') })}</p>
        )}
      </SmeGate>
    </div>
  );
}

function TopicResult({ item, view, onAnswered }: { item: ApplicabilityItem; view: ApplicabilityView; onAnswered: () => void }) {
  const C = useComplianceText();
  const answerText = useAnswerText();
  const sources = item.rule.source_ids.map(id => view.sources.find(s => s.id === id)).filter((s): s is LegalSource => !!s);
  const interpretation = C.isAr ? item.rule.interpretation_ar : item.rule.interpretation_en;
  const expected = (r: Reason) => {
    if (r.op === 'exists' || r.expected === undefined) return C.t('compliance.applies.op.exists');
    const value = answerText(r.fact, r.expected);
    return C.t(`compliance.applies.op.${r.op}`, { value });
  };
  return (
    <article id={`topic-${item.topic.code}`} data-testid="applicability-topic" data-code={item.topic.code} data-result={item.result}
      style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px', scrollMarginTop: '80px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h2 style={{ fontSize: '16px', fontWeight: 600, margin: 0, color: 'var(--ds-text-heading)' }}>{C.localName(item.topic.title_en, item.topic.title_ar)}</h2>
        <Chip tone={RESULT_TONE[item.result]}>{C.t(`compliance.applies.result.${item.result}`)}</Chip>
      </div>
      {item.result === 'needs_confirmation' && (
        <p role="status" style={{ margin: 0, fontSize: '13px', color: 'var(--ds-text-body)' }}>
          {item.reasons.length === 0 ? C.t('compliance.applies.invalidRule') : C.t('compliance.applies.needsHint', { count: item.missing_facts.length })}
        </p>
      )}
      <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.7 }}>{C.isAr ? item.rule.summary_ar : item.rule.summary_en}</p>
      {interpretation && <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.7, whiteSpace: 'pre-line', color: 'var(--ds-text-body)' }}>{interpretation}</p>}

      {item.reasons.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <h3 style={{ fontSize: '13px', fontWeight: 600, margin: 0 }}>{C.t('compliance.applies.why')}</h3>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {item.reasons.map((r, i) => (
              <li key={`${r.fact}-${i}`} data-testid="applicability-reason" data-fact={r.fact} data-outcome={r.outcome}
                style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingBlock: '8px', borderBlockStart: '0.5px solid var(--ds-border)' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 500 }}>{C.t(factLabelKey(r.fact))}</span>
                  <Chip tone={r.outcome === 'true' ? 'neutral' : r.outcome === 'false' ? 'info' : 'warning'}>{C.t(`compliance.applies.outcome.${r.outcome}`)}</Chip>
                </div>
                <span style={muted}>
                  {r.answered ? C.t('compliance.applies.yourAnswer', { answer: answerText(r.fact, r.answer) })
                    : C.t('compliance.applies.yourAnswer', { answer: statusText(C, view, r.fact) })}
                  {' · '}{expected(r)}
                </span>
                {!r.answered && item.missing_facts.includes(r.fact) && <AnswerFact fact={r.fact} onSaved={onAnswered} />}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 14px', fontSize: '12px', color: 'var(--ds-text-muted)' }}>
        {sources.map(s => (
          <a key={s.id} href={s.official_url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ds-primary)', fontWeight: 500 }}>
            {C.localName(s.title_en, s.title_ar)}
          </a>
        ))}
        <span>{C.t('compliance.applies.from', { date: C.date(item.rule.effective_from) })}</span>
        {item.rule.approved_at && <span>{C.t('compliance.applies.reviewed', { date: C.date(item.rule.approved_at) })}</span>}
        <Link href={`/sme/compliance/topics/${item.topic.code}`} style={{ color: 'var(--ds-primary)', fontWeight: 500 }}>{C.t('compliance.applies.guide')}</Link>
      </div>
      {item.result === 'applies' && item.rule.obligation && <AddToChecklist topicCode={item.topic.code} obligation={item.rule.obligation} />}
    </article>
  );
}

function statusText(C: ReturnType<typeof useComplianceText>, view: ApplicabilityView, fact: FactKey): string {
  const status = view.facts[fact]?.status;
  return status === 'unknown' || status === 'needs_confirmation' ? C.t(`sme.profile.factStatus.${status}`) : C.t('compliance.applies.notAnswered');
}

/** Writes the answer through the business profile (W2-03); the page then evaluates again. */
function AnswerFact({ fact, onSaved }: { fact: FactKey; onSaved: () => void }) {
  const C = useComplianceText();
  const { currentOrg } = useOrg();
  const canManage = useOrgPermission('sme.profile.manage');
  const [value, setValue] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canManage) return <span style={muted}>{C.t('compliance.applies.cannotAnswer')}</span>;
  const save = async () => {
    if (!currentOrg || !isValidFactValue(fact, value)) return;
    setBusy(true); setError(null);
    const r = await setFact(currentOrg.id, fact, 'known', value);
    setBusy(false);
    if (r.ok) onSaved(); else setError(C.intl.messages[`errors.${r.code}`] ? C.t(`errors.${r.code}`) : C.t('errors.INTERNAL'));
  };
  return (
    <div data-testid="applicability-answer" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
      <span style={{ fontSize: '12px', fontWeight: 500 }}>{C.t('compliance.applies.answer')}</span>
      <FactValueInput factKey={fact} value={value} onChange={setValue} />
      <button type="button" style={primaryButton} disabled={busy || !isValidFactValue(fact, value)} onClick={save}>{C.t('compliance.applies.save')}</button>
      <FormError message={error} />
    </div>
  );
}

/** A rule that applies and whose reviewer gave a dated template can become a checklist item (CMP-02). */
function AddToChecklist({ topicCode, obligation }: { topicCode: string; obligation: { title_en: string; title_ar: string } }) {
  const C = useComplianceText();
  const router = useRouter();
  const { currentOrg } = useOrg();
  const canChange = useOrgPermission('sme.compliance.confirm');
  const key = useIdempotencyKey();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canChange) return null;
  const add = async () => {
    if (!currentOrg) return;
    setBusy(true); setError(null);
    const r = await smeApi<{ obligation_id: string }>('compliance/obligations/from-rule', { orgId: currentOrg.id, method: 'POST', idempotencyKey: key.current(), body: { topic_code: topicCode } });
    setBusy(false);
    if (!r.ok) { setError(errorText(r.error, C.intl.locale)); return; }
    key.rotate();
    router.push(`/sme/compliance/checklist#obligation-${r.data.obligation_id}`);
  };
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px', paddingBlockStart: '8px', borderBlockStart: '0.5px solid var(--ds-border)' }}>
      <span style={{ fontSize: '13px' }}>{C.t('compliance.applies.checklistItem', { title: C.localName(obligation.title_en, obligation.title_ar) })}</span>
      <button type="button" style={primaryButton} disabled={busy} onClick={add}>{C.t('compliance.applies.addToChecklist')}</button>
      <FormError message={error} />
    </div>
  );
}
