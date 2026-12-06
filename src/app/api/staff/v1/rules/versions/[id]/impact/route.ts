import { z } from 'zod';
import { callRpc, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { factSet } from '@/sme/compliance/server/applicability';
import { impactOf } from '@/sme/compliance/domain/plan';

const inputs = z.object({ current_applicability: z.unknown().nullable(), fact_sets: z.array(factSet) });

// CMP-05 impacted audience: counts only. The answer sets carry no organization and never leave the server.
export const GET = smeRoute<unknown, { id: string }>(async ({ db, params }) => {
  const id = uuidParam(params.id);
  const data = inputs.parse(await callRpc<unknown>(db, 'rule_impact_inputs', { p_version: id }));
  const { data: version, error } = await db.from('legal_rule_versions').select('applicability').eq('id', id).maybeSingle();
  if (error) throw fromDbError(error);
  if (!version) throw new SmeError('NOT_FOUND', { field: 'id' });
  return { body: impactOf(version.applicability, data.current_applicability ?? null, data.fact_sets) };
});
