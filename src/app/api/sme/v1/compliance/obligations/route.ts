import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute } from '@/sme/api/route';
import { ownerObligationBody } from '@/sme/compliance/api/schemas';
import { listObligations } from '@/sme/compliance/server/obligations';

// CMP-02 and CMP-04: the checklist and calendar read the same items.
export const GET = smeRoute(async ({ request, db }) => ({ body: await listObligations(db, orgIdFrom(request)) }));

// An item of the owner's own: their date, or an estimate that never reminds anyone.
export const POST = smeRoute(async ({ request, db, correlationId }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, ownerObligationBody);
  return { status: 201, body: await callRpc(db, 'sme_create_owner_obligation', { p_org: org, p_input: input, p_correlation_id: correlationId, p_idem: key }) };
});
