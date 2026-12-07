'use client';

import { supabase } from '@/lib/supabaseClient';
import { smeApi, type SmeApiError, type SmeResult } from '@/sme/api/client';
import type { Section } from '@/sme/content/types';
import { CONSENT_DOCUMENT_VERSIONS, type ConsentPurpose } from '@/sme/profile/consents';
import type { DataRequest, DeletionScope } from './api/schemas';

export const PRIVACY_NOTICE_SLUG = 'privacy-notice';
export const OWNER_GUIDE_SLUG = 'pdp-owner-guide';

export interface NoticeVersion {
  version: number;
  label: string;
  title: string;
  summary: string;
  body: { sections: Section[] };
  valid_from: string | null;
  published_at: string;
}
export type PublishedNotice = Partial<Record<'ar' | 'en', NoticeVersion>>;

/** The published notice in each locale; anyone may read it, signed in or not. */
export async function loadPublishedNotice(slug = PRIVACY_NOTICE_SLUG): Promise<PublishedNotice | null> {
  const { data, error } = await supabase.rpc('content_published_notice', { p_slug: slug });
  return error ? null : ((data ?? {}) as PublishedNotice);
}

/** The version a privacy-notice consent records: the published one the reader sees, else the draft. */
export function noticeVersionLabel(notice: PublishedNotice | null, locale: 'ar' | 'en'): string {
  const other = locale === 'ar' ? 'en' : 'ar';
  return notice?.[locale]?.label ?? notice?.[other]?.label ?? CONSENT_DOCUMENT_VERSIONS.privacy_notice;
}

export interface ConsentRecord {
  purpose: ConsentPurpose;
  org_id: string | null;
  document_version: string;
  granted_at: string;
  revoked_at: string | null;
}

/** The signed-in user's consents: account-level ones and this organization's, newest first. */
export async function loadMyConsents(orgId: string): Promise<ConsentRecord[] | null> {
  const { data, error } = await supabase.from('user_consents')
    .select('purpose, org_id, document_version, granted_at, revoked_at')
    .or(`org_id.eq.${orgId},org_id.is.null`)
    .order('granted_at', { ascending: false });
  return error ? null : (data as ConsentRecord[]);
}

/** Whether the owner guidance is published, for members who read lessons. */
export async function ownerGuidePublished(): Promise<boolean> {
  const { data } = await supabase.from('content_items')
    .select('id, content_versions!inner(state)').eq('slug', OWNER_GUIDE_SLUG).eq('content_versions.state', 'published').limit(1);
  return (data?.length ?? 0) > 0;
}

export const listRequests = (orgId: string) => smeApi<{ requests: DataRequest[] }>('data/requests', { orgId });
export const requestDeletion = (orgId: string, scope: DeletionScope, note: string | null, idempotencyKey: string) =>
  smeApi<DataRequest>('data/requests', { orgId, method: 'POST', body: { scope, note }, idempotencyKey });
export const withdrawRequest = (orgId: string, id: string): Promise<SmeResult<DataRequest>> =>
  smeApi<DataRequest>(`data/requests/${id}/withdraw`, { orgId, method: 'POST' });

/** POSTs the export and saves the ZIP it returns. */
export async function downloadDataExport(orgId: string): Promise<SmeApiError | null> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch('/api/sme/v1/data/export', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-org-id': orgId, 'idempotency-key': crypto.randomUUID(), 'x-correlation-id': crypto.randomUUID(),
      ...(data.session?.access_token ? { authorization: `Bearer ${data.session.access_token}` } : {}),
    },
    body: '{}',
  }).catch(() => null);
  if (!res) return { code: 'NETWORK', message_en: 'The server could not be reached.', message_ar: 'تعذّر الوصول إلى الخادم.' };
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    return json?.error ?? { code: 'INTERNAL', message_en: 'The export could not be prepared.', message_ar: 'تعذّر تحضير النسخة.' };
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'rasmalak-data.zip';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return null;
}
