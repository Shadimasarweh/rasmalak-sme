import { describe, expect, it } from 'vitest';
import { classifyInConversation, FOLLOW_UP_RULE, hiringSaidEarlier, ownWords, type PastTurn } from './followUp';

const cash: PastTurn[] = [
  { role: 'user', content: 'How much cash do I have?' },
  { role: 'assistant', content: 'You have 1,200 JOD across two accounts.' },
];

describe('follow-up questions', () => {
  it('carries the topic of the conversation into an unclear follow-up', () => {
    expect(classifyInConversation('and last month?', cash)).toMatchObject({ intent: 'financial_qa', needsClarification: false, matchedRule: FOLLOW_UP_RULE });
    expect(classifyInConversation('ليش؟', [{ role: 'user', content: 'كيف أحصّل الفواتير المتأخرة؟' }])).toMatchObject({ intent: 'collections_advice' });
  });

  it('still asks when there is no conversation yet', () => {
    expect(classifyInConversation('and last month?', [])).toMatchObject({ intent: 'unclear', needsClarification: true });
  });

  it('keeps a new topic when the message has one', () => {
    expect(classifyInConversation('Which invoices are overdue?', cash).intent).toBe('collections_advice');
  });

  it('accepts a short topic word once a conversation is going', () => {
    expect(classifyInConversation('cash?', cash)).toMatchObject({ intent: 'financial_qa', needsClarification: false });
  });

  it('never takes a topic from greetings or thanks', () => {
    const chat: PastTurn[] = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hello!' }, { role: 'user', content: 'thanks' }];
    expect(classifyInConversation('hmm ok', chat)).toMatchObject({ intent: 'unclear' });
  });
});

describe('earlier hiring details', () => {
  it('reads count, wage and start date across the owner’s turns, later words winning', () => {
    const turns: PastTurn[] = [
      { role: 'user', content: 'Can I hire two employees?' },
      { role: 'assistant', content: 'I need the monthly wage and the start date.' },
      { role: 'user', content: 'The wage is 500 JOD each, starting 2027-01-01' },
      { role: 'user', content: 'Actually hire 3 employees' },
    ];
    expect(hiringSaidEarlier(turns, '2026-12-10')).toEqual({ count: 3, wage_minor: '500000', start_date: '2027-01-01' });
  });

  it('is nothing when hiring never came up', () => {
    expect(hiringSaidEarlier(cash, '2026-12-10')).toBeNull();
  });
});

describe('the owner’s own words', () => {
  it('includes earlier questions, not the assistant’s answers', () => {
    expect(ownWords('and in March?', cash)).toBe('How much cash do I have?\nand in March?');
  });
});
