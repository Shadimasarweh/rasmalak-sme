import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { rejectDocumentInput } from '@/sme/documents/api/schemas';

export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, correlationId, params }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, rejectDocumentInput);
  const body = await callRpc(db, 'sme_document_reject', {
    p_org: org, p_document: uuidParam(params.id), p_reason: input.reason ?? null, p_correlation_id: correlationId, p_idem: key,
  });
  return { body };
});
