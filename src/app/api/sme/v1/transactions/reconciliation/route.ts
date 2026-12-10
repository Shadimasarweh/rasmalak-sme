import { orgIdFrom, parseQuery, smeRoute } from '@/sme/api/route';
import { reconciliationSummaryQuery } from '@/sme/reconciliation/api/schemas';
import { getReconciliationSummary } from '@/sme/reconciliation/server/read';

export const GET = smeRoute(async ({ request, db }) => ({
  body: await getReconciliationSummary(db, orgIdFrom(request), parseQuery(request, reconciliationSummaryQuery)),
}));
