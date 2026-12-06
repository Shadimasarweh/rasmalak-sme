'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ThemeLanguageSwitcher } from '@/components';
import { BlockRenderer } from '@/sme/content/ui/CourseSection';
import { DataState } from '@/sme/ui/DataState';
import { card, muted, useLedgerText } from '@/sme/ledger/ui/shared';
import { loadPublishedNotice, type PublishedNotice } from '../client';

/**
 * The public privacy notice: the version the legal reviewer published, in the reader's language.
 * Until one is published it says so; the platform never writes the notice itself (R16).
 */
export function PrivacyNoticePage() {
  const L = useLedgerText();
  const [notice, setNotice] = useState<PublishedNotice | null | 'loading'>('loading');

  useEffect(() => {
    let ignore = false;
    loadPublishedNotice().then(n => { if (!ignore) setNotice(n); });
    return () => { ignore = true; };
  }, []);

  const other = L.uiLocale === 'ar' ? 'en' : 'ar';
  const own = notice !== 'loading' ? notice?.[L.uiLocale] : undefined;
  const shown = own ?? (notice !== 'loading' ? notice?.[other] : undefined);

  return (
    <main style={{ minHeight: '100vh', background: 'var(--ds-bg-page)', padding: '2rem 1rem 6rem' }}>
      <div style={{ maxWidth: '760px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <p style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--ds-primary)' }}>{L.t('privacy.public.brand')}</p>
        <h1 style={{ margin: 0, fontSize: '26px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{shown?.title ?? L.t('privacy.notice.title')}</h1>
        {notice === 'loading' && <DataState state="loading" />}
        {notice === null && <DataState state="failed" onRetry={() => window.location.reload()} />}
        {notice !== 'loading' && notice !== null && !shown && (
          <div data-testid="privacy-public-pending"><DataState state="review_needed" message={L.t('privacy.public.pending')} /></div>
        )}
        {shown && (
          <article data-testid="privacy-public-notice" lang={own ? L.uiLocale : other} dir={(own ? L.uiLocale : other) === 'ar' ? 'rtl' : 'ltr'}
            style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {!own && <DataState state="partial" message={L.t(`privacy.public.notIn.${L.uiLocale}`)} />}
            <p style={muted}>{L.t('privacy.notice.published', { version: L.number(shown.version), date: L.date(shown.valid_from ?? shown.published_at) })}</p>
            <p style={{ margin: 0, fontSize: '15px', color: 'var(--ds-text-body)' }}>{shown.summary}</p>
            {shown.body.sections.map(s => (
              <section key={s.id} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {s.title && <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 600, color: 'var(--ds-text-heading)' }}>{s.title}</h2>}
                {s.blocks.map((b, i) => <BlockRenderer key={i} block={b} />)}
              </section>
            ))}
          </article>
        )}
        <div style={{ display: 'flex', gap: '16px', fontSize: '14px' }}>
          <Link href="/signup" style={{ color: 'var(--ds-primary)' }}>{L.t('privacy.public.signup')}</Link>
          <Link href="/login" style={{ color: 'var(--ds-primary)' }}>{L.t('privacy.public.login')}</Link>
        </div>
      </div>
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50">
        <ThemeLanguageSwitcher />
      </div>
    </main>
  );
}
