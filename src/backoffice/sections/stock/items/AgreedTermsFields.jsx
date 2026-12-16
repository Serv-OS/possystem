/**
 * The two agreed price boxes of a supplier pack: Agreed until and Allowed difference % (the rules and
 * words are lib/stock/agreedPriceRules.js). One piece for the pack sheet on an item's Suppliers tab,
 * + Add item and Set agreed terms on a supplier's Items tab, so they read the same everywhere.
 * Shown only for a supplier with agreed prices (the caller decides).
 *   value     { agreed_until: 'YYYY-MM-DD' or '', allowed_diff_pct: text, clear_until?, clear_pct? }
 *   onChange  (key, value)
 *   today     the venue's day, so a date that has passed says so; venue: the currency for the date words
 *   bulk      Set agreed terms (many packs): an empty box keeps each pack's own value, and a Clear tick
 *             under each box empties it on every ticked pack (agreedBulkPatch)
 */
import { agreedUntilHint } from '../../../../lib/stock/agreedPriceRules';
import { Field, uiSv as ui } from '../stockUi';

const tickRow = { display: 'flex', gap: 7, alignItems: 'center', fontSize: 16, color: 'var(--t2)', marginTop: 6, minHeight: 32 };

export default function AgreedTermsFields({ value, onChange, today = null, venue = null, bulk = false }) {
  const v = value || {};
  const clearUntil = bulk && v.clear_until === true;
  const clearPct = bulk && v.clear_pct === true;
  const untilHint = clearUntil ? 'Cleared on every checked item: no end date.'
    : bulk && !v.agreed_until ? 'Empty: each checked item keeps its own date.'
    : agreedUntilHint(v.agreed_until, { venue, today });
  const pctHint = clearPct ? 'Cleared on every checked item: 0% allowed.'
    : `How far above the price an invoice can be before a credit request is raised. ${bulk ? 'Empty: each checked item keeps its own.' : 'Empty: 0.'}`;
  const clear = (key, box, on) => { onChange(key, on); if (on) onChange(box, ''); };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}>
      <Field label="Agreed until" hint={untilHint}>
        <input type="date" value={clearUntil ? '' : (v.agreed_until || '')} disabled={clearUntil} onChange={(e) => onChange('agreed_until', e.target.value)} aria-label="Agreed until" style={ui.input} />
        {bulk && <label style={tickRow}><input type="checkbox" checked={clearUntil} onChange={(e) => clear('clear_until', 'agreed_until', e.target.checked)} /> Clear it on every checked item</label>}
      </Field>
      <Field label="Allowed difference %" hint={pctHint}>
        <input type="number" min="0" max="100" step="any" value={clearPct ? '' : (v.allowed_diff_pct ?? '')} disabled={clearPct} onChange={(e) => onChange('allowed_diff_pct', e.target.value)} placeholder={bulk ? '' : '0'} aria-label="Allowed difference %" style={ui.input} />
        {bulk && <label style={tickRow}><input type="checkbox" checked={clearPct} onChange={(e) => clear('clear_pct', 'allowed_diff_pct', e.target.checked)} /> Clear it on every checked item</label>}
      </Field>
    </div>
  );
}
