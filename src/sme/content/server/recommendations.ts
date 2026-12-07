import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { fromDbError } from '@/sme/api/errors';
import { listOpenActionTags } from '@/sme/actions/server/openActions';
import { loadDataQuality } from '@/sme/kpi/server/dataQuality';
import { loadProfileBasics } from '@/sme/profile/server/basics';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { recommendLessons, type EvidenceGrade, type LessonLevel } from '../domain/recommend';
import type { RecommendationsResponse } from '../api/schemas';

type Locale = 'ar' | 'en';
interface LessonRow {
  id: string; slug: string; level: LessonLevel | null; competency_tags: string[]; segments: string[]; legal_forms: string[]; tool_codes: string[];
  content_versions: Array<{ locale: Locale; title: string; summary: string; est_minutes: number | null }>;
}

/** LRN-03: the reader's learning plan. Reads only; everything goes through RLS as the reader. */
export async function getRecommendations(db: SupabaseClient, org: string, locale: Locale, limit: number): Promise<RecommendationsResponse> {
  const [lessons, progress, actions, profile, canLedger] = await Promise.all([
    db.from('content_items')
      .select('id, slug, level, competency_tags, segments, legal_forms, tool_codes, content_versions!inner(locale, title, summary, est_minutes)')
      .eq('kind', 'lesson').eq('content_versions.state', 'published').limit(500),
    db.from('lesson_progress').select('item_id, completed_at').eq('org_id', org),
    listOpenActionTags(db, org),
    loadProfileBasics(db, org),
    db.rpc('sme_has_perm', { p_org: org, p_perm: 'sme.ledger.read' }),
  ]);
  if (lessons.error) throw fromDbError(lessons.error);
  if (progress.error) throw fromDbError(progress.error);
  if (canLedger.error) throw fromDbError(canLedger.error);

  // Without ledger access there is no evidence to grade, which is not the same as weak evidence.
  const evidence: EvidenceGrade | null = canLedger.data === true ? (await loadDataQuality(db, org, todayInAmman())).grade : null;

  const rows = (lessons.data ?? []) as unknown as LessonRow[];
  const result = recommendLessons({
    actions: actions.map(a => ({ id: a.id, ruleCode: a.rule_code, severity: a.severity, competencyTags: a.competency_tags })),
    profile: { sector: profile.sector, legalForm: profile.legalForm },
    lessons: rows.map(r => ({ itemId: r.id, slug: r.slug, level: r.level, competencyTags: r.competency_tags, segments: r.segments, legalForms: r.legal_forms })),
    progress: (progress.data ?? []).map(p => ({ itemId: p.item_id as string, completed: p.completed_at !== null })),
    evidence,
    limit,
  });

  const byId = new Map(rows.map(r => [r.id, r]));
  return {
    version: result.version,
    confidence: result.confidence,
    confidence_reason: result.confidenceReason,
    evidence_grade: evidence,
    items: result.items.map(item => {
      const row = byId.get(item.itemId)!;
      // The reader's language when published, otherwise the other one, labelled; never translated.
      const v = row.content_versions.find(x => x.locale === locale) ?? row.content_versions[0];
      return {
        item_id: item.itemId, slug: item.slug, level: row.level, tool_codes: row.tool_codes,
        locale: v.locale, title: v.title, summary: v.summary, est_minutes: v.est_minutes,
        reasons: item.reasons.map(r => ({ key: r.key, rule_codes: r.ruleCodes ?? [] })),
        action_ids: item.actionIds,
      };
    }),
    by_action: result.byAction,
  };
}
