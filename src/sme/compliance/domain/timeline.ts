// Which published version of a topic is in force on a date. Versions are half-open
// [effective_from, effective_to); the database keeps published versions of a topic from overlapping.

export interface DatedVersion { effective_from: string; effective_to: string | null }
export type VersionStatus = 'in_force' | 'scheduled' | 'ended';

export function versionStatus(v: DatedVersion, today: string): VersionStatus {
  if (v.effective_from > today) return 'scheduled';
  return v.effective_to !== null && v.effective_to <= today ? 'ended' : 'in_force';
}

/** The version in force today, the next one scheduled, and the rest newest first. */
export function topicTimeline<T extends DatedVersion>(versions: T[], today: string): { current: T | null; next: T | null; others: T[] } {
  const sorted = [...versions].sort((a, b) => b.effective_from.localeCompare(a.effective_from));
  const current = sorted.find(v => versionStatus(v, today) === 'in_force') ?? null;
  const scheduled = sorted.filter(v => versionStatus(v, today) === 'scheduled');
  const next = scheduled.length ? scheduled[scheduled.length - 1] : null;
  return { current, next, others: sorted.filter(v => v !== current && v !== next) };
}
