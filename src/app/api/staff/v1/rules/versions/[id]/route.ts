import { smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { requireStaff } from '@/sme/compliance/server/staff';

// One version for review, with the published version it would follow, for the diff.
export const GET = smeRoute<unknown, { id: string }>(async ({ db, params, userId }) => {
  await requireStaff(db);
  const id = uuidParam(params.id);
  const { data: version, error } = await db.from('legal_rule_versions').select('*, legal_topics(code, domain, title_en, title_ar, param_units)').eq('id', id).maybeSingle();
  if (error) throw fromDbError(error);
  if (!version) throw new SmeError('NOT_FOUND', { field: 'id' });
  const previous = await db.from('legal_rule_versions').select('*').eq('topic_id', version.topic_id).eq('state', 'published')
    .neq('id', id).lt('effective_from', version.effective_from).order('effective_from', { ascending: false }).limit(1).maybeSingle();
  if (previous.error) throw fromDbError(previous.error);
  const roles = await db.from('platform_staff').select('roles').eq('user_id', userId).is('revoked_at', null).maybeSingle();
  if (roles.error) throw fromDbError(roles.error);
  return { body: { version, previous: previous.data ?? null, viewer: { id: userId, roles: roles.data?.roles ?? [] } } };
});
