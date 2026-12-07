import 'server-only';
import { createIntl, createIntlCache } from 'react-intl';
import { serviceDb } from '@/lib/supabaseServer';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { INTL_LOCALE, type UiLocale } from '@/sme/money';
import enCompliance from '@/messages/en/compliance';
import arCompliance from '@/messages/ar/compliance';

interface Due { org_id: string; obligation_id: string; due_date: string; days_before: number; title_en: string; title_ar: string }

/**
 * W3b-06 step 3, from the daily cron: the database picks confirmed items dated by a reviewed rule or
 * by the owner (never estimates) and marks each reminder sent; owners and admins are told once.
 */
export async function sendObligationReminders(today: string = todayInAmman()): Promise<number> {
  const db = serviceDb();
  const { data, error } = await db.rpc('sme_obligation_reminders_claim', { p_today: today });
  if (error) throw new Error(`reminder claim failed: ${error.message}`);
  const due = (data ?? []) as Due[];
  if (!due.length) return 0;

  const text = (locale: UiLocale) => {
    const intl = createIntl({ locale: INTL_LOCALE[locale], messages: locale === 'ar' ? arCompliance : enCompliance }, createIntlCache());
    const dates = new Intl.DateTimeFormat(INTL_LOCALE[locale], { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
    return (d: Due) => intl.formatMessage({ id: 'reminder.title' }, {
      title: locale === 'ar' ? d.title_ar : d.title_en, days: d.days_before, date: dates.format(new Date(`${d.due_date}T00:00:00Z`)),
    });
  };
  const en = text('en');
  const ar = text('ar');
  let sent = 0;
  for (const org of [...new Set(due.map(d => d.org_id))]) {
    const { data: members, error: membersError } = await db.from('org_members').select('user_id').eq('org_id', org).in('role', ['owner', 'admin'])
      .eq('is_active', true).is('revoked_at', null);
    if (membersError) throw new Error(`reminder recipients failed: ${membersError.message}`);
    const rows = due.filter(d => d.org_id === org).flatMap(d => (members ?? []).map(m => ({
      org_id: org, user_id: m.user_id, type: 'sme_obligation', title: en(d), title_ar: ar(d), entity_type: 'sme_obligation', entity_id: d.obligation_id,
    })));
    if (!rows.length) continue;
    const { error: insertError } = await db.from('crm_notifications').insert(rows);
    if (insertError) throw new Error(`reminder notifications failed: ${insertError.message}`);
    sent += rows.length;
  }
  return sent;
}
