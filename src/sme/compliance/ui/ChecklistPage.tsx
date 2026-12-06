'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useOrgPermission } from '@/store/orgStore';
import { smeApi, errorText } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Chip, Field, FormError, card, formGrid, input, muted, primaryButton, secondaryButton, useIdempotencyKey, asciiDecimal } from '@/sme/ledger/ui/shared';
import type { ObligationView } from '../api/schemas';
import { groupByRegulator, isOpen, remindsFor } from '../domain/obligations';
import { useComplianceText } from './text';
import { obligationTitle, useChecklist } from './useChecklist';

type Tab = 'open' | 'done' | 'other';
const TAB_OF = (o: ObligationView): Tab => (isOpen(o) ? 'open' : o.status === 'completed' ? 'done' : 'other');
const STATUS_TONE = { needs_confirmation: 'warning', scheduled: 'neutral', completed: 'info', dismissed: 'info', superseded: 'info' } as const;

function parseOffsets(text: string): number[] | null {
  const parts = asciiDecimal(text).split(/[,،\s]+/).filter(Boolean);
  const nums = parts.map(p => Number(p));
  return nums.every(n => Number.isInteger(n) && n >= 0 && n <= 60) && nums.length <= 5 ? [...new Set(nums)].sort((a, b) => b - a) : null;
}

/** CMP-02: items grouped by authority and priority, with their dates, where the dates come from, and reminders. */
export function ChecklistPage() {
  const C = useComplianceText();
  const { load, reload, orgId } = useChecklist();
  const canChange = useOrgPermission('sme.compliance.confirm');
  const [chosen, setTab] = useState<Tab | null>(null);
  // Arriving from "Add to my checklist" or a reminder: open the item's tab and bring it into view.
  const [linked] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash.replace('#obligation-', '')));
  const target = load.status === 'ready' ? load.data.items.find(o => o.id === linked) : undefined;
  const tab: Tab = chosen ?? (target ? TAB_OF(target) : 'open');
  useEffect(() => {
    if (target) requestAnimationFrame(() => document.getElementById(`obligation-${target.id}`)?.scrollIntoView({ block: 'center' }));
  }, [target]);

  const d = load.status === 'ready' ? load.data : null;
  const items = d ? d.items.filter(o => TAB_OF(o) === tab) : [];
  const groups = groupByRegulator(items);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={C.t('compliance.checklist.title')} description={C.t('compliance.checklist.description')}
        actions={<Link href="/sme/compliance/calendar" style={{ ...secondaryButton, textDecoration: 'none' }}>{C.t('compliance.checklist.calendar')}</Link>} />
      <SmeGate permission="sme.compliance.read">
        <p style={{ ...muted, fontSize: '13px' }}>{C.t('compliance.checklist.disclaimer')}</p>
        {canChange && orgId && <AddOwnItem orgId={orgId} onAdded={reload} />}
        <div role="tablist" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {(['open', 'done', 'other'] as const).map(t => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              style={{ ...secondaryButton, background: tab === t ? 'var(--ds-primary)' : 'transparent', color: tab === t ? 'var(--ds-on-primary)' : 'var(--ds-text-body)' }}>
              {C.t(`compliance.checklist.tab.${t}`)}
            </button>
          ))}
        </div>
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && <DataState state="failed" message={errorText(load.error, C.intl.locale)} onRetry={reload} />}
        {d && items.length === 0 && <DataState state="empty" message={C.t('compliance.checklist.empty')} />}
        {d && groups.map(g => (
          <section key={g.key || 'own'} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <h2 style={{ fontSize: '14px', fontWeight: 600, margin: 0, color: 'var(--ds-text-heading)' }}>
              {g.key ? C.localName(g.regulator_en, g.regulator_ar) : C.t('compliance.checklist.group.own')}
            </h2>
            {g.items.map(o => <ObligationCard key={o.id} item={o} today={d.today} orgId={orgId ?? ''} canChange={canChange} onChanged={reload} />)}
          </section>
        ))}
      </SmeGate>
    </div>
  );
}

