/**
 * Documents (W3b-09, F3.05): the fields read from a file and the limits on what may be uploaded.
 * The database has the same lists (sme_document_fields, the sme-documents bucket); a pgTAP test
 * and these constants must agree.
 */

export const FIELD_NAMES = ['issuer_name', 'document_number', 'issue_date', 'due_date', 'currency', 'subtotal', 'tax_amount', 'total'] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

export const AMOUNT_FIELDS = ['subtotal', 'tax_amount', 'total'] as const satisfies readonly FieldName[];
export type AmountField = (typeof AMOUNT_FIELDS)[number];
export const DATE_FIELDS = ['issue_date', 'due_date'] as const satisfies readonly FieldName[];

export const DOCUMENT_KINDS = ['receipt', 'invoice', 'utility_bill', 'bank_statement', 'other'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_CONFIDENCE = ['high', 'medium', 'low'] as const;
export type DocumentConfidence = (typeof DOCUMENT_CONFIDENCE)[number];

/** One field as read: amounts are minor units of the document's currency, as a string. */
export interface FieldReading {
  value: string | null;
  /** How sure the reading is, 0 to 1. */
  confidence: number;
}

export interface LineItem {
  description: string;
  quantity: string | null;
  unit_price_minor: string | null;
  amount_minor: string | null;
  confidence: number;
}

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const ACCEPTED_TYPES = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
} as const;
export type DocumentMime = keyof typeof ACCEPTED_TYPES;

export function isDocumentMime(value: string): value is DocumentMime {
  return Object.prototype.hasOwnProperty.call(ACCEPTED_TYPES, value);
}

/** The accepted type a file name implies, or null. The browser's own type is not trusted for this. */
export function mimeFromName(fileName: string): DocumentMime | null {
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (!ext) return null;
  for (const [mime, exts] of Object.entries(ACCEPTED_TYPES) as Array<[DocumentMime, readonly string[]]>) {
    if (exts.includes(ext)) return mime;
  }
  return null;
}

/**
 * The type the bytes themselves show, from their first bytes. A file is processed and shown only
 * when this agrees with its declared type, so a page saved as ".png" is never served as one.
 */
export function sniffMime(bytes: Uint8Array): DocumentMime | null {
  const at = (i: number, ...b: number[]) => b.every((v, k) => bytes[i + k] === v);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  return null;
}
