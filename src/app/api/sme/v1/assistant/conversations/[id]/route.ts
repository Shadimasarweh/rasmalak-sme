import { orgIdFrom, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';

// One conversation's turns as stored: redacted text and each answer's kind, assumptions and cited evidence ids.
export const GET = smeRoute<unknown, { id: string }>(async ({ request, db, params }) => {
  const org = orgIdFrom(request);
  const id = uuidParam(params.id);
  const { data: conversation, error } = await db.from('ai_conversations').select('id, title').eq('org_id', org).eq('id', id).maybeSingle();
  if (error) throw fromDbError(error);
  if (!conversation) throw new SmeError('NOT_FOUND', { field: 'id' });
  const messages = await db.from('ai_messages').select('id, role, content_redacted, payload, created_at').eq('conversation_id', id).order('created_at').limit(200);
  if (messages.error) throw fromDbError(messages.error);
  return { body: { conversation, messages: messages.data ?? [] } };
});
