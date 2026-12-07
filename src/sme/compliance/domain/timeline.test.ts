import { describe, expect, it } from 'vitest';
import { topicTimeline, versionStatus } from './timeline';

const v1 = { id: 'v1', effective_from: '2026-01-01', effective_to: '2027-01-01' };
const v2 = { id: 'v2', effective_from: '2027-01-01', effective_to: '2027-06-01' };
const v3 = { id: 'v3', effective_from: '2027-06-01', effective_to: null };

describe('topic timeline', () => {
  it('keeps the current version in force until an amendment’s date', () => {
    expect(versionStatus(v1, '2026-12-31')).toBe('in_force');
    expect(versionStatus(v2, '2026-12-31')).toBe('scheduled');
    const t = topicTimeline([v3, v1, v2], '2026-12-31');
    expect(t.current?.id).toBe('v1');
    expect(t.next?.id).toBe('v2');
    expect(t.others.map(v => v.id)).toEqual(['v3']);
  });

  it('switches on the effective date, which belongs to the new version', () => {
    expect(versionStatus(v1, '2027-01-01')).toBe('ended');
    const t = topicTimeline([v1, v2, v3], '2027-01-01');
    expect(t.current?.id).toBe('v2');
    expect(t.next?.id).toBe('v3');
    expect(t.others.map(v => v.id)).toEqual(['v1']);
  });

  it('has nothing in force before the first version or after a version that ended with no successor', () => {
    expect(topicTimeline([v1], '2025-12-31')).toMatchObject({ current: null, next: v1 });
    expect(topicTimeline([v1], '2027-02-01')).toMatchObject({ current: null, next: null, others: [v1] });
    expect(topicTimeline([], '2026-01-01')).toEqual({ current: null, next: null, others: [] });
  });
});
