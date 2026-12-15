/**
 * The two agreed price boxes of a supplier pack: Agreed until and Allowed difference % (the rules and
 * words are lib/stock/agreedPriceRules.js). One piece for the pack sheet on an item's Suppliers tab,
 * + Add item and Set agreed terms on a supplier's Items tab, so they read the same everywhere.
 * Shown only for a supplier with agreed prices (the caller decides).
 *   value     { agreed_until: 'YYYY-MM-DD' or '', allowed_diff_pct: text }
 *   onChange  (key, text)
 *   today     the venue's day, so a date that has passed says so; venue: the currency for the date words
 */
import { agreedUntilHint } from '../../../../lib/stock/agreedPriceRules';
import { Field, uiSv as ui } from '../stockUi';

export default function AgreedTermsFields({ value, onChange, today = null, venue = null }) {
  const v = value || {};
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}>
      <Field label="Agreed until" hint={agreedUntilHint(v.agreed_until, { venue, today })}>
        <input type="date" value={v.agreed_until || ''} onChange={(e) => onChange('agreed_until', e.target.value)} aria-label="Agreed until" style={ui.input} />
      </Field>
      <Field label="Allowed difference %" hint="How far above the price an invoice can be before a credit request is raised. Empty: 0.">
        <input type="number" min="0" max="100" step="any" value={v.allowed_diff_pct ?? ''} onChange={(e) => onChange('allowed_diff_pct', e.target.value)} placeholder="0" aria-label="Allowed difference %" style={ui.input} />
      </Field>
    </div>
  );
}
