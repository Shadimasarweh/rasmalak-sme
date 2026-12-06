import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, smeRoute } from '@/sme/api/route';
import { fromRuleBody } from '@/sme/compliance/api/schemas';
import { evaluateTopicLive } from '@/sme/compliance/server/applicability';

// From a reviewed rule that applies now: the live evaluation is recorded with the item, and the
// database adds it only when the rule's reviewer gave a dated template.
export const POST = smeRoute(async ({ request, db, correlationId }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const { topic_code } = await parseBody(request, fromRuleBody);
  const live = await evaluateTopicLive(db, org, topic_code);
  return {
    status: 201,
    body: await callRpc(db, 'sme_create_rule_obligation', {
      p_org: org, p_rule_version: live.rule_version_id, p_evaluation: live.evaluation, p_correlation_id: correlationId, p_idem: key,
    }),
  };
});
