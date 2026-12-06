/**
 * Blueprint §7 parity: the assistant's run_calculation tool gives the same figures as the
 * calculator screens for the same inputs, because both go through runCalculation. Checked for
 * every calculator's example, with no published rules and with fictional TEST_ rules (R16).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CalcContext } from '@/sme/calc/core/types';
import { CALCULATORS } from '@/sme/calc/calculators';
import { contextWithoutRules, runCalculation } from '@/sme/calc/core/run';
import { testRuleContext } from '@/sme/calc/calculators/testSupport';

let context: CalcContext;
vi.mock('@/sme/calc/server/context', () => ({ loadCalcContext: async () => context }));
const { calculation } = await import('./index');

const ctx = { db: {} as SupabaseClient, org: '00000000-0000-4000-a000-00000000000a', today: '2026-12-06', locale: 'en' as const };
const contexts: Array<[string, () => CalcContext]> = [
  ['no published rules', () => contextWithoutRules('2026-12-06')],
  ['TEST_ rules', () => testRuleContext('2026-12-06', {
    'jo.ssc.employer_rate': { value: '10', unit: 'percent' },
    'jo.ssc.wage_cap_monthly': { value: '500000', unit: 'money_minor' },
    'jo.gst.standard_rate': { value: '10', unit: 'percent' },
  })],
];

describe.each(contexts)('run_calculation matches the calculator screens (%s)', (_name, make) => {
  beforeEach(() => { context = make(); });

  it.each(CALCULATORS.map(c => [c.code, c.example] as const))('%s', async (code, example) => {
    const direct = runCalculation(code, example, context);
    const [item] = await calculation(ctx, code, example);
    expect(item.as_of).toBe(direct.asOf);
    expect(item.values?.version).toBe(direct.version);
    if (!direct.outcome.ok) {
      expect(item.values?.error_codes).toEqual(direct.outcome.errors.map(e => e.code));
      return;
    }
    expect(item.values?.rule_version_ids).toEqual(direct.outcome.ruleVersionIds);
    for (const f of direct.outcome.output.figures) {
      const v = f.value;
      if (v.kind === 'money') expect(item.values?.[`${f.key}_minor`], f.key).toBe(v.minor);
      else if (v.kind === 'percent') expect(item.values?.[`${f.key}_pct`], f.key).toBe(v.value);
      else if (v.kind === 'ratio') expect(item.values?.[`${f.key}_ratio`], f.key).toBe(v.value);
      else if (v.kind !== 'text' && v.kind !== 'none') expect(item.values?.[f.key], f.key).toBe(v.value);
    }
  });
});
