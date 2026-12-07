import { orgIdFrom, smeRoute } from '@/sme/api/route';
import { getApplicability } from '@/sme/compliance/server/applicability';
import { runOutboxSoon } from '@/sme/events/server/runSoon';

// CMP-01: live results from the owner's answers. An answer given on the page reaches the outbox as
// BusinessProfileUpdated; running it after this response records the new result and its action.
export const GET = smeRoute(async ({ request, db }) => {
  const body = await getApplicability(db, orgIdFrom(request));
  runOutboxSoon();
  return { body };
});
