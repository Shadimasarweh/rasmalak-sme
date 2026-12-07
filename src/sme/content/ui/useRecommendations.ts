'use client';

import { useCallback, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { smeApi, type SmeApiError } from '@/sme/api/client';
import type { RecommendationsResponse } from '../api/schemas';

export type RecommendationsLoad =
  | { status: 'loading' }
  | { status: 'failed'; error: SmeApiError }
  | { status: 'ready'; data: RecommendationsResponse };

/** The reader's learning plan; pass no org to skip loading (for readers who may not learn). */
export function useRecommendations(orgId: string | undefined, limit = 5) {
  const locale = useIntl().locale.startsWith('ar') ? 'ar' : 'en';
  const [load, setLoad] = useState<RecommendationsLoad>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!orgId) return;
    let ignore = false;
    smeApi<RecommendationsResponse>(`learn/recommendations?locale=${locale}&limit=${limit}`, { orgId }).then(r => {
      if (!ignore) setLoad(r.ok ? { status: 'ready', data: r.data } : { status: 'failed', error: r.error });
    });
    return () => { ignore = true; };
  }, [orgId, locale, limit, reloadKey]);

  const refresh = useCallback(() => { setLoad({ status: 'loading' }); setReloadKey(k => k + 1); }, []);
  return { load, refresh };
}
