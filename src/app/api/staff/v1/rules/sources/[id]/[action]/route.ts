import { callRpc, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError } from '@/sme/api/errors';
import { approveSourceBody, archiveSourceBody } from '@/sme/compliance/api/schemas';

export const POST = smeRoute<unknown, { id: string; action: string }>(async ({ request, db, params }) => {
  const id = uuidParam(params.id);
  switch (params.action) {
    case 'approve': {
      const { content_hash } = await parseBody(request, approveSourceBody);
      return { body: await callRpc(db, 'legal_source_approve', { p_source: id, p_content_hash: content_hash ?? null }) };
    }
    case 'archive': {
      const { superseded_by } = await parseBody(request, archiveSourceBody);
      return { body: await callRpc(db, 'legal_source_archive', { p_source: id, p_superseded_by: superseded_by ?? null }) };
    }
    default: throw new SmeError('NOT_FOUND', { field: 'action' });
  }
});
