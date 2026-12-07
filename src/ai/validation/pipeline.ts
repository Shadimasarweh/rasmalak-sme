/**
 * Validation Pipeline
 * ===================
 * Every AI answer passes through this pipeline before anyone sees it. Every stage is rule-based:
 * no LLM calls. Ported from consumer main @720f174; the consumer's numerical validator (which
 * checked a personal savings rate) is replaced by validators the caller passes in, such as the
 * SME assistant's evidence and regulatory checks (playbook W3b-07 steps 5 and 6).
 *
 * Stages: schema (when the agent has one), the caller's validators, policy compliance, tone.
 */

import type { AgentDefinition } from '../agents/types';
import { validateSchema } from './schemaValidator';
import { checkPolicyCompliance } from './policyComplianceCheck';
import { filterToneAndRisk } from './toneAndRiskFilter';

export interface ValidationError {
  code: string;
  message: string;
  severity: 'warning' | 'error';
}

export interface ValidationResult {
  passed: boolean;
  stage: string;
  errors: ValidationError[];
}

/** A rule-based check of the raw answer text, such as the evidence check. */
export type OutputValidator = (output: string) => ValidationResult;

export function validateOutput(output: string, agent: AgentDefinition, extra: OutputValidator[] = []): ValidationResult[] {
  const results: ValidationResult[] = [];
  if (agent.outputSchema) results.push(validateSchema(output, agent.outputSchema));
  for (const validate of extra) results.push(validate(output));
  results.push(checkPolicyCompliance(output));
  results.push(filterToneAndRisk(output));
  return results;
}

export function allPassed(results: ValidationResult[]): boolean {
  return results.every(r => r.passed);
}

/** The violations to hand back to the model on its one retry. */
export function violationsOf(results: ValidationResult[]): string[] {
  return results.flatMap(r => r.errors.filter(e => e.severity === 'error').map(e => `${r.stage}: ${e.code} — ${e.message}`));
}
