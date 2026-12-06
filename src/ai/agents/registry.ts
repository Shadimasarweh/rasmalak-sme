/**
 * Agent Registry
 * ==============
 * Ported from consumer main @720f174. The consumer's chat, insight, profile and recommendation
 * agents are replaced by the SME assistant; the CRM agents serve server tasks only, and the
 * document extractor reads uploaded files for W3b-09 (playbook Appendix B.5, B.6).
 */

import type { AgentDefinition, AgentId } from './types';
import type { AIIntent } from '../types';
import { assistantAgent } from './assistantAgent';
import { policyAgent } from './policyAgent';
import { dealScoringAgent } from './dealScoringAgent';
import { reportGeneratorAgent } from './reportGeneratorAgent';
import { salesAdvisorAgent } from './salesAdvisorAgent';
import { documentExtractorAgent } from './documentExtractorAgent';

const AGENTS: Record<AgentId, AgentDefinition> = {
  assistant: assistantAgent,
  policy: policyAgent,
  deal_scoring: dealScoringAgent,
  report_generator: reportGeneratorAgent,
  sales_advisor: salesAdvisorAgent,
  document_extractor: documentExtractorAgent,
};

export function getAgent(id: AgentId): AgentDefinition {
  return AGENTS[id];
}

/** Every user intent goes to the SME assistant; the others are never routed to by intent. */
export function findAgentForIntent(intent: AIIntent): AgentDefinition {
  return Object.values(AGENTS).find(a => a.supportedIntents.includes(intent)) ?? assistantAgent;
}

export function getAllAgents(): AgentDefinition[] {
  return Object.values(AGENTS);
}
