import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { confirmDocumentInput } from '@/sme/documents/api/schemas';

// AI-02 confirm: the database refuses unreviewed low-confidence fields (LOW_CONFIDENCE_UNREVIEWED,
// 409) and creates a bill or invoice record only as a draft. A transaction is posted afterwards,
// by the person, through POST /transactions with document_id.
export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, correlationId, params }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, confirmDocumentInput);
  const body = await callRpc(db, 'sme_document_confirm', {
    p_org: org, p_document: uuidParam(params.id), p_review: input, p_correlation_id: correlationId, p_idem: key,
  });
  return { body };
});
