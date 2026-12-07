import { smeRoute } from '@/sme/api/route';
import { listTopics } from '@/sme/compliance/server/topics';

// CMP-03 index. RLS returns topics only to members who may read compliance guidance.
export const GET = smeRoute(async ({ db }) => ({ body: await listTopics(db) }));
