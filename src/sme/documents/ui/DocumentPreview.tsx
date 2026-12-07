'use client';

import { useEffect, useState } from 'react';
import { DataState } from '@/sme/ui/DataState';
import { card, muted, useLedgerText } from '@/sme/ledger/ui/shared';
import type { DocumentMime } from '../domain/fields';
import { fetchDocumentFile } from './client';

/**
 * The file as an image or a PDF, from bytes the server checked against the declared type, held
 * in a Blob of that type. Never rendered as HTML.
 */
export function DocumentPreview({ orgId, id, mime, fileName }: { orgId: string; id: string; mime: DocumentMime; fileName: string }) {
  const L = useLedgerText();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let created: string | null = null;
    let ignore = false;
    fetchDocumentFile(orgId, id, mime).then(blob => {
      if (ignore) return;
      if (!blob) { setFailed(true); return; }
      created = URL.createObjectURL(blob);
      setUrl(created);
    });
    return () => { ignore = true; if (created) URL.revokeObjectURL(created); };
  }, [orgId, id, mime]);

  const frame = { width: '100%', height: 'min(60vh, 40rem)', border: '0.5px solid var(--ds-border)', borderRadius: '10px', background: 'var(--ds-bg-page)' };
  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }} aria-label={L.t('sme.doc.preview.title')} data-testid="document-preview">
      {failed ? <DataState state="failed" message={L.t('sme.doc.preview.failed')} />
        : !url ? <DataState state="loading" />
        : mime === 'application/pdf' ? (
          <object data={url} type="application/pdf" style={frame} aria-label={fileName}>
            <p style={{ ...muted, padding: '12px' }}>
              {L.t('sme.doc.preview.noPdf')} <a href={url} download={fileName} style={{ color: 'var(--ds-primary)' }}>{L.t('sme.doc.preview.download')}</a>
            </p>
          </object>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- a local Blob URL; next/image cannot optimise it
          <img src={url} alt={L.t('sme.doc.preview.alt', { name: fileName })} style={{ ...frame, height: 'auto', maxHeight: '60vh', objectFit: 'contain' }} />
        )}
      <p style={muted}>{L.t('sme.doc.preview.note')}</p>
    </section>
  );
}
