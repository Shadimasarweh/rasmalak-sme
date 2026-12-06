import type { FactKey } from '@/sme/profile/factKeys';
import { condSchema, factsIn } from './conditions';
import { evaluateApplicability, type ApplicabilityResult, type Evaluation, type FactSet } from './evaluate';

/** A rule version in force today, with the condition its reviewer wrote. */
export interface RuleInForce { topic_id: string; rule_version_id: string; applicability: unknown }

/**
 * A stored condition that no longer parses (a reviewer's slip the database could not catch) is
 * never read as "applies" or "does not apply": it needs confirmation, with nothing to answer.
 */
export function evaluateRule(rule: RuleInForce, facts: FactSet): Evaluation {
  const parsed = condSchema.safeParse(rule.applicability);
  return parsed.success ? evaluateApplicability(parsed.data, facts) : { result: 'needs_confirmation', reasons: [], missing_facts: [] };
}

export function ruleFacts(rule: RuleInForce): FactKey[] {
  const parsed = condSchema.safeParse(rule.applicability);
  return parsed.success ? factsIn(parsed.data) : [];
}

/** BusinessProfileUpdated says what changed: fact:<key> for facts, column names for the profile. */
export function changedFacts(changed: string[]): string[] {
  return changed.map(c => (c.startsWith('fact:') ? c.slice(5) : c === 'legal_form' ? 'legal.form' : null)).filter((k): k is string => !!k);
}

/** The rules whose result a change to these facts could move. */
export function rulesTouchedBy<T extends RuleInForce>(rules: T[], facts: string[]): T[] {
  return rules.filter(r => ruleFacts(r).some(k => facts.includes(k)));
}

// ── Staff dry run ───────────────────────────────────────────

export interface Impact {
  organizations: number;
  would_change: number;
  results: Record<ApplicabilityResult, number>;
}

/**
 * How many businesses a version would give a different result than the condition in force, from
 * their answers alone. With nothing in force, every business's result is new.
 */
export function impactOf(candidate: unknown, current: unknown | null, factSets: FactSet[]): Impact {
  const results: Record<ApplicabilityResult, number> = { applies: 0, does_not_apply: 0, needs_confirmation: 0 };
  let changes = 0;
  for (const facts of factSets) {
    const next = evaluateRule({ topic_id: '', rule_version_id: '', applicability: candidate }, facts).result;
    const now = current === null ? null : evaluateRule({ topic_id: '', rule_version_id: '', applicability: current }, facts).result;
    results[next]++;
    if (next !== now) changes++;
  }
  return { organizations: factSets.length, would_change: changes, results };
}

