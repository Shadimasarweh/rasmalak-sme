'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileText, ImageIcon } from 'lucide-react';
import { useOrg, useOrgPermission } from '@/store/orgStore';
import { errorText, smeApi, type SmeApiError } from '@/sme/api/client';
import { setConsent } from '@/sme/profile/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Field, FormError, card, muted, primaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import { MAX_DOCUMENT_BYTES } from '../domain/fields';
import { isConsentRequired, readPickedFile, requestExtraction, uploadDocument, type DocumentListItem, type PickedFile } from './client';
import { DocumentConsent, StageChip } from './shared';

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf';

/** AI-02 entry: upload a bill, invoice or receipt, and the documents already uploaded. */
export function DocumentsPage() {
  const L = useLedgerText();
  const router = useRouter();
  const { currentOrg } = useOrg();
  const canUpload = useOrgPermission('sme.imports.execute');
  const orgId = currentOrg?.id;
  const [items, setItems] = useState<DocumentListItem[] | null>(null);
  const [loadError, setLoadError] = useState<SmeApiError | null>(null);
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingConsent, setAwaitingConsent] = useState<string | null>(null);
  const uploadKey = useIdempotencyKey();
  const extractKey = useIdempotencyKey();

  const load = useCallback(async () => {
    if (!orgId) return;
    const r = await smeApi<{ items: DocumentListItem[] }>('documents', { orgId });
    if (r.ok) { setItems(r.data.items); setLoadError(null); } else setLoadError(r.error);
  }, [orgId]);
  useEffect(() => {
    if (!orgId) return;
    let ignore = false;
    smeApi<{ items: DocumentListItem[] }>('documents', { orgId }).then(r => {
      if (ignore) return;
      if (r.ok) setItems(r.data.items); else setLoadError(r.error);
    });
    return () => { ignore = true; };
  }, [orgId]);

  const choose = async (file: File | undefined) => {
    setError(null);
    setPicked(file ? await readPickedFile(file) : null);
  };

  const read = async (id: string) => {
    if (!orgId) return;
    const r = await requestExtraction(orgId, id, extractKey.current());
    if (!r.ok && isConsentRequired(r.error)) { setAwaitingConsent(id); setBusy(false); return; }
    extractKey.rotate();
    router.push(`/sme/money/documents/${id}`);
  };

  const upload = async () => {
    if (!orgId || !picked?.ok || busy) return;
    setBusy(true); setError(null);
    const r = await uploadDocument(orgId, picked, uploadKey.current());
    if (!r.ok) { setBusy(false); setError(errorText(r.error, L.intl.locale)); return; }
    uploadKey.rotate();
    // The same file again opens the first upload, read or not.
    if (r.data.existing || r.data.status !== 'uploaded') { router.push(`/sme/money/documents/${r.data.document_id}`); return; }
    await read(r.data.document_id);
  };

  const allow = async () => {
    if (!orgId || !awaitingConsent) return;
    setBusy(true);
    const granted = await setConsent(orgId, 'document_processing', true);
    if (!granted.ok) { setBusy(false); setError(L.t('errors.INTERNAL')); return; }
    const id = awaitingConsent;
    setAwaitingConsent(null);
    await read(id);
  };

  const pickedError = picked && !picked.ok ? L.t(`sme.doc.upload.${picked.reason}`, { mb: MAX_DOCUMENT_BYTES / 1024 / 1024 }) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={L.t('sme.doc.title')} description={L.t('sme.doc.description')} />
      <SmeGate permission="sme.ledger.read">
        {canUpload && (
          <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }} aria-labelledby="doc-upload">
            <h2 id="doc-upload" style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{L.t('sme.doc.upload.title')}</h2>
            <Field text={L.t('sme.doc.upload.file')}>
              <input type="file" accept={ACCEPT} disabled={busy || !!awaitingConsent} onChange={e => void choose(e.target.files?.[0])}
                style={{ fontSize: '14px', color: 'var(--ds-text-body)' }} />
            </Field>
            <p style={muted}>{L.t('sme.doc.upload.help', { mb: MAX_DOCUMENT_BYTES / 1024 / 1024 })}</p>
            <FormError message={pickedError ?? error} />
            {awaitingConsent ? (
              <DocumentConsent busy={busy} onAllow={() => void allow()}
                onCancel={() => { const id = awaitingConsent; setAwaitingConsent(null); router.push(`/sme/money/documents/${id}`); }} />
            ) : (
              <div>
                <button type="button" style={primaryButton} disabled={busy || !picked?.ok} onClick={() => void upload()}>
                  {busy ? L.t('sme.doc.upload.busy') : L.t('sme.doc.upload.submit')}
                </button>
              </div>
            )}
          </section>
        )}

        <section aria-labelledby="doc-list" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <h2 id="doc-list" style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{L.t('sme.doc.list.title')}</h2>
          {loadError ? <DataState state="failed" message={errorText(loadError, L.intl.locale)} onRetry={() => void load()} />
            : items === null ? <DataState state="loading" />
            : items.length === 0 ? <DataState state="empty" message={L.t('sme.doc.list.empty')} />
            : (
              <ul data-testid="document-list" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {items.map(d => {
                  const Icon = d.mime_type === 'application/pdf' ? FileText : ImageIcon;
                  return (
                    <li key={d.id} style={{ ...card, padding: '12px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px' }}>
                      <Icon size={18} aria-hidden style={{ color: 'var(--ds-text-muted)', flexShrink: 0 }} />
                      <div style={{ flex: '1 1 12rem', minWidth: 0 }}>
                        <Link href={`/sme/money/documents/${d.id}`} dir="auto"
                          style={{ fontSize: '14px', fontWeight: 500, color: 'var(--ds-text-heading)', overflowWrap: 'anywhere' }}>{d.file_name}</Link>
                        <p style={muted}>
                          {[d.kind ? L.t(`sme.doc.kind.${d.kind}`) : null, L.dateTime(d.created_at)].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <StageChip doc={d} />
                    </li>
                  );
                })}
              </ul>
            )}
        </section>
      </SmeGate>
    </div>
  );
}
