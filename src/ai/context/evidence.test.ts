import { describe, expect, it } from 'vitest';
import { computeEvidenceHash } from '../contextHash';
import { selectEvidence } from './contextSelector';
import type { EvidenceItem } from './sliceTypes';

const item = (id: string, size = 10): EvidenceItem => ({ id, kind: 'transactions', label: 'x'.repeat(size), values: { n: 1 }, as_of: null, source_ref: null });

describe('evidence', () => {
  it('keeps evidence within the budget in the order given and reports what it dropped', () => {
    const s = selectEvidence([item('a'), item('b', 4000), item('c')], 200);
    expect(s.evidence.map(e => e.id)).toEqual(['a', 'c']);
    expect(s.dropped).toEqual(['b']);
  });

  it('hashes the same evidence the same way whatever the order', async () => {
    const a = { ...item('a'), values: { y: 2, x: 1 } };
    const b = item('b');
    expect(await computeEvidenceHash([a, b])).toBe(await computeEvidenceHash([b, { ...a, values: { x: 1, y: 2 } }]));
    expect(await computeEvidenceHash([a])).not.toBe(await computeEvidenceHash([{ ...a, values: { x: 1, y: 3 } }]));
  });
});
