import { callRpc, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { itemLinksBody } from '@/sme/content/api/schemas';

// W3b-03: a lesson's competency tags and calculators. Absolute values, so a repeat changes nothing.
export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, params }) => {
  const id = uuidParam(params.id);
  const links = await parseBody(request, itemLinksBody);
  await callRpc(db, 'content_update_item_links', { p_item: id, p_links: links });
  return { body: { id } };
});
