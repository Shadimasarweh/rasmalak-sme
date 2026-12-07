import { z } from 'zod';

// Checklist items and the calendar (W3b-06, CMP-02, CMP-04). The reviewer's template mirrors
// sme_obligation_template_valid() in the obligations migration; the database computes the dates.

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const obligationTemplateSchema = z.object({
  title_en: z.string().trim().min(2).max(200),
  title_ar: z.string().trim().min(2).max(200),
  priority: z.enum(['high', 'normal', 'low']),
  schedule: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('annual'), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31) }).strict(),
    z.object({ kind: z.literal('monthly'), day: z.number().int().min(1).max(28) }).strict(),
    z.object({ kind: z.literal('once'), date: isoDate }).strict(),
  ]),
}).strict();
export type ObligationTemplate = z.infer<typeof obligationTemplateSchema>;

export const OBLIGATION_STATUSES = ['needs_confirmation', 'scheduled', 'completed', 'dismissed', 'superseded'] as const;
export type ObligationStatus = (typeof OBLIGATION_STATUSES)[number];
export type DueBasis = 'verified_rule' | 'owner_entered' | 'estimated';
export type Priority = 'high' | 'normal' | 'low';

export interface ObligationRow {
  id: string;
  source: 'rule' | 'owner';
  title_custom: string | null;
  params: { title_en?: string; title_ar?: string; topic?: string; regulator_en?: string | null; regulator_ar?: string | null };
  priority: Priority;
  due_date: string | null;
  rule_due_date: string | null;
  due_basis: DueBasis | null;
  status: ObligationStatus;
  reminder_offsets_days: number[];
  completed_at: string | null;
  completion_note: string | null;
  dismissed_reason: string | null;
  created_at: string;
}

/** Reminders go out only for confirmed items dated by a reviewed rule or by the owner. */
export function remindsFor(o: Pick<ObligationRow, 'status' | 'due_basis'>): boolean {
  return o.status === 'scheduled' && (o.due_basis === 'verified_rule' || o.due_basis === 'owner_entered');
}

const PRIORITY_ORDER: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
const OPEN = new Set<ObligationStatus>(['needs_confirmation', 'scheduled']);

export function isOpen(o: Pick<ObligationRow, 'status'>): boolean {
  return OPEN.has(o.status);
}

/**
 * CMP-02 groups: by the authority behind the rule (the owner's own items together, last), then by
 * priority; within a priority, the soonest date first and undated items after the dated ones.
 */
export function groupByRegulator<T extends ObligationRow>(items: T[], ownKey = ''): Array<{ key: string; regulator_en: string | null; regulator_ar: string | null; items: T[] }> {
  const groups = new Map<string, { key: string; regulator_en: string | null; regulator_ar: string | null; items: T[] }>();
  for (const o of items) {
    const key = o.source === 'owner' ? ownKey : o.params.regulator_en ?? o.params.regulator_ar ?? ownKey;
    if (!groups.has(key)) groups.set(key, { key, regulator_en: o.source === 'owner' ? null : o.params.regulator_en ?? null, regulator_ar: o.source === 'owner' ? null : o.params.regulator_ar ?? null, items: [] });
    groups.get(key)!.items.push(o);
  }
  for (const g of groups.values()) {
    g.items.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]
      || (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99'));
  }
  return [...groups.values()].sort((a, b) => (a.key === ownKey ? 1 : 0) - (b.key === ownKey ? 1 : 0) || a.key.localeCompare(b.key));
}

// ── CMP-04 calendar ──────────────────────────────────────────

/** The weeks of a month for a calendar grid: ISO dates, null for days outside the month. */
export function monthGrid(year: number, month: number, weekStart: number): Array<Array<string | null>> {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() - weekStart + 7) % 7;
  const cells: Array<string | null> = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(new Date(Date.UTC(year, month - 1, d)).toISOString().slice(0, 10));
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

export function shiftMonth(year: number, month: number, by: number): { year: number; month: number } {
  const i = year * 12 + (month - 1) + by;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
}
