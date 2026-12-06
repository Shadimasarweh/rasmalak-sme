import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute } from '@/sme/api/route';
import { fromDbError } from '@/sme/api/errors';
import { deletionRequestBody, type DataRequest } from '@/sme/privacy/api/schemas';

// The caller's own requests, and every request in the organization for the owner (RLS decides).
export const GET = smeRoute(async ({ request, db }) => {
  const org = orgIdFrom(request);
  const { data, error } = await db.from('sme_data_requests').select('*').eq('org_id', org).order('created_at', { ascending: false }).limit(100);
  if (error) throw fromDbError(error);
  return { body: { requests: (data ?? []) as DataRequest[] } };
});

// A deletion request: tracked and audited, then held until the retention policy exists (gate G3).
export const POST = smeRoute(async ({ request, db, correlationId }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, deletionRequestBody);
  const row = await callRpc<DataRequest>(db, 'sme_data_request_create', {
    p_org: org, p_scope: input.scope, p_note: input.note ?? null, p_correlation_id: correlationId, p_idem: key,
  });
  return { status: 201, body: row };
});
