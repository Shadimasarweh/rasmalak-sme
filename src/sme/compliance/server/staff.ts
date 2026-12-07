import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { paramsSchema } from '../ruleParams';
import type { RuleDraft } from '../api/schemas';

export async function requireStaff(db: SupabaseClient): Promise<void> {
  if (!(await callRpc<boolean>(db, 'is_staff', { p_role: null }))) throw new SmeError('ACCESS_DENIED');
}

/** Parameters must be the topic's own, in its units; the database checks the same again. */
export function checkParams(topicCode: string, draft: RuleDraft): void {
  const parsed = paramsSchema(topicCode).safeParse(draft.parameters);
  if (!parsed.success) {
    throw new SmeError('VALIDATION_FAILED', { fields: parsed.error.issues.map(i => ({ path: ['parameters', ...i.path].join('.'), code: i.code })) });
  }
}

export async function topicCodeOfVersion(db: SupabaseClient, versionId: string): Promise<string> {
  const { data, error } = await db.from('legal_rule_versions').select('legal_topics(code)').eq('id', versionId).maybeSingle();
  if (error) throw fromDbError(error);
  const topic = data?.legal_topics as unknown as { code: string } | null | undefined;
  if (!topic) throw new SmeError('NOT_FOUND', { field: 'version' });
  return topic.code;
}
