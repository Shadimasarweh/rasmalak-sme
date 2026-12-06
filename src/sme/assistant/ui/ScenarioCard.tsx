'use client';

import { useState } from 'react';
import Link from 'next/link';
import { smeApi, errorText } from '@/sme/api/client';
import { Chip, FormError, card, muted, primaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import type { ScenarioCard as Card } from '../api/schemas';

/** AI-03: the hiring scenario's result next to the forecast as it stands; saving makes it a forecast scenario. */
export function ScenarioCard({ scenario, orgId }: { scenario: Card; orgId: string }) {
  const L = useLedgerText();
  const key = useIdempotencyKey();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = scenario.plan;
  const money = (v: unknown) => (typeof v === 'string' && /^-?\d+$/.test(v) ? L.amount(v, 'JOD') : '—');
  const row = (label: string, value: string, testId?: string) => (
    <div style={{ display: 'contents' }}>
      <dt style={{ color: 'var(--ds-text-muted)' }}>{label}</dt>
      <dd data-testid={testId} style={{ margin: 0, fontWeight: 600, fontVariantNumeric: 'tabular-nums', textAlign: 'end' }}>{value}</dd>
    </div>
  );
  const save = async () => {
    setError(null);
    const name = L.t('assistant.scenario.name', { count: Number(p.employees ?? 1), date: L.date(String(p.start_date)) }).slice(0, 80);
    const r = await smeApi('scenarios', { orgId, method: 'POST', idempotencyKey: key.current(), body: { name, overrides: scenario.overrides } });
    if (!r.ok) { setError(errorText(r.error, L.intl.locale)); return; }
    key.rotate();
    setSaved(true);
    void smeApi('events', { orgId, method: 'POST', body: { event: 'ScenarioSaved', props: { source: 'assistant' } } });
  };
  return (
    <section data-testid="scenario-card" style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px', background: 'var(--ds-bg-tinted)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h3 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>{L.t('assistant.scenario.title')}</h3>
        <span style={muted}>{L.t('assistant.scenario.people', { count: Number(p.employees ?? 1), date: L.date(String(p.start_date)) })}</span>
      </div>
      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px 16px', fontSize: '13px' }}>
        {row(L.t('assistant.scenario.monthly'), money(p.monthly_cost_all_minor), 'scenario-monthly')}
        {row(L.t('assistant.scenario.annual'), money(p.annual_cost_all_minor), 'scenario-annual')}
        {scenario.baseline && row(L.t('assistant.scenario.lowestNow'), money(scenario.baseline.lowest_cash_minor))}
        {scenario.changed && row(L.t('assistant.scenario.lowestWith'), money(scenario.changed.lowest_cash_minor))}
        {scenario.baseline && row(L.t('assistant.scenario.week13Now'), money(scenario.baseline.closing_cash_week_13_minor))}
        {scenario.changed && row(L.t('assistant.scenario.week13With'), money(scenario.changed.closing_cash_week_13_minor))}
      </dl>
      {p.social_security_included === false && <div><Chip tone="warning">{L.t('assistant.scenario.sscExcluded')}</Chip></div>}
      <FormError message={error} />
      {saved
        ? <p role="status" style={{ ...muted, color: 'var(--ds-primary)' }}>{L.t('assistant.scenario.saved')} <Link href="/sme/money/forecast" style={{ color: 'var(--ds-primary)', fontWeight: 500 }}>{L.t('assistant.scenario.openForecast')}</Link></p>
        : <div><button type="button" style={primaryButton} onClick={save}>{L.t('assistant.scenario.save')}</button></div>}
    </section>
  );
}
