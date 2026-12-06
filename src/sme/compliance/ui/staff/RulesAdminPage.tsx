'use client';

import { useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { smeApi } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { Chip, Field, FormError, card, formGrid, input, muted, primaryButton, secondaryButton } from '@/sme/ledger/ui/shared';
import { SOURCE_CATEGORIES } from '../../api/schemas';
import { useComplianceText } from '../text';
import { staffErrorText } from './staffErrors';
import { RULE_STATE_TONE, useStaffRules, type StaffRegister } from './useStaffRules';

type Tab = 'queue' | 'topics' | 'sources';
const cell: CSSProperties = { padding: '8px 10px', textAlign: 'start', borderBlockEnd: '0.5px solid var(--ds-border)', verticalAlign: 'top' };

/** CMP-05: what waits for review or publication, every topic's versions, and the source register. */
export function RulesAdminPage() {
  const C = useComplianceText();
  const { load, reload } = useStaffRules();
  const [tab, setTab] = useState<Tab>('queue');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={C.t('compliance.staff.title')} description={C.t('compliance.staff.description')} />
      <div role="tablist" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        {(['queue', 'topics', 'sources'] as const).map(t => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            style={{ ...secondaryButton, background: tab === t ? 'var(--ds-primary)' : 'transparent', color: tab === t ? 'var(--ds-on-primary)' : 'var(--ds-text-body)' }}>
            {C.t(`compliance.staff.tab.${t}`)}
          </button>
        ))}
      </div>
      {load.status === 'loading' && <DataState state="loading" />}
      {load.status === 'failed' && (load.error.code === 'ACCESS_DENIED'
        ? <DataState state="denied" message={C.t('compliance.staff.notStaff')} />
        : <DataState state="failed" message={staffErrorText(load.error, C.t, C.intl.locale)} onRetry={reload} />)}
      {load.status === 'ready' && tab === 'queue' && <Queue data={load.data} />}
      {load.status === 'ready' && tab === 'topics' && <Topics data={load.data} />}
      {load.status === 'ready' && tab === 'sources' && <Sources data={load.data} onChanged={reload} />}
    </div>
  );
}

