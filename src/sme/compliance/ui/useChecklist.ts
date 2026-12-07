'use client';

import { useCallback, useEffect, useState } from 'react';
import { useOrg } from '@/store/orgStore';
import { smeApi, type SmeApiError } from '@/sme/api/client';
import type { ChecklistView, ObligationView } from '../api/schemas';
import type { useComplianceText } from './text';

export type ChecklistLoad = { status: 'loading' } | { status: 'failed'; error: SmeApiError } | { status: 'ready'; data: ChecklistView };

/** The organization's checklist items, shared by the checklist and the calendar. */
export function useChecklist() {
  const { currentOrg } = useOrg();
  const [load, setLoad] = useState<ChecklistLoad>({ status: 'loading' });
  const [key, setKey] = useState(0);
  useEffect(() => {
    if (!currentOrg) return;
    let ignore = false;
    smeApi<ChecklistView>('compliance/obligations', { orgId: currentOrg.id }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', data: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [currentOrg, key]);
  const reload = useCallback(() => setKey(k => k + 1), []);
  return { load, reload, orgId: currentOrg?.id };
}

/** A rule's item carries the reviewer's titles; the owner's carries their own words. */
export function obligationTitle(C: ReturnType<typeof useComplianceText>, o: ObligationView): string {
  return o.title_custom ?? C.localName(o.params.title_en ?? '', o.params.title_ar ?? '');
}
