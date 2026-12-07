import { callRpc, parseBody, smeRoute } from '@/sme/api/route';
import { createVersionBody } from '@/sme/compliance/api/schemas';
import { checkParams } from '@/sme/compliance/server/staff';

// A new draft version of a topic. Roles, sources and dates are enforced in the database.
export const POST = smeRoute(async ({ request, db }) => {
  const { topic_code, draft } = await parseBody(request, createVersionBody);
  checkParams(topic_code, draft);
  return { status: 201, body: await callRpc(db, 'rule_version_save_draft', { p_topic_code: topic_code, p_version: null, p_draft: draft }) };
});
