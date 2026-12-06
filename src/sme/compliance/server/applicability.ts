import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { callRpc } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { serviceDb } from '@/lib/supabaseServer';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { FACT_KEYS } from '@/sme/profile/factKeys';
import type { ApplicabilityItem, ApplicabilityView, LegalSource } from '../api/schemas';
import { condSchema } from '../domain/conditions';
import { obligationTemplateSchema } from '../domain/obligations';
import { APPLICABILITY_VERSION, factsFingerprint, type ApplicabilityResult, type FactSet } from '../domain/evaluate';
import { evaluateRule, rulesTouchedBy, type RuleInForce } from '../domain/plan';
import { SOURCE_COLUMNS } from './topics';

export const factSet = z.record(z.string(), z.object({ status: z.enum(['known', 'unknown', 'needs_confirmation']), value: z.unknown() }))
  .transform(raw => Object.fromEntries(Object.entries(raw).filter(([k]) => (FACT_KEYS as string[]).includes(k))) as FactSet);

const RULE_COLUMNS = 'id, topic_id, version, effective_from, effective_to, applicability, obligation_template, summary_en, summary_ar, interpretation_en, interpretation_ar, source_ids, reviewer_name, approved_at, legal_topics(code, title_en, title_ar, sort_order)';

type RuleRow = Omit<ApplicabilityItem['rule'], 'obligation'> & {
  topic_id: string;
  applicability: unknown;
  obligation_template: unknown;
  legal_topics: { code: string; title_en: string; title_ar: string; sort_order: number } | null;
};

function digest(rule: RuleInForce, facts: FactSet): string {
  const cond = condSchema.safeParse(rule.applicability);
  const print = cond.success ? factsFingerprint(cond.data, facts) : '[]';
  return createHash('sha256').update(`${rule.rule_version_id}|${print}`).digest('hex');
}

// ── The screen (CMP-01) ─────────────────────────────────────

/** Live results for one organization, from the owner's current answers and the rules in force today. */
export async function getApplicability(db: SupabaseClient, org: string): Promise<ApplicabilityView> {
  const inputs = z.object({ today: z.string(), facts: factSet }).parse(await callRpc<unknown>(db, 'sme_compliance_facts', { p_org: org }));
  const today = inputs.today;
  const [rules, topics] = await Promise.all([
    db.from('legal_rule_versions').select(RULE_COLUMNS).eq('state', 'published').lte('effective_from', today).or(`effective_to.is.null,effective_to.gt.${today}`),
    db.from('legal_topics').select('id, code, title_en, title_ar, sort_order').order('sort_order').order('code'),
  ]);
  if (rules.error) throw fromDbError(rules.error);
  if (topics.error) throw fromDbError(topics.error);
  const rows = ((rules.data ?? []) as unknown as RuleRow[]).sort((a, b) => (a.legal_topics?.sort_order ?? 0) - (b.legal_topics?.sort_order ?? 0));
  const items: ApplicabilityItem[] = rows.map(({ legal_topics: t, applicability, topic_id, obligation_template, ...rule }) => {
    const template = obligationTemplateSchema.safeParse(obligation_template);
    return {
    topic: { code: t?.code ?? '', title_en: t?.title_en ?? '', title_ar: t?.title_ar ?? '' },
    rule: { ...rule, obligation: template.success ? { title_en: template.data.title_en, title_ar: template.data.title_ar, priority: template.data.priority } : null },
    ...evaluateRule({ topic_id, rule_version_id: rule.id, applicability }, inputs.facts),
    };
  });
  const covered = new Set(rows.map(r => r.topic_id));
  const sourceIds = [...new Set(rows.flatMap(r => r.source_ids))];
  let sources: LegalSource[] = [];
  if (sourceIds.length) {
    const r = await db.from('legal_sources').select(SOURCE_COLUMNS).in('id', sourceIds);
    if (r.error) throw fromDbError(r.error);
    sources = (r.data ?? []) as LegalSource[];
  }
  return {
    today, items, facts: inputs.facts, sources,
    not_reviewed: (topics.data ?? []).filter(t => !covered.has(t.id)).map(({ code, title_en, title_ar }) => ({ code, title_en, title_ar })),
  };
}

// ── The worker ──────────────────────────────────────────────

/**
 * Records this organization's results for the rules in force (all of them, or those a changed fact
 * or topic touches). Service role (R11): a worker, with the organization filtered explicitly.
 */
