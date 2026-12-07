import { callRpc, idempotencyKeyFrom, orgIdFrom, parseBody, parseQuery, smeRoute } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';
import { createDocumentInput, listDocumentsQuery } from '@/sme/documents/api/schemas';
import { ACCEPTED_TYPES, isDocumentMime } from '@/sme/documents/domain/fields';
import { maxDocumentBytes } from '@/sme/documents/server/limits';

const DOCUMENT_LIST_COLUMNS =
  'id, file_name, mime_type, byte_size, status, kind, document_confidence, review_status, target_kind, target_id, error_code, created_at, extracted_at, confirmed_at';

export const GET = smeRoute(async ({ request, db }) => {
  const org = orgIdFrom(request);
  const { review_status } = parseQuery(request, listDocumentsQuery);
  let query = db.from('sme_documents').select(DOCUMENT_LIST_COLUMNS).eq('org_id', org).order('created_at', { ascending: false }).limit(50);
  if (review_status) query = query.eq('review_status', review_status);
  const { data, error } = await query;
  if (error) throw fromDbError(error);
  return { body: { items: data ?? [] } };
});

// AI-02 upload: records the document (the same file again opens the first upload) and returns a
// signed URL for putting the file at its private path. Nothing is read until extraction is asked for.
export const POST = smeRoute(async ({ request, db, correlationId }) => {
  const org = orgIdFrom(request);
  const key = idempotencyKeyFrom(request);
  const input = await parseBody(request, createDocumentInput);
  const maxBytes = maxDocumentBytes();
  if (input.byte_size > maxBytes) throw new SmeError('FILE_TOO_LARGE', { max_bytes: maxBytes });
  if (!isDocumentMime(input.mime_type)) throw new SmeError('UNSUPPORTED_FILE_TYPE', { accepted: Object.keys(ACCEPTED_TYPES) });

  const doc = await callRpc<{ document_id: string; existing: boolean; status: string; storage_path: string; mime_type: string }>(db, 'sme_document_create', {
    p_org: org, p_file: { ...input, sha256: input.sha256.toLowerCase() }, p_correlation_id: correlationId, p_idem: key,
  });
  let upload: { path: string; token: string } | null = null;
  if (doc.status === 'uploaded') {
    const { data, error } = await db.storage.from('sme-documents').createSignedUploadUrl(doc.storage_path, { upsert: false });
    if (error || !data) {
      console.error('[sme-documents] signed upload URL failed', { correlationId, error });
      throw new SmeError('INTERNAL');
    }
    upload = { path: data.path, token: data.token };
  }
  return { status: doc.existing ? 200 : 201, body: { document_id: doc.document_id, existing: doc.existing, status: doc.status, mime_type: doc.mime_type, upload } };
});
