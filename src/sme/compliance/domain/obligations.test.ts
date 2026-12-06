import { describe, expect, it } from 'vitest';
import { groupByRegulator, monthGrid, obligationTemplateSchema, remindsFor, shiftMonth, type ObligationRow } from './obligations';

const row = (over: Partial<ObligationRow>): ObligationRow => ({
  id: Math.random().toString(36), source: 'rule', title_custom: null, params: {}, priority: 'normal', due_date: null, rule_due_date: null,
  due_basis: null, status: 'scheduled', reminder_offsets_days: [7, 1], completed_at: null, completion_note: null, dismissed_reason: null,
  created_at: '2026-12-01', ...over,
});

describe('obligations', () => {
  it('accept only complete reviewer templates', () => {
    expect(obligationTemplateSchema.safeParse({ title_en: 'Filing', title_ar: 'إقرار', priority: 'high', schedule: { kind: 'annual', month: 4, day: 30 } }).success).toBe(true);
    expect(obligationTemplateSchema.safeParse({ title_en: 'Filing', title_ar: 'إقرار', priority: 'high', schedule: { kind: 'monthly', day: 30 } }).success).toBe(false);
    expect(obligationTemplateSchema.safeParse({ title_en: 'Filing', title_ar: 'إقرار', priority: 'urgent', schedule: { kind: 'once', date: '2027-01-01' } }).success).toBe(false);
  });

  it('remind only for confirmed items on a verified or owner-set date, never estimates', () => {
    expect(remindsFor({ status: 'scheduled', due_basis: 'verified_rule' })).toBe(true);
    expect(remindsFor({ status: 'scheduled', due_basis: 'owner_entered' })).toBe(true);
    expect(remindsFor({ status: 'scheduled', due_basis: 'estimated' })).toBe(false);
    expect(remindsFor({ status: 'needs_confirmation', due_basis: 'verified_rule' })).toBe(false);
  });

  it('group by authority, then priority and date, with the owner’s own items last', () => {
    const groups = groupByRegulator([
      row({ source: 'owner', title_custom: 'Mine', due_date: '2026-12-10' }),
      row({ params: { regulator_en: 'Tax Dept' }, priority: 'low', due_date: '2026-12-01' }),
      row({ params: { regulator_en: 'Tax Dept' }, priority: 'high', due_date: '2026-12-20' }),
      row({ params: { regulator_en: 'Tax Dept' }, priority: 'high', due_date: null }),
      row({ params: { regulator_en: 'Labour' }, due_date: '2026-12-05' }),
    ]);
    expect(groups.map(g => g.key)).toEqual(['Labour', 'Tax Dept', '']);
    expect(groups[1].items.map(o => [o.priority, o.due_date])).toEqual([['high', '2026-12-20'], ['high', null], ['low', '2026-12-01']]);
  });

  it('lay a month out from the business’s first day of the week', () => {
    const sundayFirst = monthGrid(2026, 12, 0);
    expect(sundayFirst[0]).toEqual([null, null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(sundayFirst.flat().filter(Boolean)).toHaveLength(31);
    expect(monthGrid(2026, 12, 6)[0][3]).toBe('2026-12-01');
    expect(monthGrid(2027, 2, 1).every(w => w.length === 7)).toBe(true);
  });

  it('move between months across years', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2027, 1, -1)).toEqual({ year: 2026, month: 12 });
  });
});
