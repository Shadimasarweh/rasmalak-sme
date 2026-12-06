import { describe, expect, it } from 'vitest';
import type { FactKey } from '@/sme/profile/factKeys';
import type { Cond } from './conditions';
import { evaluateApplicability, evaluateTri, factsFingerprint, type FactSet } from './evaluate';

const known = (value: unknown) => ({ status: 'known' as const, value });
const jofotara: Cond = { all: [
  { fact: 'income_tax.registered', op: 'eq', value: true },
  { fact: 'jofotara.status', op: 'eq', value: 'registered_active' },
] };

describe('applicability engine', () => {
  it('needs confirmation when a fact the outcome depends on is unsure, and names it (CMP-S01)', () => {
    const e = evaluateApplicability(jofotara, { 'income_tax.registered': known(true), 'jofotara.status': { status: 'needs_confirmation', value: null } });
    expect(e.result).toBe('needs_confirmation');
    expect(e.missing_facts).toEqual(['jofotara.status']);
    expect(e.reasons.map(r => r.outcome)).toEqual(['true', 'unknown']);
  });

  it('treats absent, "not sure" and "need to check" alike', () => {
    for (const facts of [{}, { 'jofotara.status': { status: 'unknown', value: null } }, { 'jofotara.status': { status: 'needs_confirmation', value: null } }] as FactSet[]) {
      expect(evaluateTri({ fact: 'jofotara.status', op: 'exists' }, facts)).toBe('unknown');
    }
  });

  it('decides when the known facts settle it, even with others missing', () => {
    expect(evaluateApplicability(jofotara, { 'income_tax.registered': known(false) })).toMatchObject({ result: 'does_not_apply', missing_facts: [] });
    expect(evaluateApplicability({ any: [{ fact: 'ssc.registered', op: 'eq', value: true }, { fact: 'employees.count', op: 'gte', value: 1 }] },
      { 'employees.count': known(3) }).result).toBe('applies');
  });

  it('applies when every test holds', () => {
    expect(evaluateApplicability(jofotara, { 'income_tax.registered': known(true), 'jofotara.status': known('registered_active') }).result).toBe('applies');
    expect(evaluateApplicability({ all: [] }, {}).result).toBe('applies');
    expect(evaluateApplicability({ any: [] }, {}).result).toBe('does_not_apply');
  });

  it('negates, compares numbers and lists', () => {
    const f: FactSet = { 'employees.count': known(4), 'jofotara.status': known('not_registered') };
    expect(evaluateTri({ not: { fact: 'employees.count', op: 'lte', value: 3 } }, f)).toBe('true');
    expect(evaluateTri({ fact: 'jofotara.status', op: 'nin', value: ['registered_active', 'registered_unsure'] }, f)).toBe('true');
    expect(evaluateTri({ fact: 'jofotara.status', op: 'neq', value: 'not_registered' }, f)).toBe('false');
    expect(evaluateTri({ not: { fact: 'ssc.registered', op: 'eq', value: true } }, f)).toBe('unknown');
  });

  it('fingerprints only the facts the condition reads', () => {
    const a = factsFingerprint(jofotara, { 'income_tax.registered': known(true), 'employees.count': known(1) });
    expect(factsFingerprint(jofotara, { 'income_tax.registered': known(true), 'employees.count': known(9) })).toBe(a);
    expect(factsFingerprint(jofotara, { 'income_tax.registered': known(false) })).not.toBe(a);
    expect(factsFingerprint(jofotara, { 'income_tax.registered': known(true), 'jofotara.status': { status: 'unknown', value: null } })).not.toBe(a);
  });
});

// ── Properties over random conditions and partial profiles ──────

const DOMAINS: Partial<Record<FactKey, unknown[]>> = {
  'income_tax.registered': [true, false],
  'ssc.registered': [true, false],
  'employees.count': [0, 1, 2, 5],
  'jofotara.status': ['unknown', 'not_registered', 'registered_unsure', 'registered_active'],
};
const KEYS = Object.keys(DOMAINS) as FactKey[];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const pick = <T,>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)];

function randomCond(r: () => number, depth: number): Cond {
  const kind = depth >= 3 ? 3 : Math.floor(r() * 4);
  if (kind === 0) return { all: Array.from({ length: Math.floor(r() * 3) + 1 }, () => randomCond(r, depth + 1)) };
  if (kind === 1) return { any: Array.from({ length: Math.floor(r() * 3) + 1 }, () => randomCond(r, depth + 1)) };
  if (kind === 2) return { not: randomCond(r, depth + 1) };
  const fact = pick(r, KEYS);
  const domain = DOMAINS[fact]!;
  if (fact === 'employees.count' && r() < 0.5) return { fact, op: pick(r, ['gte', 'lte'] as const), value: pick(r, domain) as number };
  if (r() < 0.2) return { fact, op: 'exists' };
  if (r() < 0.3) return { fact, op: pick(r, ['in', 'nin'] as const), value: domain.filter(() => r() < 0.5) as Array<string | number | boolean> };
  return { fact, op: pick(r, ['eq', 'neq'] as const), value: pick(r, domain) as string | number | boolean };
}

function randomFacts(r: () => number): FactSet {
  const facts: FactSet = {};
  for (const k of KEYS) {
    const roll = r();
    if (roll < 0.2) continue;
    if (roll < 0.3) facts[k] = { status: 'unknown', value: null };
    else if (roll < 0.4) facts[k] = { status: 'needs_confirmation', value: null };
    else facts[k] = known(pick(r, DOMAINS[k]!));
  }
  return facts;
}

/** Every way of answering the facts that are not known. */
function completions(facts: FactSet): FactSet[] {
  let out: FactSet[] = [{ ...facts }];
  for (const k of KEYS) {
    if (facts[k]?.status === 'known') continue;
    out = out.flatMap(f => DOMAINS[k]!.map(v => ({ ...f, [k]: known(v) })));
  }
  return out;
}

describe('applicability engine properties', () => {
  const r = rng(20261206);
  const cases = Array.from({ length: 3000 }, () => ({ cond: randomCond(r, 0), facts: randomFacts(r) }));

  it('never gives a certain answer that an unanswered fact could overturn', () => {
    for (const { cond, facts } of cases) {
      const { result } = evaluateApplicability(cond, facts);
      if (result === 'needs_confirmation') continue;
      const want = result === 'applies' ? 'true' : 'false';
      for (const full of completions(facts)) expect(evaluateTri(cond, full)).toBe(want);
    }
  });

  it('always decides once every fact is answered', () => {
    for (const { cond } of cases) {
      for (const full of completions({}).slice(0, 8)) expect(evaluateApplicability(cond, full).result).not.toBe('needs_confirmation');
    }
  });

  it('names at least one missing fact whenever it needs confirmation, and none otherwise', () => {
    for (const { cond, facts } of cases) {
      const e = evaluateApplicability(cond, facts);
      if (e.result === 'needs_confirmation') {
        expect(e.missing_facts.length).toBeGreaterThan(0);
        for (const k of e.missing_facts) expect(facts[k]?.status).not.toBe('known');
      } else expect(e.missing_facts).toEqual([]);
    }
  });
});
