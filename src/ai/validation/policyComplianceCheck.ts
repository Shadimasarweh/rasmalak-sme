/**
 * Policy Compliance Check
 * =======================
 * Scans AI output for prohibited patterns. Ported from consumer main @720f174.
 */

import type { ValidationResult, ValidationError } from './pipeline';
import { evaluatePolicy, hasBlockingViolations } from '../agents/policyAgent';

export function checkPolicyCompliance(output: string): ValidationResult {
  const violations = evaluatePolicy(output);
  const errors: ValidationError[] = violations.map(v => ({
    code: `POLICY_${v.rule.toUpperCase()}`,
    message: v.description + (v.matchedPattern ? ` (matched: "${v.matchedPattern}")` : ''),
    severity: v.severity === 'block' ? 'error' : 'warning',
  }));

  return {
    passed: !hasBlockingViolations(violations),
    stage: 'policy_compliance',
    errors,
  };
}
