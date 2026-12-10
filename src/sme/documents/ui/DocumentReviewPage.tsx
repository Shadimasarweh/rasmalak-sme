'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useOrg, useOrgPermission } from '@/store/orgStore';
import { errorText, smeApi, type SmeApiError } from '@/sme/api/client';
import { setConsent } from '@/sme/profile/client';
import { CURRENCY_CODES } from '@/sme/money';
import type { PartyRef } from '@/sme/parties/ui/PartyPicker';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Chip, Field, FormError, card, input, muted, primaryButton, secondaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import { AMOUNT_FIELDS, FIELD_NAMES, type FieldName } from '../domain/fields';
import { defaultTarget, draftFromFields, editedFields, linesFromDocument, stillToCheck, valuesFromDraft, type FieldDraft, type LineDraft, type ReviewTarget } from '../domain/review';
import { isConsentRequired, requestExtraction, type DocumentDetail } from './client';
import { DocumentAsk } from './DocumentAsk';
import { DocumentPreview } from './DocumentPreview';
import { PostFromDocument } from './PostFromDocument';
import { RecordFromDocument, recordBody } from './RecordFromDocument';
import { DocumentConsent, StageChip, stageOf } from './shared';

const TARGETS: ReviewTarget[] = ['bill', 'invoice', 'transaction', 'none'];
/** Failures a second try can fix; the others are about the file itself. */
const RETRYABLE = new Set(['consent_withdrawn', 'model_timeout', 'model_provider_error', 'model_not_configured', 'unreadable_reply', 'invalid_reply', 'file_missing']);
const h2 = { margin: 0, fontSize: '16px', fontWeight: 600, color: 'var(--ds-text-heading)' } as const;

