import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServerClient } from '@/lib/supabaseServer';
import { orchestrator } from '@/ai/orchestrator';
import type { OutboxEvent } from '@/sme/events/types';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { isDocumentMime, sniffMime } from '../domain/fields';
import { EXTRACTION_VERSION, normalizeExtraction, parseModelJson } from '../domain/extraction';
import { maxDocumentBytes, reviewThreshold } from './limits';
import { scanDocument } from './scan';

interface StartRow { id: string; storage_path: string; sha256: string; mime_type: string; byte_size: number; file_name: string }

/**
 * Outbox handler for DocumentExtractionRequested (service role; every query filters by org_id).
 * The file must be the one the person hashed, of the type it claims, before it is sent anywhere.
 * Problems with the file, the model or its reply fail the document with a reason; database errors
 * are thrown, so the outbox retries them.
 */
export async function handleDocumentExtractionRequested(event: OutboxEvent, db: SupabaseClient = getSupabaseServerClient()): Promise<void> {
  const { documentId } = event.payload as { documentId: string };
  // Null when the document is no longer waiting, or consent was withdrawn since it was asked for.
  const { data: start, error } = await db.rpc('sme_document_extraction_start', { p_org: event.orgId, p_document: documentId });
  if (error) throw new Error(`document start failed: ${error.message}`);
  if (!start) return;
  const doc = start as StartRow;

  const fail = async (code: string, detail: Record<string, unknown>) => {
    const { error: failError } = await db.rpc('sme_document_fail', { p_org: event.orgId, p_document: documentId, p_code: code, p_detail: detail });
    if (failError) throw new Error(`document fail write failed: ${failError.message}`);
  };

  const maxBytes = maxDocumentBytes();
  if (!isDocumentMime(doc.mime_type)) return fail('UNSUPPORTED_FILE_TYPE', { reason: 'file_type' });
  if (doc.byte_size > maxBytes) return fail('FILE_TOO_LARGE', { reason: 'too_large', max_bytes: maxBytes });
  const download = await db.storage.from('sme-documents').download(doc.storage_path);
  if (download.error || !download.data) return fail('PARSE_FAILED', { reason: 'file_missing' });
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  if (bytes.byteLength > maxBytes) return fail('FILE_TOO_LARGE', { reason: 'too_large', max_bytes: maxBytes });
  // The file read must be the file the person hashed, and the type its bytes show must be the type declared.
  if (createHash('sha256').update(bytes).digest('hex') !== doc.sha256) return fail('PARSE_FAILED', { reason: 'hash_mismatch' });
  if (sniffMime(bytes) !== doc.mime_type) return fail('UNSUPPORTED_FILE_TYPE', { reason: 'content_mismatch' });
  const scan = await scanDocument(bytes);
  if (scan === 'infected') return fail('UNSUPPORTED_FILE_TYPE', { reason: 'scan_failed' });

  const result = await orchestrator.extractDocument({
    orgId: event.orgId,
    file: { fileName: doc.file_name, mimeType: doc.mime_type, bytes, sha256: doc.sha256 },
  });
  if (!result.ok) {
    // Reported at once, outage included: an outbox retry waits for the next worker run, which can
    // be a day away where the cron is daily, while the document sat "being read". The reason is
    // one the person can retry from the document's screen.
    return fail('PARSE_FAILED', { reason: `model_${result.reason}` });
  }
  const normalized = normalizeExtraction(parseModelJson(result.text), todayInAmman());
  if (!normalized) return fail('PARSE_FAILED', { reason: 'unreadable_reply' });

  const { error: recordError } = await db.rpc('sme_document_record_extraction', {
    p_org: event.orgId,
    p_document: documentId,
    p_result: { ...normalized, model: result.model, version: EXTRACTION_VERSION },
    p_threshold: reviewThreshold(),
  });
  if (recordError) {
    // A reply the database refuses is a bad reply, not an outage.
    if (recordError.code === 'P0001') return fail('PARSE_FAILED', { reason: 'invalid_reply', detail: recordError.message });
    throw new Error(`document record failed: ${recordError.message}`);
  }
}
