// F1.03 reconciliation: the statuses the database derives (sme_reconciliation_status) and the
// ranking of invoices or bills offered for a transaction. Pure: no I/O.

export const RECONCILIATION_STATUSES = ['unmatched', 'partly_matched', 'matched', 'no_match_needed', 'not_applicable'] as const;
export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

/** List filters: a status, or "outstanding" for what still needs matching. */
export const RECONCILIATION_FILTERS = ['outstanding', ...RECONCILIATION_STATUSES] as const;
export type ReconciliationFilter = (typeof RECONCILIATION_FILTERS)[number];

export const NO_MATCH_REASONS = ['no_document', 'bank_charge', 'payroll', 'owner_or_loan', 'refund', 'other'] as const;
export type NoMatchReason = (typeof NO_MATCH_REASONS)[number];

/** Null means the caller cannot read the register this transaction would match against. */
export function isOutstanding(status: ReconciliationStatus | null): boolean {
  return status === 'unmatched' || status === 'partly_matched';
}

/** A receipt or payment that still has an amount left to match, or a mark that could be replaced by a match. */
export function canMatch(status: ReconciliationStatus | null): boolean {
  return isOutstanding(status) || status === 'no_match_needed';
}

export function canMarkNoMatch(status: ReconciliationStatus | null): boolean {
  return isOutstanding(status);
}

export interface MatchCandidate {
  id: string;
  kind: 'invoice' | 'bill';
  reference: string | null;
  company_id: string | null;
  contact_id: string | null;
  party_name: string | null;
  issue_date: string;
  due_date: string;
  total_minor: string;
  outstanding_minor: string;
  derived_status: string;
}

export interface RankContext {
  /** What is left to match on the transaction, in minor units. */
  unmatchedMinor: bigint;
  counterpartyCompanyId: string | null;
  counterpartyContactId: string | null;
}

export interface RankedCandidate {
  candidate: MatchCandidate;
  exactAmount: boolean;
  sameParty: boolean;
  /** The amount to propose: the smaller of what is left on each side. */
  suggestedMinor: bigint;
}

export const RANKING_VERSION = 'match-rank-1';

/**
 * Most likely first: the outstanding equals what is left on the transaction, then the same
 * customer or supplier as the transaction's counterparty, then the earliest due date. Ties keep
 * the database order (due date, then reference).
 */
export function rankCandidates(candidates: readonly MatchCandidate[], ctx: RankContext): RankedCandidate[] {
  const ranked = candidates.map((candidate, index) => {
    const outstanding = BigInt(candidate.outstanding_minor);
    const exactAmount = outstanding === ctx.unmatchedMinor;
    const sameParty =
      (ctx.counterpartyCompanyId !== null && candidate.company_id === ctx.counterpartyCompanyId) ||
      (ctx.counterpartyContactId !== null && candidate.contact_id === ctx.counterpartyContactId);
    const suggestedMinor = outstanding < ctx.unmatchedMinor ? outstanding : ctx.unmatchedMinor;
    return { candidate, exactAmount, sameParty, suggestedMinor, index };
  });
  ranked.sort((a, b) =>
    Number(b.exactAmount) - Number(a.exactAmount)
    || Number(b.sameParty) - Number(a.sameParty)
    || (a.candidate.due_date < b.candidate.due_date ? -1 : a.candidate.due_date > b.candidate.due_date ? 1 : 0)
    || a.index - b.index);
  return ranked.map(({ candidate, exactAmount, sameParty, suggestedMinor }) => ({ candidate, exactAmount, sameParty, suggestedMinor }));
}

/** A match amount is positive and fits both what is left on the transaction and what the record still owes. */
export function validMatchAmount(amountMinor: bigint | null, unmatchedMinor: bigint, outstandingMinor: bigint): boolean {
  return amountMinor !== null && amountMinor > 0n && amountMinor <= unmatchedMinor && amountMinor <= outstandingMinor;
}