/** AI-02: a document, what was read from it and how sure the reading is, and the person's review. */
export function DocumentReviewPage({ id }: { id: string }) {
  const L = useLedgerText();
  const { currentOrg } = useOrg();
  const canReview = useOrgPermission('sme.imports.execute');
  const orgId = currentOrg?.id;
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [loadError, setLoadError] = useState<{ status: number; error: SmeApiError } | null>(null);
  const [awaitingConsent, setAwaitingConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const extractKey = useIdempotencyKey();

  const load = useCallback(async () => {
    if (!orgId) return;
    const r = await smeApi<{ document: DocumentDetail }>(`documents/${id}`, { orgId });
    if (r.ok) { setDoc(r.data.document); setLoadError(null); } else setLoadError({ status: r.status, error: r.error });
  }, [orgId, id]);
  useEffect(() => {
    if (!orgId) return;
    let ignore = false;
    smeApi<{ document: DocumentDetail }>(`documents/${id}`, { orgId }).then(r => {
      if (ignore) return;
      if (r.ok) setDoc(r.data.document); else setLoadError({ status: r.status, error: r.error });
    });
    return () => { ignore = true; };
  }, [orgId, id]);
  // While the worker reads the file, look again every two seconds.
  useEffect(() => {
    if (doc?.status !== 'extracting') return;
    const t = setTimeout(() => void load(), 2000);
    return () => clearTimeout(t);
  }, [doc, load]);

  const readNow = async () => {
    if (!orgId || busy) return;
    setBusy(true); setError(null);
    const r = await requestExtraction(orgId, id, extractKey.current());
    setBusy(false);
    if (!r.ok) {
      if (isConsentRequired(r.error)) { setAwaitingConsent(true); return; }
      setError(errorText(r.error, L.intl.locale));
      return;
    }
    extractKey.rotate();
    void load();
  };
  const allow = async () => {
    if (!orgId) return;
    setBusy(true);
    const granted = await setConsent(orgId, 'document_processing', true);
    setBusy(false);
    if (!granted.ok) { setError(L.t('errors.INTERNAL')); return; }
    setAwaitingConsent(false);
    await readNow();
  };

  const stage = doc ? stageOf(doc) : null;
  const readButton = canReview && (
    awaitingConsent
      ? <DocumentConsent busy={busy} onAllow={() => void allow()} onCancel={() => setAwaitingConsent(false)} />
      : <button type="button" style={primaryButton} disabled={busy} onClick={() => void readNow()}>{L.t(stage === 'failed' ? 'sme.doc.readAgain' : 'sme.doc.read')}</button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader back={{ href: '/sme/money/documents', label: L.t('sme.doc.back') }}
        title={<span dir="auto">{doc?.file_name ?? L.t('sme.doc.title')}</span>} badge={doc && <StageChip doc={doc} />}
        description={doc ? L.t('sme.doc.uploadedAt', { when: L.dateTime(doc.created_at) }) : undefined} />
      <SmeGate permission="sme.ledger.read">
        {loadError ? (
          loadError.status === 404 ? <DataState state="empty" message={L.t('sme.doc.notFound')} />
            : loadError.status === 403 ? <DataState state="denied" message={errorText(loadError.error, L.intl.locale)} />
            : <DataState state="failed" message={errorText(loadError.error, L.intl.locale)} onRetry={() => void load()} />
        ) : !doc || !orgId ? <DataState state="loading" /> : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))', gap: '1rem', alignItems: 'start' }}>
            <DocumentPreview key={doc.id} orgId={orgId} id={doc.id} mime={doc.mime_type} fileName={doc.file_name} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
              {stage === 'not_read' && (
                <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <DataState state="empty" message={L.t('sme.doc.notRead')} />
                  {readButton}
                </section>
              )}
              {stage === 'reading' && <DataState state="loading" message={L.t('sme.doc.reading')} />}
              {stage === 'failed' && (
                <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <DataState state="failed" message={L.t(`sme.doc.failed.${failureKey(doc)}`)} />
                  {RETRYABLE.has(doc.error_detail?.reason ?? '') && readButton}
                </section>
              )}
              {stage === 'to_review' && doc.extraction && (
                canReview ? <ReviewForm doc={doc} orgId={orgId} onDone={() => void load()} />
                  : <DataState state="review_needed" message={L.t('sme.doc.review.waiting')} />
              )}
              {stage === 'confirmed' && <ConfirmedSummary doc={doc} orgId={orgId} onChange={() => void load()} />}
              {stage === 'rejected' && (
                <DataState state="validated">
                  <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '6px' }} data-testid="document-rejected">
                    <h2 style={h2}>{L.t('sme.doc.rejected.title')}</h2>
                    <p style={{ margin: 0, fontSize: '14px' }} dir="auto">{doc.rejected_reason || L.t('sme.doc.rejected.noReason')}</p>
                    <p style={muted}>{L.dateTime(doc.rejected_at)}</p>
                  </section>
                </DataState>
              )}
              <FormError message={error} />
              {doc.status === 'extracted' && doc.review_status !== 'rejected' && <DocumentAsk orgId={orgId} documentId={doc.id} />}
              {doc.extracted_text && <ExtractedText text={doc.extracted_text} />}
              {doc.scan_status === 'not_scanned' && <p style={muted}>{L.t('sme.doc.notScanned')}</p>}
            </div>
          </div>
        )}
      </SmeGate>
    </div>
  );
}

function failureKey(doc: DocumentDetail): string {
  const reason = doc.error_detail?.reason ?? '';
  if (reason === 'consent_withdrawn') return 'consent';
  if (reason === 'content_mismatch' || reason === 'file_type' || doc.error_code === 'UNSUPPORTED_FILE_TYPE') return 'type';
  if (reason === 'too_large' || doc.error_code === 'FILE_TOO_LARGE') return 'size';
  if (reason === 'file_missing' || reason === 'hash_mismatch') return 'file';
  if (reason === 'model_provider_error' || reason === 'model_timeout') return 'service';
  if (reason === 'model_not_configured') return 'notConfigured';
  return 'reading';
}

/** The file's own words, shown as plain text and marked as unchecked. */
function ExtractedText({ text }: { text: string }) {
  const L = useLedgerText();
  return (
    <details style={{ ...card, padding: '12px 16px' }} data-testid="document-text">
      <summary style={{ cursor: 'pointer', fontSize: '14px', fontWeight: 500 }}>{L.t('sme.doc.text.title')}</summary>
      <p style={{ ...muted, margin: '8px 0' }}>{L.t('sme.doc.text.note')}</p>
      <pre dir="auto" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', fontSize: '13px', lineHeight: 1.7, maxHeight: '20rem', overflowY: 'auto' }}>{text}</pre>
    </details>
  );
}

