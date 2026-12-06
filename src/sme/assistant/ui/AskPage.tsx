'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Send } from 'lucide-react';
import { useOrg } from '@/store/orgStore';
import { smeApi, errorText, type SmeResult } from '@/sme/api/client';
import { setConsent } from '@/sme/profile/client';
import { PageHeader } from '@/sme/ui/PageHeader';
import { DataState } from '@/sme/ui/DataState';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { Chip, FormError, card, input, muted, primaryButton, secondaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import type { EvidenceItem } from '@/ai/context/sliceTypes';
import type { AssistantReply, TurnOutput } from '../api/schemas';
import { kindLabel } from './evidence';
import { ScenarioCard } from './ScenarioCard';
import { SourcesDrawer } from './SourcesDrawer';

type Turn = { role: 'user'; text: string } | { role: 'assistant'; reply: AssistantReply; storedSources?: number };
interface StoredMessage { role: 'user' | 'assistant'; content_redacted: string; payload: Partial<Omit<AssistantReply, 'caveat'>> & { evidence_ids?: string[]; caveat?: boolean } }

const SUGGESTIONS = ['cash', 'overdue', 'hire', 'tax', 'collect', 'learn'] as const;
const NOTICE_KINDS = new Set(['no_verified_answer', 'fallback', 'question', 'limitation']);
const bubble: CSSProperties = { borderRadius: '14px', padding: '10px 14px', fontSize: '14px', lineHeight: 1.7, maxWidth: 'min(100%, 46rem)', whiteSpace: 'pre-line' };

/** Stored turns come back without their evidence: the text, assumptions, caveat and next step, and how many sources were used. */
function fromStored(m: StoredMessage, caveat: string): Turn {
  if (m.role === 'user') return { role: 'user', text: m.content_redacted };
  const p = m.payload;
  return { role: 'assistant', storedSources: p.evidence_ids?.length ?? 0, reply: { kind: p.kind ?? 'answer', text: m.content_redacted, period: p.period ?? null,
    assumptions: p.assumptions ?? [], evidence: [], next_action: p.next_action ?? null, caveat: p.caveat ? caveat : null, awaiting: p.awaiting ?? null, scenario: null } };
}

/** AI-01: questions answered from the business's own records, each figure traceable (AI-04). */
export function AskPage() {
  const L = useLedgerText();
  const router = useRouter();
  const params = useSearchParams();
  const { currentOrg } = useOrg();
  const key = useIdempotencyKey();
  const [conversation, setConversation] = useState<string | null>(params.get('c'));
  const [turns, setTurns] = useState<Turn[]>([]);
  const [history, setHistory] = useState<Array<{ id: string; title: string | null }>>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consentFor, setConsentFor] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<EvidenceItem[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const orgId = currentOrg?.id;

  useEffect(() => {
    if (!orgId) return;
    let ignore = false;
    smeApi<{ conversations: Array<{ id: string; title: string | null }> }>('assistant/conversations', { orgId }).then(r => { if (!ignore && r.ok) setHistory(r.data.conversations); });
    return () => { ignore = true; };
  }, [orgId, conversation]);

  const showConversation = (id: string, r: SmeResult<{ messages: StoredMessage[] }>) => {
    if (!r.ok) { setError(errorText(r.error, L.intl.locale)); return; }
    setConversation(id); setTurns(r.data.messages.map(m => fromStored(m, L.t('assistant.reply.caveat')))); setError(null); setConsentFor(null);
    router.replace(`/sme/ask?c=${id}`, { scroll: false });
  };
  const openConversation = async (id: string) => {
    if (orgId) showConversation(id, await smeApi(`assistant/conversations/${id}`, { orgId }));
  };

  useEffect(() => {
    const id = params.get('c');
    if (!orgId || !id) return;
    let ignore = false;
    smeApi<{ messages: StoredMessage[] }>(`assistant/conversations/${id}`, { orgId }).then(r => { if (!ignore) showConversation(id, r); });
    return () => { ignore = true; };
    // Only when arriving with ?c=: a conversation started here already has its turns on screen.
  }, [orgId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [turns, busy]);

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || !orgId || busy) return;
    setBusy(true); setError(null);
    setTurns(t => [...t, { role: 'user', text: q }]);
    setText('');
    const r = await smeApi<TurnOutput>('assistant/messages', { orgId, method: 'POST', idempotencyKey: key.current(), body: { message: q, conversation_id: conversation, locale: L.uiLocale } });
    setBusy(false);
    if (!r.ok) {
      setTurns(t => t.slice(0, -1));
      setText(q);
      if (r.error.code === 'ACCESS_DENIED' && r.error.details?.reason === 'consent_required') { setConsentFor(q); return; }
      setError(r.error.code === 'RATE_LIMITED' ? L.t('assistant.ask.rateLimited') : errorText(r.error, L.intl.locale));
      return;
    }
    key.rotate();
    void smeApi('events', { orgId, method: 'POST', body: { event: 'AssistantQueryCreated', props: { kind: r.data.reply.kind } } });
    if (!conversation) {
      setConversation(r.data.conversation_id);
      router.replace(`/sme/ask?c=${r.data.conversation_id}`, { scroll: false });
    }
    setTurns(t => [...t, { role: 'assistant', reply: r.data.reply }]);
  };

  const allowAndAsk = async () => {
    if (!orgId || !consentFor) return;
    const r = await setConsent(orgId, 'ai_processing', true);
    if (!r.ok) { setError(L.t('errors.INTERNAL')); return; }
    const q = consentFor;
    setConsentFor(null);
    await ask(q);
  };

  const openSources = (evidence: EvidenceItem[]) => {
    setDrawer(evidence);
    if (orgId) void smeApi('events', { orgId, method: 'POST', body: { event: 'EvidenceOpened', props: { count: String(evidence.length) } } });
  };

  const startNew = () => { setConversation(null); setTurns([]); setError(null); setConsentFor(null); router.replace('/sme/ask', { scroll: false }); };
  const period = L.intl.formatDate(new Date(), { month: 'long', year: 'numeric', timeZone: 'Asia/Amman' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <PageHeader title={L.t('assistant.ask.title')} description={L.t('assistant.ask.description')}
        actions={<button type="button" style={secondaryButton} onClick={startNew}>{L.t('assistant.ask.new')}</button>} />
      <SmeGate permission="sme.assistant.use">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <Chip tone="info"><span data-testid="ask-scope">{L.t('assistant.ask.scope', { org: L.localName(currentOrg?.name, currentOrg?.nameAr), period })}</span></Chip>
          {history.length > 0 && (
            <select aria-label={L.t('assistant.ask.history')} value={conversation ?? ''} style={{ ...input, width: 'auto', maxWidth: '18rem' }}
              onChange={e => { if (e.target.value) void openConversation(e.target.value); }}>
              <option value="">{L.t('assistant.ask.history')}</option>
              {history.map(h => <option key={h.id} value={h.id}>{h.title ?? '…'}</option>)}
            </select>
          )}
        </div>
        <p style={{ ...muted, fontSize: '12px' }}>{L.t('assistant.ask.disclaimer')}</p>

        <div data-testid="ask-thread" style={{ display: 'flex', flexDirection: 'column', gap: '12px', minHeight: '8rem' }}>
          {turns.length === 0 && !busy && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 600 }}>{L.t('assistant.ask.try')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {SUGGESTIONS.map(s => (
                  <button key={s} type="button" style={secondaryButton} onClick={() => ask(L.t(`assistant.ask.suggest.${s}`))}>{L.t(`assistant.ask.suggest.${s}`)}</button>
                ))}
              </div>
            </section>
          )}
          {turns.map((turn, i) => turn.role === 'user'
            ? <div key={i} data-testid="ask-user" dir="auto" style={{ ...bubble, alignSelf: 'flex-end', background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}>{turn.text}</div>
            : <AnswerCard key={i} reply={turn.reply} storedSources={turn.storedSources} orgId={orgId ?? ''} onSources={openSources} />)}
          {busy && <DataState state="loading" message={L.t('assistant.ask.thinking')} />}
          <div ref={end} />
        </div>

        {consentFor && (
          <section data-testid="ask-consent" role="alertdialog" style={{ ...card, display: 'flex', flexDirection: 'column', gap: '8px', borderColor: 'var(--ds-warning-border)' }}>
            <h2 style={{ fontSize: '15px', fontWeight: 600, margin: 0 }}>{L.t('assistant.ask.consent.title')}</h2>
            <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.7 }}>{L.t('assistant.ask.consent.body')}</p>
            <div><button type="button" style={primaryButton} onClick={allowAndAsk}>{L.t('assistant.ask.consent.allow')}</button></div>
          </section>
        )}
        <FormError message={error} />

        <form onSubmit={e => { e.preventDefault(); void ask(text); }} style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', position: 'sticky', insetBlockEnd: 0, background: 'var(--ds-bg-page)', paddingBlock: '8px' }}>
          <textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={2000} placeholder={L.t('assistant.ask.placeholder')} aria-label={L.t('assistant.ask.placeholder')} dir="auto"
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(text); } }}
            style={{ ...input, flex: 1, resize: 'vertical', minHeight: '3rem', fontFamily: 'inherit' }} />
          <button type="submit" disabled={busy || !text.trim()} aria-label={L.t('assistant.ask.send')} style={{ ...primaryButton, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Send size={16} style={{ transform: L.isAr ? 'scaleX(-1)' : undefined }} />{L.t('assistant.ask.send')}
          </button>
        </form>
      </SmeGate>
      {drawer && <SourcesDrawer evidence={drawer} onClose={() => setDrawer(null)} />}
    </div>
  );
}

