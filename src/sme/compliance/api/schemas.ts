import { z } from 'zod';
import { condSchema } from '../domain/conditions';
import type { Evaluation, FactSet } from '../domain/evaluate';
import { obligationTemplateSchema, type ObligationRow } from '../domain/obligations';

export const TOPIC_CODE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const SOURCE_CATEGORIES = [
  'registration', 'licensing', 'tax', 'einvoicing', 'labour', 'ssc', 'pdp', 'payments', 'finance', 'consumer', 'trade', 'sector', 'other',
] as const;
export const TOPIC_DOMAINS = [
  'registration', 'licensing', 'income_tax', 'sales_tax', 'einvoicing', 'labour', 'ssc', 'pdp', 'consumer', 'trade', 'sector', 'other',
] as const;
export const RULE_STATES = ['draft', 'in_review', 'approved', 'published', 'retired'] as const;
export type RuleState = (typeof RULE_STATES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const required = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).nullable().optional();

// ── Staff: sources ──────────────────────────────────────────

export const sourceBody = z.object({
  authority_en: z.string().trim().min(2).max(200),
  authority_ar: z.string().trim().min(2).max(200),
  title_en: z.string().trim().min(2).max(300),
  title_ar: z.string().trim().min(2).max(300),
  official_url: z.string().trim().max(1000).regex(/^https:\/\/\S+$/),
  document_reference: optional(200),
  document_date: isoDate.nullable().optional(),
  category: z.enum(SOURCE_CATEGORIES),
}).strict();

export const approveSourceBody = z.object({ content_hash: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional() }).strict();
export const archiveSourceBody = z.object({ superseded_by: z.string().uuid().nullable().optional() }).strict();

// ── Staff: rule versions ────────────────────────────────────

/** A whole draft; parameters are checked against the topic in the route (ruleParams.ts). */
export const ruleDraft = z.object({
  effective_from: isoDate,
  effective_to: isoDate.nullable().optional(),
  summary_en: required(2000),
  summary_ar: required(2000),
  interpretation_en: optional(8000),
  interpretation_ar: optional(8000),
  applicability: condSchema,
  parameters: z.record(z.string(), z.unknown()).default({}),
  source_ids: z.array(z.string().uuid()).min(1).max(20),
  obligation_template: obligationTemplateSchema.nullable().optional(),
  change_note: optional(1000),
}).strict().refine(d => !d.effective_to || d.effective_to > d.effective_from, { path: ['effective_to'], message: 'ends before it starts' });
export type RuleDraft = z.infer<typeof ruleDraft>;

export const createVersionBody = z.object({ topic_code: z.string().max(80).regex(TOPIC_CODE), draft: ruleDraft }).strict();
export const approveBody = z.object({ note: z.string().trim().max(2000).optional() }).strict();
export const requestChangesBody = z.object({ note: z.string().trim().min(1).max(2000) }).strict();
export const retireBody = z.object({ reason: z.string().trim().min(1).max(1000) }).strict();

// ── Shapes the screens read ─────────────────────────────────

export interface LegalSource {
  id: string;
  authority_en: string; authority_ar: string;
  title_en: string; title_ar: string;
  official_url: string;
  document_reference: string | null;
  document_date: string | null;
  category: string;
  review_state: 'unreviewed' | 'approved' | 'archived';
  reviewed_at: string | null;
  superseded_by: string | null;
}

export interface LegalTopic { id: string; code: string; domain: string; title_en: string; title_ar: string; param_units: Record<string, string>; sort_order: number }

export interface PublishedRuleVersion {
  id: string;
  version: number;
  effective_from: string;
  effective_to: string | null;
  summary_en: string; summary_ar: string;
  interpretation_en: string | null; interpretation_ar: string | null;
  parameters: Record<string, { value: string; unit: string }>;
  source_ids: string[];
  reviewer_name: string | null;
  approved_at: string | null;
  published_at: string | null;
  change_note: string | null;
}

export interface TopicSummary {
  code: string; domain: string; title_en: string; title_ar: string;
  current: Pick<PublishedRuleVersion, 'version' | 'effective_from' | 'effective_to' | 'approved_at'> | null;
  next: Pick<PublishedRuleVersion, 'version' | 'effective_from'> | null;
}

export interface TopicDetail {
  topic: Omit<LegalTopic, 'id' | 'param_units' | 'sort_order'>;
  today: string;
  current: PublishedRuleVersion | null;
  next: PublishedRuleVersion | null;
  others: PublishedRuleVersion[];
  sources: LegalSource[];
}

export interface StaffRuleVersion extends PublishedRuleVersion {
  topic_id: string;
  state: RuleState;
  applicability: unknown;
  obligation_template: unknown;
  author_id: string;
  reviewer_id: string | null;
  review_note: string | null;
  submitted_at: string | null;
  retired_at: string | null;
  retired_reason: string | null;
  updated_at: string;
}

// ── CMP-01 ──────────────────────────────────────────────────

export interface ApplicabilityRule {
  id: string;
  version: number;
  effective_from: string;
  effective_to: string | null;
  summary_en: string; summary_ar: string;
  interpretation_en: string | null; interpretation_ar: string | null;
  source_ids: string[];
  reviewer_name: string | null;
  approved_at: string | null;
  /** The reviewer's dated template, when there is one: such a rule can add an item to the checklist. */
  obligation: { title_en: string; title_ar: string; priority: string } | null;
}

export interface ApplicabilityItem extends Evaluation {
  topic: { code: string; title_en: string; title_ar: string };
  rule: ApplicabilityRule;
}

export interface ApplicabilityView {
  today: string;
  items: ApplicabilityItem[];
  /** Topics with no reviewed version in force: nothing is said about them. */
  not_reviewed: Array<{ code: string; title_en: string; title_ar: string }>;
  facts: FactSet;
  sources: LegalSource[];
}

// ── CMP-02, CMP-04 ──────────────────────────────────────────

const reminderOffsets = z.array(z.number().int().min(0).max(60)).max(5);

export const ownerObligationBody = z.object({
  title: z.string().trim().min(2).max(200),
  due_date: isoDate.nullable().optional(),
  due_basis: z.enum(['owner_entered', 'estimated']).optional(),
  priority: z.enum(['high', 'normal', 'low']).optional(),
  reminder_offsets_days: reminderOffsets.optional(),
}).strict();
export const fromRuleBody = z.object({ topic_code: z.string().max(80).regex(TOPIC_CODE) }).strict();
export const confirmObligationBody = z.object({
  due_date: isoDate,
  due_basis: z.enum(['verified_rule', 'owner_entered', 'estimated']),
  reminder_offsets_days: reminderOffsets.optional(),
}).strict();
export const completeObligationBody = z.object({ note: z.string().trim().max(1000).optional() }).strict();
export const dismissObligationBody = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

export interface ObligationView extends ObligationRow {
  /** For items from a rule: its topic, dates and first source, for the links on the checklist. */
  rule: { topic_code: string; topic_en: string; topic_ar: string; effective_from: string; effective_to: string | null; source_url: string | null; source_en: string | null; source_ar: string | null } | null;
}

export interface ChecklistView { today: string; week_start: number; items: ObligationView[] }
