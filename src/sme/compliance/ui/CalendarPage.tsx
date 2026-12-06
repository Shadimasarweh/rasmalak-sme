'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { errorText } from '@/sme/api/client';
import { DataState } from '@/sme/ui/DataState';
import { PageHeader } from '@/sme/ui/PageHeader';
import { SmeGate } from '@/sme/profile/ui/SmeGate';
import { card, muted, secondaryButton } from '@/sme/ledger/ui/shared';
import type { ObligationView } from '../api/schemas';
import { monthGrid, shiftMonth } from '../domain/obligations';
import { useComplianceText } from './text';
import { obligationTitle, useChecklist } from './useChecklist';

const SHOWN = new Set(['needs_confirmation', 'scheduled', 'completed']);
const TONE: Record<string, { background: string; color: string; borderColor: string }> = {
  needs_confirmation: { background: 'var(--ds-warning-bg)', color: 'var(--ds-warning-text)', borderColor: 'var(--ds-warning-border)' },
  scheduled: { background: 'var(--ds-bg-tinted)', color: 'var(--ds-text-body)', borderColor: 'var(--ds-border-tinted)' },
  completed: { background: 'var(--ds-bg-card)', color: 'var(--ds-text-muted)', borderColor: 'var(--ds-border)' },
};

/** CMP-04: dated items by month, or as a list; estimates say so, and each item opens on the checklist. */
export function CalendarPage() {
  const C = useComplianceText();
  const { load, reload } = useChecklist();
  const [view, setView] = useState<'month' | 'list'>('month');
  const [shift, setShift] = useState(0);
  const d = load.status === 'ready' ? load.data : null;
  const dated = d ? d.items.filter(o => o.due_date && SHOWN.has(o.status)).sort((a, b) => a.due_date!.localeCompare(b.due_date!)) : [];
  const base = d ? { year: Number(d.today.slice(0, 4)), month: Number(d.today.slice(5, 7)) } : null;
  const at = base ? shiftMonth(base.year, base.month, shift) : null;
  const monthKey = at ? `${at.year}-${String(at.month).padStart(2, '0')}` : '';
  const inMonth = dated.filter(o => o.due_date!.startsWith(monthKey));
  const monthName = at ? C.intl.formatDate(new Date(Date.UTC(at.year, at.month - 1, 1)), { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  // 2023-01-01 was a Sunday, so 0..6 is Sunday..Saturday.
  const weekday = (i: number) => C.intl.formatDate(new Date(Date.UTC(2023, 0, 1 + i)), { weekday: 'short', timeZone: 'UTC' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader title={C.t('compliance.calendar.title')} description={C.t('compliance.calendar.description')}
        actions={<Link href="/sme/compliance/checklist" style={{ ...secondaryButton, textDecoration: 'none' }}>{C.t('compliance.calendar.checklist')}</Link>} />
      <SmeGate permission="sme.compliance.read">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div role="tablist" style={{ display: 'flex', gap: '6px' }}>
            {(['month', 'list'] as const).map(v => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
                style={{ ...secondaryButton, background: view === v ? 'var(--ds-primary)' : 'transparent', color: view === v ? 'var(--ds-on-primary)' : 'var(--ds-text-body)' }}>
                {C.t(`compliance.calendar.view.${v}`)}
              </button>
            ))}
          </div>
          {view === 'month' && at && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {/* Previous points back: right in RTL, left in LTR. */}
              <button type="button" aria-label={C.t('compliance.calendar.previous')} onClick={() => setShift(s => s - 1)} style={secondaryButton}>
                {C.isAr ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
              </button>
              <strong data-testid="calendar-month" style={{ fontSize: '14px', minWidth: '9rem', textAlign: 'center' }}>{monthName}</strong>
              <button type="button" aria-label={C.t('compliance.calendar.next')} onClick={() => setShift(s => s + 1)} style={secondaryButton}>
                {C.isAr ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
              </button>
            </div>
          )}
        </div>
        {load.status === 'loading' && <DataState state="loading" />}
        {load.status === 'failed' && <DataState state="failed" message={errorText(load.error, C.intl.locale)} onRetry={reload} />}

        {d && at && view === 'month' && (
          <>
            <div role="grid" aria-label={monthName} style={{ ...card, padding: '8px', display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '4px' }}>
              {Array.from({ length: 7 }, (_, i) => (
                <div key={`h${i}`} role="columnheader" style={{ ...muted, textAlign: 'center', paddingBlock: '4px' }}>{weekday((d.week_start + i) % 7)}</div>
              ))}
              {monthGrid(at.year, at.month, d.week_start).flat().map((day, i) => (
                <div key={day ?? `e${i}`} role="gridcell" data-date={day ?? undefined}
                  style={{ minHeight: '72px', padding: '4px', borderRadius: '8px', background: day === d.today ? 'var(--ds-bg-tinted)' : 'transparent',
                    border: day ? '0.5px solid var(--ds-border)' : 'none', display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
                  {day && <span style={{ fontSize: '11px', color: 'var(--ds-text-muted)', fontWeight: day === d.today ? 700 : 400 }}>{C.number(Number(day.slice(8)))}</span>}
                  {day && inMonth.filter(o => o.due_date === day).map(o => <CalendarChip key={o.id} item={o} />)}
                </div>
              ))}
            </div>
            {inMonth.length === 0 && <p style={muted}>{C.t('compliance.calendar.empty')}</p>}
          </>
        )}

        {d && view === 'list' && (
          dated.length === 0 ? <DataState state="empty" message={C.t('compliance.calendar.listEmpty')} /> : (
            <ul data-testid="calendar-list" style={{ ...card, listStyle: 'none', margin: 0, padding: 0 }}>
              {dated.map(o => (
                <li key={o.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', padding: '10px 14px', borderBlockEnd: '0.5px solid var(--ds-border)' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, minWidth: '7rem' }}>{C.date(o.due_date)}</span>
                  <Link href={`/sme/compliance/checklist#obligation-${o.id}`} style={{ fontSize: '14px', color: 'var(--ds-primary)', flex: '1 1 12rem' }}>{obligationTitle(C, o)}</Link>
                  <span style={muted}>{C.t(`compliance.checklist.status.${o.status}`)}{o.due_basis ? ` · ${C.t(`compliance.checklist.basis.${o.due_basis}`)}` : ''}</span>
                </li>
              ))}
            </ul>
          )
        )}
      </SmeGate>
    </div>
  );
}

function CalendarChip({ item: o }: { item: ObligationView }) {
  const C = useComplianceText();
  const label = `${obligationTitle(C, o)}${o.due_basis === 'estimated' ? ` (${C.t('compliance.checklist.basis.estimated')})` : ''}`;
  return (
    <Link href={`/sme/compliance/checklist#obligation-${o.id}`} title={label} data-testid="calendar-item" data-status={o.status}
      // The owner's own words may be in either language; let them truncate at their own end.
      dir="auto"
      style={{ display: 'block', fontSize: '11px', lineHeight: 1.3, padding: '2px 4px', borderRadius: '6px', border: '1px solid', textDecoration: o.status === 'completed' ? 'line-through' : 'none',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...TONE[o.status] }}>
      {label}
    </Link>
  );
}
