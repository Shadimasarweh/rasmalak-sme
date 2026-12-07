import { idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute } from '@/sme/api/route';
import { messageBody } from '@/sme/assistant/api/schemas';
import { answerTurn } from '@/sme/assistant/server/answer';

// AI-01: one question, one validated answer. Permission, consent and rate limits are checked in
// the database before any tool or model runs; the answer is never streamed (W3b-07 step 7).
export const POST = smeRoute(async ({ request, db, correlationId }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, messageBody);
  return {
    body: await answerTurn({
      db, org, locale: input.locale, message: input.message, conversationId: input.conversation_id ?? null, correlationId, idem: key,
      documentId: input.document_id ?? null,
    }),
  };
});