function ReviewForm({ doc, orgId, onDone }: { doc: DocumentDetail; orgId: string; onDone: () => void }) {
  const L = useLedgerText();
  const key = useIdempotencyKey();
  const rejectKey = useIdempotencyKey();
  const extraction = doc.extraction!;
  const read = extraction.fields;
  const [draft, setDraft] = useState<FieldDraft>(() => draftFromFields(read));
  const [confirmed, setConfirmed] = useState<Set<FieldName>>(new Set());
  const [target, setTarget] = useState<ReviewTarget>(defaultTarget(doc.kind));
  const [party, setParty] = useState<PartyRef | null>(null);
  const [lines, setLines] = useState<LineDraft[] | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { values, errors } = useMemo(() => valuesFromDraft(draft, read), [draft, read]);
  const edited = new Set(editedFields(values, read));
  const pending = stillToCheck(doc.review_required, values, read, confirmed);
  const required = new Set(doc.review_required);
  const fieldLabel = (f: FieldName) => L.t(`sme.doc.field.${f}`);
  const description = [values.issuer_name, values.document_number].filter(Boolean).join(' · ') || doc.file_name;
  // Lines follow the fields until the person edits them.
  const shownLines = lines ?? linesFromDocument(extraction.line_items, values, description);
  const missing = FIELD_NAMES.filter(f => values[f] === null);
  const percent = (n: number) => L.intl.formatNumber(n, { style: 'percent', maximumFractionDigits: 0 });

  const track = (outcome: string) => void smeApi('events', { orgId, method: 'POST', body: { event: 'DocumentReviewed', props: { outcome, target } } });

  const confirm = async () => {
    setError(null);
    if (Object.keys(errors).length) return setError(L.t('sme.doc.review.fixErrors'));
    if (pending.length) return setError(L.t('sme.doc.review.checkFirst', { fields: pending.map(fieldLabel).join(L.isAr ? '، ' : ', ') }));
    let targetBody: Record<string, unknown> = { kind: target };
    if (target === 'bill' || target === 'invoice') {
      const record = recordBody(target, party, shownLines, values, L.t('sme.doc.record.note', { file: doc.file_name }));
      if (!record.ok) {
        return setError(record.problem === 'totalDiffers' && record.totals
          ? L.t('sme.doc.record.totalDiffers', { lines: L.amount(record.totals.lines, values.currency!), document: L.amount(record.totals.document, values.currency!) })
          : L.t(`sme.doc.record.${record.problem}`));
      }
      targetBody = { kind: target, [target]: record.body };
    }
    if (target === 'transaction' && (!values.total || !values.currency)) return setError(L.t('sme.doc.review.totalNeeded'));
    setBusy(true);
    const r = await smeApi(`documents/${doc.id}/confirm`, {
      orgId, method: 'POST', idempotencyKey: key.current(),
      body: { fields: values, confirmed: [...confirmed].filter(f => required.has(f)), target: targetBody },
    });
    setBusy(false);
    if (!r.ok) {
      const fields = r.error.details?.fields;
      if (r.error.code === 'LOW_CONFIDENCE_UNREVIEWED' && Array.isArray(fields)) {
        return setError(L.t('sme.doc.review.checkFirst', { fields: (fields as FieldName[]).map(fieldLabel).join(L.isAr ? '، ' : ', ') }));
      }
      return setError(errorText(r.error, L.intl.locale));
    }
    key.rotate();
    track('confirmed');
    onDone();
  };

  const reject = async () => {
    setBusy(true); setError(null);
    const r = await smeApi(`documents/${doc.id}/reject`, { orgId, method: 'POST', idempotencyKey: rejectKey.current(), body: { reason: reason.trim() || undefined } });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error, L.intl.locale));
    rejectKey.rotate();
    track('rejected');
    onDone();
  };

  const notice = pending.length > 0
    ? { state: 'review_needed' as const, message: L.t('sme.doc.review.pending', { count: pending.length }) }
    : missing.length > 0 ? { state: 'partial' as const, message: L.t('sme.doc.review.missing', { fields: missing.map(fieldLabel).join(L.isAr ? '، ' : ', ') }) }
    : { state: 'validated' as const, message: undefined };

  return (
    <DataState state={notice.state} message={notice.message}>
      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '14px' }} aria-labelledby="doc-fields" data-testid="document-review">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <h2 id="doc-fields" style={{ ...h2, flex: '1 1 auto' }}>{L.t('sme.doc.review.title')}</h2>
          {doc.kind && <Chip tone="info">{L.t(`sme.doc.kind.${doc.kind}`)}</Chip>}
          {doc.document_confidence && <Chip tone={doc.document_confidence === 'low' ? 'warning' : 'neutral'}>{L.t(`sme.doc.clarity.${doc.document_confidence}`)}</Chip>}
        </div>
        <p style={muted}>{L.t('sme.doc.review.help', { threshold: percent(doc.review_threshold) })}</p>
        {doc.document_confidence === 'low' && <p style={{ margin: 0, fontSize: '13px', color: 'var(--ds-warning-text)' }}>{L.t('sme.doc.review.lowDocument')}</p>}
        {extraction.checks.length > 0 && (
          <ul data-testid="document-checks" style={{ margin: 0, paddingInlineStart: '1.2rem', fontSize: '13px', color: 'var(--ds-warning-text)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {extraction.checks.map(c => (
              <li key={c}>{c.startsWith('invalid_') ? L.t('sme.doc.check.invalid', { field: fieldLabel(c.slice(8) as FieldName) }) : L.t(`sme.doc.check.${c}`)}</li>
            ))}
          </ul>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))', gap: '12px' }}>
          {FIELD_NAMES.map(f => {
            const reading = read[f];
            const needs = pending.includes(f);
            const control = f === 'currency' ? (
              <select value={draft.currency} onChange={e => setDraft({ ...draft, currency: e.target.value })} style={input}>
                <option value="">—</option>
                {CURRENCY_CODES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            ) : f === 'issue_date' || f === 'due_date' ? (
              <input type="date" value={draft[f]} onChange={e => setDraft({ ...draft, [f]: e.target.value })} style={input} />
            ) : (
              <input value={draft[f]} dir={(AMOUNT_FIELDS as readonly string[]).includes(f) || f === 'document_number' ? 'ltr' : 'auto'}
                inputMode={(AMOUNT_FIELDS as readonly string[]).includes(f) ? 'decimal' : undefined}
                onChange={e => setDraft({ ...draft, [f]: e.target.value })} style={input} />
            );
            return (
              <div key={f} data-testid={`document-field-${f}`} data-needs-check={needs || undefined}
                style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px', borderRadius: '10px', border: `1px solid ${needs ? 'var(--ds-warning-border)' : 'var(--ds-border)'}` }}>
                <Field text={fieldLabel(f)}>{control}</Field>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                  <span style={muted}>{reading.value === null ? L.t('sme.doc.confidence.notFound') : L.t('sme.doc.confidence.read', { percent: percent(reading.confidence) })}</span>
                  {needs && <Chip tone="warning">{L.t('sme.doc.confidence.check')}</Chip>}
                  {edited.has(f) && <Chip tone="neutral">{L.t('sme.doc.confidence.edited')}</Chip>}
                </div>
                {required.has(f) && !edited.has(f) && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
                    <input type="checkbox" checked={confirmed.has(f)}
                      onChange={e => { const next = new Set(confirmed); if (e.target.checked) next.add(f); else next.delete(f); setConfirmed(next); }} />
                    {L.t('sme.doc.confidence.confirm', { field: fieldLabel(f) })}
                  </label>
                )}
                {errors[f] && <span role="alert" style={{ fontSize: '12px', color: 'var(--ds-error-text)' }}>{L.t(`sme.doc.error.${errors[f]}`)}</span>}
              </div>
            );
          })}
        </div>

        <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <legend style={{ fontSize: '14px', fontWeight: 600, color: 'var(--ds-text-heading)', marginBottom: '6px' }}>{L.t('sme.doc.target.title')}</legend>
          {TARGETS.map(t => (
            <label key={t} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '14px' }}>
              <input type="radio" name="document-target" value={t} checked={target === t} onChange={() => setTarget(t)} style={{ marginTop: '4px' }} />
              <span><span style={{ fontWeight: 500 }}>{L.t(`sme.doc.target.${t}`)}</span><br /><span style={muted}>{L.t(`sme.doc.target.${t}.help`)}</span></span>
            </label>
          ))}
        </fieldset>
        {(target === 'bill' || target === 'invoice') && (
          <RecordFromDocument kind={target} party={party} onParty={setParty} lines={shownLines} onLines={setLines} values={values} />
        )}

        <FormError message={error} />
        {rejecting ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <Field text={L.t('sme.doc.reject.reason')}><input value={reason} dir="auto" maxLength={500} onChange={e => setReason(e.target.value)} style={input} /></Field>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" style={primaryButton} disabled={busy} onClick={() => void reject()}>{L.t('sme.doc.reject.submit')}</button>
              <button type="button" style={secondaryButton} disabled={busy} onClick={() => setRejecting(false)}>{L.t('sme.money.form.cancel')}</button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" style={primaryButton} disabled={busy} onClick={() => void confirm()}>{L.t(`sme.doc.confirm.${target}`)}</button>
            <button type="button" style={secondaryButton} disabled={busy} onClick={() => setRejecting(true)}>{L.t('sme.doc.reject.open')}</button>
          </div>
        )}
        <p style={muted}>{L.t('sme.doc.review.nothingPosted')}</p>
      </section>
    </DataState>
  );
}

