import { callRpc, parseQuery, smeRoute } from '@/sme/api/route';
import { pilotQuery } from '@/sme/pilot/api/schemas';
import type { PilotKpis } from '@/sme/pilot/domain/kpis';

// Pilot KPIs (Wave 4, blueprint §13) for platform staff. The database refuses anyone else and
// returns counts and percentages only.
export const GET = smeRoute(async ({ request, db }) => {
  const q = parseQuery(request, pilotQuery);
  const kpis = await callRpc<PilotKpis>(db, 'sme_pilot_kpis', { p_from: q.from, p_to: q.to });
  return { body: { kpis } };
});
