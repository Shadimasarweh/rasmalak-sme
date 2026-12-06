import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fromDbError } from '@/sme/api/errors';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { loadWeekStart } from '@/sme/profile/server/basics';
import type { ChecklistView, ObligationView } from '../api/schemas';
import type { ObligationRow } from '../domain/obligations';

const COLUMNS = 'id, source, title_custom, params, priority, due_date, rule_due_date, due_basis, status, reminder_offsets_days, completed_at, completion_note, dismissed_reason, created_at, '
  + 'legal_rule_versions(effective_from, effective_to, source_ids), legal_topics(code, title_en, title_ar)';

type Row = ObligationRow & {
  legal_rule_versions: { effective_from: string; effective_to: string | null; source_ids: string[] } | null;
  legal_topics: { code: string; title_en: string; title_ar: string } | null;
};

/** CMP-02 and CMP-04: every item of the organization (RLS: sme.compliance.read), with its rule's dates and first source. */
export async function listObligations(db: SupabaseClient, org: string): Promise<ChecklistView> {
  const [{ data, error }, weekStart] = await Promise.all([
    db.from('sme_obligations').select(COLUMNS).eq('org_id', org).order('due_date', { ascending: true, nullsFirst: false }).limit(1000),
    loadWeekStart(db, org),
  ]);
  if (error) throw fromDbError(error);
  const rows = (data ?? []) as unknown as Row[];
  const firstSources = [...new Set(rows.map(r => r.legal_rule_versions?.source_ids[0]).filter((s): s is string => !!s))];
  let sources: Array<{ id: string; official_url: string; title_en: string; title_ar: string }> = [];
  if (firstSources.length) {
    const r = await db.from('legal_sources').select('id, official_url, title_en, title_ar').in('id', firstSources);
    if (r.error) throw fromDbError(r.error);
    sources = r.data ?? [];
  }
  const items: ObligationView[] = rows.map(({ legal_rule_versions: v, legal_topics: t, ...o }) => {
    const s = v ? sources.find(x => x.id === v.source_ids[0]) : undefined;
    return {
      ...o,
      rule: v && t ? {
        topic_code: t.code, topic_en: t.title_en, topic_ar: t.title_ar, effective_from: v.effective_from, effective_to: v.effective_to,
        source_url: s?.official_url ?? null, source_en: s?.title_en ?? null, source_ar: s?.title_ar ?? null,
      } : null,
    };
  });
  return { today: todayInAmman(), week_start: weekStart, items };
}
