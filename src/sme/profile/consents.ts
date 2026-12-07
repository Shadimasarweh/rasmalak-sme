export const CONSENT_PURPOSES = ['terms', 'privacy_notice', 'bank_data_processing', 'document_processing', 'ai_processing'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/** Per-organization data-use consents; terms and the privacy notice are account-level. */
export const DATA_USE_PURPOSES = ['bank_data_processing', 'document_processing', 'ai_processing'] as const satisfies readonly ConsentPurpose[];

// Placeholder document versions until counsel approves the terms (gate G3). Once the privacy
// notice is published as reviewed content, its label (e.g. privacy-notice/ar/v1) is recorded
// instead, and Data and privacy asks to accept a newer version.
export const CONSENT_DOCUMENT_VERSIONS: Record<ConsentPurpose, string> = {
  terms: 'draft-2026-11',
  privacy_notice: 'draft-2026-11',
  bank_data_processing: 'draft-2026-11',
  document_processing: 'draft-2026-11',
  ai_processing: 'draft-2026-11',
};
