'use client';

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { Download, ExternalLink } from 'lucide-react';
import { useOrg } from '@/store/orgStore';
import { useAuthStore } from '@/store/authStore';
import { errorText } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { Chip, FormError, card, muted, primaryButton, secondaryButton, useIdempotencyKey, useLedgerText } from '@/sme/ledger/ui/shared';
import { setConsent } from '@/sme/profile/client';
import { DATA_USE_PURPOSES } from '@/sme/profile/consents';
import type { DataRequest, DeletionScope } from '../api/schemas';
import {
  downloadDataExport, listRequests, loadMyConsents, loadPublishedNotice, noticeVersionLabel, ownerGuidePublished,
  requestDeletion, withdrawRequest, OWNER_GUIDE_SLUG, type ConsentRecord, type PublishedNotice,
} from '../client';

interface Loaded {
  notice: PublishedNotice;
  consents: ConsentRecord[];
  requests: DataRequest[];
  guide: boolean;
}

const heading: CSSProperties = { margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--ds-text-heading)' };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px 16px', padding: '10px 0', borderBlockStart: '0.5px solid var(--ds-border)' };

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section data-testid={`privacy-${id}`} aria-labelledby={`privacy-${id}-title`} style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <h2 id={`privacy-${id}-title`} style={heading}>{title}</h2>
      {children}
    </section>
  );
}

/** F5.09: the privacy notice, data-use consents, the owner's export and deletion requests. */
export function DataPrivacyPage() {
  const L = useLedgerText();
  const { currentOrg, userRole } = useOrg();
  const orgId = currentOrg?.id;
  const isOwner = userRole === 'owner';
  const [load, setLoad] = useState<{ status: 'loading' } | { status: 'failed' } | ({ status: 'ready' } & Loaded)>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);

  useEffect(() => {
    if (!orgId) return;
    let ignore = false;
    Promise.all([loadPublishedNotice(), loadMyConsents(orgId), listRequests(orgId), ownerGuidePublished()]).then(([notice, consents, requests, guide]) => {
      if (ignore) return;
      if (!notice || !consents || !requests.ok) setLoad({ status: 'failed' });
      else setLoad({ status: 'ready', notice, consents, requests: requests.data.requests, guide });
    });
    return () => { ignore = true; };
  }, [orgId, version]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', maxWidth: '880px' }}>
      <PageHeader title={L.t('privacy.title')} description={L.t('privacy.description')} />
      {load.status === 'loading' && <DataState state="loading" />}
      {load.status === 'failed' && <DataState state="failed" onRetry={reload} />}
      {load.status === 'ready' && orgId && (
        <>
          <NoticeCard notice={load.notice} consents={load.consents} onSaved={reload} />
          <ConsentsCard orgId={orgId} consents={load.consents} onSaved={reload} />
          <ExportCard orgId={orgId} isOwner={isOwner} requests={load.requests} onDone={reload} />
          <DeletionCard orgId={orgId} isOwner={isOwner} requests={load.requests} onSaved={reload} />
          <GuideCard published={load.guide} />
        </>
      )}
    </div>
  );
}

function active(consents: ConsentRecord[], purpose: string, orgScoped: boolean) {
  return consents.find(c => c.purpose === purpose && c.revoked_at === null && (orgScoped ? c.org_id !== null : c.org_id === null));
}

