import { describe, expect, it } from 'vitest';
import {
  RECONCILIATION_FILTERS, canMarkNoMatch, canMatch, isOutstanding, rankCandidates, validMatchAmount, type MatchCandidate,
} from './reconciliation';

const candidate = (over: Partial<MatchCandidate>): MatchCandidate => ({
  id: over.id ?? 'x', kind: 'invoice', reference: over.id ?? 'x', company_id: null, contact_id: null, party_name: null,
  issue_date: '2026-11-01', due_date: '2026-12-01', total_minor: '1000000', outstanding_minor: '1000000', derived_status: 'open',
  ...over,
});

describe('statuses', () => {
  it('treats unmatched and partly matched as outstanding', () => {
    expect(isOutstanding('unmatched')).toBe(true);
    expect(isOutstanding('partly_matched')).toBe(true);
    expect(isOutstanding('matched')).toBe(false);
    expect(isOutstanding('no_match_needed')).toBe(false);
    expect(isOutstanding('not_applicable')).toBe(false);
  });

  it('never calls an unknown status outstanding', () => {
    expect(isOutstanding(null)).toBe(false);
    expect(canMatch(null)).toBe(false);
    expect(canMarkNoMatch(null)).toBe(false);
  });

  it('lets a marked transaction still be matched, but not marked twice', () => {
    expect(canMatch('no_match_needed')).toBe(true);
    expect(canMarkNoMatch('no_match_needed')).toBe(false);
    expect(canMatch('matched')).toBe(false);
    expect(canMatch('not_applicable')).toBe(false);
  });

  it('offers "outstanding" ahead of the statuses the database accepts', () => {
    expect(RECONCILIATION_FILTERS[0]).toBe('outstanding');
    expect(RECONCILIATION_FILTERS).toContain('no_match_needed');
  });
});

describe('rankCandidates', () => {
  const ctx = { unmatchedMinor: 300000n, counterpartyCompanyId: 'co-1', counterpartyContactId: null };

  it('puts an exact amount first, then the same party, then the earliest due date', () => {
    const ranked = rankCandidates([
      candidate({ id: 'late', due_date: '2026-12-20' }),
      candidate({ id: 'party', company_id: 'co-1', due_date: '2026-12-15' }),
      candidate({ id: 'exact', outstanding_minor: '300000', due_date: '2026-12-30' }),
      candidate({ id: 'early', due_date: '2026-11-15' }),
    ], ctx);
    expect(ranked.map(r => r.candidate.id)).toEqual(['exact', 'party', 'early', 'late']);
    expect(ranked[0].exactAmount).toBe(true);
    expect(ranked[1].sameParty).toBe(true);
  });

  it('matches a contact counterparty as well as a company', () => {
    const [first] = rankCandidates([candidate({ id: 'a' }), candidate({ id: 'b', contact_id: 'ct-9' })],
      { unmatchedMinor: 1n, counterpartyCompanyId: null, counterpartyContactId: 'ct-9' });
    expect(first.candidate.id).toBe('b');
    expect(first.sameParty).toBe(true);
  });

  it('keeps the database order when nothing else tells candidates apart', () => {
    const ranked = rankCandidates([candidate({ id: 'first' }), candidate({ id: 'second' })], ctx);
    expect(ranked.map(r => r.candidate.id)).toEqual(['first', 'second']);
  });

  it('suggests the smaller of what is left on each side', () => {
    const [small, big] = rankCandidates([
      candidate({ id: 'small', outstanding_minor: '125500', due_date: '2026-11-01' }),
      candidate({ id: 'big', outstanding_minor: '900000', due_date: '2026-11-02' }),
    ], ctx);
    expect(small.suggestedMinor).toBe(125500n);
    expect(big.suggestedMinor).toBe(300000n);
  });

  it('handles amounts beyond the safe integer range exactly', () => {
    const [r] = rankCandidates([candidate({ outstanding_minor: '9000000000000001' })],
      { unmatchedMinor: 9000000000000001n, counterpartyCompanyId: null, counterpartyContactId: null });
    expect(r.exactAmount).toBe(true);
    expect(r.suggestedMinor).toBe(9000000000000001n);
  });

  it('returns nothing for no candidates', () => {
    expect(rankCandidates([], ctx)).toEqual([]);
  });
});

describe('validMatchAmount', () => {
  it('accepts an amount within both limits', () => {
    expect(validMatchAmount(300000n, 300000n, 800000n)).toBe(true);
    expect(validMatchAmount(1n, 300000n, 800000n)).toBe(true);
  });

  it('refuses zero, negative, missing and over-limit amounts', () => {
    expect(validMatchAmount(0n, 300000n, 800000n)).toBe(false);
    expect(validMatchAmount(-5n, 300000n, 800000n)).toBe(false);
    expect(validMatchAmount(null, 300000n, 800000n)).toBe(false);
    expect(validMatchAmount(300001n, 300000n, 800000n)).toBe(false);
    expect(validMatchAmount(500n, 1000n, 499n)).toBe(false);
  });
});
