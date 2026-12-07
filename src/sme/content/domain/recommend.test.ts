import { describe, expect, it } from 'vitest';
import { RECOMMEND_VERSION, recommendLessons, type LessonInput, type RecommendInput } from './recommend';

const lesson = (slug: string, over: Partial<LessonInput> = {}): LessonInput => ({
  itemId: `item-${slug}`, slug, level: 'beginner', competencyTags: [], segments: [], legalForms: [], ...over,
});

const base = (over: Partial<RecommendInput> = {}): RecommendInput => ({
  actions: [],
  profile: { sector: null, legalForm: null },
  lessons: [
    lesson('collections-basics', { competencyTags: ['collections'] }),
    lesson('cash-planning', { competencyTags: ['cash_planning'], level: 'intermediate' }),
    lesson('bookkeeping-habits', { competencyTags: ['bookkeeping'] }),
  ],
  progress: [],
  evidence: 'A',
  ...over,
});

describe('recommendLessons', () => {
  it('puts the lesson for an open late-receivable action first and says why', () => {
    const r = recommendLessons(base({ actions: [{ id: 'act-1', ruleCode: 'receivable_overdue', severity: 'warning', competencyTags: ['collections'] }] }));
    expect(r.version).toBe(RECOMMEND_VERSION);
    expect(r.items[0]).toMatchObject({ slug: 'collections-basics', actionIds: ['act-1'] });
    expect(r.items[0].reasons[0]).toEqual({ key: 'open_action', ruleCodes: ['receivable_overdue'] });
    expect(r.byAction).toEqual({ 'act-1': 'collections-basics' });
  });

  it('ranks a lesson for a critical action above one for a warning', () => {
    const r = recommendLessons(base({
      actions: [
        { id: 'a-warn', ruleCode: 'receivable_overdue', severity: 'warning', competencyTags: ['collections'] },
        { id: 'a-crit', ruleCode: 'forecast_shortfall', severity: 'critical', competencyTags: ['cash_planning'] },
      ],
    }));
    expect(r.items.map(i => i.slug).slice(0, 2)).toEqual(['cash-planning', 'collections-basics']);
  });

  it('adds up several actions behind one lesson, up to a cap', () => {
    const actions = Array.from({ length: 5 }, (_, n) => ({ id: `a${n}`, ruleCode: 'receivable_overdue', severity: 'critical' as const, competencyTags: ['collections'] }));
    const r = recommendLessons(base({ actions }));
    expect(r.items[0].score).toBe(60);
    expect(r.items[0].actionIds).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    expect(r.items[0].reasons[0].ruleCodes).toEqual(['receivable_overdue']);
  });

  it('leaves out completed lessons and lifts one that was started', () => {
    const r = recommendLessons(base({
      progress: [{ itemId: 'item-collections-basics', completed: true }, { itemId: 'item-bookkeeping-habits', completed: false }],
    }));
    expect(r.items.map(i => i.slug)).toEqual(['bookkeeping-habits']);
    expect(r.items[0].reasons).toEqual([{ key: 'in_progress' }]);
  });

  it('suggests only beginner lessons when nothing points anywhere', () => {
    const r = recommendLessons(base());
    expect(r.items.map(i => i.slug)).toEqual(['bookkeeping-habits', 'collections-basics']);
    expect(r.items.every(i => i.reasons[0].key === 'starter')).toBe(true);
  });

  it('matches the profile and leaves out lessons written for another legal form or sector', () => {
    const r = recommendLessons(base({
      profile: { sector: 'retail', legalForm: 'llc' },
      lessons: [
        lesson('llc-lesson', { legalForms: ['llc'] }),
        lesson('sole-lesson', { legalForms: ['sole_establishment'] }),
        lesson('retail-lesson', { segments: ['retail'], level: 'advanced' }),
        lesson('services-lesson', { segments: ['professional_services'] }),
      ],
    }));
    expect(r.items.map(i => i.slug).sort()).toEqual(['llc-lesson', 'retail-lesson']);
    expect(r.items.find(i => i.slug === 'llc-lesson')?.reasons).toEqual([{ key: 'matches_legal_form' }]);
    expect(r.items.find(i => i.slug === 'retail-lesson')?.reasons).toEqual([{ key: 'matches_sector' }]);
  });

  it('keeps targeted lessons when the profile does not say', () => {
    const r = recommendLessons(base({ lessons: [lesson('llc-lesson', { legalForms: ['llc'] })] }));
    expect(r.items.map(i => i.slug)).toEqual(['llc-lesson']);
  });

  it('lowers confidence on weak evidence and says so', () => {
    for (const evidence of ['C', 'insufficient'] as const) {
      const r = recommendLessons(base({ evidence }));
      expect(r).toMatchObject({ confidence: 'low', confidenceReason: 'weak_evidence' });
    }
    for (const evidence of ['A', 'B', null] as const) {
      expect(recommendLessons(base({ evidence })).confidence).toBe('normal');
    }
  });

  it('maps every action to its best lesson even past the limit', () => {
    const r = recommendLessons(base({
      limit: 1,
      actions: [
        { id: 'a-crit', ruleCode: 'forecast_shortfall', severity: 'critical', competencyTags: ['cash_planning'] },
        { id: 'a-info', ruleCode: 'uncategorized_backlog', severity: 'info', competencyTags: ['bookkeeping'] },
      ],
    }));
    expect(r.items.map(i => i.slug)).toEqual(['cash-planning']);
    expect(r.byAction).toEqual({ 'a-crit': 'cash-planning', 'a-info': 'bookkeeping-habits' });
  });

  it('breaks ties by level, then slug, so the order never wobbles', () => {
    const r = recommendLessons(base({
      lessons: [lesson('b-lesson', { competencyTags: ['x'], level: 'intermediate' }), lesson('c-lesson', { competencyTags: ['x'] }), lesson('a-lesson', { competencyTags: ['x'] })],
      actions: [{ id: 'a', ruleCode: 'cost_spike', severity: 'info', competencyTags: ['x'] }],
    }));
    expect(r.items.map(i => i.slug)).toEqual(['a-lesson', 'c-lesson', 'b-lesson']);
  });
});
