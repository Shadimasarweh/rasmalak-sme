'use client';

import Link from 'next/link';
import { Chip, muted } from '@/sme/ledger/ui/shared';
import type { RecommendedLesson as Item } from '../api/schemas';
import { lessonHref } from './links';
import { useLearnText } from './text';

/** Why a lesson is suggested, in words; at most two reasons so the line stays short. */
export function useReasonText() {
  const T = useLearnText();
  return (reason: Item['reasons'][number]): string => {
    if (reason.key === 'open_action') {
      const id = `learn.plan.reason.rule.${reason.rule_codes[0] ?? ''}`;
      return T.intl.messages[id] ? T.t(id) : T.t('learn.plan.reason.open_action');
    }
    return T.t(`learn.plan.reason.${reason.key}`);
  };
}

/** One suggested lesson: title, why, and a link that knows where to come back to. */
export function RecommendedLessonRow({ item, from, returnTo, compact = false }: { item: Item; from: string; returnTo: string | null; compact?: boolean }) {
  const T = useLearnText();
  const reasonText = useReasonText();
  const dir = item.locale === 'ar' ? 'rtl' : 'ltr';
  const reasons = item.reasons.slice(0, 2).map(reasonText).join(' · ');
  return (
    <article data-testid="recommended-lesson" data-slug={item.slug} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <Link href={lessonHref(item.slug, from, returnTo)} lang={item.locale} dir={dir}
        style={{ fontSize: compact ? '14px' : '15px', fontWeight: 600, color: 'var(--ds-primary)', textDecoration: 'none' }}>
        {item.title}
      </Link>
      {!compact && <p lang={item.locale} dir={dir} style={{ margin: 0, fontSize: '13px', color: 'var(--ds-text-body)', lineHeight: 1.6 }}>{item.summary}</p>}
      <p style={muted}>{T.t('learn.plan.because')} {reasons}</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        {item.level && <Chip>{T.t(`learn.level.${item.level}`)}</Chip>}
        {item.est_minutes && <Chip tone="info">{T.t('learn.minutes', { n: item.est_minutes })}</Chip>}
        {item.locale !== T.uiLocale && <Chip tone="warning">{T.t('learn.plan.otherLanguage', { language: T.t(`learn.plan.language.${item.locale}`) })}</Chip>}
      </div>
    </article>
  );
}
