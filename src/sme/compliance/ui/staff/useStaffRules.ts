'use client';

import { useCallback, useEffect, useState } from 'react';
import { smeApi, type SmeApiError } from '@/sme/api/client';
import type { LegalSource, RuleState } from '../../api/schemas';

export interface StaffVersionRow {
  id: string; version: number; state: RuleState; effective_from: string; effective_to: string | null;
  summary_en: string; summary_ar: string; author_id: string; submitted_at: string | null; approved_at: string | null; published_at: string | null; updated_at: string;
}
export interface StaffTopic {
  id: string; code: string; domain: string; title_en: string; title_ar: string; param_units: Record<string, string>; sort_order: number;
  legal_rule_versions: StaffVersionRow[];
}
export interface StaffRegister { topics: StaffTopic[]; sources: (LegalSource & { reviewed_by: string | null; created_at: string })[] }

export type RegisterLoad = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; data: StaffRegister };

/** The staff rules register; reload after any change. */
export function useStaffRules() {
  const [load, setLoad] = useState<RegisterLoad>({ status: 'loading' });
  const [key, setKey] = useState(0);
  useEffect(() => {
    let ignore = false;
    smeApi<StaffRegister>('/api/staff/v1/rules', {}).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', data: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [key]);
  const reload = useCallback(() => setKey(k => k + 1), []);
  return { load, reload };
}

export const RULE_STATE_TONE: Record<RuleState, 'neutral' | 'warning' | 'info'> = {
  draft: 'info', in_review: 'warning', approved: 'warning', published: 'neutral', retired: 'info',
};
