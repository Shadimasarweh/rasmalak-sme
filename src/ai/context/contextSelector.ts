/**
 * Evidence Selector
 * =================
 * Keeps the evidence of one answer within the agent's token budget, in the order the tools gave
 * it (most relevant first), and reports what it left out so the answer can say so. Ported from
 * consumer main @720f174, where it chose slices of a personal financial context; the SME context
 * comes from src/sme/assistant/server/context.ts (playbook Appendix B.5).
 */

import type { EvidenceItem } from './sliceTypes';
import { estimateTokens, wouldExceedBudget } from './tokenBudget';

export interface EvidenceSelection {
  evidence: EvidenceItem[];
  dropped: string[];
  totalTokens: number;
}

export function selectEvidence(items: EvidenceItem[], maxTokens: number): EvidenceSelection {
  const evidence: EvidenceItem[] = [];
  const dropped: string[] = [];
  let totalTokens = 0;
  for (const item of items) {
    const tokens = estimateTokens(JSON.stringify(item));
    if (wouldExceedBudget(totalTokens, tokens, maxTokens)) {
      dropped.push(item.id);
      continue;
    }
    evidence.push(item);
    totalTokens += tokens;
  }
  return { evidence, dropped, totalTokens };
}