function AnswerCard({ reply, storedSources, orgId, onSources }: { reply: AssistantReply; storedSources?: number; orgId: string; onSources: (e: EvidenceItem[]) => void }) {
  const L = useLedgerText();
  const notice = NOTICE_KINDS.has(reply.kind);
  return (
    <article data-testid="ask-answer" data-kind={reply.kind}
      style={{ ...bubble, ...card, alignSelf: 'flex-start', display: 'flex', flexDirection: 'column', gap: '10px', borderColor: notice ? 'var(--ds-warning-border)' : undefined }}>
      {notice && <div><Chip tone="warning">{L.t(`assistant.ask.kind.${reply.kind}`)}</Chip></div>}
      <p dir="auto" style={{ margin: 0 }}>{reply.text}</p>
      {reply.scenario && <ScenarioCard scenario={reply.scenario} orgId={orgId} />}
      {reply.assumptions.length > 0 && (
        <section>
          <h3 style={{ fontSize: '12px', fontWeight: 600, margin: '0 0 4px', color: 'var(--ds-text-muted)' }}>{L.t('assistant.ask.assumptions')}</h3>
          <ul style={{ margin: 0, paddingInlineStart: '1.2rem', fontSize: '13px' }}>{reply.assumptions.map((a, i) => <li key={i} dir="auto">{a}</li>)}</ul>
        </section>
      )}
      {reply.caveat && <p data-testid="ask-caveat" style={{ ...muted, fontStyle: 'italic' }}>{reply.caveat}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
        {reply.evidence.slice(0, 4).map(e => <Chip key={e.id} tone="neutral">{kindLabel(L, e)}</Chip>)}
        {storedSources !== undefined
          ? storedSources > 0 && <span style={muted}>{L.t('assistant.ask.sourcesNotKept', { count: storedSources })}</span>
          : reply.kind !== 'greeting' && reply.kind !== 'gratitude' && (
          <button type="button" data-testid="ask-sources" onClick={() => onSources(reply.evidence)}
            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--ds-primary)', fontSize: '12px', fontWeight: 500, cursor: 'pointer' }}>
            {reply.evidence.length ? L.t('assistant.ask.sources', { count: reply.evidence.length }) : L.t('assistant.ask.noSources')}
          </button>
        )}
      </div>
      {reply.next_action && (
        <div><Link href={reply.next_action.target} data-testid="ask-next" style={{ ...secondaryButton, textDecoration: 'none', display: 'inline-block' }}>{reply.next_action.label}</Link></div>
      )}
    </article>
  );
}
