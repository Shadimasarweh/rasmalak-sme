'use client';

import { useLedgerText } from '@/sme/ledger/ui/shared';

/** Compliance screen text, with the date and figure formats rule versions need. */
export function useComplianceText() {
  const L = useLedgerText();
  /** Versions end before effective_to; people read the last day they cover. */
  const period = (from: string, to: string | null) =>
    to ? L.t('compliance.topic.period.closed', { from: L.date(from), to: L.date(dayBefore(to)) }) : L.t('compliance.topic.period.open', { from: L.date(from) });
  const param = (p: { value: string; unit: string }) => {
    if (p.unit === 'money_minor') return L.amount(p.value, 'JOD');
    if (p.unit === 'percent') return `${L.decimal(p.value)}${L.t('compliance.staff.editor.unit.percent')}`;
    return L.decimal(p.value);
  };
  const paramLabel = (key: string) => {
    const id = `compliance.param.${key}`;
    return L.intl.messages[id] ? L.t(id) : key;
  };
  return { ...L, period, param, paramLabel };
}

export function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
