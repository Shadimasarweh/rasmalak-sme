import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import { fromDbError } from '@/sme/api/errors';
import { RANKING_VERSION, rankCandidates, type MatchCandidate } from '../domain/reconciliation';
import type { reconciliationSummaryQuery } from '../api/schemas';
import type { MatchOptions, ReconciliationSummary } from '../types';

export async function getReconciliationSummary(
  db: SupabaseClient, orgId: string, query: z.infer<typeof reconciliationSummaryQuery>,
): Promise<ReconciliationSummary> {
  const filter = { account_id: query.account, import_batch_id: query.batch, from: query.from, to: query.to };
  const { data, error } = await db.rpc('sme_reconciliation_summary', { p_org: orgId, p_filter: filter });
  if (error) throw fromDbError(error);
  return data as ReconciliationSummary;
}

type RawOptions = Omit<MatchOptions, 'candidates' | 'ranking_version'> & { candidates: MatchCandidate[] };

/** Invoices or bills the transaction could be matched to, most likely first. */
export async function getMatchOptions(db: SupabaseClient, orgId: string, transactionId: string): Promise<MatchOptions> {
  const { data, error } = await db.rpc('sme_match_candidates', { p_org: orgId, p_tx: transactionId });
  if (error) throw fromDbError(error);
  const raw = data as RawOptions;
  const ranked = raw.unmatched_minor === null ? [] : rankCandidates(raw.candidates, {
    unmatchedMinor: BigInt(raw.unmatched_minor),
    counterpartyCompanyId: raw.counterparty_company_id,
    counterpartyContactId: raw.counterparty_contact_id,
  });
  return {
    ...raw,
    candidates: ranked.map(r => ({ candidate: r.candidate, exactAmount: r.exactAmount, sameParty: r.sameParty, suggested_minor: r.suggestedMinor.toString() })),
    ranking_version: RANKING_VERSION,
  };
}
