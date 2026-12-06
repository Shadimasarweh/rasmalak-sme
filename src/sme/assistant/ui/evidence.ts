'use client';

import type { EvidenceItem, EvidenceValue } from '@/ai/context/sliceTypes';
import type { useLedgerText } from '@/sme/ledger/ui/shared';

type L = ReturnType<typeof useLedgerText>;

function has(L: L, id: string): boolean {
  return Object.prototype.hasOwnProperty.call(L.intl.messages ?? {}, id);
}

function monthName(L: L, ym: string): string {
  return /^\d{4}-\d{2}$/.test(ym) ? L.intl.formatDate(new Date(`${ym}-01T00:00:00Z`), { month: 'long', year: 'numeric', timeZone: 'UTC' }) : ym;
}

/** Codes the tools return, in words: fact keys, applicability results, data statuses, calculators. */
function valueLabel(L: L, key: string, text: string): string {
  const code = text.replace(/^\((.*)\)$/, '$1');
  const candidates = [
    key === 'missing_facts' ? `sme.fact.${text}.label` : null,
    key === 'calculator' ? `calc.${text}.title` : null,
    key === 'result_for_this_business' ? `compliance.applies.result.${text}` : null,
    /_status$/.test(key) ? `kpi.status.${text}` : null,
    text !== code ? `sme.profile.factStatus.${code}` : null,
    `assistant.evidence.value.${text}`,
  ];
  const id = candidates.find((c): c is string => !!c && has(L, c));
  return id ? L.t(id) : text;
}

/** A tool's figure as the reader's locale writes it: money from minor units, percentages, dates, codes in words. */
export function formatEvidenceValue(L: L, key: string, value: EvidenceValue | EvidenceValue[]): string {
  if (Array.isArray(value)) return value.map(v => formatEvidenceValue(L, key, v)).join(L.isAr ? '، ' : ', ');
  if (value === null) return '—';
  if (typeof value === 'boolean') return L.t(value ? 'sme.profile.yes' : 'sme.profile.no');
  const text = String(value);
  if (/_minor$/.test(key) && /^-?\d+$/.test(text)) return L.amount(text, 'JOD');
  if (/_pct$/.test(key) && /^-?\d+(\.\d+)?$/.test(text)) return `${L.decimal(text)}${L.isAr ? '٪' : '%'}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return L.date(text);
  if (/^\d{4}-\d{2}$/.test(text)) return monthName(L, text);
  if (typeof value === 'number') return L.number(value);
  return valueLabel(L, key, text);
}

/** Internal provenance the reader does not need in the drawer (the trace keeps it). */
export const HIDDEN_KEYS = new Set(['assumptions', 'error_fields', 'rule_version_ids']);

/** Field names for people, from the module that owns the figure, else the assistant's own names. */
export function evidenceKeyLabel(L: L, e: EvidenceItem, key: string): string {
  if (/_status$/.test(key) && key !== 'status') return L.t('assistant.evidence.key.status', { name: evidenceKeyLabel(L, e, key.replace(/_status$/, '')) });
  const base = key.replace(/_(minor|pct|ratio)$/, '');
  const candidates = [
    `assistant.evidence.key.${base}`,
    e.kind === 'profile_facts' ? `sme.fact.${key}.label` : null,
    e.kind === 'financial_summary' ? `kpi.metric.${base}` : null,
    e.kind === 'calculation' && typeof e.values.calculator === 'string' ? `calc.${e.values.calculator}.figure.${base}` : null,
  ];
  const id = candidates.find((c): c is string => !!c && has(L, c));
  return id ? L.t(id) : base.replace(/_/g, ' ');
}

/** The item's title in the reader's language; rules and lessons already come in it. */
export function evidenceTitle(L: L, e: EvidenceItem): string {
  const [prefix, rest = ''] = e.id.split(/:(.*)/s);
  switch (prefix) {
    case 'summary': case 'transactions': return L.t(`assistant.evidence.label.${prefix}`, { month: monthName(L, rest) });
    case 'receivables': case 'payables': case 'hiring': case 'profile': return L.t(`assistant.evidence.label.${prefix}`);
    case 'forecast': return has(L, `assistant.evidence.label.forecast_${rest}`) ? L.t(`assistant.evidence.label.forecast_${rest}`) : e.label;
    case 'calc': {
      const code = typeof e.values.calculator === 'string' ? e.values.calculator : rest;
      return has(L, `calc.${code}.title`) ? L.t('assistant.evidence.label.calc', { name: L.t(`calc.${code}.title`) }) : e.label;
    }
    case 'legal': return rest === 'not_reviewed' ? L.t('assistant.evidence.label.not_reviewed') : e.label;
    default: return e.label;
  }
}

export function isExternal(ref: string | null): boolean {
  return !!ref && /^https:\/\//.test(ref);
}

export function kindLabel(L: L, e: EvidenceItem): string {
  return L.t(`assistant.evidence.kind.${e.kind}`);
}
