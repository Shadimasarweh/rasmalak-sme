import { z } from 'zod';
import { createBillInput } from '@/sme/payables/api/schemas';
import { createInvoiceInput } from '@/sme/receivables/api/schemas';
import { isoDate } from '@/sme/ledger/api/schemas';

export const createDocumentInput = z.object({
  file_name: z.string().trim().min(1).max(255),
  byte_size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  // Checked against the accepted types in the route, so an unaccepted type is 415, not 422.
  mime_type: z.string().max(100),
}).strict();

const amount = z.string().regex(/^[0-9]{1,15}$/).nullable().optional();
const fieldValues = z.object({
  issuer_name: z.string().trim().max(200).nullable().optional(),
  document_number: z.string().trim().max(60).nullable().optional(),
  issue_date: isoDate.nullable().optional(),
  due_date: isoDate.nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  subtotal: amount,
  tax_amount: amount,
  total: amount,
}).strict();

const FIELD = z.enum(['issuer_name', 'document_number', 'issue_date', 'due_date', 'currency', 'subtotal', 'tax_amount', 'total']);

/**
 * AI-02 confirmation: the values the person reviewed, the low-confidence fields they confirmed
 * as read, and what to create. A bill or invoice record is always created as a draft.
 */
export const confirmDocumentInput = z.object({
  fields: fieldValues,
  confirmed: z.array(FIELD).max(8),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('bill'), bill: createBillInput }),
    z.object({ kind: z.literal('invoice'), invoice: createInvoiceInput }),
    z.object({ kind: z.literal('transaction') }),
    z.object({ kind: z.literal('none') }),
  ]),
}).strict();

export const rejectDocumentInput = z.object({ reason: z.string().trim().max(500).optional() }).strict();

export const listDocumentsQuery = z.object({
  review_status: z.enum(['pending', 'confirmed', 'rejected']).optional(),
});
