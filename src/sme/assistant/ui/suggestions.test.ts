/** Every suggested question on the Ask screen reaches the intent it was written for, in both languages. */
import { describe, expect, it } from 'vitest';
import { classifyIntent } from '@/ai/orchestrator/intentClassifier';
import en from '@/messages/en/assistant';
import ar from '@/messages/ar/assistant';

const EXPECTED: Record<string, string> = {
  cash: 'financial_qa', overdue: 'collections_advice', hire: 'scenario_request',
  tax: 'tax_info', collect: 'collections_advice', learn: 'learning_request',
};

describe.each([['en', en], ['ar', ar]] as const)('Ask suggestions (%s)', (_locale, messages) => {
  it.each(Object.entries(EXPECTED))('%s → %s', (key, intent) => {
    const text = (messages as Record<string, string>)[`ask.suggest.${key}`];
    expect(classifyIntent(text).intent).toBe(intent);
  });
});
