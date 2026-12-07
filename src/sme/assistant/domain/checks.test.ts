import { describe, expect, it } from 'vitest';
import type { EvidenceItem } from '@/ai/context/sliceTypes';
import { checkEvidence } from './evidenceCheck';
import { asciiDigits, findNumbers, numberWords } from './numbers';
import { redact } from './redact';
import { checkRegulatory, regulatorySentences } from './regulatoryCheck';

const evidence: EvidenceItem[] = [
  { id: 'receivables:open', kind: 'receivables', label: 'Open invoices', as_of: '2026-12-06', source_ref: '/sme/money/receivables',
    values: { count: 3, outstanding_minor: '1234567', overdue_share_pct: '41.5' } },
  { id: 'calc:employee_cost', kind: 'calculation', label: 'Employee cost', as_of: '2026-12-06', source_ref: '/sme/tools/employee_cost',
    values: { monthly_minor: '500000', employees: 2 } },
];

describe('numbers', () => {
  it('reads Arabic-Indic digits and separators', () => {
    expect(asciiDigits('١٬٢٣٤٫٥٦٧')).toBe('1,234.567');
    expect(findNumbers('المستحق ١٬٢٣٤٫٥٦٧ د.أ و٤١٫٥٪').map(n => [n.value, n.percent])).toEqual([['1234.567', false], ['41.5', true]]);
  });
  it('reads counts in words', () => {
    expect(numberWords('هل أقدر أوظف موظفين اثنين؟')).toEqual([2]);
    expect(numberWords('Can I hire two people?')).toEqual([2]);
  });
});

describe('evidence check', () => {
  it('accepts figures from the evidence in minor, major, rounded and percentage forms', () => {
    const answer = 'You have 3 open invoices worth 1,234.567 JOD (about 1,234.57, or 1235), 41.5% of them overdue, as of 2026-12-06.';
    expect(checkEvidence(answer, evidence, 'How are my invoices?').passed).toBe(true);
    expect(checkEvidence('المستحق ١٬٢٣٤٫٥٦٧ دينار، منها ٤١٫٥٪ متأخرة', evidence, '').passed).toBe(true);
    expect(checkEvidence('Two people at 500 JOD each cost 500 a month per person.', evidence, '').passed).toBe(true);
  });

  it('accepts numbers the user gave, in digits or words', () => {
    expect(checkEvidence('With a wage of 650 for each of the 2 hires…', [], 'Can I hire two people at 650 each?').passed).toBe(true);
  });

  it('rejects a fabricated number', () => {
    const r = checkEvidence('You have 3 open invoices worth 9,870 JOD.', evidence, '');
    expect(r.passed).toBe(false);
    expect(r.errors.map(e => e.code)).toEqual(['UNSUPPORTED_NUMBER']);
    expect(checkEvidence('Social security adds 14.25%.', evidence, '').passed).toBe(false);
  });
});

describe('regulatory check', () => {
  const legal: EvidenceItem = { id: 'legal:jo.ssc', kind: 'legal_source', label: 'SSC', as_of: null, source_ref: 'https://www.ssc.gov.jo/', values: {} };

  it('finds tax and legal claims in both languages', () => {
    expect(regulatorySentences('You must register for sales tax. Your cash is fine.')).toEqual(['You must register for sales tax.']);
    expect(regulatorySentences('يجب عليك تسجيل الموظفين في الضمان الاجتماعي. رصيدك جيد.')).toHaveLength(1);
    expect(regulatorySentences('Your cash covers 13 weeks of bills.')).toEqual([]);
  });

  it('allows a claim only with a cited legal source', () => {
    const claim = 'Employers must pay social security for each employee.';
    expect(checkRegulatory(claim, [], [legal]).passed).toBe(false);
    expect(checkRegulatory(claim, ['legal:jo.ssc'], [legal]).passed).toBe(true);
    expect(checkRegulatory(claim, ['receivables:open'], [...evidence, legal]).passed).toBe(false);
  });
});

describe('redaction', () => {
  it('masks emails, IBANs, phones and national numbers, and counts them', () => {
    const r = redact('Email ali@example.jo, IBAN JO71 CBJO 0000 0000 0000 0012 3456 78, call 0791234567 or +962 79 123 4567, ID ٩٨٧٦٥٤٣٢١٠.');
    expect(r.text).toBe('Email [email], IBAN [iban], call [phone] or [phone], ID [national_id].');
    expect(r.log).toEqual({ email: 1, iban: 1, phone: 2, national_id: 1 });
  });

  it('leaves amounts alone', () => {
    expect(redact('We owe 1,234,567.890 JOD').text).toBe('We owe 1,234,567.890 JOD');
  });
});
