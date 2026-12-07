'use client';

import { supabase } from '@/lib/supabaseClient';
import { smeApi, type SmeApiError, type SmeResult } from '@/sme/api/client';
import { MAX_DOCUMENT_BYTES, mimeFromName, sniffMime, type DocumentConfidence, type DocumentKind, type DocumentMime, type FieldName, type FieldReading, type LineItem } from '../domain/fields';
import type { ReviewTarget } from '../domain/review';

export type DocumentStatus = 'uploaded' | 'extracting' | 'extracted' | 'failed';
export type ReviewStatus = 'pending' | 'confirmed' | 'rejected';

export interface DocumentListItem {
  id: string; file_name: string; mime_type: DocumentMime; byte_size: number; status: DocumentStatus; kind: DocumentKind | null;
  document_confidence: DocumentConfidence | null; review_status: ReviewStatus; target_kind: ReviewTarget | null; target_id: string | null;
  error_code: string | null; created_at: string; extracted_at: string | null; confirmed_at: string | null;
}

export interface ReviewedField { value: string | null; source: 'extracted' | 'edited'; confidence: number | null }

export interface DocumentDetail extends DocumentListItem {
  extraction: { fields: Record<FieldName, FieldReading>; line_items: LineItem[]; vendor_canonical: string | null; checks: string[] } | null;
  field_confidence: Record<FieldName, number> | null;
  review_threshold: number;
  review_required: FieldName[];
  /** Text read from the file: untrusted, shown only as plain text. */
  extracted_text: string | null;
  scan_status: 'not_scanned' | 'clean';
  error_detail: { reason?: string } | null;
  reviewed: { fields: Record<FieldName, ReviewedField>; threshold: number } | null;
  rejected_at: string | null;
  rejected_reason: string | null;
}

export type PickedFile =
  | { ok: true; file: File; mime: DocumentMime; sha256: string }
  | { ok: false; reason: 'too_large' | 'unsupported' | 'mismatch' | 'empty' };

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Checks a chosen file before anything is sent: its size, and that its name and its bytes both say
 * it is a JPEG, PNG, WebP or PDF. The server and the worker check again.
 */
export async function readPickedFile(file: File): Promise<PickedFile> {
  if (file.size === 0) return { ok: false, reason: 'empty' };
  if (file.size > MAX_DOCUMENT_BYTES) return { ok: false, reason: 'too_large' };
  const byName = mimeFromName(file.name);
  if (!byName) return { ok: false, reason: 'unsupported' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const byContent = sniffMime(bytes);
  if (!byContent) return { ok: false, reason: 'unsupported' };
  if (byContent !== byName) return { ok: false, reason: 'mismatch' };
  return { ok: true, file, mime: byContent, sha256: await sha256Hex(bytes) };
}

export type UploadResult = SmeResult<{ document_id: string; existing: boolean; status: DocumentStatus }>;

const UPLOAD_REFUSED: SmeApiError = {
  code: 'UPLOAD_FAILED',
  message_en: 'Our file storage did not accept the file. Please try again in a few minutes.',
  message_ar: 'لم يقبل مخزن الملفات هذا الملف. حاول مرة أخرى بعد دقائق.',
};
const UPLOAD_UNREACHED: SmeApiError = {
  code: 'NETWORK',
  message_en: 'The file could not be uploaded. Check your connection and try again.',
  message_ar: 'تعذّر رفع الملف. تحقّق من الاتصال وحاول مرة أخرى.',
};

/** Records the document, then puts the file at its private path. The same file again opens the first upload. */
export async function uploadDocument(orgId: string, picked: Extract<PickedFile, { ok: true }>, idempotencyKey: string): Promise<UploadResult> {
  const created = await smeApi<{ document_id: string; existing: boolean; status: DocumentStatus; upload: { path: string; token: string } | null }>('documents', {
    orgId, method: 'POST', idempotencyKey,
    body: { file_name: picked.file.name, byte_size: picked.file.size, sha256: picked.sha256, mime_type: picked.mime },
  });
  if (!created.ok) return created;
  const { document_id, existing, status, upload } = created.data;
  if (upload) {
    // The file is sent with the type its bytes showed, whatever the browser guessed.
    const body = new File([picked.file], picked.file.name, { type: picked.mime });
    const uploaded = await supabase.storage.from('sme-documents').uploadToSignedUrl(upload.path, upload.token, body);
    if (uploaded.error) {
      console.error('[sme-documents] upload failed', { documentId: document_id, status: (uploaded.error as { status?: number }).status });
      return { ok: false, status: 0, error: (uploaded.error as { status?: number }).status ? UPLOAD_REFUSED : UPLOAD_UNREACHED };
    }
  }
  return { ok: true, data: { document_id, existing, status } };
}

export function requestExtraction(orgId: string, id: string, idempotencyKey: string) {
  return smeApi<{ status: DocumentStatus }>(`documents/${id}/extract`, { orgId, method: 'POST', idempotencyKey });
}

export function isConsentRequired(error: SmeApiError): boolean {
  return error.code === 'ACCESS_DENIED' && error.details?.reason === 'consent_required';
}

/**
 * The file's bytes for the preview, as a Blob of the declared type (one of the four accepted),
 * which the server has checked against the bytes. Never parsed or shown as HTML.
 */
export async function fetchDocumentFile(orgId: string, id: string, mime: DocumentMime): Promise<Blob | null> {
  const { data } = await supabase.auth.getSession();
  const headers: Record<string, string> = { 'x-org-id': orgId, 'x-correlation-id': crypto.randomUUID() };
  if (data.session?.access_token) headers.authorization = `Bearer ${data.session.access_token}`;
  try {
    const res = await fetch(`/api/sme/v1/documents/${id}/file`, { headers, cache: 'no-store' });
    if (!res.ok) return null;
    return new Blob([await res.arrayBuffer()], { type: mime });
  } catch {
    return null;
  }
}