function Queue({ data }: { data: StaffRegister }) {
  const C = useComplianceText();
  const rows = data.topics.flatMap(t => t.legal_rule_versions.filter(v => v.state === 'in_review' || v.state === 'approved').map(v => ({ t, v })))
    .sort((a, b) => (a.v.submitted_at ?? '').localeCompare(b.v.submitted_at ?? ''));
  if (!rows.length) return <DataState state="empty" message={C.t('compliance.staff.queue.empty')} />;
  return (
    <div style={{ overflowX: 'auto', ...card, padding: 0 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
        <thead><tr>{['topic', 'version', 'state', 'dates'].map(h => <th key={h} scope="col" style={{ ...cell, color: 'var(--ds-text-muted)', fontWeight: 500 }}>{C.t(`compliance.staff.col.${h}`)}</th>)}</tr></thead>
        <tbody>
          {rows.map(({ t, v }) => (
            <tr key={v.id}>
              <td style={cell}><Link href={`/sme/staff/rules/versions/${v.id}`} style={{ color: 'var(--ds-primary)', fontWeight: 500 }}>{C.localName(t.title_en, t.title_ar)}</Link></td>
              <td style={cell}>{C.number(v.version)}</td>
              <td style={cell}><Chip tone={RULE_STATE_TONE[v.state]}>{C.t(`compliance.staff.state.${v.state}`)}</Chip></td>
              <td style={cell}>{C.period(v.effective_from, v.effective_to)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Topics({ data }: { data: StaffRegister }) {
  const C = useComplianceText();
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {data.topics.map(t => {
        const versions = [...t.legal_rule_versions].sort((a, b) => b.version - a.version);
        return (
          <li key={t.id} data-testid="staff-topic" data-code={t.code} style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <div>
                <h2 style={{ fontSize: '15px', fontWeight: 600, margin: 0 }}>{C.localName(t.title_en, t.title_ar)}</h2>
                <span style={muted} dir="ltr">{t.code}</span>
              </div>
              <Link href={`/sme/staff/rules/new?topic=${encodeURIComponent(t.code)}`} style={{ ...secondaryButton, textDecoration: 'none' }}>{C.t('compliance.staff.newVersion')}</Link>
            </div>
            {versions.length === 0 ? <p style={muted}>{C.t('compliance.staff.noVersions')}</p> : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {versions.map(v => (
                  <li key={v.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                    <Link href={`/sme/staff/rules/versions/${v.id}`} style={{ color: 'var(--ds-primary)', fontWeight: 500 }}>{C.t('compliance.topic.version', { n: C.number(v.version) })}</Link>
                    <Chip tone={RULE_STATE_TONE[v.state]}>{C.t(`compliance.staff.state.${v.state}`)}</Chip>
                    <span style={muted}>{C.period(v.effective_from, v.effective_to)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const EMPTY_SOURCE = { authority_en: '', authority_ar: '', title_en: '', title_ar: '', official_url: '', document_reference: '', document_date: '', category: 'other' };

function Sources({ data, onChanged }: { data: StaffRegister; onChanged: () => void }) {
  const C = useComplianceText();
  const [form, setForm] = useState(EMPTY_SOURCE);
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (id: string, action: 'approve' | 'archive') => {
    setError(null);
    const r = await smeApi(`/api/staff/v1/rules/sources/${id}/${action}`, { method: 'POST', body: {} });
    if (r.ok) { setConfirming(null); onChanged(); } else setError(staffErrorText(r.error, C.t, C.intl.locale));
  };
  const add = async () => {
    setError(null);
    const r = await smeApi('/api/staff/v1/rules/sources', { method: 'POST', body: {
      ...form, document_reference: form.document_reference || null, document_date: form.document_date || null,
    } });
    if (r.ok) { setForm(EMPTY_SOURCE); setAdding(false); onChanged(); } else setError(staffErrorText(r.error, C.t, C.intl.locale));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div><button type="button" style={primaryButton} onClick={() => setAdding(!adding)}>{C.t('compliance.staff.source.add')}</button></div>
      {adding && (
        <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <p style={muted}>{C.t('compliance.staff.source.addHint')}</p>
          <div style={formGrid}>
            {(['authority_en', 'authority_ar', 'title_en', 'title_ar', 'official_url', 'document_reference'] as const).map(k => (
              <Field key={k} text={C.t(`compliance.staff.source.${k}`)}>
                <input value={form[k]} dir={k.endsWith('_ar') ? 'rtl' : 'ltr'} onChange={e => setForm({ ...form, [k]: e.target.value })} style={input} />
              </Field>
            ))}
            <Field text={C.t('compliance.staff.source.document_date')}>
              <input type="date" value={form.document_date} onChange={e => setForm({ ...form, document_date: e.target.value })} style={input} />
            </Field>
            <Field text={C.t('compliance.staff.source.category')}>
              <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} style={input}>
                {SOURCE_CATEGORIES.map(c => <option key={c} value={c}>{C.t(`compliance.staff.category.${c}`)}</option>)}
              </select>
            </Field>
          </div>
          <div><button type="button" style={primaryButton} onClick={add}>{C.t('compliance.staff.source.save')}</button></div>
        </section>
      )}
      <FormError message={error} />
      {data.sources.length === 0 ? <DataState state="empty" message={C.t('compliance.staff.source.empty')} /> : (
        <div style={{ overflowX: 'auto', ...card, padding: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead><tr>{['source', 'category', 'state', 'actions'].map(h => <th key={h} scope="col" style={{ ...cell, color: 'var(--ds-text-muted)', fontWeight: 500 }}>{C.t(`compliance.staff.col.${h}`)}</th>)}</tr></thead>
            <tbody>
              {data.sources.map(s => (
                <tr key={s.id} data-testid="staff-source">
                  <td style={cell}>
                    <div style={{ fontWeight: 500 }}>{C.localName(s.title_en, s.title_ar)}</div>
                    <div style={muted}>{C.localName(s.authority_en, s.authority_ar)}</div>
                    <a href={s.official_url} target="_blank" rel="noopener noreferrer" dir="ltr" style={{ fontSize: '12px', color: 'var(--ds-primary)', wordBreak: 'break-all' }}>{s.official_url}</a>
                  </td>
                  <td style={cell}>{C.t(`compliance.staff.category.${s.category}`)}</td>
                  <td style={cell}>
                    <Chip tone={s.review_state === 'approved' ? 'neutral' : s.review_state === 'unreviewed' ? 'warning' : 'info'}>{C.t(`compliance.staff.source.state.${s.review_state}`)}</Chip>
                    {s.reviewed_at && <div style={muted}>{C.date(s.reviewed_at)}</div>}
                  </td>
                  <td style={cell}>
                    {s.review_state === 'unreviewed' && (confirming === s.id ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxWidth: '240px' }}>
                        <span style={muted}>{C.t('compliance.staff.source.approveConfirm')}</span>
                        <button type="button" style={primaryButton} onClick={() => act(s.id, 'approve')}>{C.t('compliance.staff.source.approve')}</button>
                      </div>
                    ) : <button type="button" style={secondaryButton} onClick={() => setConfirming(s.id)}>{C.t('compliance.staff.source.approve')}</button>)}
                    {s.review_state !== 'archived' && <button type="button" style={{ ...secondaryButton, marginInlineStart: '6px' }} onClick={() => act(s.id, 'archive')}>{C.t('compliance.staff.source.archive')}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
