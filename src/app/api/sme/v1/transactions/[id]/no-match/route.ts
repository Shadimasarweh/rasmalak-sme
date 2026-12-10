import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { noMatchInput } from '@/sme/reconciliation/api/schemas';

// Marks a transaction as needing no invoice or bill. Matching itself goes through
// POST invoices/{id}/allocations and bills/{id}/allocations.
export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, correlationId, params }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, noMatchInput);
  const body = await callRpc(db, 'sme_mark_no_match_needed', {
    p_org: org, p_tx: uuidParam(params.id), p_mark: input, p_correlation_id: correlationId, p_idem: key,
  });
  return { status: 201, body };
});