function ConfirmedSummary({ doc, orgId, onChange }: { doc: DocumentDetail; orgId: string; onChange: () => void }) {
  const L = useLedgerText();
  const fields = doc.reviewed?.fields;
  const currency = fields?.currency?.value ?? null;
  const show = (f: FieldName) => {
    const v = fields?.[f]?.value ?? null;
    if (v === null) return '—';
    if ((AMOUNT_FIELDS as readonly string[]).includes(f)) return currency ? L.amount(v, currency) : v;
    if (f === 'issue_date' || f === 'due_date') return L.date(v);
    return v;
  };
  const link = doc.target_kind === 'bill' && doc.target_id ? { href: `/sme/money/payables/${doc.target_id}`, label: 'sme.doc.done.openBill' }
    : doc.target_kind === 'invoice' && doc.target_id ? { href: `/sme/money/receivables/${doc.target_id}`, label: 'sme.doc.done.openInvoice' }
    : doc.target_kind === 'transaction' && doc.target_id ? { href: '/sme/money/transactions', label: 'sme.doc.done.openTransactions' }
    : null;
  return (
    <DataState state="validated">
      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="document-confirmed">
        <h2 style={h2}>{L.t('sme.doc.done.title')}</h2>
        <p style={muted}>{L.t('sme.doc.done.when', { when: L.dateTime(doc.confirmed_at) })}</p>
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(8rem, max-content) 1fr', gap: '6px 16px', fontSize: '14px' }}>
          {FIELD_NAMES.map(f => (
            <div key={f} style={{ display: 'contents' }}>
              <dt style={{ color: 'var(--ds-text-muted)' }}>{L.t(`sme.doc.field.${f}`)}</dt>
              <dd style={{ margin: 0, display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                <span dir="auto">{show(f)}</span>
                {fields?.[f]?.source === 'edited' && <Chip tone="neutral">{L.t('sme.doc.confidence.edited')}</Chip>}
              </dd>
            </div>
          ))}
        </dl>
        <p style={{ margin: 0, fontSize: '14px' }}>{L.t(`sme.doc.done.${doc.target_kind === 'transaction' && doc.target_id ? 'posted' : doc.target_kind ?? 'none'}`)}</p>
        {link && <div><Link href={link.href} style={{ ...secondaryButton, textDecoration: 'none', display: 'inline-block' }}>{L.t(link.label)}</Link></div>}
      </section>
      {doc.target_kind === 'transaction' && !doc.target_id && <PostFromDocument orgId={orgId} doc={doc} onPosted={onChange} />}
    </DataState>
  );
}
