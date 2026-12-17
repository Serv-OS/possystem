/**
 * Print label, for something just made (5.12.318): the Manager app's Kitchen and its recipe cards. Press it,
 * choose the printer (LabelPrinterPicker), and the batch label goes to that printer at this site.
 *
 * The allergens and the use by come from the recipe card at this site (stock_recipe_card), read when it is
 * pressed. When the card cannot be read nothing is printed: a label must never say "Allergens: none" because
 * a read failed.
 *   client, locationId, recipeId | menuItemId   whose recipe
 *   name, qty, unit, madeAt, madeBy, lot         what the label says (madeAt: now when left out)
 */
import { useRef, useState } from 'react';
import { printLabel } from '../lib/labelPrint';
import { batchLabelDoc, labelCols, useByFrom as labelUseByDate } from '../lib/stock/batchLabel';
import { readRecipeCard } from '../lib/recipeCard';
import { getVenueClock } from '../lib/locationTime';
import { activeCountry } from '../lib/regionPack';
import { useLabelPrinter } from './LabelPrinterPicker';
import { Icon } from './ServOSIcons';

export const NO_CARD = 'The allergens could not be read, so no label was printed. Try again.';

export default function BatchLabelButton({ client, locationId, recipeId = null, menuItemId = null, name, qty = null, unit = '', madeAt = null, madeBy = null, lot = null, style }) {
  const { pick, picker } = useLabelPrinter({ siteId: locationId, client });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);   // { words, bad }
  const lock = useRef(false);
  const go = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setSaid(null);
    try {
      const [{ card, error }, clock] = await Promise.all([readRecipeCard(client, locationId, { recipeId, menuItemId }), getVenueClock(locationId).catch(() => null)]);
      // a card with no name and no allergen list is a recipe the database does not know: refused like a failed read
      if (error || !card || !card.name || !Array.isArray(card.allergens)) { setSaid({ words: NO_CARD, bad: true }); return; }
      const choice = await pick();
      if (!choice?.printer) { if (choice?.error) setSaid({ words: choice.error, bad: true }); return; }
      const at = madeAt || new Date().toISOString();
      const tz = clock?.timezone || null;
      const r = await printLabel((p, spec) => batchLabelDoc({
        name: name || card.name, madeAt: at, useBy: labelUseByDate(new Date(at), card.use_by_days, tz), allergens: card.allergens,
        madeBy, lot, qty, unit, venueTz: tz, country: activeCountry(),
      }, { cols: labelCols({ ...p, cols: spec?.cols }) }), {
        label: `Batch label: ${name || card.name}`, metadata: { kind: 'batch', location_id: locationId, recipe_id: recipeId },
        printer: choice.printer, locationId,
      });
      setSaid(r.ok ? { words: `Label sent to ${r.printer || 'the printer'}.`, bad: false } : { words: r.error || 'The label did not print.', bad: true });
    } finally { lock.current = false; setBusy(false); }
  };
  return (
    <>
      <button type="button" onClick={go} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 48, padding: '0 16px', borderRadius: 12, border: '1px solid var(--bdr2, var(--bdr))', background: 'transparent', color: 'var(--t1)', fontFamily: 'inherit', fontSize: 17, fontWeight: 700, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, ...style }}>
        <Icon name="printer" size={20} />{busy ? 'Printing…' : 'Print label'}
      </button>
      {said && <div role="status" style={{ fontSize: 15, color: said.bad ? 'var(--red)' : 'var(--grn)', marginTop: 6, lineHeight: 1.4, flexBasis: '100%' }}>{said.words}</div>}
      {picker}
    </>
  );
}
