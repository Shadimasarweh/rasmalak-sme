'use client';

import { Chip, primaryButton, secondaryButton, useLedgerText } from '@/sme/ledger/ui/shared';
import type { DocumentListItem } from './client';

export type DocumentStage = 'not_read' | 'reading' | 'failed' | 'to_review' | 'confirmed' | 'rejected';

export function stageOf(d: Pick<DocumentListItem, 'status' | 'review_status'>): DocumentStage {
  if (d.review_status === 'confirmed') return 'confirmed';
  if (d.review_status === 'rejected') return 'rejected';
  if (d.status === 'extracting') return 'reading';
  if (d.status === 'failed') return 'failed';
  if (d.status === 'extracted') return 'to_review';
  return 'not_read';
}

const TONE: Record<DocumentStage, 'neutral' | 'warning' | 'info'> = {
  not_read: 'info', reading: 'info', failed: 'warning', to_review: 'warning', confirmed: 'neutral', rejected: 'info',
};

export function StageChip({ doc }: { doc: Pick<DocumentListItem, 'status' | 'review_status'> }) {
  const L = useLedgerText();
  const stage = stageOf(doc);
  return <Chip tone={TONE[stage]}><span data-testid="document-stage">{L.t(`sme.doc.stage.${stage}`)}</span></Chip>;
}

/** Asked once, where the document is read: consent to document processing (F5.09). */
export function DocumentConsent({ busy, onAllow, onCancel }: { busy: boolean; onAllow: () => void; onCancel: () => void }) {
  const L = useLedgerText();
  return (
    <div role="region" aria-label={L.t('sme.doc.consent.title')} data-testid="document-consent"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px 16px', borderRadius: '12px', border: '1px solid var(--ds-border-tinted)', background: 'var(--ds-bg-tinted)' }}>
      <strong style={{ fontSize: '14px', color: 'var(--ds-text-heading)' }}>{L.t('sme.doc.consent.title')}</strong>
      <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.7, color: 'var(--ds-text-body)' }}>{L.t('sme.doc.consent.body')}</p>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" style={primaryButton} disabled={busy} onClick={onAllow}>{L.t('sme.doc.consent.allow')}</button>
        <button type="button" style={secondaryButton} disabled={busy} onClick={onCancel}>{L.t('sme.doc.consent.notNow')}</button>
      </div>
    </div>
  );
}
