import { describe, expect, it } from 'vitest';
import { headlines, isStale, overallState, periodRange, type PilotKpis, type Share } from './kpis';

const measured = (percent: number): Share => ({ status: 'measured', part: 1, whole: 2, businesses: 5, percent });
const perHundred = { status: 'measured', count: 1, businesses: 6, per_100: 16.7 } as const;

const kpis = (over: Partial<PilotKpis> = {}): PilotKpis => ({
  version: 'pilot-kpi-v1-proposed', from: '2026-11-10', to: '2026-12-07', as_of: '2026-12-07T10:00:00Z', min_businesses: 5,
  businesses: 7, active: 6,
  activation: { ...measured(50), profile: measured(80), first_data: measured(60), too_recent: 1 },
  data_trust: { ...measured(30), source: measured(50), category: measured(60), recent: measured(70), reconciliation: { status: 'not_measured' } },
  useful_action: measured(50),
  forecast_reliability: [1, 4, 13].map(weeks => ({ weeks, status: 'measured', checks: 5, businesses: 5, median_error_percent: 9.1, within_10_percent: 60 })),
  ai_grounded: { all: measured(60), numeric: { status: 'too_few' }, regulatory: { status: 'too_few' }, review: { status: 'review_needed' } },
  retention: { all: measured(50), weeks: [] },
  compliance_accuracy: { status: 'review_needed', evaluations: 0 },
  support_burden: { import_failures: perHundred, document_failures: perHundred, open_data_issues: perHundred },
  ...over,
});

describe('periodRange', () => {
  it('ends today and counts today as one of the days', () => {
    expect(periodRange('4w', '2026-12-07')).toEqual({ from: '2026-11-10', to: '2026-12-07' });
    expect(periodRange('13w', '2026-12-07')).toEqual({ from: '2026-09-08', to: '2026-12-07' });
  });

  it('crosses a year end', () => {
    expect(periodRange('4w', '2027-01-10')).toEqual({ from: '2026-12-14', to: '2027-01-10' });
  });
});

describe('overallState', () => {
  it('is validated when every headline figure is measured, whatever the sub-measures say', () => {
    expect(overallState(kpis())).toBe('validated');
  });

  it('is partial when any headline figure is hidden or has no data', () => {
    expect(overallState(kpis({ useful_action: { status: 'too_few' } }))).toBe('partial');
    expect(overallState(kpis({ forecast_reliability: [{ weeks: 13, status: 'no_data' }] }))).toBe('partial');
  });

  it('is empty before the first pilot business', () => {
    expect(overallState(kpis({ businesses: 0 }))).toBe('empty');
  });

  it('does not count compliance accuracy, which always waits for experts', () => {
    expect(headlines(kpis())).toHaveLength(11);
  });
});

describe('isStale', () => {
  it('turns stale after half an hour', () => {
    const asOf = '2026-12-07T10:00:00Z';
    expect(isStale(asOf, Date.parse('2026-12-07T10:29:00Z'))).toBe(false);
    expect(isStale(asOf, Date.parse('2026-12-07T10:31:00Z'))).toBe(true);
  });
});
