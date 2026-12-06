import { callRpc, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError } from '@/sme/api/errors';
import { approveBody, requestChangesBody, retireBody } from '@/sme/compliance/api/schemas';

// Workflow transitions. Four eyes, checked sources and dates that never rewrite the past are
// enforced in the database.
export const POST = smeRoute<unknown, { id: string; action: string }>(async ({ request, db, params }) => {
  const id = uuidParam(params.id);
  switch (params.action) {
    case 'submit': return { body: await callRpc(db, 'rule_version_submit', { p_version: id }) };
    case 'publish': return { body: await callRpc(db, 'rule_version_publish', { p_version: id }) };
    case 'approve': {
      const { note } = await parseBody(request, approveBody);
      return { body: await callRpc(db, 'rule_version_approve', { p_version: id, p_note: note ?? null }) };
    }
    case 'request-changes': {
      const { note } = await parseBody(request, requestChangesBody);
      return { body: await callRpc(db, 'rule_version_request_changes', { p_version: id, p_note: note }) };
    }
    case 'retire': {
      const { reason } = await parseBody(request, retireBody);
      return { body: await callRpc(db, 'rule_version_retire', { p_version: id, p_reason: reason }) };
    }
    default: throw new SmeError('NOT_FOUND', { field: 'action' });
  }
});
