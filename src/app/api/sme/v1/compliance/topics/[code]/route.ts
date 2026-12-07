import { smeRoute } from '@/sme/api/route';
import { getTopic } from '@/sme/compliance/server/topics';

// CMP-03: one topic's published versions (in force, scheduled and past) and the sources they cite.
export const GET = smeRoute<unknown, { code: string }>(async ({ db, params }) => ({ body: await getTopic(db, params.code) }));