export async function recordApplicability(org: string, scope: { facts?: string[]; topicId?: string }): Promise<{ recorded: number; changed: number } | null> {
  const db = serviceDb();
  const today = todayInAmman();
  const [facts, rules] = await Promise.all([
    db.from('sme_profile_facts').select('fact_key, status, value').eq('org_id', org),
    db.from('legal_rule_versions').select('id, topic_id, applicability')
      .eq('state', 'published').lte('effective_from', today).or(`effective_to.is.null,effective_to.gt.${today}`),
  ]);
  if (facts.error) throw new Error(`facts lookup failed: ${facts.error.message}`);
  if (rules.error) throw new Error(`rules lookup failed: ${rules.error.message}`);
  const factSetValue = factSet.parse(Object.fromEntries((facts.data ?? []).map(f => [f.fact_key, { status: f.status, value: f.value }])));
  let inScope: RuleInForce[] = (rules.data ?? []).map(r => ({ topic_id: r.topic_id, rule_version_id: r.id, applicability: r.applicability }));
  if (scope.facts) inScope = rulesTouchedBy(inScope, scope.facts);
  if (scope.topicId) inScope = inScope.filter(r => r.topic_id === scope.topicId);
  if (!inScope.length) return null;

  const rows = inScope.map(rule => {
    const e = evaluateRule(rule, factSetValue);
    return { topic_id: rule.topic_id, rule_version_id: rule.rule_version_id, engine_version: APPLICABILITY_VERSION,
      result: e.result, reasons: e.reasons, missing_facts: e.missing_facts, facts_digest: digest(rule, factSetValue) };
  });
  const { data, error } = await db.rpc('sme_record_applicability_worker', { p_org: org, p_rows: rows });
  if (error) throw new Error(`recording applicability failed: ${error.message}`);
  return data as { recorded: number; changed: number };
}

/** RulePublished reaches every SME organization; only those this topic has already concerned, or
 * that answered a fact its condition reads, get a result recorded and possibly an action. */
export async function concernsOrganization(org: string, topicId: string, readsFacts: string[]): Promise<boolean> {
  const db = serviceDb();
  const [prior, answered] = await Promise.all([
    db.from('sme_applicability_evaluations').select('id', { head: true, count: 'exact' }).eq('org_id', org).eq('topic_id', topicId),
    readsFacts.length
      ? db.from('sme_profile_facts').select('fact_key', { head: true, count: 'exact' }).eq('org_id', org).in('fact_key', readsFacts)
      : Promise.resolve({ count: 0, error: null }),
  ]);
  if (prior.error) throw new Error(`evaluation lookup failed: ${prior.error.message}`);
  if (answered.error) throw new Error(`facts lookup failed: ${answered.error.message}`);
  return (prior.count ?? 0) > 0 || (answered.count ?? 0) > 0;
}

/**
 * One topic's live result, as the checklist records it with a new item: the user's JWT throughout, so
 * reading the answers still needs sme.compliance.read.
 */
export async function evaluateTopicLive(db: SupabaseClient, org: string, topicCode: string): Promise<{
  rule_version_id: string;
  evaluation: { result: ApplicabilityResult; engine_version: string; reasons: unknown[]; missing_facts: string[]; facts_digest: string };
}> {
  const inputs = z.object({ today: z.string(), facts: factSet }).parse(await callRpc<unknown>(db, 'sme_compliance_facts', { p_org: org }));
  const { data, error } = await db.from('legal_rule_versions').select('id, topic_id, applicability, legal_topics!inner(code)')
    .eq('legal_topics.code', topicCode).eq('state', 'published').lte('effective_from', inputs.today)
    .or(`effective_to.is.null,effective_to.gt.${inputs.today}`).maybeSingle();
  if (error) throw fromDbError(error);
  if (!data) throw new SmeError('NOT_FOUND', { field: 'topic_code' });
  const rule: RuleInForce = { topic_id: data.topic_id, rule_version_id: data.id, applicability: data.applicability };
  const e = evaluateRule(rule, inputs.facts);
  return {
    rule_version_id: data.id,
    evaluation: { result: e.result, engine_version: APPLICABILITY_VERSION, reasons: e.reasons, missing_facts: e.missing_facts, facts_digest: digest(rule, inputs.facts) },
  };
}
