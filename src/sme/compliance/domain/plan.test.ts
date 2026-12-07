import { describe, expect, it } from 'vitest';
import { changedFacts, evaluateRule, impactOf, rulesTouchedBy } from './plan';

const known = (value: unknown) => ({ status: 'known' as const, value });
const ssc = { topic_id: 't1', rule_version_id: 'v1', applicability: { fact: 'employees.count', op: 'gte', value: 1 } };
const vat = { topic_id: 't2', rule_version_id: 'v2', applicability: { fact: 'sales_tax.registered', op: 'eq', value: true } };

describe('applicability planning', () => {
  it('reads profile changes as facts', () => {
    expect(changedFacts(['fact:employees.count', 'legal_form', 'governorate'])).toEqual(['employees.count', 'legal.form']);
  });

  it('re-evaluates only the rules a changed fact can move', () => {
    expect(rulesTouchedBy([ssc, vat], ['employees.count']).map(r => r.topic_id)).toEqual(['t1']);
    expect(rulesTouchedBy([ssc, vat], ['premises.licensed'])).toEqual([]);
  });

  it('never decides from a stored condition that no longer parses', () => {
    expect(evaluateRule({ ...ssc, applicability: { fact: 'revenue', op: 'gte', value: 1 } }, {})).toEqual({ result: 'needs_confirmation', reasons: [], missing_facts: [] });
  });

  it('counts the businesses whose result a version would change', () => {
    const sets = [{ 'employees.count': known(0) }, { 'employees.count': known(3) }, {}];
    const amendment = { fact: 'employees.count', op: 'gte', value: 5 };
    expect(impactOf(amendment, ssc.applicability, sets)).toEqual({
      organizations: 3, would_change: 1, results: { applies: 0, does_not_apply: 2, needs_confirmation: 1 },
    });
    expect(impactOf(amendment, null, sets).would_change).toBe(3);
  });
});
