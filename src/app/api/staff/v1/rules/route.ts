import { smeRoute } from '@/sme/api/route';
import { fromDbError } from '@/sme/api/errors';
import { requireStaff } from '@/sme/compliance/server/staff';
import { SOURCE_COLUMNS } from '@/sme/compliance/server/topics';

// CMP-05 register: topics with every version, and the source register.
export const GET = smeRoute(async ({ db }) => {
  await requireStaff(db);
  const [topics, sources] = await Promise.all([
    db.from('legal_topics')
      .select('id, code, domain, title_en, title_ar, param_units, sort_order, legal_rule_versions(id, version, state, effective_from, effective_to, summary_en, summary_ar, author_id, submitted_at, approved_at, published_at, updated_at)')
      .order('sort_order').order('code'),
    db.from('legal_sources').select(`${SOURCE_COLUMNS}, reviewed_by, created_at`).order('created_at'),
  ]);
  if (topics.error) throw fromDbError(topics.error);
  if (sources.error) throw fromDbError(sources.error);
  return { body: { topics: topics.data ?? [], sources: sources.data ?? [] } };
});
