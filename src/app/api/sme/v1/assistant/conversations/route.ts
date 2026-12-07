import { orgIdFrom, smeRoute } from '@/sme/api/route';
import { fromDbError } from '@/sme/api/errors';

// The signed-in user's own conversations in this organization (RLS: nobody else's).
export const GET = smeRoute(async ({ request, db }) => {
  const org = orgIdFrom(request);
  const { data, error } = await db.from('ai_conversations').select('id, title, updated_at').eq('org_id', org).order('updated_at', { ascending: false }).limit(50);
  if (error) throw fromDbError(error);
  return { body: { conversations: data ?? [] } };
});
