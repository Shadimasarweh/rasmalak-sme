'use client';

import Link from 'next/link';
import { X } from 'lucide-react';
import type { EvidenceItem } from '@/ai/context/sliceTypes';
import { muted, useLedgerText } from '@/sme/ledger/ui/shared';
import { HIDDEN_KEYS, evidenceKeyLabel, evidenceTitle, formatEvidenceValue, isExternal, kindLabel } from './evidence';

/** AI-04: every item an answer rested on, with its date and a link to check it; nothing else was used. */
export function SourcesDrawer({ evidence, onClose }: { evidence: EvidenceItem[]; onClose: () => void }) {
  const L = useLedgerText();
  return (
    <div role="dialog" aria-modal="true" aria-label={L.t('assistant.drawer.title')} data-testid="sources-drawer"
      style={{ position: 'fixed', insetBlock: 0, insetInlineEnd: 0, width: 'min(100%, 420px)', background: 'var(--ds-bg-card)', borderInlineStart: '1px solid var(--ds-border)',
        zIndex: 80, display: 'flex', flexDirection: 'column', boxShadow: '0 0 24px rgba(0,0,0,0.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBlockEnd: '1px solid var(--ds-border)' }}>
        <h2 style={{ fontSize: '15px', fontWeight: 600, margin: 0 }}>{L.t('assistant.drawer.title')}</h2>
        <button type="button" onClick={onClose} aria-label={L.t('assistant.drawer.close')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-muted)' }}><X size={18} /></button>
      </div>
      <div style={{ overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <p style={muted}>{evidence.length ? L.t('assistant.drawer.limits') : L.t('assistant.drawer.empty')}</p>
        {evidence.map(e => (
          <section key={e.id} data-testid="source-item" data-id={e.id} style={{ border: '0.5px solid var(--ds-border)', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '6px' }}>
              <strong style={{ fontSize: '13px' }}>{kindLabel(L, e)}</strong>
              {e.as_of && <span style={muted}>{L.t('assistant.drawer.asOf', { date: L.date(e.as_of) })}</span>}
            </div>
            <span style={{ fontSize: '12px', color: 'var(--ds-text-body)' }} dir="auto">{evidenceTitle(L, e)}</span>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '2px 12px', fontSize: '12px' }}>
              {Object.entries(e.values).filter(([k, v]) => !HIDDEN_KEYS.has(k) && v !== null && !(Array.isArray(v) && v.length === 0)).slice(0, 12).map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <dt style={{ color: 'var(--ds-text-muted)', textAlign: 'start' }}>{evidenceKeyLabel(L, e, k)}</dt>
                  <dd dir="auto" style={{ margin: 0, fontVariantNumeric: 'tabular-nums', textAlign: 'end', maxWidth: '14rem', overflowWrap: 'anywhere' }}>{formatEvidenceValue(L, k, v)}</dd>
                </div>
              ))}
            </dl>
            {e.source_ref && (isExternal(e.source_ref)
              ? <a href={e.source_ref} target="_blank" rel="noopener noreferrer" style={{ fontSize: '12px', color: 'var(--ds-primary)', fontWeight: 500 }}>{L.t('assistant.drawer.official')}</a>
              : <Link href={e.source_ref} style={{ fontSize: '12px', color: 'var(--ds-primary)', fontWeight: 500 }}>{L.t('assistant.drawer.open')}</Link>)}
          </section>
        ))}
      </div>
    </div>
  );
}
