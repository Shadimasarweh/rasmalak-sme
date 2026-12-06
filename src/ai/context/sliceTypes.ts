/**
 * Evidence: what a prompt may state. Ported from consumer main @720f174 (context slices of a
 * personal financial context) and replaced by evidence the SME assistant's tools return
 * (playbook W3b-07 step 3). The answer cites evidence by id; every number it states must be in
 * one of these items (R15).
 */

export type EvidenceKind =
  | 'financial_summary'
  | 'receivables'
  | 'payables'
  | 'transactions'
  | 'calculation'
  | 'forecast'
  | 'profile_facts'
  | 'legal_source'
  | 'lesson'
  | 'document';

export type EvidenceValue = string | number | boolean | null;

export interface EvidenceItem {
  /** Stable within one answer and cited by it, e.g. "receivables:open". */
  id: string;
  kind: EvidenceKind;
  label: string;
  values: Record<string, EvidenceValue | EvidenceValue[]>;
  /** When the figures were true (ISO date or time); null for timeless items. */
  as_of: string | null;
  /** Where a person can check it: an app path or an official URL. */
  source_ref: string | null;
}
