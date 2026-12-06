import { z } from 'zod';
import { FACTS, FACT_KEYS, type FactKey } from '@/sme/profile/factKeys';

// The applicability condition a rule version carries (playbook W3b-05). Reviewers write it; the
// three-valued evaluation that turns it into applies / does not apply / needs confirmation comes
// with the applicability engine. Facts are the owner's regulatory facts (src/sme/profile).

export type CondValue = string | number | boolean | Array<string | number | boolean>;
export type CondOp = 'eq' | 'neq' | 'in' | 'nin' | 'gte' | 'lte' | 'exists';
export type Cond =
  | { all: Cond[] }
  | { any: Cond[] }
  | { not: Cond }
  | { fact: FactKey; op: CondOp; value?: CondValue };

const scalar = z.union([z.string().max(200), z.number(), z.boolean()]);
const MAX_DEPTH = 8;

const leaf = z.object({
  fact: z.enum(FACT_KEYS as [FactKey, ...FactKey[]]),
  op: z.enum(['eq', 'neq', 'in', 'nin', 'gte', 'lte', 'exists']),
  value: z.union([scalar, z.array(scalar).max(50)]).optional(),
}).strict().superRefine((c, ctx) => {
  const list = c.op === 'in' || c.op === 'nin';
  if (c.op === 'exists' ? c.value !== undefined : list ? !Array.isArray(c.value) : c.value === undefined || Array.isArray(c.value)) {
    ctx.addIssue({ code: 'custom', message: 'value does not fit the operator', path: ['value'] });
  }
  if ((c.op === 'gte' || c.op === 'lte') && typeof c.value !== 'number') {
    ctx.addIssue({ code: 'custom', message: 'gte and lte compare numbers', path: ['value'] });
  }
  // A value the fact can never hold is a reviewer's slip; refuse it rather than let it never match.
  const values = c.value === undefined ? [] : Array.isArray(c.value) ? c.value : [c.value];
  if (values.some(v => !FACTS[c.fact].schema.safeParse(v).success)) {
    ctx.addIssue({ code: 'custom', message: 'value is not one the fact can hold', path: ['value'] });
  }
});

function condAt(depth: number): z.ZodType<Cond> {
  if (depth >= MAX_DEPTH) return leaf as z.ZodType<Cond>;
  const inner = z.lazy(() => condAt(depth + 1));
  return z.union([
    z.object({ all: z.array(inner).max(50) }).strict(),
    z.object({ any: z.array(inner).max(50) }).strict(),
    z.object({ not: inner }).strict(),
    leaf,
  ]) as z.ZodType<Cond>;
}

export const condSchema: z.ZodType<Cond> = condAt(0);

/** The facts a condition reads, for "missing facts" and for re-evaluation when they change. */
export function factsIn(cond: Cond): FactKey[] {
  const out = new Set<FactKey>();
  const walk = (c: Cond) => {
    if ('all' in c) c.all.forEach(walk);
    else if ('any' in c) c.any.forEach(walk);
    else if ('not' in c) walk(c.not);
    else out.add(c.fact);
  };
  walk(cond);
  return [...out];
}
