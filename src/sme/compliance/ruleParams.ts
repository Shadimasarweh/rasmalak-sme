import { z } from 'zod';

// The numeric parameters a published rule version may carry, by topic, and their units.
// Calculators read them by key through sme_calc_context (W3a-05). Reviewers enter the values;
// nothing here holds a rate. Mirrors legal_topics.param_units in the compliance migration.

export type ParamUnit = 'percent' | 'money_minor' | 'number';

export const RULE_PARAM_UNITS: Record<string, Record<string, ParamUnit>> = {
  'jo.sales_tax': { 'jo.gst.standard_rate': 'percent' },
  'jo.ssc': { 'jo.ssc.employer_rate': 'percent', 'jo.ssc.wage_cap_monthly': 'money_minor' },
};

export interface RuleParamValue { value: string; unit: ParamUnit }

const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;
const WHOLE = /^\d{1,12}$/;

export function paramUnitsFor(topicCode: string): Record<string, ParamUnit> {
  return RULE_PARAM_UNITS[topicCode] ?? {};
}

/** The parameters object a version of this topic may carry; unknown keys are refused. */
export function paramsSchema(topicCode: string) {
  const shape = Object.fromEntries(Object.entries(paramUnitsFor(topicCode)).map(([key, unit]) => [
    key,
    z.object({ value: z.string().regex(unit === 'money_minor' ? WHOLE : DECIMAL), unit: z.literal(unit) }).strict().optional(),
  ]));
  return z.object(shape).strict();
}
