import { orgIdFrom, parseQuery, smeRoute } from '@/sme/api/route';
import { recommendationsQuery } from '@/sme/content/api/schemas';
import { getRecommendations } from '@/sme/content/server/recommendations';

// LRN-03 and the FIN-01 card: lessons ranked for this business and reader, each with its reasons.
export const GET = smeRoute(async ({ request, db }) => {
  const org = orgIdFrom(request);
  const q = parseQuery(request, recommendationsQuery);
  return { body: await getRecommendations(db, org, q.locale, q.limit) };
});
