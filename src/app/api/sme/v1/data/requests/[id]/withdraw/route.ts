import { callRpc, idempotencyKeyFrom, uuidParam, smeRoute } from '@/sme/api/route';
import type { DataRequest } from '@/sme/privacy/api/schemas';

// Withdrawing changes one row from on hold to withdrawn; repeating it is refused, so a retry is safe.
export const POST = smeRoute<DataRequest, { id: string }>(async ({ request, db, correlationId, params }) => {
  idempotencyKeyFrom(request);
  const row = await callRpc<DataRequest>(db, 'sme_data_request_withdraw', { p_request: uuidParam(params.id), p_correlation_id: correlationId });
  return { body: row };
});
