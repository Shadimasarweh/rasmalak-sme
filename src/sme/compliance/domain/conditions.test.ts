import { describe, expect, it } from 'vitest';
import { condSchema, factsIn, type Cond } from './conditions';

describe('applicability conditions', () => {
  const jofotara: Cond = { all: [
    { fact: 'income_tax.registered', op: 'eq', value: true },
    { any: [{ fact: 'jofotara.status', op: 'in', value: ['registered_unsure', 'not_registered'] }, { not: { fact: 'employees.count', op: 'gte', value: 1 } }] },
  ] };

  it('accept a nested tree of known facts', () => {
    expect(condSchema.safeParse(jofotara).success).toBe(true);
    expect(condSchema.safeParse({ all: [] }).success).toBe(true);
    expect(condSchema.safeParse({ fact: 'ssc.registered', op: 'exists' }).success).toBe(true);
  });

  it('refuse unknown facts, operators and values that do not fit', () => {
    expect(condSchema.safeParse({ fact: 'revenue.annual', op: 'gte', value: 1 }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'ssc.registered', op: 'like', value: true }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'jofotara.status', op: 'in', value: 'registered_unsure' }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'employees.count', op: 'gte', value: '1' }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'ssc.registered', op: 'exists', value: true }).success).toBe(false);
    expect(condSchema.safeParse({ all: [], extra: 1 }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'jofotara.status', op: 'eq', value: 'registered' }).success).toBe(false);
    expect(condSchema.safeParse({ fact: 'ssc.registered', op: 'gte', value: 1 }).success).toBe(false);
  });

  it('refuse trees nested deeper than eight levels', () => {
    let deep: Cond = { fact: 'ssc.registered', op: 'eq', value: true };
    for (let i = 0; i < 10; i++) deep = { not: deep };
    expect(condSchema.safeParse(deep).success).toBe(false);
  });

  it('list the facts a condition reads', () => {
    expect(factsIn(jofotara).sort()).toEqual(['employees.count', 'income_tax.registered', 'jofotara.status']);
  });
});
