/**
 * Audit Logger
 * ============
 * Turns an explanation trace into the row an audit store keeps. Ported from consumer main
 * @720f174, where it wrote the browser client's ai_audit_log; the SME assistant writes
 * ai_answer_traces through src/sme/assistant/server/trace.ts (playbook Appendix B.5), so the
 * store is passed in. Errors are logged, never thrown: an audit write must not break an answer.
 */

import type { ExplanationTrace } from '../orchestrator/types';

export interface AuditRecord {
  intent: string;
  intent_confidence: string;
  agent: string;
  evidence_ids: string[];
  cited_evidence_ids: string[];
  validation: Array<{ stage: string; passed: boolean; errors: Array<{ code: string; severity: string }> }>;
  model: string;
  latency_ms: number;
  retried: boolean;
  fell_back: boolean;
}

export function toAuditRecord(trace: ExplanationTrace): AuditRecord {
  return {
    intent: trace.intent,
    intent_confidence: trace.intentConfidence,
    agent: trace.agentId,
    evidence_ids: trace.evidenceIds,
    cited_evidence_ids: trace.citedEvidenceIds,
    // Codes only: messages can quote the answer, which may carry personal data.
    validation: trace.validationResults.map(v => ({ stage: v.stage, passed: v.passed, errors: v.errors.map(e => ({ code: e.code, severity: e.severity })) })),
    model: trace.model,
    latency_ms: Math.round(trace.processingTimeMs),
    retried: trace.retried,
    fell_back: trace.fellBack,
  };
}

export async function writeAuditLog(trace: ExplanationTrace, store: (record: AuditRecord) => Promise<void>): Promise<void> {
  try {
    await store(toAuditRecord(trace));
  } catch (err) {
    console.error('[AuditLogger] write failed:', err instanceof Error ? err.message : err);
  }
}
