import { describe, expect, it } from 'vitest';
import { extractHiring, isHiring, missingHiring } from './extract';

const today = '2026-12-06';

describe('hiring details', () => {
  it('reads the AI-S01 question: two people, no wage, no date', () => {
    const p = extractHiring('هل أقدر أوظف موظفين اثنين؟', today);
    expect(p).toEqual({ count: 2 });
    expect(missingHiring(p)).toEqual(['wage', 'start_date']);
  });

  it('reads a wage and a start date in Jordanian Arabic', () => {
    expect(extractHiring('الراتب ٥٠٠ دينار لكل واحد، من الشهر الجاي', today)).toEqual({ wage_minor: '500000', start_date: '2027-01-01' });
    expect(extractHiring('راتب 650.5 من شباط', today)).toEqual({ wage_minor: '650500', start_date: '2027-02-01' });
  });

  it('reads English', () => {
    expect(extractHiring('Can I hire 2 designers at 800 JOD a month from 2027-03-15?', today)).toEqual({ count: 2, wage_minor: '800000', start_date: '2027-03-15' });
    expect(extractHiring('salary 1,200 starting next month', today)).toEqual({ wage_minor: '1200000', start_date: '2027-01-01' });
    expect(extractHiring('Can I hire two employees at 500 JOD each from next month?', today)).toEqual({ count: 2, wage_minor: '500000', start_date: '2027-01-01' });
  });

  it('knows a hiring question when it sees one', () => {
    expect(isHiring('هل أقدر أوظف موظفين اثنين؟')).toBe(true);
    expect(isHiring('What if sales drop by 20%?')).toBe(false);
  });
});
