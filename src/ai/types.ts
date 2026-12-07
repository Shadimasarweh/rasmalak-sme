/**
 * AI layer types. Ported from consumer main @720f174 (src/ai/types.ts) and cut to what the SME
 * assistant and the CRM agents use: the consumer's personal-finance context, insight and
 * transaction-action types are not ported (playbook Appendix B.5).
 */

// The intents the SME assistant handles (playbook W3b-07 step 1).
export type AIIntent =
  | 'financial_qa'
  | 'collections_advice'
  | 'tax_info'
  | 'business_setup'
  | 'calculator_request'
  | 'scenario_request'
  | 'learning_request'
  | 'document_question'
  | 'compliance_question'
  | 'greeting'
  | 'gratitude'
  | 'out_of_scope'
  | 'unclear';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface IntentClassification {
  intent: AIIntent;
  confidence: ConfidenceLevel;
  confidenceScore: number;  // 0-1 numeric score
  needsClarification: boolean;
  /** The rule that matched, for the trace. */
  matchedRule?: string;
}

// ============================================
// ATTACHMENT TYPES
// ============================================

export type AttachmentType = 'image' | 'document' | 'pdf';

export interface MessageAttachment {
  id: string;
  type: AttachmentType;
  filename: string;
  mimeType: string;
  size: number;               // bytes
  // For images: base64 data URL or uploaded URL
  // For documents: text content after parsing
  content: string;
  // Preview URL for UI display
  previewUrl?: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

// ============================================
// PROVIDER TYPES
// ============================================

// 'mock' answers from recorded fixtures so CI is deterministic (AI_PROVIDER=mock).
export type AIProvider = 'openai' | 'gemini' | 'mock';

export interface AIProviderConfig {
  provider: AIProvider;
  model: string;
  flashModel?: string;
  fallbackModel?: string;
  maxTokens: number;
  temperature: number;
}
