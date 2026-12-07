'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { RefreshCw } from 'lucide-react';
import { errorText, smeApi, type SmeApiError } from '@/sme/api/client';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { Chip, card, muted, secondaryButton } from '@/sme/ledger/ui/shared';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { PERIOD_DAYS, isStale, overallState, periodRange, type ForecastCheck, type PerHundred, type PeriodPreset, type PilotKpis, type Share } from '../domain/kpis';

type Load = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; kpis: PilotKpis };

const PRESETS = Object.keys(PERIOD_DAYS) as PeriodPreset[];
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '14px', alignItems: 'start' };
const figure: CSSProperties = { fontSize: '28px', fontWeight: 600, lineHeight: 1.2, color: 'var(--ds-text-heading)', margin: 0 };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '4px 12px', fontSize: '13px' };

function usePilotText() {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const rich = (id: string, values: Record<string, ReactNode>) => intl.formatMessage({ id }, values);
  const number = (n: number) => intl.formatNumber(n);
  const percent = (p: number) => intl.formatNumber(p / 100, { style: 'percent', maximumFractionDigits: 1 });
  const day = (iso: string) => intl.formatDate(`${iso}T00:00:00Z`, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const moment = (iso: string) => intl.formatDate(iso, { timeZone: 'Asia/Amman', dateStyle: 'medium', timeStyle: 'short' });
  return { intl, t, rich, number, percent, day, moment };
}

/** Wave 4 (blueprint §13): the eight pilot KPIs for Rasmalak staff, as counts and percentages only. */
export function PilotDashboardPage() {
  const P = usePilotText();
  const [preset, setPreset] = useState<PeriodPreset>('4w');
  const [nonce, setNonce] = useState(0);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let ignore = false;
    const { from, to } = periodRange(preset, todayInAmman());
    smeApi<{ kpis: PilotKpis }>(`/api/staff/v1/pilot?from=${from}&to=${to}`, {}).then(r => {
      if (ignore) return;
      setLoad(r.ok ? { status: 'ready', kpis: r.data.kpis } : { status: 'failed', error: r.error });
      setNow(Date.now());
    });
    return () => { ignore = true; };
  }, [preset, nonce]);

  // Re-checks once a minute whether the figures on screen have gone stale.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const choose = (p: PeriodPreset) => { setLoad({ status: 'loading' }); setPreset(p); };
  const refresh = () => { setLoad({ status: 'loading' }); setNonce(n => n + 1); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={P.t('pilot.title')} description={P.t('pilot.description')}
        actions={<button type="button" onClick={refresh} style={{ ...secondaryButton, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <RefreshCw size={14} aria-hidden />{P.t('pilot.refresh')}
        </button>} />
      <div role="group" aria-label={P.t('pilot.period.label')} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        {PRESETS.map(p => (
          <button key={p} type="button" aria-pressed={preset === p} onClick={() => choose(p)}
            style={{ ...secondaryButton, background: preset === p ? 'var(--ds-primary)' : 'transparent', color: preset === p ? 'var(--ds-on-primary)' : 'var(--ds-text-body)' }}>
            {P.t(`pilot.period.${p}`)}
          </button>
        ))}
      </div>
      {load.status === 'loading' && <DataState state="loading" />}
      {load.status === 'failed' && (load.error.code === 'ACCESS_DENIED'
        ? <DataState state="denied" message={P.t('pilot.denied')} />
        : <DataState state="failed" message={errorText(load.error, P.intl.locale)} onRetry={refresh} />)}
      {load.status === 'ready' && <Dashboard kpis={load.kpis} now={now} onRefresh={refresh} />}
    </div>
  );
}

function Dashboard({ kpis: k, now, onRefresh }: { kpis: PilotKpis; now: number; onRefresh: () => void }) {
  const P = usePilotText();
  const state = overallState(k);
  if (state === 'empty') return <DataState state="empty" message={P.t('pilot.empty')} />;
  const stale = isStale(k.as_of, now);
  const notice = stale ? P.t('pilot.stale') : state === 'partial' ? P.t('pilot.partial', { min: P.number(k.min_businesses) }) : undefined;

  return (
    <DataState state={stale ? 'stale' : state} message={notice}
      action={stale ? <button type="button" onClick={onRefresh} style={secondaryButton}>{P.t('pilot.refresh')}</button> : undefined}>
      <p data-testid="pilot-basis" style={muted}>
        {P.rich('pilot.basis', { version: <span dir="ltr">{k.version}</span>, asOf: P.moment(k.as_of), from: P.day(k.from), to: P.day(k.to),
          businesses: P.number(k.businesses), active: P.number(k.active) })}
      </p>
      <div data-testid="pilot-kpis" style={grid}>
        <KpiCard id="activation" how="pilot.activation.how">
          <Headline share={k.activation} unit="pilot.activation.unit" min={k.min_businesses} />
          <Parts min={k.min_businesses} parts={[['pilot.activation.profile', k.activation.profile], ['pilot.activation.firstData', k.activation.first_data]]} />
          {k.activation.too_recent > 0 && <p style={muted}>{P.t('pilot.activation.tooRecent', { count: k.activation.too_recent })}</p>}
        </KpiCard>

        <KpiCard id="trust" how="pilot.trust.how">
          <Headline share={k.data_trust} unit="pilot.trust.unit" min={k.min_businesses} />
          <Parts min={k.min_businesses} parts={[['pilot.trust.source', k.data_trust.source], ['pilot.trust.category', k.data_trust.category],
            ['pilot.trust.recent', k.data_trust.recent], ['pilot.trust.reconciliation', k.data_trust.reconciliation]]} />
        </KpiCard>

        <KpiCard id="action" how="pilot.action.how">
          <Headline share={k.useful_action} unit="pilot.action.unit" min={k.min_businesses} />
        </KpiCard>

        <KpiCard id="forecast" how="pilot.forecast.how">
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {k.forecast_reliability.map(f => <ForecastRow key={f.weeks} check={f} min={k.min_businesses} />)}
          </ul>
        </KpiCard>

        <KpiCard id="ai" how="pilot.ai.how">
          <Headline share={k.ai_grounded.all} unit="pilot.ai.unit" min={k.min_businesses} />
          <Parts min={k.min_businesses} parts={[['pilot.ai.numeric', k.ai_grounded.numeric], ['pilot.ai.regulatory', k.ai_grounded.regulatory]]} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span><Status status="review_needed" min={k.min_businesses} /></span>
            <p style={muted}>{P.t('pilot.ai.review')}</p>
          </div>
        </KpiCard>

        <KpiCard id="retention" how="pilot.retention.how">
          <Headline share={k.retention.all} unit="pilot.retention.unit" min={k.min_businesses} />
          {k.retention.weeks.length === 0 ? <p style={muted}>{P.t('pilot.retention.noWeeks')}</p>
            : (
              <details>
                <summary style={{ fontSize: '13px', cursor: 'pointer', color: 'var(--ds-text-body)' }}>{P.t('pilot.retention.byWeek', { count: k.retention.weeks.length })}</summary>
                <div style={{ marginTop: '8px' }}>
                  <Parts min={k.min_businesses} parts={k.retention.weeks.map(w => [P.t('pilot.retention.week', { date: P.day(w.week_start) }), w] as const)} literal />
                </div>
              </details>
            )}
        </KpiCard>

        <KpiCard id="compliance" how="pilot.compliance.how">
          <span><Status status="review_needed" min={k.min_businesses} /></span>
          <p style={{ fontSize: '13px', margin: 0 }}>{P.t('pilot.compliance.pending')}</p>
          <p style={muted}>{P.t('pilot.compliance.pool', { count: k.compliance_accuracy.evaluations })}</p>
        </KpiCard>

        <KpiCard id="support" how="pilot.support.how">
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {([['pilot.support.imports', k.support_burden.import_failures, 'pilot.support.count'],
              ['pilot.support.documents', k.support_burden.document_failures, 'pilot.support.count'],
              ['pilot.support.issues', k.support_burden.open_data_issues, 'pilot.support.openCount']] as const).map(([label, value, count]) => (
              <PerHundredRow key={label} label={label} value={value} count={count} min={k.min_businesses} />
            ))}
          </ul>
        </KpiCard>
      </div>
    </DataState>
  );
}

function KpiCard({ id, how, children }: { id: string; how: string; children: ReactNode }) {
  const P = usePilotText();
  return (
    <section data-testid={`pilot-kpi-${id}`} aria-labelledby={`pilot-kpi-${id}-title`} style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <h2 id={`pilot-kpi-${id}-title`} style={{ fontSize: '15px', fontWeight: 600, margin: 0, color: 'var(--ds-text-heading)' }}>{P.t(`pilot.${id}.title`)}</h2>
      {children}
      <details>
        <summary style={{ ...muted, cursor: 'pointer' }}>{P.t('pilot.how')}</summary>
        <p style={{ fontSize: '13px', lineHeight: 1.6, color: 'var(--ds-text-body)', margin: '6px 0 0' }}>{P.t(how)}</p>
      </details>
    </section>
  );
}

function Status({ status, min }: { status: 'too_few' | 'no_data' | 'not_measured' | 'review_needed'; min: number }) {
  const P = usePilotText();
  return <Chip tone={status === 'too_few' ? 'warning' : 'info'}>{P.t(`pilot.status.${status}`, { min: P.number(min) })}</Chip>;
}

/** The KPI's own figure, with what it is a share of and how many businesses stand behind it. */
function Headline({ share, unit, min }: { share: Share; unit: string; min: number }) {
  const P = usePilotText();
  if (share.status !== 'measured') return <div data-testid="pilot-figure" data-status={share.status}><Status status={share.status} min={min} /></div>;
  return (
    <div data-testid="pilot-figure" data-status="measured" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <p style={figure}>{P.percent(share.percent)}</p>
      <p style={muted}>{P.t(unit, { part: P.number(share.part), whole: P.number(share.whole) })} · {P.t('pilot.from', { count: share.businesses })}</p>
    </div>
  );
}

function Parts({ parts, min, literal }: { parts: ReadonlyArray<readonly [string, Share | { status: 'not_measured' }]>; min: number; literal?: boolean }) {
  const P = usePilotText();
  return (
    <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {parts.map(([label, share]) => (
        <div key={label} style={row}>
          <dt style={{ color: 'var(--ds-text-body)' }}>{literal ? label : P.t(label)}</dt>
          <dd style={{ margin: 0, fontWeight: 500 }}>
            {share.status === 'measured' ? P.percent(share.percent) : <Status status={share.status} min={min} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ForecastRow({ check, min }: { check: ForecastCheck; min: number }) {
  const P = usePilotText();
  return (
    <li style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <div style={row}>
        <span style={{ fontWeight: 500 }}>{P.t('pilot.forecast.week', { weeks: check.weeks })}</span>
        {check.status === 'measured'
          ? <span style={{ fontWeight: 600 }}>{P.t('pilot.forecast.median', { value: P.percent(check.median_error_percent) })}</span>
          : <Status status={check.status} min={min} />}
      </div>
      {check.status === 'measured' && (
        <p style={muted}>
          {P.t('pilot.forecast.within', { value: P.percent(check.within_10_percent), limit: P.percent(10) })} · {P.t('pilot.forecast.checks', { checks: check.checks })} · {P.t('pilot.from', { count: check.businesses })}
        </p>
      )}
    </li>
  );
}

function PerHundredRow({ label, value, count, min }: { label: string; value: PerHundred; count: string; min: number }) {
  const P = usePilotText();
  return (
    <li style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <div style={row}>
        <span>{P.t(label)}</span>
        {value.status === 'measured'
          ? <span style={{ fontWeight: 600 }}>{P.t('pilot.support.perHundred', { value: P.number(value.per_100) })}</span>
          : <Status status={value.status} min={min} />}
      </div>
      {value.status === 'measured' && <p style={muted}>{P.t(count, { count: value.count })} · {P.t('pilot.from', { count: value.businesses })}</p>}
    </li>
  );
}
