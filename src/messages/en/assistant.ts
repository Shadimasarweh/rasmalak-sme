// Ask Rasmalak (blueprint §7, W3b-07): the assistant's fixed replies. The server picks these when
// no model call is needed or allowed; the screen's own text arrives with W3b-07c.
const assistant: Record<string, string> = {
  'reply.greeting': 'Hello. Ask me about your cash, invoices, bills, costs or the rules that apply to your business. I answer only from your records and reviewed sources.',
  'reply.gratitude': 'You’re welcome.',
  'reply.out_of_scope': 'I can only help with running your business: your money, sales, costs, tools, lessons and reviewed rules.',
  'reply.clarify': 'Could you say a little more about what you want to know? For example: “How much cash do I have?” or “Which invoices are overdue?”',
  'reply.ask_hiring': 'To work out what {count, plural, =0 {hiring} one {hiring one person} other {hiring # people}} would cost and how it changes your cash, I need {missing}.',
  'reply.ask_hiring.wage': 'the monthly wage for each person',
  'reply.ask_hiring.start_date': 'the date they would start',
  'reply.document_later': 'Reading documents comes in a later release. For now, ask about your records.',
  'reply.calculator': 'The calculator works this out with your own figures and shows how it got there.',
  'reply.no_verified_answer': 'I can’t give a verified answer to this: no reviewed rule covers it yet. A qualified tax or legal adviser can confirm what applies to you. Reviewed guidance appears in Compliance as it is published.',
  'reply.needs_facts': 'To know what applies, first answer {count, plural, one {this question} other {these questions}} about your business: {facts}.',
  'reply.fallback': 'I couldn’t give you an answer I can check against your records, so I’m not giving one. The figures I looked at are listed below.',
  'reply.not_configured': 'The assistant isn’t switched on for this workspace yet.',
  'reply.tool_denied': 'Some of what this needs is outside what your role can see, so the answer leaves it out.',
  'reply.learning_found': 'These lessons cover it:',
  'reply.learning_none': 'There’s no lesson on this yet. Learn lists what is available.',
  'reply.caveat': 'This is an estimate from your records and the assumptions listed. It is not a final decision.',
  'reply.ssc_not_included': 'Social security is not included: there is no reviewed rate for it yet.',
  'action.open_compliance': 'What applies to me',
  'action.open_learn': 'Open Learn',
  'action.open_calculator': 'Open the calculator',
  'action.open_profile': 'Answer in the business profile',
  'action.open_forecast': 'Open the cash forecast',
};

export default assistant;
