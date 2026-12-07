/**
 * Learning recommendations (W3b-03, F2.10, LRN-03). Pure and versioned: the same inputs always give
 * the same ranked list, and every item says why it is there. Lessons are matched to open actions
 * through competency tags, then to the business profile; a lesson written for another legal form or
 * sector is left out rather than ranked low. Weak data lowers the confidence of the whole list and
 * says so, because the actions behind it were computed from that data.
 */
export const RECOMMEND_VERSION = 'rec-1.0.0';

export type ActionSeverity = 'info' | 'warning' | 'critical';
export type LessonLevel = 'beginner' | 'intermediate' | 'advanced';
export type EvidenceGrade = 'A' | 'B' | 'C' | 'insufficient';

export interface OpenActionInput { id: string; ruleCode: string; severity: ActionSeverity; competencyTags: string[] }
export interface LessonInput { itemId: string; slug: string; level: LessonLevel | null; competencyTags: string[]; segments: string[]; legalForms: string[] }
export interface ProgressInput { itemId: string; completed: boolean }

export interface RecommendInput {
  actions: OpenActionInput[];
  profile: { sector: string | null; legalForm: string | null };
  lessons: LessonInput[];
  progress: ProgressInput[];
  /** Grade of the ledger data the actions came from; null when the reader cannot see the ledger. */
  evidence: EvidenceGrade | null;
  limit?: number;
}

export type ReasonKey = 'open_action' | 'in_progress' | 'matches_sector' | 'matches_legal_form' | 'starter';
export interface Reason { key: ReasonKey; ruleCodes?: string[] }

export interface Recommendation {
  itemId: string;
  slug: string;
  score: number;
  /** Most important first. */
  reasons: Reason[];
  /** The open actions this lesson helps with, so an action can link to it. */
  actionIds: string[];
}

export interface RecommendResult {
  version: string;
  confidence: 'normal' | 'low';
  confidenceReason: 'weak_evidence' | null;
  items: Recommendation[];
  /** The best lesson for each open action, chosen before the list is cut to its limit. */
  byAction: Record<string, string>;
}

const SEVERITY_WEIGHT: Record<ActionSeverity, number> = { critical: 30, warning: 20, info: 10 };
const ACTION_SCORE_CAP = 60;
const IN_PROGRESS = 8;
const PROFILE_MATCH = 5;
const STARTER = 1;
const LEVEL_ORDER: Record<LessonLevel, number> = { beginner: 0, intermediate: 1, advanced: 2 };

export function recommendLessons(input: RecommendInput): RecommendResult {
  const limit = input.limit ?? 5;
  const progress = new Map(input.progress.map(p => [p.itemId, p]));
  const { sector, legalForm } = input.profile;
  const items: Recommendation[] = [];

  for (const lesson of input.lessons) {
    const state = progress.get(lesson.itemId);
    if (state?.completed) continue;
    if (lesson.legalForms.length > 0 && legalForm && !lesson.legalForms.includes(legalForm)) continue;
    if (lesson.segments.length > 0 && sector && !lesson.segments.includes(sector)) continue;

    const tags = new Set(lesson.competencyTags);
    const matched = input.actions.filter(a => a.competencyTags.some(t => tags.has(t)));
    const reasons: Reason[] = [];
    let score = 0;

    if (matched.length > 0) {
      score += Math.min(ACTION_SCORE_CAP, matched.reduce((s, a) => s + SEVERITY_WEIGHT[a.severity], 0));
      reasons.push({ key: 'open_action', ruleCodes: [...new Set(matched.map(a => a.ruleCode))].sort() });
    }
    if (state) { score += IN_PROGRESS; reasons.push({ key: 'in_progress' }); }
    if (sector && lesson.segments.includes(sector)) { score += PROFILE_MATCH; reasons.push({ key: 'matches_sector' }); }
    if (legalForm && lesson.legalForms.includes(legalForm)) { score += PROFILE_MATCH; reasons.push({ key: 'matches_legal_form' }); }
    if (reasons.length === 0) {
      // Nothing points at this lesson; only a beginner lesson is worth suggesting as a start.
      if (lesson.level !== 'beginner') continue;
      score += STARTER;
      reasons.push({ key: 'starter' });
    }
    items.push({ itemId: lesson.itemId, slug: lesson.slug, score, reasons, actionIds: matched.map(a => a.id).sort() });
  }

  const level = (slug: string) => {
    const l = input.lessons.find(x => x.slug === slug)?.level;
    return l ? LEVEL_ORDER[l] : 1;
  };
  items.sort((a, b) => b.score - a.score || level(a.slug) - level(b.slug) || a.slug.localeCompare(b.slug));

  const byAction: Record<string, string> = {};
  for (const item of items) for (const id of item.actionIds) byAction[id] ??= item.slug;

  const weak = input.evidence === 'C' || input.evidence === 'insufficient';
  return {
    version: RECOMMEND_VERSION,
    confidence: weak ? 'low' : 'normal',
    confidenceReason: weak ? 'weak_evidence' : null,
    items: items.slice(0, limit),
    byAction,
  };
}
