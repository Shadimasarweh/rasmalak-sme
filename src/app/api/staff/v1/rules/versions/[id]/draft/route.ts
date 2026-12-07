import { callRpc, parseBody, smeRoute, uuidParam } from '@/sme/api/route';
import { ruleDraft } from '@/sme/compliance/api/schemas';
import { checkParams, topicCodeOfVersion } from '@/sme/compliance/server/staff';

// The author replaces their own draft.
export const POST = smeRoute<unknown, { id: string }>(async ({ request, db, params }) => {
  const id = uuidParam(params.id);
  const draft = await parseBody(request, ruleDraft);
  checkParams(await topicCodeOfVersion(db, id), draft);
  return { body: await callRpc(db, 'rule_version_save_draft', { p_topic_code: null, p_version: id, p_draft: draft }) };
});
