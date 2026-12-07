import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { fromDbError } from '@/sme/api/errors';
import type { Severity } from '../domain/types';

export interface OpenActionTags { id: string; rule_code: string; severity: Severity; competency_tags: string[] }

/** Open actions the reader may see (RLS applies each action's required permission), for matching lessons. */
export async function listOpenActionTags(db: SupabaseClient, org: string): Promise<OpenActionTags[]> {
  const { data, error } = await db.from('sme_actions')
    .select('id, rule_code, severity, competency_tags')
    .eq('org_id', org).eq('status', 'open').limit(200);
  if (error) throw fromDbError(error);
  return (data ?? []) as OpenActionTags[];
}
