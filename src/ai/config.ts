/**
 * Rasmalak AI Configuration
 * =========================
 * Central configuration for the AI layer (rule R14: providers change here only). Ported from
 * consumer main @720f174; the consumer's feature flags are not ported.
 */

import { AIProvider, AIProviderConfig } from './types';

// ============================================
// PROVIDER CONFIGURATION
// ============================================

function providerFromEnv(): AIProvider {
  const value = process.env.AI_PROVIDER;
  return value === 'openai' || value === 'mock' ? value : 'gemini';
}

export const AI_CONFIG: AIProviderConfig = {
  // Gemini unless AI_PROVIDER says otherwise; CI sets AI_PROVIDER=mock.
  provider: providerFromEnv(),

  // Which model to use for complex financial analysis
  // Gemini: 'gemini-3.1-pro-preview', 'gemini-2.5-pro', 'gemini-2.5-flash'
  // OpenAI: 'gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo'
  model: 'gemini-3.1-pro-preview',

  // Fast model for simple intents (greetings, explanations, out-of-scope)
  flashModel: 'gemini-2.5-flash',

  // Fallback model used if the primary model fails or returns an error. A stable model, because
  // gemini-3-pro-preview is not offered to the production key (checked 8 Dec 2026).
  fallbackModel: 'gemini-2.5-pro',

  // Maximum tokens in response.
  // Thinking models (Gemini 2.5+ / 3.x) bill internal reasoning against this budget,
  // so 4096 leaves room for both reasoning and a complete visible answer.
  maxTokens: 4096,

  // Low: answers restate evidence, they do not invent (R15).
  temperature: 0.3,
};

// ============================================
// THINKING / REASONING SETTINGS
// ============================================
// Caps reasoning tokens on Gemini thinking models so they don't eat the
// visible output budget, and forbids the API from returning thought
// summaries (which were leaking into chat replies).
export const AI_THINKING = {
  // Max tokens the model is allowed to spend on internal reasoning.
  // 0 disables thinking entirely; 256 is enough for short financial reasoning chains.
  thinkingBudget: 256,
  // Never expose internal thought summaries to the client.
  includeThoughts: false,
};

// ============================================
// SAFETY SETTINGS
// ============================================

export const AI_SAFETY = {
  maxHistoryMessages: 10,
  maxInputLength: 2000,
  blockedTopics: [
    'specific investment advice',
    'stock picks',
    'cryptocurrency recommendations',
    'legal advice',
    'tax evasion',
  ],
  showDisclaimer: true,
  enableLogging: process.env.NODE_ENV === 'development',
};

// ============================================
// API CONFIGURATION
// ============================================

export const API_CONFIG = {
  timeout: 30000,
  retryAttempts: 2,
  retryDelay: 1000,
  rateLimitPerMinute: 20,
};

// ============================================
// ENVIRONMENT VARIABLES
// ============================================

// Trimmed because a key pasted with a stray space or newline still reads as configured, and Gemini
// sends the key in the URL, where the space would make every call fail.
export function getProviderApiKey(): string {
  switch (AI_CONFIG.provider) {
    case 'gemini':
      return (process.env.GOOGLE_AI_API_KEY ?? '').trim();
    case 'openai':
      return (process.env.OPENAI_API_KEY ?? '').trim();
    default:
      return '';
  }
}

/** Whether calls can be made: the mock needs no key. */
export function isProviderConfigured(): boolean {
  return AI_CONFIG.provider === 'mock' || getProviderApiKey() !== '';
}

export function validateConfig(): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isProviderConfigured()) errors.push(`Missing API key for provider: ${AI_CONFIG.provider}`);
  if (!AI_CONFIG.model) errors.push('AI model not specified in config');
  return { valid: errors.length === 0, errors };
}
