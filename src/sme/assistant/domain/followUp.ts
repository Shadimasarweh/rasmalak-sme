import { classifyIntent } from '@/ai/orchestrator/intentClassifier';
import type { AIIntent, IntentClassification } from '@/ai/types';
import { extractHiring, isHiring, type HiringParams } from './extract';

// A conversation, not a string of separate questions: "and last month?" or "why?" after a
// question about cash is still about cash. Only the user's own earlier words are read, as for
// the first question (R18).

export interface PastTurn { role: 'user' | 'assistant'; content: string }

/** Topics a follow-up can carry on. Greetings, thanks and out-of-scope never set a topic. */
const CONTINUES: AIIntent[] = [
  'financial_qa', 'collections_advice', 'scenario_request', 'tax_info', 'compliance_question', 'business_setup', 'learning_request',
];

export const FOLLOW_UP_RULE = 'follow_up';

export function classifyInConversation(message: string, earlier: PastTurn[]): IntentClassification {
  const own = classifyIntent(message);
  const asked = earlier.filter(t => t.role === 'user');
  if (!asked.length || !own.needsClarification) return own;
  // A short message that matched a topic is clear enough once there is a conversation around it.
  if (own.intent !== 'unclear') return { ...own, confidence: 'medium', needsClarification: false };
  for (const turn of [...asked].reverse()) {
    const before = classifyIntent(turn.content);
    if (CONTINUES.includes(before.intent)) {
      return { intent: before.intent, confidence: 'medium', confidenceScore: 0.7, needsClarification: false, matchedRule: FOLLOW_UP_RULE };
    }
  }
  return own;
}

/** What the owner already said about a hire earlier in the conversation, oldest first so later words win. */
export function hiringSaidEarlier(earlier: PastTurn[], today: string): HiringParams | null {
  const asked = earlier.filter(t => t.role === 'user');
  const from = asked.findIndex(t => isHiring(t.content));
  if (from < 0) return null;
  // Answers to the assistant's own questions ("500 JOD, from next month") rarely repeat the word hire.
  return asked.slice(from).reduce<HiringParams>((known, t) => {
    const found = extractHiring(t.content, today);
    return {
      ...known,
      ...(found.count !== undefined && { count: found.count }),
      ...(found.wage_minor !== undefined && { wage_minor: found.wage_minor }),
      ...(found.start_date !== undefined && { start_date: found.start_date }),
    };
  }, {});
}

/** Every number the owner has said in this conversation may be repeated back. */
export function ownWords(message: string, earlier: PastTurn[]): string {
  return [...earlier.filter(t => t.role === 'user').map(t => t.content), message].join('\n');
}
