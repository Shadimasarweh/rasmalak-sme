import { orgIdFrom, smeRoute, uuidParam } from '@/sme/api/route';
import { getMatchOptions } from '@/sme/reconciliation/server/read';

export const GET = smeRoute<unknown, { id: string }>(async ({ request, db, params }) => ({
  body: await getMatchOptions(db, orgIdFrom(request), uuidParam(params.id)),
}));
