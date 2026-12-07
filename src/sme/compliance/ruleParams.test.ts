import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RULE_PARAM_UNITS, paramsSchema } from './ruleParams';
import { SALES_TAX_RATE } from '@/sme/calc/calculators/productPricing';
import { SSC_EMPLOYER_RATE, SSC_WAGE_CAP } from '@/sme/calc/calculators/employeeCost';

describe('rule parameters', () => {
  it('match the topics seeded in the compliance migration', () => {
    const sql = readFileSync(join(__dirname, '../../../supabase/migrations/20261206000000_compliance_rules.sql'), 'utf8');
    const seeded: Record<string, unknown> = {};
    for (const m of sql.matchAll(/\('(jo\.[a-z_]+)', '[a-z_]+', '[^']+', '[^']+', '(\{[^']*\})', \d+\)/g)) {
      const units = JSON.parse(m[2]) as Record<string, string>;
      if (Object.keys(units).length) seeded[m[1]] = units;
    }
    expect(seeded).toEqual(RULE_PARAM_UNITS);
  });

  it('cover every parameter a calculator reads', () => {
    const keys = Object.values(RULE_PARAM_UNITS).flatMap(u => Object.keys(u));
    for (const ref of [SALES_TAX_RATE, SSC_EMPLOYER_RATE, SSC_WAGE_CAP]) expect(keys).toContain(ref.key);
  });

  it('accept the topic’s own parameters with the right unit', () => {
    expect(paramsSchema('jo.ssc').safeParse({ 'jo.ssc.employer_rate': { value: '12.5', unit: 'percent' }, 'jo.ssc.wage_cap_monthly': { value: '5000000', unit: 'money_minor' } }).success).toBe(true);
    expect(paramsSchema('jo.ssc').safeParse({}).success).toBe(true);
  });

  it('refuse other keys, wrong units, fractional money and negative values', () => {
    const ssc = paramsSchema('jo.ssc');
    expect(ssc.safeParse({ 'jo.gst.standard_rate': { value: '1', unit: 'percent' } }).success).toBe(false);
    expect(ssc.safeParse({ 'jo.ssc.employer_rate': { value: '1', unit: 'number' } }).success).toBe(false);
    expect(ssc.safeParse({ 'jo.ssc.wage_cap_monthly': { value: '10.5', unit: 'money_minor' } }).success).toBe(false);
    expect(ssc.safeParse({ 'jo.ssc.employer_rate': { value: '-1', unit: 'percent' } }).success).toBe(false);
    expect(paramsSchema('jo.pdp').safeParse({ 'jo.ssc.employer_rate': { value: '1', unit: 'percent' } }).success).toBe(false);
  });
});
