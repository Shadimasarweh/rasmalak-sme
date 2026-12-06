import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { TOPIC_CODE, type LegalSource, type PublishedRuleVersion, type TopicDetail, type TopicSummary } from '../api/schemas';
import { topicTimeline } from '../domain/timeline';

const VERSION_COLUMNS = 'id, version, effective_from, effective_to, summary_en, summary_ar, interpretation_en, interpretation_ar, parameters, source_ids, reviewer_name, approved_at, published_at, change_note';
export const SOURCE_COLUMNS = 'id, authority_en, authority_ar, title_en, title_ar, official_url, document_reference, document_date, category, review_state, reviewed_at, superseded_by';

// RLS shows businesses published versions and checked sources only (compliance_can_read).

/** CMP-03 index: every topic with the version in force today and the next one scheduled. */
export async function listTopics(db: SupabaseClient): Promise<{ today: string; topics: TopicSummary[] }> {
  const today = todayInAmman();
  const { data, error } = await db.from('legal_topics')
    .select('code, domain, title_en, title_ar, sort_order, legal_rule_versions(version, effective_from, effective_to, approved_at, state)')
    .order('sort_order').order('code');
  if (error) throw fromDbError(error);
  const topics = (data ?? []).map(t => {
    const published = (t.legal_rule_versions ?? []).filter(v => v.state === 'published');
    const { current, next } = topicTimeline(published, today);
    return {
      code: t.code, domain: t.domain, title_en: t.title_en, title_ar: t.title_ar,
      current: current && { version: current.version, effective_from: current.effective_from, effective_to: current.effective_to, approved_at: current.approved_at },
      next: next && { version: next.version, effective_from: next.effective_from },
    };
  });
  return { today, topics };
}

/** CMP-03 detail: summaries, dates, reviewer, sources and history of one topic. */
export async function getTopic(db: SupabaseClient, code: string): Promise<TopicDetail> {
  if (!TOPIC_CODE.test(code) || code.length > 80) throw new SmeError('NOT_FOUND', { field: 'code' });
  const today = todayInAmman();
  const { data: topic, error } = await db.from('legal_topics').select('id, code, domain, title_en, title_ar').eq('code', code).maybeSingle();
  if (error) throw fromDbError(error);
  if (!topic) throw new SmeError('NOT_FOUND', { field: 'code' });
  const versions = await db.from('legal_rule_versions').select(VERSION_COLUMNS).eq('topic_id', topic.id).eq('state', 'published');
  if (versions.error) throw fromDbError(versions.error);
  const published = (versions.data ?? []) as PublishedRuleVersion[];
  const sourceIds = [...new Set(published.flatMap(v => v.source_ids))];
  let sources: LegalSource[] = [];
  if (sourceIds.length) {
    const r = await db.from('legal_sources').select(SOURCE_COLUMNS).in('id', sourceIds);
    if (r.error) throw fromDbError(r.error);
    sources = (r.data ?? []) as LegalSource[];
  }
  const { current, next, others } = topicTimeline(published, today);
  return { topic: { code: topic.code, domain: topic.domain, title_en: topic.title_en, title_ar: topic.title_ar }, today, current, next, others, sources };
}
