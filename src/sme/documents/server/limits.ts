import 'server-only';
import { MAX_DOCUMENT_BYTES } from '../domain/fields';

export const DEFAULT_REVIEW_THRESHOLD = 0.85;

/**
 * The confidence below which a field must be confirmed by a person (W3b-09 step 3). Set with
 * SME_DOCUMENT_REVIEW_THRESHOLD; the database clamps it to 0.5–0.99 and records it per document.
 */
export function reviewThreshold(): number {
  const n = Number(process.env.SME_DOCUMENT_REVIEW_THRESHOLD);
  return Number.isFinite(n) && n > 0 && n < 1 ? n : DEFAULT_REVIEW_THRESHOLD;
}

/** SME_DOC_MAX_BYTES can lower the 10 MB limit, not raise it: the bucket and the table refuse more. */
export function maxDocumentBytes(): number {
  const n = Number(process.env.SME_DOC_MAX_BYTES);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_DOCUMENT_BYTES) : MAX_DOCUMENT_BYTES;
}
