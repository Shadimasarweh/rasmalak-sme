import { callRpc, parseBody, smeRoute } from '@/sme/api/route';
import { sourceBody } from '@/sme/compliance/api/schemas';

// A new source starts unreviewed; a legal reviewer checks it before any rule may cite it in force.
export const POST = smeRoute(async ({ request, db }) => {
  const input = await parseBody(request, sourceBody);
  const id = await callRpc<string>(db, 'legal_source_create', { p_source: input });
  return { status: 201, body: { id } };
});
