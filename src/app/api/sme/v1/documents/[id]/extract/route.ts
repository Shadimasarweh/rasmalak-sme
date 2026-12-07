import { callRpc, idempotencyKeyFrom, orgIdFrom, smeRoute, uuidParam } from '@/sme/api/route';
import { runOutboxSoon } from '@/sme/events/server/runSoon';

// Consent to document processing is checked in the database on every request (F5.09); the
// outbox worker reads the file and calls the model after the response is sent.
export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, correlationId, params }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const body = await callRpc(db, 'sme_document_request_extraction', {
    p_org: org, p_document: uuidParam(params.id), p_correlation_id: correlationId, p_idem: key,
  });
  runOutboxSoon();
  return { status: 202, body };
});
