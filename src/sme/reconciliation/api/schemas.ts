import { z } from 'zod';
import { NO_MATCH_REASONS } from '../domain/reconciliation';

const text = (max: number) => z.string().trim().max(max);

export const noMatchInput = z.object({
  reason_code: z.enum(NO_MATCH_REASONS),
  note: text(500).optional(),
}).refine(v => v.reason_code !== 'other' || !!v.note, { path: ['note'], message: 'required' });

export const withdrawNoMatchInput = z.object({ reason: text(500).min(1) });

export const reconciliationSummaryQuery = z.object({
  account: z.uuid().optional(),
  batch: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
