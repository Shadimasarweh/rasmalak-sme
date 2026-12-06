/**
 * JSON Schemas for structured outputs
 * ===================================
 * Follows OpenAI strict mode (every object has additionalProperties: false, every property is
 * required, nullable fields use anyOf with null); Gemini accepts the same shape. Ported pattern
 * from consumer main @720f174; the consumer's insight and intent schemas are not ported.
 */

// The SME assistant's answer (playbook W3b-07 step 6): the text, the period it covers, the
// evidence it cites, its assumptions and one suggested next action that the user must click.
export const AssistantAnswerSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    period: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    evidence_ids: { type: 'array', items: { type: 'string' } },
    assumptions: { type: 'array', items: { type: 'string' } },
    next_action: {
      anyOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['open_calculator', 'open_page', 'open_lesson', 'draft_reminder'] },
            target: { type: 'string' },
            label: { type: 'string' },
          },
          required: ['kind', 'target', 'label'],
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    },
  },
  required: ['answer', 'period', 'evidence_ids', 'assumptions', 'next_action'],
  additionalProperties: false,
};
