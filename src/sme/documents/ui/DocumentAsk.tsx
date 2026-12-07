'use client';

import { useState } from 'react';
import { useOrgPermission } from '@/store/orgStore';
import { errorText, smeApi } from '@/sme/api/client';
import { setConsent } from '@/sme/profile/client';
import type { TurnOutput, AssistantReply } from '@/sme/assistant/api/schemas';
import { DataState } from '@/sme/ui/DataState';
import { Chip, FormError, card, input, muted, primaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';

/**
 * Questions about this one document (W3b-09 step 5). The assistant answers from its confirmed
 * fields and its text; the text is shown to it as untrusted, and nothing in it can run a tool.
 */
export function DocumentAsk({ orgId, documentId }: { orgId: string; documentId: string }) {
  const L = useLedgerText();
  const allowed = useOrgPermission('sme.assistant.use');
  const key = useIdempotencyKey();
  const [text, setText] = useState('');
  const [conversation, setConversation] = useState<string | null>(null);
  const [turns, setTurns] = useState<Array<{ question: string; reply: AssistantReply }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consentFor, setConsentFor] = useState<string | null>(null);
  if (!allowed) return null;

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true); setError(null);
    const r = await smeApi<TurnOutput>('assistant/messages', {
      orgId, method: 'POST', idempotencyKey: key.current(),
      body: { message: q, conversation_id: conversation, locale: L.uiLocale, document_id: documentId },
    });
    setBusy(false);
    if (!r.ok) {
      if (r.error.code === 'ACCESS_DENIED' && r.error.details?.reason === 'consent_required') { setConsentFor(q); return; }
      setError(r.error.code === 'RATE_LIMITED' ? L.t('assistant.ask.rateLimited') : errorText(r.error, L.intl.locale));
      return;
    }
    key.rotate();
    setText('');
    setConversation(r.data.conversation_id);
    setTurns(t => [...t, { question: q, reply: r.data.reply }]);
    void smeApi('events', { orgId, method: 'POST', body: { event: 'AssistantQueryCreated', props: { kind: r.data.reply.kind } } });
  };

  const allow = async () => {
    if (!consentFor) return;
    const granted = await setConsent(orgId, 'ai_processing', true);
    if (!granted.ok) { setError(L.t('errors.INTERNAL')); return; }
    const q = consentFor;
    setConsentFor(null);
    await ask(q);
  };

  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }} aria-labelledby="doc-ask" data-testid="document-ask">
      <h2 id="doc-ask" style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{L.t('sme.doc.ask.title')}</h2>
      <p style={muted}>{L.t('sme.doc.ask.help')}</p>
      {turns.map((t, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <p dir="auto" style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{t.question}</p>
          <article data-testid="document-ask-answer" data-kind={t.reply.kind}
            style={{ padding: '10px 12px', borderRadius: '10px', background: 'var(--ds-bg-tinted)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <p dir="auto" style={{ margin: 0, fontSize: '14px', lineHeight: 1.7, whiteSpace: 'pre-line' }}>{t.reply.text}</p>
            {t.reply.evidence.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {t.reply.evidence.map(e => (
                  <Chip key={e.id} tone={e.id.endsWith(':text') ? 'warning' : 'neutral'}>
                    {L.t(e.id.endsWith(':text') ? 'sme.doc.ask.fromText' : 'sme.doc.ask.fromFields')}
                  </Chip>
                ))}
              </div>
            )}
          </article>
        </div>
      ))}
      {busy && <DataState state="loading" message={L.t('assistant.ask.thinking')} />}
      {consentFor && (
        <div role="alertdialog" data-testid="document-ask-consent" style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', borderRadius: '10px', border: '1px solid var(--ds-warning-border)' }}>
          <strong style={{ fontSize: '14px' }}>{L.t('assistant.ask.consent.title')}</strong>
          <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.7 }}>{L.t('assistant.ask.consent.body')}</p>
          <div><button type="button" style={primaryButton} onClick={() => void allow()}>{L.t('assistant.ask.consent.allow')}</button></div>
        </div>
      )}
      <FormError message={error} />
      <form onSubmit={e => { e.preventDefault(); void ask(text); }} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input value={text} onChange={e => setText(e.target.value)} maxLength={2000} dir="auto" aria-label={L.t('sme.doc.ask.placeholder')}
          placeholder={L.t('sme.doc.ask.placeholder')} style={{ ...input, flex: '1 1 14rem' }} />
        <button type="submit" disabled={busy || !text.trim()} style={primaryButton}>{L.t('assistant.ask.send')}</button>
      </form>
    </section>
  );
}
