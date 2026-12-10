'use client';

import { Chip, useLedgerText } from '@/sme/ledger/ui/shared';
import { isOutstanding, type ReconciliationStatus } from '../domain/reconciliation';

/** Nothing for transfers, opening balances and reversed entries, or when the caller can't see the register. */
export function ReconciliationChip({ status }: { status: ReconciliationStatus | null }) {
  const L = useLedgerText();
  if (status === null || status === 'not_applicable') return null;
  return (
    <span data-testid="reconciliation-status" data-status={status}>
      <Chip tone={isOutstanding(status) ? 'warning' : status === 'matched' ? 'neutral' : 'info'}>{L.t(`reconcile.status.${status}`)}</Chip>
    </span>
  );
}