function NoticeCard({ notice, consents, onSaved }: { notice: PublishedNotice; consents: ConsentRecord[]; onSaved: () => void }) {
  const L = useLedgerText();
  const shown = notice[L.uiLocale] ?? notice[L.uiLocale === 'ar' ? 'en' : 'ar'];
  const accepted = active(consents, 'privacy_notice', false);
  const current = noticeVersionLabel(notice, L.uiLocale);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    setError(null);
    const r = await setConsent(null, 'privacy_notice', true, current);
    if (!r.ok) setError(L.t('privacy.error'));
    else onSaved();
  };

  return (
    <Card id="notice" title={L.t('privacy.notice.title')}>
      {shown ? (
        <>
          <p style={{ margin: 0, fontSize: '14px', color: 'var(--ds-text-body)' }}>
            {L.t('privacy.notice.published', { version: L.number(shown.version), date: L.date(shown.valid_from ?? shown.published_at) })}
          </p>
          <Link href="/privacy" target="_blank" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '14px', color: 'var(--ds-primary)', fontWeight: 500 }}>
            {L.t('privacy.notice.read')} <ExternalLink size={14} aria-hidden />
          </Link>
        </>
      ) : (
        <DataState state="review_needed" message={L.t('privacy.notice.pending')} />
      )}
      <div style={row}>
        <span data-testid="privacy-notice-accepted" style={{ fontSize: '13px', color: 'var(--ds-text-body)' }}>
          {accepted ? L.t('privacy.notice.accepted', { date: L.date(accepted.granted_at) }) : L.t('privacy.notice.notAccepted')}
          {accepted && shown && accepted.document_version !== current && ` ${L.t('privacy.notice.newVersion')}`}
        </span>
        {shown && accepted?.document_version !== current && (
          <button type="button" style={primaryButton} onClick={accept}>{L.t('privacy.notice.accept')}</button>
        )}
      </div>
      <FormError message={error} />
    </Card>
  );
}

function ConsentsCard({ orgId, consents, onSaved }: { orgId: string; consents: ConsentRecord[]; onSaved: () => void }) {
  const L = useLedgerText();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const change = async (purpose: (typeof DATA_USE_PURPOSES)[number], grant: boolean) => {
    setBusy(purpose);
    setError(null);
    const r = await setConsent(orgId, purpose, grant);
    setBusy(null);
    if (!r.ok) setError(L.t('privacy.error'));
    else onSaved();
  };

  return (
    <Card id="consents" title={L.t('privacy.consents.title')}>
      <p style={muted}>{L.t('privacy.consents.note')}</p>
      {DATA_USE_PURPOSES.map(purpose => {
        const given = active(consents, purpose, true);
        return (
          <div key={purpose} data-testid={`consent-${purpose}`} data-given={given ? 'true' : 'false'} style={row}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 320px', minWidth: 0 }}>
              <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: 500, color: 'var(--ds-text-heading)' }}>
                {L.t(`sme.consent.${purpose}`)}
                <Chip tone={given ? 'neutral' : 'info'}>
                  {given ? L.t('privacy.consents.given', { date: L.date(given.granted_at) }) : L.t('privacy.consents.notGiven')}
                </Chip>
              </span>
              <span style={muted}>{L.t(`privacy.consents.effect.${purpose}`)}</span>
            </div>
            <button type="button" disabled={busy === purpose} style={given ? secondaryButton : primaryButton} onClick={() => change(purpose, !given)}>
              {given ? L.t('privacy.consents.withdraw') : L.t('privacy.consents.give')}
            </button>
          </div>
        );
      })}
      <FormError message={error} />
    </Card>
  );
}

