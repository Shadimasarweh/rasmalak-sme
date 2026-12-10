import type { MatchCandidate, NoMatchReason, RankedCandidate, ReconciliationStatus } from './domain/reconciliation';

/** Each listed transaction's match state (sme_transactions_page → reconciliation). */
export interface TransactionReconciliation {
  status: ReconciliationStatus | null;
  matched_minor: string | null;
  mark: { id: string; reason_code: NoMatchReason; note: string | null; marked_by: string; marked_at: string } | null;
}

export interface ReconciliationSummary {
  counts: Record<ReconciliationStatus | 'total' | 'hidden', number>;
  outstanding: Array<{ currency: string; direction: 'in' | 'out'; count: number; open_minor: string }>;
  as_of: string;
}

export interface CurrentMatch { kind: 'invoice' | 'bill'; id: string; reference: string | null; matched_minor: string }

export interface MatchOptions {
  transaction_id: string;
  direction: 'in' | 'out';
  currency: string;
  value_date: string;
  status: ReconciliationStatus | null;
  amount_minor: string;
  matched_minor: string | null;
  unmatched_minor: string | null;
  counterparty_company_id: string | null;
  counterparty_contact_id: string | null;
  matches: CurrentMatch[];
  candidates: Array<Omit<RankedCandidate, 'suggestedMinor'> & { suggested_minor: string }>;
  ranking_version: string;
}

export type { MatchCandidate };
