/**
 * Orchestrator I/O Types
 * ======================
 * The explanation trace kept for every answer. Ported from consumer main @720f174; memory and
 * deterministic fields are replaced by the evidence the answer rested on.
 */

import type { AgentId } from '../agents/types';
import type { AIIntent, ConfidenceLevel } from '../types';
import type { ValidationResult } from '../validation/pipeline';

export interface ExplanationTrace {
  intent: AIIntent;
  intentConfidence: ConfidenceLevel;
  agentId: AgentId;
  /** Evidence ids given to the model, and those the answer cited. */
  evidenceIds: string[];
  citedEvidenceIds: string[];
  validationResults: ValidationResult[];
  model: string;
  processingTimeMs: number;
  retried: boolean;
  /** True when validation failed twice and the bilingual fallback was shown instead. */
  fellBack: boolean;
  timestamp: string;
}
