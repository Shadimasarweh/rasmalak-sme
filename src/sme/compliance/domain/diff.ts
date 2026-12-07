import { diffLines, type DiffLine } from '@/sme/content/diff';

/** What a reviewer compares between two versions of a rule: everything businesses and calculators read. */
export interface ComparableRuleVersion {
  effective_from: string;
  effective_to: string | null;
  summary_en: string;
  summary_ar: string;
  interpretation_en: string | null;
  interpretation_ar: string | null;
  applicability: unknown;
  parameters: unknown;
  source_ids: string[];
}

export function ruleVersionText(v: ComparableRuleVersion): string {
  const { effective_from, effective_to, summary_en, summary_ar, interpretation_en, interpretation_ar, applicability, parameters, source_ids } = v;
  return JSON.stringify({ effective_from, effective_to, summary_en, summary_ar, interpretation_en, interpretation_ar, applicability, parameters,
    source_ids: [...source_ids].sort() }, null, 2);
}

export function diffRuleVersions(before: ComparableRuleVersion | null, after: ComparableRuleVersion): DiffLine[] {
  return diffLines(before ? ruleVersionText(before) : '', ruleVersionText(after));
}
