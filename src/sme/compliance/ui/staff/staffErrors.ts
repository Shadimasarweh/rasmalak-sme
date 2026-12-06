'use client';

import { errorText, type SmeApiError } from '@/sme/api/client';

const REASONS = new Set(['starts_before_current', 'backdated', 'source_not_approved', 'own_version', 'not_author', 'reviewer_required', 'not_approved', 'in_force', 'invalid_state']);

/** A workflow refusal in the reviewer's words, or the generic message for the code. */
export function staffErrorText(error: SmeApiError, t: (id: string) => string, locale: string): string {
  const reason = typeof error.details?.reason === 'string' ? error.details.reason : null;
  return reason && REASONS.has(reason) ? t(`compliance.staff.reason.${reason}`) : errorText(error, locale);
}
