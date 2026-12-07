/**
 * The pilot KPIs (Wave 4, blueprint §13) as `sme_pilot_kpis` returns them. Every figure is a
 * count or a percentage. A figure that fewer than `min_businesses` businesses stand behind
 * arrives as 'too_few', with no number at all.
 */
export const PILOT_KPI_VERSION = 'pilot-kpi-v1-proposed';

export type Share =
  | { status: 'measured'; part: number; whole: number; businesses: number; percent: number }
  | { status: 'too_few' }
  | { status: 'no_data' };

export type PerHundred =
  | { status: 'measured'; count: number; businesses: number; per_100: number }
  | { status: 'too_few' }
  | { status: 'no_data' };

export type ForecastCheck = { weeks: number } & (
  | { status: 'measured'; checks: number; businesses: number; median_error_percent: number; within_10_percent: number }
  | { status: 'too_few' }
  | { status: 'no_data' }
);

export interface PilotKpis {
  version: string;
  from: string;
  to: string;
  as_of: string;
  min_businesses: number;
  businesses: number;
  active: number;
  activation: Share & { profile: Share; first_data: Share; too_recent: number };
  data_trust: Share & { source: Share; category: Share; recent: Share; reconciliation: { status: 'not_measured' } };
  useful_action: Share;
  forecast_reliability: ForecastCheck[];
  ai_grounded: { all: Share; numeric: Share; regulatory: Share; review: { status: 'review_needed' } };
  retention: { all: Share; weeks: Array<Share & { week_start: string }> };
  compliance_accuracy: { status: 'review_needed'; evaluations: number };
  support_burden: { import_failures: PerHundred; document_failures: PerHundred; open_data_issues: PerHundred };
}

export const PERIOD_DAYS = { '4w': 28, '13w': 91, '52w': 364 } as const;
export type PeriodPreset = keyof typeof PERIOD_DAYS;

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The preset's days up to and including today (Jordan dates). */
export function periodRange(preset: PeriodPreset, today: string): { from: string; to: string } {
  return { from: addDays(today, 1 - PERIOD_DAYS[preset]), to: today };
}

/** The headline figure of each KPI that can be measured automatically. */
export function headlines(k: PilotKpis): Array<Share | PerHundred | ForecastCheck> {
  return [
    k.activation, k.data_trust, k.useful_action, ...k.forecast_reliability, k.ai_grounded.all, k.retention.all,
    k.support_burden.import_failures, k.support_burden.document_failures, k.support_burden.open_data_issues,
  ];
}

/**
 * What the page says as a whole (R3): empty with no pilot business yet, partial when any
 * headline figure is hidden or has no data, validated otherwise. Compliance accuracy always waits
 * for expert review and says so on its own card.
 */
export function overallState(k: PilotKpis): 'empty' | 'partial' | 'validated' {
  if (k.businesses === 0) return 'empty';
  return headlines(k).some(h => h.status !== 'measured') ? 'partial' : 'validated';
}

/** The page's figures are worked out when asked for; after this long, refresh before relying on them. */
export const STALE_AFTER_MS = 30 * 60 * 1000;

export function isStale(asOf: string, now: number): boolean {
  return now - Date.parse(asOf) > STALE_AFTER_MS;
}
