import { orgIdFrom, smeRoute, uuidParam } from '@/sme/api/route';
import { SmeError, fromDbError } from '@/sme/api/errors';

const COLUMNS = [
  'id', 'file_name', 'mime_type', 'byte_size', 'status', 'kind', 'extraction', 'field_confidence', 'document_confidence',
  'review_threshold', 'review_required', 'extracted_text', 'extraction_model', 'extraction_version', 'scan_status', 'error_code',
  'error_detail', 'extracted_at', 'review_status', 'reviewed', 'target_kind', 'target_id', 'confirmed_by', 'confirmed_at',
  'rejected_at', 'rejected_reason', 'uploaded_by', 'created_at',
].join(', ');

// AI-02: one document, its fields with their confidence, and its review. extracted_text is
// untrusted data from the file; the screen shows it as plain text only.
export const GET = smeRoute<unknown, { id: string }>(async ({ request, db, params }) => {
  const org = orgIdFrom(request);
  const id = uuidParam(params.id);
  const { data, error } = await db.from('sme_documents').select(COLUMNS).eq('org_id', org).eq('id', id).maybeSingle();
  if (error) throw fromDbError(error);
  if (!data) throw new SmeError('NOT_FOUND', { entity: 'document' });
  return { body: { document: data } };
});
