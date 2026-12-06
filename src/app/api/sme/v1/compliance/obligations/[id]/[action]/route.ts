import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError } from '@/sme/api/errors';
import { completeObligationBody, confirmObligationBody, dismissObligationBody } from '@/sme/compliance/api/schemas';

// Confirming a date, marking done (the owner's record, never a filing) and dismissing.
export const POST = smeRoute<unknown, { id: string; action: string }>(async ({ request, db, params, correlationId }) => {
  const org = orgIdFrom(request);
  const id = uuidParam(params.id);
  const key = idempotencyKeyFrom(request);
  const common = { p_org: org, p_obligation: id, p_correlation_id: correlationId, p_idem: key };
  switch (params.action) {
    case 'confirm': return { body: await callRpc(db, 'sme_confirm_obligation', { ...common, p_input: await parseBody(request, confirmObligationBody) }) };
    case 'complete': return { body: await callRpc(db, 'sme_complete_obligation', { ...common, p_input: await parseBody(request, completeObligationBody) }) };
    case 'dismiss': {
      const { reason } = await parseBody(request, dismissObligationBody);
      return { body: await callRpc(db, 'sme_dismiss_obligation', { ...common, p_reason: reason }) };
    }
    default: throw new SmeError('NOT_FOUND', { field: 'action' });
  }
});
