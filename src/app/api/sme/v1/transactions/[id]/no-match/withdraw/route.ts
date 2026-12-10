import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { withdrawNoMatchInput } from '@/sme/reconciliation/api/schemas';

export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, correlationId, params }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const { reason } = await parseBody(request, withdrawNoMatchInput);
  const body = await callRpc(db, 'sme_withdraw_no_match', {
    p_org: org, p_tx: uuidParam(params.id), p_reason: reason, p_correlation_id: correlationId, p_idem: key,
  });
  return { status: 201, body };
});