function ExportCard({ orgId, isOwner, requests, onDone }: { orgId: string; isOwner: boolean; requests: DataRequest[]; onDone: () => void }) {
  const L = useLedgerText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exports = requests.filter(r => r.kind === 'export').slice(0, 5);

  const run = async () => {
    setBusy(true);
    setError(null);
    const failure = await downloadDataExport(orgId);
    setBusy(false);
    if (failure) setError(errorText(failure, L.intl.locale));
    else onDone();
  };

  return (
    <Card id="export" title={L.t('privacy.export.title')}>
      <p style={muted}>{L.t('privacy.export.description')}</p>
      {!isOwner ? (
        <DataState state="denied" message={L.t('privacy.export.ownerOnly')} />
      ) : (
        <div>
          <button type="button" data-testid="privacy-export-button" disabled={busy} style={{ ...primaryButton, display: 'inline-flex', alignItems: 'center', gap: '6px' }} onClick={run}>
            <Download size={14} aria-hidden /> {busy ? L.t('privacy.export.working') : L.t('privacy.export.download')}
          </button>
        </div>
      )}
      <FormError message={error} />
      {exports.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={L.t('privacy.export.history')}>
          {exports.map(e => (
            <li key={e.id} data-testid="privacy-export-item" style={{ ...row, fontSize: '13px', color: 'var(--ds-text-body)' }}>
              <span>{L.dateTime(e.created_at)}</span>
              <span style={muted}>
                {L.t('privacy.export.rows', { count: Object.values(e.details.tables ?? {}).reduce((a, b) => a + b, 0) })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DeletionCard({ orgId, isOwner, requests, onSaved }: { orgId: string; isOwner: boolean; requests: DataRequest[]; onSaved: () => void }) {
  const L = useLedgerText();
  const userId = useAuthStore(s => s.user?.id);
  const idem = useIdempotencyKey();
  const [asking, setAsking] = useState<DeletionScope | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const deletions = requests.filter(r => r.kind === 'deletion');
  const open = (scope: DeletionScope) => deletions.some(r => r.scope === scope && r.status === 'on_hold');

  const submit = async () => {
    if (!asking) return;
    setError(null);
    const r = await requestDeletion(orgId, asking, note.trim() || null, idem.current());
    if (!r.ok) { setError(errorText(r.error, L.intl.locale)); return; }
    idem.rotate();
    setAsking(null);
    setNote('');
    onSaved();
  };

  const withdraw = async (id: string) => {
    setError(null);
    const r = await withdrawRequest(orgId, id);
    if (!r.ok) setError(errorText(r.error, L.intl.locale));
    else onSaved();
  };

  return (
    <Card id="deletion" title={L.t('privacy.deletion.title')}>
      <DataState state="review_needed" message={L.t('privacy.deletion.onHoldNote')} />
      {!asking && (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {!open('personal') && (
          <button type="button" data-testid="privacy-delete-personal" style={secondaryButton} onClick={() => setAsking('personal')}>{L.t('privacy.deletion.askPersonal')}</button>
        )}
        {isOwner && !open('organization') && (
          <button type="button" data-testid="privacy-delete-organization" style={secondaryButton} onClick={() => setAsking('organization')}>{L.t('privacy.deletion.askOrganization')}</button>
        )}
      </div>
      )}
      {asking && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '13px', fontWeight: 500, color: 'var(--ds-text-body)' }}>
            {L.t(`privacy.deletion.confirm.${asking}`)}
            <textarea value={note} maxLength={1000} rows={3} onChange={e => setNote(e.target.value)} placeholder={L.t('privacy.deletion.notePlaceholder')}
              style={{ padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--ds-border)', background: 'var(--ds-bg-card)', color: 'var(--ds-text-body)', fontSize: '14px', fontFamily: 'inherit' }} />
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="button" data-testid="privacy-delete-submit" style={primaryButton} onClick={submit}>{L.t('privacy.deletion.submit')}</button>
            <button type="button" style={secondaryButton} onClick={() => { setAsking(null); setNote(''); }}>{L.t('privacy.cancel')}</button>
          </div>
        </div>
      )}
      <FormError message={error} />
      {deletions.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={L.t('privacy.deletion.history')}>
          {deletions.map(r => (
            <li key={r.id} data-testid="privacy-deletion-item" data-status={r.status} style={row}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '13px', color: 'var(--ds-text-body)' }}>
                <span style={{ fontWeight: 500 }}>{L.t(`privacy.deletion.scope.${r.scope}`)}</span>
                <span style={muted}>{L.dateTime(r.created_at)}{r.note ? ` · ${r.note}` : ''}</span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Chip tone={r.status === 'on_hold' ? 'warning' : 'info'}>{L.t(`privacy.deletion.status.${r.status}`)}</Chip>
                {r.status === 'on_hold' && r.requested_by === userId && (
                  <button type="button" data-testid="privacy-withdraw" style={secondaryButton} onClick={() => withdraw(r.id)}>{L.t('privacy.deletion.withdraw')}</button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function GuideCard({ published }: { published: boolean }) {
  const L = useLedgerText();
  return (
    <Card id="guide" title={L.t('privacy.guide.title')}>
      <p style={muted}>{L.t('privacy.guide.description')}</p>
      {published ? (
        <Link href={`/sme/learn/${OWNER_GUIDE_SLUG}`} style={{ fontSize: '14px', color: 'var(--ds-primary)', fontWeight: 500 }}>{L.t('privacy.guide.open')}</Link>
      ) : (
        <DataState state="review_needed" message={L.t('privacy.guide.pending')} />
      )}
    </Card>
  );
}
