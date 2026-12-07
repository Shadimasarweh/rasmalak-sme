import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { fromDbError } from '@/sme/api/errors';
import { assessDataQuality, type DataQualityResult } from '../domain/dataQuality';

/** The organization's data-quality grade (W2-07) as other modules need it. */
export async function loadDataQuality(db: SupabaseClient, org: string, today: string): Promise<DataQualityResult> {
  const { data, error } = await db.rpc('sme_data_quality_inputs', { p_org: org });
  if (error) throw fromDbError(error);
  const d = data as { accounts: Array<{ account_id: string; first_date: string | null; last_date: string | null; last_import_date: string | null }>; transaction_count: number; categorized_count: number; unresolved_import_rows: number };
  return assessDataQuality({
    today,
    accounts: d.accounts.map(a => ({ accountId: a.account_id, firstDate: a.first_date, lastDate: a.last_date, lastImportDate: a.last_import_date })),
    transactionCount: d.transaction_count, categorizedCount: d.categorized_count, unresolvedImportRows: d.unresolved_import_rows,
  });
}