function ObligationCard({ item: o, today, orgId, canChange, onChanged }: { item: ObligationView; today: string; orgId: string; canChange: boolean; onChanged: () => void }) {
  const C = useComplianceText();
  const [mode, setMode] = useState<'none' | 'confirm' | 'done' | 'dismiss'>('none');
  const overdue = isOpen(o) && !!o.due_date && o.due_date < today;
  const reminders = o.due_basis === 'estimated' ? C.t('compliance.checklist.noReminders.estimated')
    : !remindsFor(o) ? (isOpen(o) ? C.t('compliance.checklist.noReminders.unconfirmed') : null)
    : C.t('compliance.checklist.reminders', { list: new Intl.ListFormat(C.intl.locale, { type: 'conjunction' }).format(o.reminder_offsets_days.map(n => C.t('compliance.checklist.reminderDays', { n }))) });
  return (
    <article id={`obligation-${o.id}`} data-testid="obligation" data-status={o.status} data-basis={o.due_basis ?? ''}
      style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px', scrollMarginTop: '80px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h3 style={{ fontSize: '15px', fontWeight: 600, margin: 0 }}>{obligationTitle(C, o)}</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          <Chip tone={STATUS_TONE[o.status]}>{C.t(`compliance.checklist.status.${o.status}`)}</Chip>
          {o.priority !== 'normal' && <Chip tone={o.priority === 'high' ? 'warning' : 'info'}>{C.t(`compliance.checklist.priority.${o.priority}`)}</Chip>}
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', fontSize: '13px' }}>
        <span style={{ fontWeight: 500 }}>{o.due_date ? C.t('compliance.checklist.due', { date: C.date(o.due_date) }) : C.t('compliance.checklist.noDate')}</span>
        {o.due_basis && <Chip tone={o.due_basis === 'estimated' ? 'warning' : 'neutral'}>{C.t(`compliance.checklist.basis.${o.due_basis}`)}</Chip>}
        {overdue && <Chip tone="warning">{C.t('compliance.checklist.overdue')}</Chip>}
      </div>
      {reminders && <p style={muted}>{reminders}</p>}
      {o.rule && (
        <p style={{ ...muted, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
          <span>{C.t('compliance.checklist.rule', { date: C.date(o.rule.effective_from) })}</span>
          {o.rule.source_url && <a href={o.rule.source_url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ds-primary)' }}>{C.localName(o.rule.source_en, o.rule.source_ar)}</a>}
          <Link href={`/sme/compliance/topics/${o.rule.topic_code}`} style={{ color: 'var(--ds-primary)' }}>{C.t('compliance.checklist.guide')}</Link>
        </p>
      )}
      {o.status === 'completed' && (
        <p role="status" data-testid="obligation-done" style={{ margin: 0, fontSize: '13px', color: 'var(--ds-text-body)' }}>
          {C.t('compliance.checklist.doneCopy')} {o.completed_at && C.t('compliance.checklist.doneOn', { date: C.date(o.completed_at) })}
          {o.completion_note && <span style={{ display: 'block', ...muted }}>{o.completion_note}</span>}
        </p>
      )}
      {o.status === 'dismissed' && o.dismissed_reason && <p style={muted}>{C.t('compliance.checklist.dismissedBecause', { reason: o.dismissed_reason })}</p>}

      {isOpen(o) && canChange && mode === 'none' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button type="button" style={o.status === 'needs_confirmation' ? primaryButton : secondaryButton} onClick={() => setMode('confirm')}>{C.t('compliance.checklist.confirm')}</button>
          <button type="button" style={secondaryButton} onClick={() => setMode('done')}>{C.t('compliance.checklist.done')}</button>
          <button type="button" style={secondaryButton} onClick={() => setMode('dismiss')}>{C.t('compliance.checklist.dismiss')}</button>
        </div>
      )}
      {mode !== 'none' && <ActionForm mode={mode} item={o} orgId={orgId} onCancel={() => setMode('none')} onDone={() => { setMode('none'); onChanged(); }} />}
    </article>
  );
}

const area: CSSProperties = { ...input, minHeight: '64px', resize: 'vertical', fontFamily: 'inherit' };

function ActionForm({ mode, item: o, orgId, onCancel, onDone }: { mode: 'confirm' | 'done' | 'dismiss'; item: ObligationView; orgId: string; onCancel: () => void; onDone: () => void }) {
  const C = useComplianceText();
  const key = useIdempotencyKey();
  const [date, setDate] = useState(o.due_date ?? o.rule_due_date ?? '');
  const [basis, setBasis] = useState(o.due_basis ?? (o.source === 'rule' ? 'verified_rule' : 'owner_entered'));
  const [offsets, setOffsets] = useState(o.reminder_offsets_days.join(C.isAr ? '، ' : ', '));
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const verifiedAllowed = o.source === 'rule' && date === o.rule_due_date;
  const effectiveBasis = basis === 'verified_rule' && !verifiedAllowed ? 'owner_entered' : basis;

  const submit = async () => {
    setError(null);
    let body: unknown;
    if (mode === 'confirm') {
      const list = parseOffsets(offsets);
      if (!date || !list) { setError(C.t('errors.VALIDATION_FAILED')); return; }
      body = { due_date: date, due_basis: effectiveBasis, reminder_offsets_days: list };
    } else if (mode === 'done') body = text.trim() ? { note: text.trim() } : {};
    else {
      if (!text.trim()) { setError(C.t('errors.VALIDATION_FAILED')); return; }
      body = { reason: text.trim() };
    }
    setBusy(true);
    const action = mode === 'done' ? 'complete' : mode;
    const r = await smeApi(`compliance/obligations/${o.id}/${action}`, { orgId, method: 'POST', body, idempotencyKey: key.current() });
    setBusy(false);
    if (!r.ok) { setError(errorText(r.error, C.intl.locale)); return; }
    key.rotate();
    onDone();
  };

  return (
    <div data-testid={`obligation-${mode}`} style={{ display: 'flex', flexDirection: 'column', gap: '10px', paddingBlockStart: '8px', borderBlockStart: '0.5px solid var(--ds-border)' }}>
      {mode === 'confirm' && (
        <>
          <div style={formGrid}>
            <Field text={C.t('compliance.checklist.confirm.date')}><input type="date" value={date} onChange={e => setDate(e.target.value)} style={input} /></Field>
            <Field text={C.t('compliance.checklist.confirm.basis')}>
              <select value={effectiveBasis} onChange={e => setBasis(e.target.value as typeof basis)} style={input}>
                {verifiedAllowed && <option value="verified_rule">{C.t('compliance.checklist.basis.verified_rule')}</option>}
                <option value="owner_entered">{C.t('compliance.checklist.basis.owner_entered')}</option>
                <option value="estimated">{C.t('compliance.checklist.basis.estimated')}</option>
              </select>
            </Field>
            {effectiveBasis !== 'estimated' && (
              <Field text={C.t('compliance.checklist.confirm.reminders')}>
                <input value={offsets} inputMode="numeric" onChange={e => setOffsets(e.target.value)} style={input} />
              </Field>
            )}
          </div>
          {o.source === 'rule' && <p style={muted}>{C.t('compliance.checklist.confirm.verifiedHint')}</p>}
        </>
      )}
      {mode !== 'confirm' && (
        <Field text={C.t(mode === 'done' ? 'compliance.checklist.done.note' : 'compliance.checklist.dismiss.reason')}>
          <textarea value={text} onChange={e => setText(e.target.value)} style={area} />
        </Field>
      )}
      {mode === 'done' && <p style={muted}>{C.t('compliance.checklist.doneCopy')}</p>}
      <FormError message={error} />
      <div style={{ display: 'flex', gap: '8px' }}>
        <button type="button" style={primaryButton} disabled={busy} onClick={submit}>
          {C.t(mode === 'confirm' ? 'compliance.checklist.confirm.save' : mode === 'done' ? 'compliance.checklist.done.save' : 'compliance.checklist.dismiss.save')}
        </button>
        <button type="button" style={secondaryButton} onClick={onCancel}>{C.t('compliance.checklist.cancel')}</button>
      </div>
    </div>
  );
}

function AddOwnItem({ orgId, onAdded }: { orgId: string; onAdded: () => void }) {
  const C = useComplianceText();
  const key = useIdempotencyKey();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', due_date: '', due_basis: 'owner_entered', priority: 'normal' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open) return <div><button type="button" style={secondaryButton} onClick={() => setOpen(true)}>{C.t('compliance.checklist.add')}</button></div>;
  const save = async () => {
    setError(null);
    if (form.title.trim().length < 2) { setError(C.t('errors.VALIDATION_FAILED')); return; }
    setBusy(true);
    const r = await smeApi('compliance/obligations', { orgId, method: 'POST', idempotencyKey: key.current(), body: {
      title: form.title.trim(), priority: form.priority,
      ...(form.due_date ? { due_date: form.due_date, due_basis: form.due_basis } : {}),
    } });
    setBusy(false);
    if (!r.ok) { setError(errorText(r.error, C.intl.locale)); return; }
    key.rotate();
    setForm({ title: '', due_date: '', due_basis: 'owner_entered', priority: 'normal' });
    setOpen(false);
    onAdded();
  };
  return (
    <section data-testid="obligation-add" style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={formGrid}>
        <Field text={C.t('compliance.checklist.add.title')}><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} style={input} /></Field>
        <Field text={C.t('compliance.checklist.add.date')}><input type="date" value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} style={input} /></Field>
        <Field text={C.t('compliance.checklist.add.basis')}>
          <select value={form.due_basis} onChange={e => setForm({ ...form, due_basis: e.target.value })} style={input} disabled={!form.due_date}>
            <option value="owner_entered">{C.t('compliance.checklist.basis.owner_entered')}</option>
            <option value="estimated">{C.t('compliance.checklist.basis.estimated')}</option>
          </select>
        </Field>
        <Field text={C.t('compliance.checklist.add.priority')}>
          <select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} style={input}>
            {(['high', 'normal', 'low'] as const).map(p => <option key={p} value={p}>{C.t(`compliance.checklist.priority.${p}`)}</option>)}
          </select>
        </Field>
      </div>
      <FormError message={error} />
      <div style={{ display: 'flex', gap: '8px' }}>
        <button type="button" style={primaryButton} disabled={busy} onClick={save}>{C.t('compliance.checklist.add.save')}</button>
        <button type="button" style={secondaryButton} onClick={() => setOpen(false)}>{C.t('compliance.checklist.cancel')}</button>
      </div>
    </section>
  );
}
