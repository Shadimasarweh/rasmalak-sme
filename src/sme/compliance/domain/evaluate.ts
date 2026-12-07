import type { FactKey, FactStatus } from '@/sme/profile/factKeys';
import { factsIn, type Cond, type CondOp, type CondValue } from './conditions';

// Applicability engine (W3b-05, CMP-01): three-valued evaluation of a reviewer's condition against
// the facts the owner gave. A fact that is absent, "not sure" or "need to check" is unknown, and an
// unknown that could change the outcome makes the result "needs confirmation": an incomplete
// profile never yields a certain "applies" or "does not apply" (blueprint §9).

export const APPLICABILITY_VERSION = 'app-1.0.0';

export type Tri = 'true' | 'false' | 'unknown';
export type ApplicabilityResult = 'applies' | 'does_not_apply' | 'needs_confirmation';
export interface FactState { status: FactStatus; value: unknown }
export type FactSet = Partial<Record<FactKey, FactState>>;

/** One test in the condition, as the owner should see it: the question, their answer, the outcome. */
export interface Reason { fact: FactKey; op: CondOp; expected?: CondValue; answer: unknown; answered: boolean; outcome: Tri }

export interface Evaluation { result: ApplicabilityResult; reasons: Reason[]; missing_facts: FactKey[] }

function known(facts: FactSet, key: FactKey): FactState | null {
  const f = facts[key];
  return f && f.status === 'known' && f.value !== null && f.value !== undefined ? f : null;
}

function same(a: unknown, b: unknown): boolean {
  return typeof a === typeof b && a === b;
}

function leaf(c: Extract<Cond, { fact: FactKey }>, facts: FactSet): Tri {
  const f = known(facts, c.fact);
  if (!f) return 'unknown';
  const v = f.value;
  switch (c.op) {
    // A known answer exists; "exists" is never false, because a missing answer is unknown, not no.
    case 'exists': return 'true';
    case 'eq': return same(v, c.value) ? 'true' : 'false';
    case 'neq': return same(v, c.value) ? 'false' : 'true';
    case 'in': return Array.isArray(c.value) && c.value.some(x => same(v, x)) ? 'true' : 'false';
    case 'nin': return Array.isArray(c.value) && c.value.some(x => same(v, x)) ? 'false' : 'true';
    case 'gte': return typeof v === 'number' && typeof c.value === 'number' ? (v >= c.value ? 'true' : 'false') : 'unknown';
    case 'lte': return typeof v === 'number' && typeof c.value === 'number' ? (v <= c.value ? 'true' : 'false') : 'unknown';
  }
}

/** Kleene's strong three-valued logic. */
export function evaluateTri(cond: Cond, facts: FactSet): Tri {
  if ('all' in cond) {
    const parts = cond.all.map(c => evaluateTri(c, facts));
    return parts.includes('false') ? 'false' : parts.includes('unknown') ? 'unknown' : 'true';
  }
  if ('any' in cond) {
    const parts = cond.any.map(c => evaluateTri(c, facts));
    return parts.includes('true') ? 'true' : parts.includes('unknown') ? 'unknown' : 'false';
  }
  if ('not' in cond) {
    const inner = evaluateTri(cond.not, facts);
    return inner === 'true' ? 'false' : inner === 'false' ? 'true' : 'unknown';
  }
  return leaf(cond, facts);
}

function reasonsOf(cond: Cond, facts: FactSet, out: Reason[]): void {
  if ('all' in cond) cond.all.forEach(c => reasonsOf(c, facts, out));
  else if ('any' in cond) cond.any.forEach(c => reasonsOf(c, facts, out));
  else if ('not' in cond) reasonsOf(cond.not, facts, out);
  else {
    const f = known(facts, cond.fact);
    out.push({ fact: cond.fact, op: cond.op, ...(cond.value !== undefined ? { expected: cond.value } : {}),
      answer: f ? f.value : null, answered: !!f, outcome: leaf(cond, facts) });
  }
}

export function evaluateApplicability(cond: Cond, facts: FactSet): Evaluation {
  const tri = evaluateTri(cond, facts);
  const reasons: Reason[] = [];
  reasonsOf(cond, facts, reasons);
  const result: ApplicabilityResult = tri === 'true' ? 'applies' : tri === 'false' ? 'does_not_apply' : 'needs_confirmation';
  // Only an open result asks the owner anything.
  const missing = result === 'needs_confirmation' ? factsIn(cond).filter(k => !known(facts, k)) : [];
  return { result, reasons, missing_facts: missing };
}

/** The facts a condition reads, in a stable form, so a recorded result changes only when they do. */
export function factsFingerprint(cond: Cond, facts: FactSet): string {
  return JSON.stringify(factsIn(cond).sort().map(k => {
    const f = facts[k];
    return [k, f?.status ?? 'absent', f && f.status === 'known' ? f.value ?? null : null];
  }));
}
