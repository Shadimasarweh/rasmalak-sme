import { z } from 'zod';
import type { EvidenceItem } from '@/ai/context/sliceTypes';
import type { ScenarioOverride } from '@/sme/forecast/domain/types';
import type { HiringParams } from '../domain/extract';

export const messageBody = z.object({
  message: z.string().trim().min(1).max(2000),
  conversation_id: z.string().uuid().nullable().optional(),
  locale: z.enum(['ar', 'en']),
  /** Asked from a document's screen (AI-02): the answer rests on that document only. */
  document_id: z.string().uuid().nullable().optional(),
}).strict();

export type ReplyKind = 'answer' | 'question' | 'greeting' | 'gratitude' | 'out_of_scope' | 'clarify' | 'limitation' | 'no_verified_answer' | 'fallback' | 'learning';
export interface NextAction { kind: 'open_calculator' | 'open_page' | 'open_lesson' | 'draft_reminder'; target: string; label: string }
export interface Awaiting { intent: 'scenario_request'; scenario: 'hiring'; known: HiringParams }
/** AI-03: what the scenario card shows and saves, taken from the evidence, never from the model. */
export interface ScenarioCard {
  plan: EvidenceItem['values'];
  baseline: EvidenceItem['values'] | null;
  changed: EvidenceItem['values'] | null;
  overrides: ScenarioOverride[];
}
export interface AssistantReply {
  kind: ReplyKind;
  text: string;
  period: string | null;
  assumptions: string[];
  /** The evidence the answer cites, for its chips and the sources drawer (AI-04). */
  evidence: EvidenceItem[];
  next_action: NextAction | null;
  /** Not a final decision: shown with scenarios and estimates. */
  caveat: string | null;
  awaiting: Awaiting | null;
  scenario: ScenarioCard | null;
}

export interface TurnOutput { conversation_id: string; message_id: string; reply: AssistantReply }
