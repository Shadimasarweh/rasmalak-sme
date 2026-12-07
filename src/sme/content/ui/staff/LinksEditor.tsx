'use client';

import { useState } from 'react';
import { smeApi, errorText } from '@/sme/api/client';
import { CALCULATOR_CODES } from '@/sme/calc/core/types';
import { FormError, card, input, secondaryButton } from '@/sme/ledger/ui/shared';
import { useLearnText } from '../text';

/** W3b-03: what connects a lesson to alerts (competency tags) and to calculators ("Try it in my business"). */
export function LinksEditor({ orgId, itemId, competencyTags, toolCodes }: { orgId: string; itemId: string; competencyTags: string[]; toolCodes: string[] }) {
  const T = useLearnText();
  const [tags, setTags] = useState(competencyTags.join(', '));
  const [tools, setTools] = useState<string[]>(toolCodes);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setState('saving');
    setError(null);
    const competency_tags = tags.split(',').map(t => t.trim()).filter(Boolean);
    const r = await smeApi(`/api/staff/v1/content/${itemId}/links`, { orgId, method: 'POST', body: { competency_tags, tool_codes: tools } });
    if (!r.ok) { setState('idle'); setError(errorText(r.error, T.intl.locale)); return; }
    setState('saved');
  };

  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: '10px' }} aria-labelledby="content-links">
      <h2 id="content-links" style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>{T.t('learn.staff.links.title')}</h2>
      <p style={{ fontSize: '12px', color: 'var(--ds-text-muted)', margin: 0 }}>{T.t('learn.staff.links.description')}</p>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
        {T.t('learn.staff.links.competency')}
        <input dir="ltr" value={tags} onChange={e => { setTags(e.target.value); setState('idle'); }} style={input} placeholder="collections, cash_planning" />
      </label>
      <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }}>
        <legend style={{ fontSize: '13px', marginBottom: '4px' }}>{T.t('learn.staff.links.tools')}</legend>
        {CALCULATOR_CODES.map(code => (
          <label key={code} style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', fontSize: '13px' }}>
            <input type="checkbox" checked={tools.includes(code)}
              onChange={e => { setTools(t => (e.target.checked ? [...t, code] : t.filter(c => c !== code))); setState('idle'); }} />
            {T.t(`calc.${code}.title`)}
          </label>
        ))}
      </fieldset>
      <FormError message={error} />
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <button type="button" style={secondaryButton} disabled={state === 'saving'} onClick={() => void save()}>{T.t('learn.staff.links.save')}</button>
        {state === 'saved' && <span role="status" style={{ fontSize: '12px', color: 'var(--ds-text-muted)' }}>{T.t('learn.staff.links.saved')}</span>}
      </div>
    </section>
  );
}
