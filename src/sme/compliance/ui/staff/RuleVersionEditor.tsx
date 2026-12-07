'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { smeApi, type SmeApiError } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { Chip, Field, FormError, asciiDecimal, card, formGrid, input, muted, primaryButton, secondaryButton } from '@/sme/ledger/ui/shared';
import type { StaffRuleVersion } from '../../api/schemas';
import { condSchema } from '../../domain/conditions';
import { diffRuleVersions } from '../../domain/diff';
import { obligationTemplateSchema } from '../../domain/obligations';
import { useComplianceText } from '../text';
import { staffErrorText } from './staffErrors';
import { RULE_STATE_TONE, useStaffRules, type StaffTopic } from './useStaffRules';

interface VersionResponse {
  version: StaffRuleVersion & { legal_topics: { code: string; title_en: string; title_ar: string; param_units: Record<string, string> } };
  previous: StaffRuleVersion | null;
  viewer: { id: string; roles: string[] };
}
interface Form {
  effective_from: string; effective_to: string;
  summary_en: string; summary_ar: string; interpretation_en: string; interpretation_ar: string;
  applicability: string; params: Record<string, string>; source_ids: string[]; change_note: string;
  template: TemplateForm;
}
interface TemplateForm { kind: 'none' | 'annual' | 'monthly' | 'once'; title_en: string; title_ar: string; priority: 'high' | 'normal' | 'low'; month: string; day: string; date: string }
const NO_TEMPLATE: TemplateForm = { kind: 'none', title_en: '', title_ar: '', priority: 'normal', month: '', day: '', date: '' };

function templateForm(raw: unknown): TemplateForm {
  const t = obligationTemplateSchema.safeParse(raw);
  if (!t.success) return NO_TEMPLATE;
  const sch = t.data.schedule;
  return { kind: sch.kind, title_en: t.data.title_en, title_ar: t.data.title_ar, priority: t.data.priority,
    month: sch.kind === 'annual' ? String(sch.month) : '', day: sch.kind === 'once' ? '' : String(sch.day), date: sch.kind === 'once' ? sch.date : '' };
}

/** The reviewer's template, or null when there is none; undefined when it is incomplete. */
function templateValue(f: TemplateForm): unknown {
  if (f.kind === 'none') return null;
  const schedule = f.kind === 'once' ? { kind: 'once', date: f.date }
    : f.kind === 'monthly' ? { kind: 'monthly', day: Number(asciiDecimal(f.day)) }
    : { kind: 'annual', month: Number(asciiDecimal(f.month)), day: Number(asciiDecimal(f.day)) };
  const t = obligationTemplateSchema.safeParse({ title_en: f.title_en.trim(), title_ar: f.title_ar.trim(), priority: f.priority, schedule });
  return t.success ? t.data : undefined;
}
const EXAMPLE = '{"all":[{"fact":"employees.count","op":"gte","value":1}]}';
const EMPTY: Form = {
  effective_from: '', effective_to: '', summary_en: '', summary_ar: '', interpretation_en: '', interpretation_ar: '',
  applicability: '{"all":[]}', params: {}, source_ids: [], change_note: '', template: NO_TEMPLATE,
};
const area: CSSProperties = { ...input, minHeight: '84px', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6 };

function formFrom(v: StaffRuleVersion): Form {
  return {
    effective_from: v.effective_from, effective_to: v.effective_to ?? '',
    summary_en: v.summary_en, summary_ar: v.summary_ar, interpretation_en: v.interpretation_en ?? '', interpretation_ar: v.interpretation_ar ?? '',
    applicability: JSON.stringify(v.applicability), params: Object.fromEntries(Object.entries(v.parameters).map(([k, p]) => [k, p.value])),
    source_ids: v.source_ids, change_note: v.change_note ?? '', template: templateForm(v.obligation_template),
  };
}

