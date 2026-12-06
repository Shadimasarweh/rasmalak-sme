/**
 * Agent System Types
 * ==================
 * The contract every agent implements. Agents are prompt templates, not separate LLM invocations:
 * the caller picks one agent per request and makes one call. Ported from consumer main @720f174;
 * the consumer's memory fields, deterministic layer and context slices are replaced by evidence
 * (playbook Appendix B.5).
 */

import type { AIIntent } from '../types';
import type { EvidenceItem } from '../context/sliceTypes';

export type AgentId = 'assistant' | 'policy' | 'deal_scoring' | 'report_generator' | 'sales_advisor' | 'document_extractor';

export interface AgentPromptParams {
  language: 'ar' | 'en';
  /** Data the answer may rest on; rendered as a delimited block declared to be data. */
  evidence: EvidenceItem[];
  userMessage: string;
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** What the answer is about, shown back to the user (organization and period). */
  scope?: { organization: string; period?: string };
}

export interface AgentDefinition {
  id: AgentId;
  name: string;
  description: string;
  /** Intents this agent can handle; empty for agents only server tasks call. */
  supportedIntents: AIIntent[];
  /** Builds the system prompt for this agent's LLM call. */
  systemPromptBuilder: (params: AgentPromptParams) => string;
  /** JSON schema for structured output (null = free-text). */
  outputSchema: Record<string, unknown> | null;
  /** Max tokens this agent should consume from the context window. */
  maxContextTokens: number;
}
