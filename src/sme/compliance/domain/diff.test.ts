import { describe, expect, it } from 'vitest';
import { diffRuleVersions } from './diff';

const base = {
  effective_from: '2026-01-01', effective_to: null, summary_en: 'A', summary_ar: 'أ', interpretation_en: null, interpretation_ar: null,
  applicability: { all: [] }, parameters: { 'jo.ssc.employer_rate': { value: '10', unit: 'percent' } }, source_ids: ['b', 'a'],
};

describe('rule version diff', () => {
  it('shows only what changed', () => {
    const lines = diffRuleVersions(base, { ...base, effective_from: '2027-01-01', parameters: { 'jo.ssc.employer_rate': { value: '11', unit: 'percent' } } });
    expect(lines.filter(l => l.kind === 'removed').map(l => l.text.trim())).toEqual(['"effective_from": "2026-01-01",', '"value": "10",']);
    expect(lines.filter(l => l.kind === 'added').map(l => l.text.trim())).toEqual(['"effective_from": "2027-01-01",', '"value": "11",']);
  });

  it('ignores the order sources were picked in', () => {
    expect(diffRuleVersions(base, { ...base, source_ids: ['a', 'b'] }).every(l => l.kind === 'same')).toBe(true);
  });

  it('shows a first version as all added', () => {
    expect(diffRuleVersions(null, base).filter(l => l.kind !== 'added').every(l => l.text === '')).toBe(true);
  });
});