/** CMP-05: write, review, publish or retire one rule version. The database enforces every rule. */
export function RuleVersionEditor() {
  const C = useComplianceText();
  const router = useRouter();
  const { id } = useParams<{ id?: string }>();
  const topicParam = useSearchParams().get('topic');
  const { load: register } = useStaffRules();
  const [loaded, setLoaded] = useState<{ status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; data: VersionResponse | null }>(
    id ? { status: 'loading' } : { status: 'ready', data: null });
  const [reloadKey, setReloadKey] = useState(0);
  const [form, setForm] = useState<Form>(EMPTY);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let ignore = false;
    smeApi<VersionResponse>(`/api/staff/v1/rules/versions/${id}`, {}).then(r => {
      if (ignore) return;
      if (!r.ok) { setLoaded({ status: 'failed', error: r.error }); return; }
      setLoaded({ status: 'ready', data: r.data });
      setForm(formFrom(r.data.version));
    });
    return () => { ignore = true; };
  }, [id, reloadKey]);

  const data = loaded.status === 'ready' ? loaded.data : null;
  const topic: Pick<StaffTopic, 'code' | 'title_en' | 'title_ar' | 'param_units'> | null = data
    ? data.version.legal_topics
    : register.status === 'ready' ? register.data.topics.find(t => t.code === topicParam) ?? null : null;
  const sources = register.status === 'ready' ? register.data.sources : [];
  const v = data?.version ?? null;
  const roles = data?.viewer.roles ?? [];
  const isAuthor = !!v && v.author_id === data?.viewer.id;
  const editable = !v || (v.state === 'draft' && isAuthor);
  const diff = useMemo(() => (v ? diffRuleVersions(data?.previous ?? null, v) : []), [v, data?.previous]);

  const buildDraft = () => {
    let applicability: unknown;
    try { applicability = JSON.parse(form.applicability); } catch { applicability = null; }
    if (!condSchema.safeParse(applicability).success) { setError(C.t('compliance.staff.editor.applicabilityInvalid')); return null; }
    const obligation_template = templateValue(form.template);
    if (obligation_template === undefined) { setError(C.t('compliance.staff.editor.templateInvalid')); return null; }
    const parameters = Object.fromEntries(Object.entries(topic?.param_units ?? {})
      .filter(([k]) => (form.params[k] ?? '').trim())
      .map(([k, unit]) => [k, { value: asciiDecimal(form.params[k]), unit }]));
    return {
      effective_from: form.effective_from, effective_to: form.effective_to || null,
      summary_en: form.summary_en, summary_ar: form.summary_ar,
      interpretation_en: form.interpretation_en || null, interpretation_ar: form.interpretation_ar || null,
      applicability, parameters, source_ids: form.source_ids, obligation_template, change_note: form.change_note || null,
    };
  };

  const save = async () => {
    setError(null); setSaved(false);
    const draft = buildDraft();
    if (!draft || !topic) return;
    setBusy(true);
    const r = v
      ? await smeApi(`/api/staff/v1/rules/versions/${v.id}/draft`, { method: 'POST', body: draft })
      : await smeApi<{ version_id: string }>('/api/staff/v1/rules/versions', { method: 'POST', body: { topic_code: topic.code, draft } });
    setBusy(false);
    if (!r.ok) { setError(staffErrorText(r.error, C.t, C.intl.locale)); return; }
    if (!v) { router.replace(`/sme/staff/rules/versions/${(r.data as { version_id: string }).version_id}`); return; }
    setSaved(true);
    setReloadKey(k => k + 1);
  };

  const act = async (action: 'submit' | 'approve' | 'request-changes' | 'publish' | 'retire') => {
    if (!v) return;
    setError(null); setSaved(false); setBusy(true);
    const body = action === 'approve' ? { note: note.trim() || undefined } : action === 'request-changes' ? { note } : action === 'retire' ? { reason: note } : undefined;
    const r = await smeApi(`/api/staff/v1/rules/versions/${v.id}/${action}`, { method: 'POST', body: body ?? {} });
    setBusy(false);
    if (!r.ok) { setError(staffErrorText(r.error, C.t, C.intl.locale)); return; }
    setNote('');
    setReloadKey(k => k + 1);
  };

  const title = topic ? C.localName(topic.title_en, topic.title_ar) : '';
  const canReview = !!v && roles.includes('legal_reviewer') && !isAuthor && (v.state === 'in_review' || v.state === 'approved');
  const canPublish = !!v && roles.includes('rules_admin') && v.state === 'approved';
  const canRetire = !!v && roles.includes('rules_admin') && v.state !== 'retired';

  if (loaded.status === 'loading' || (!id && register.status === 'loading')) return <DataState state="loading" />;
  if (loaded.status === 'failed') {
    return <DataState state={loaded.error.code === 'ACCESS_DENIED' ? 'denied' : 'failed'} message={loaded.error.code === 'ACCESS_DENIED' ? C.t('compliance.staff.notStaff') : staffErrorText(loaded.error, C.t, C.intl.locale)} />;
  }
  if (register.status === 'failed') return <DataState state="denied" message={C.t('compliance.staff.notStaff')} />;
  if (!topic) return <DataState state="empty" message={C.t('compliance.topic.notFound')} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader back={{ href: '/sme/staff/rules', label: C.t('compliance.staff.editor.back') }}
        title={v ? C.t('compliance.staff.editor.title', { topic: title, n: C.number(v.version) }) : C.t('compliance.staff.editor.newTitle', { topic: title })}
        badge={v ? <Chip tone={RULE_STATE_TONE[v.state]}>{C.t(`compliance.staff.state.${v.state}`)}</Chip> : undefined} />

      {v?.review_note && v.state === 'draft' && <DataState state="review_needed" message={C.t('compliance.staff.editor.reviewNote', { note: v.review_note })} />}
      {v?.approved_at && <p style={muted}>{C.t('compliance.staff.editor.reviewedBy', { name: v.reviewer_name ?? '—', date: C.date(v.approved_at) })}</p>}
      {v?.retired_at && <p style={muted}>{C.t('compliance.staff.editor.retired', { date: C.date(v.retired_at), reason: v.retired_reason ?? '' })}</p>}
      {!editable && <p style={muted}>{C.t('compliance.staff.editor.readOnly')}</p>}

      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <fieldset disabled={!editable || busy} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 }}>
          <div style={formGrid}>
            <Field text={C.t('compliance.staff.editor.effective_from')}>
              <input type="date" value={form.effective_from} onChange={e => setForm({ ...form, effective_from: e.target.value })} style={input} />
            </Field>
            <Field text={C.t('compliance.staff.editor.effective_to')}>
              <input type="date" value={form.effective_to} onChange={e => setForm({ ...form, effective_to: e.target.value })} style={input} />
            </Field>
          </div>
          {(['summary_ar', 'summary_en', 'interpretation_ar', 'interpretation_en'] as const).map(k => (
            <Field key={k} text={C.t(`compliance.staff.editor.${k}`)}>
              <textarea value={form[k]} dir={k.endsWith('_ar') ? 'rtl' : 'ltr'} lang={k.endsWith('_ar') ? 'ar' : 'en'} onChange={e => setForm({ ...form, [k]: e.target.value })} style={area} />
            </Field>
          ))}
          <Field text={C.t('compliance.staff.editor.applicability')}>
            <span style={muted}>{C.t('compliance.staff.editor.applicabilityHint')} <code dir="ltr">{EXAMPLE}</code></span>
            <textarea value={form.applicability} dir="ltr" onChange={e => setForm({ ...form, applicability: e.target.value })} style={{ ...area, fontFamily: 'ui-monospace, monospace', fontSize: '12px' }} />
          </Field>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ fontSize: '13px', fontWeight: 500 }}>{C.t('compliance.staff.editor.parameters')}</span>
            {Object.keys(topic.param_units).length === 0 ? <span style={muted}>{C.t('compliance.staff.editor.parametersNone')}</span> : (
              <div style={formGrid}>
                {Object.entries(topic.param_units).map(([k, unit]) => (
                  <Field key={k} text={`${C.paramLabel(k)} ${C.t(`compliance.staff.editor.unit.${unit}`)}`.trim()}>
                    <input inputMode="decimal" dir="ltr" value={form.params[k] ?? ''} onChange={e => setForm({ ...form, params: { ...form.params, [k]: e.target.value } })} style={input} />
                  </Field>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ fontSize: '13px', fontWeight: 500 }}>{C.t('compliance.staff.editor.sources')}</span>
            <span style={muted}>{C.t('compliance.staff.editor.sourcesHint')}</span>
            {sources.filter(s => s.review_state !== 'archived' || form.source_ids.includes(s.id)).map(s => (
              <label key={s.id} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px' }}>
                <input type="checkbox" checked={form.source_ids.includes(s.id)}
                  onChange={e => setForm({ ...form, source_ids: e.target.checked ? [...form.source_ids, s.id] : form.source_ids.filter(x => x !== s.id) })} />
                <span>
                  {C.localName(s.title_en, s.title_ar)} <span style={muted}>· {C.localName(s.authority_en, s.authority_ar)}</span>{' '}
                  <Chip tone={s.review_state === 'approved' ? 'neutral' : 'warning'}>{C.t(`compliance.staff.source.state.${s.review_state}`)}</Chip>
                </span>
              </label>
            ))}
          </div>
          <TemplateFields value={form.template} onChange={template => setForm({ ...form, template })} />
          <Field text={C.t('compliance.staff.editor.change_note')}>
            <input value={form.change_note} onChange={e => setForm({ ...form, change_note: e.target.value })} style={input} />
          </Field>
        </fieldset>
        <FormError message={error} />
        {saved && <p role="status" style={{ ...muted, color: 'var(--ds-primary)' }}>{C.t('compliance.staff.editor.saved')}</p>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {editable && <button type="button" style={primaryButton} disabled={busy} onClick={save}>{C.t('compliance.staff.editor.save')}</button>}
          {v?.state === 'draft' && isAuthor && <button type="button" style={secondaryButton} disabled={busy} onClick={() => act('submit')}>{C.t('compliance.staff.editor.submit')}</button>}
        </div>
      </section>

      {(canReview || canPublish || canRetire) && (
        <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {(canReview || canRetire) && (
            <Field text={C.t(canReview ? 'compliance.staff.editor.note' : 'compliance.staff.editor.retireReason')}>
              <textarea value={note} onChange={e => setNote(e.target.value)} style={area} />
            </Field>
          )}
          {canPublish && <p style={muted}>{C.t('compliance.staff.editor.publishHint')}</p>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {canReview && v?.state === 'in_review' && <button type="button" style={primaryButton} disabled={busy} onClick={() => act('approve')}>{C.t('compliance.staff.editor.approve')}</button>}
            {canReview && <button type="button" style={secondaryButton} disabled={busy || !note.trim()} onClick={() => act('request-changes')}>{C.t('compliance.staff.editor.requestChanges')}</button>}
            {canPublish && <button type="button" style={primaryButton} disabled={busy} onClick={() => act('publish')}>{C.t('compliance.staff.editor.publish')}</button>}
            {canRetire && <button type="button" style={secondaryButton} disabled={busy || !note.trim()} onClick={() => act('retire')}>{C.t('compliance.staff.editor.retire')}</button>}
          </div>
        </section>
      )}

      {v && v.state !== 'retired' && <ImpactPanel versionId={v.id} />}

      {v && (
        <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <h2 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>{C.t(data?.previous ? 'compliance.staff.editor.diff' : 'compliance.staff.editor.diffFirst')}</h2>
          <pre dir="ltr" data-testid="rule-diff" style={{ margin: 0, fontSize: '12px', lineHeight: 1.5, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
            {diff.map((l, i) => (
              <div key={i} style={{ background: l.kind === 'added' ? 'var(--ds-bg-tinted)' : l.kind === 'removed' ? 'var(--ds-warning-bg)' : undefined }}>
                {l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '- ' : '  '}{l.text}
              </div>
            ))}
          </pre>
        </section>
      )}
    </div>
  );
}

interface Impact { organizations: number; would_change: number; results: { applies: number; does_not_apply: number; needs_confirmation: number } }

/** CMP-05 impacted audience: a dry run that counts, names nobody and writes nothing. */
function ImpactPanel({ versionId }: { versionId: string }) {
  const C = useComplianceText();
  const [impact, setImpact] = useState<Impact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setError(null);
    const r = await smeApi<Impact>(`/api/staff/v1/rules/versions/${versionId}/impact`, {});
    setBusy(false);
    if (r.ok) setImpact(r.data); else setError(staffErrorText(r.error, C.t, C.intl.locale));
  };
  return (
    <section data-testid="rule-impact" style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h2 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>{C.t('compliance.staff.impact.title')}</h2>
        <button type="button" style={secondaryButton} disabled={busy} onClick={run}>{C.t('compliance.staff.impact.run')}</button>
      </div>
      <p style={muted}>{C.t('compliance.staff.impact.hint')}</p>
      {impact && (
        <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          <span>{C.t('compliance.staff.impact.result', { changed: C.number(impact.would_change), total: C.number(impact.organizations) })}</span>
          <span style={muted}>{C.t('compliance.staff.impact.breakdown', {
            applies: C.number(impact.results.applies), does_not_apply: C.number(impact.results.does_not_apply), needs_confirmation: C.number(impact.results.needs_confirmation),
          })}</span>
        </div>
      )}
      <FormError message={error} />
    </section>
  );
}

/** The reviewer's dated checklist item for businesses the rule applies to (W3b-06). */
function TemplateFields({ value: t, onChange }: { value: TemplateForm; onChange: (t: TemplateForm) => void }) {
  const C = useComplianceText();
  const set = (patch: Partial<TemplateForm>) => onChange({ ...t, ...patch });
  return (
    <div data-testid="rule-template" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <span style={{ fontSize: '13px', fontWeight: 500 }}>{C.t('compliance.staff.editor.template')}</span>
      <span style={muted}>{C.t('compliance.staff.editor.templateHint')}</span>
      <div style={formGrid}>
        <Field text={C.t('compliance.staff.editor.template.kind')}>
          <select value={t.kind} onChange={e => set({ kind: e.target.value as TemplateForm['kind'] })} style={input}>
            {(['none', 'annual', 'monthly', 'once'] as const).map(k => <option key={k} value={k}>{C.t(`compliance.staff.editor.template.kind.${k}`)}</option>)}
          </select>
        </Field>
        {t.kind !== 'none' && (
          <>
            <Field text={C.t('compliance.staff.editor.template.title_ar')}><input dir="rtl" value={t.title_ar} onChange={e => set({ title_ar: e.target.value })} style={input} /></Field>
            <Field text={C.t('compliance.staff.editor.template.title_en')}><input dir="ltr" value={t.title_en} onChange={e => set({ title_en: e.target.value })} style={input} /></Field>
            <Field text={C.t('compliance.staff.editor.template.priority')}>
              <select value={t.priority} onChange={e => set({ priority: e.target.value as TemplateForm['priority'] })} style={input}>
                {(['high', 'normal', 'low'] as const).map(p => <option key={p} value={p}>{C.t(`compliance.checklist.priority.${p}`)}</option>)}
              </select>
            </Field>
            {t.kind === 'annual' && <Field text={C.t('compliance.staff.editor.template.month')}><input inputMode="numeric" value={t.month} onChange={e => set({ month: e.target.value })} style={input} /></Field>}
            {t.kind !== 'once' && <Field text={C.t('compliance.staff.editor.template.day')}><input inputMode="numeric" value={t.day} onChange={e => set({ day: e.target.value })} style={input} /></Field>}
            {t.kind === 'once' && <Field text={C.t('compliance.staff.editor.template.date')}><input type="date" value={t.date} onChange={e => set({ date: e.target.value })} style={input} /></Field>}
          </>
        )}
      </div>
    </div>
  );
}
