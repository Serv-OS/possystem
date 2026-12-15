/**
 * Agreed prices on a supplier pack (Stock items > Suppliers, + Add item, the supplier's Items tab).
 *
 * A company supplier with "Accept price changes from this supplier" unticked has agreed prices. Each of
 * its packs may carry an Agreed until date (empty = no end) and an Allowed difference % (empty = 0).
 * When an invoice is posted, a line charged above the agreed price x (1 + allowed %) on an invoice
 * dated on or before Agreed until raises a credit request (stock_post_invoice). After that day the
 * agreement has ended: later invoices are not checked, and the cell says so.
 * stock_save_supplier_item already writes both fields (agreed_until as a date, allowed_diff_pct as a
 * percent from 0 to 100; an empty value clears it).
 *
 * Where they are set: the pack sheet on an item's Suppliers tab, + Add item, and Set agreed terms for
 * the ticked rows of the supplier's Items tab. Clone item and Make it a new item copy them with the
 * pack. The boxes show ONLY for a supplier with agreed prices.
 *
 * Dates read the venue's way (venueDate.fmtYmd): '31 Mar 2027' at a UK venue, 'Mar 31, 2027' at a
 * US one, the same as the Next price cell beside it.
 */

import { fmtYmd } from '../venueDate.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v) => (DAY.test(String(v || '').slice(0, 10)) ? String(v).slice(0, 10) : '');

/** True only when the supplier says agreed prices (the box is unticked). Unknown is not agreed. */
export const hasAgreedPrices = (supplier) => supplier?.accepts_price_changes === false;

/**
 * Whether a supplier has agreed prices, from its stockApi.supplierDetail answer: true, false, or
 * null when it could not be read (a supplier only linked at sites this login cannot reach, or a
 * failed read). null is never shown as "Accepts price changes".
 */
export function agreedFromRead(r) {
  const s = r?.error ? null : r?.data?.supplier;
  if (!s || typeof s.accepts_price_changes !== 'boolean') return null;
  return s.accepts_price_changes === false;
}

/** The two boxes as text for a form, from a supplier pack row. */
export function agreedDraft(si) {
  const until = dayOf(si?.agreed_until);
  const pct = si?.allowed_diff_pct === null || si?.allowed_diff_pct === undefined || si?.allowed_diff_pct === '' ? '' : String(Number(si.allowed_diff_pct));
  return { agreed_until: until, allowed_diff_pct: pct === 'NaN' ? '' : pct };
}

/**
 * What to send and what to say. { patch, problem }: patch is {} when the supplier accepts price
 * changes (nothing is sent, so nothing already stored is touched), else both keys, null when empty.
 */
export function agreedPatch(draft, applies) {
  if (!applies) return { patch: {}, problem: null };
  const until = String(draft?.agreed_until ?? '').trim();
  const pctText = String(draft?.allowed_diff_pct ?? '').trim();
  if (until && (!DAY.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`)))) {
    return { patch: null, problem: 'Pick the Agreed until date again, or clear it.' };
  }
  let pct = null;
  if (pctText !== '') {
    pct = Number(pctText);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { patch: null, problem: 'Allowed difference must be a number from 0 to 100.' };
  }
  return { patch: { agreed_until: until || null, allowed_diff_pct: pct }, problem: null };
}

/**
 * The two fields of a pack, to copy them with it (Clone item, Make it a new item): {} when the pack
 * has neither, so a copy of a pack with no terms sends exactly what it always did.
 */
export function agreedCopy(si) {
  const until = dayOf(si?.agreed_until) || null;
  const raw = si?.allowed_diff_pct;
  const pct = raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw)) ? null : Number(raw);
  return until === null && pct === null ? {} : { agreed_until: until, allowed_diff_pct: pct };
}

/** '31 Mar 2027' at a UK venue, 'Mar 31, 2027' at a US one (venue: a currency code, or the active venue). */
export function dayText(day, venue = null) {
  const d = dayOf(day);
  return d ? fmtYmd(d, { venue }) : '';
}

/** True when the agreement ended before today (both 'YYYY-MM-DD', today the venue's day). */
export function agreedEnded(si, today = null) {
  const until = dayOf(si?.agreed_until);
  const now = dayOf(today);
  return !!(until && now && until < now);
}

/**
 * The cell in the supplier list of an item and of a supplier: "Until 31 Mar 2027, 2% allowed",
 * "No end date, 0% allowed", or once the day has passed "Ended 1 Jan 2026, invoices after it are not
 * checked". opts: { venue, today }.
 */
export function agreedWords(si, { venue = null, today = null } = {}) {
  const d = agreedDraft(si);
  if (agreedEnded(si, today)) return `Ended ${dayText(d.agreed_until, venue)}, invoices after it are not checked`;
  const until = d.agreed_until ? `Until ${dayText(d.agreed_until, venue)}` : 'No end date';
  return `${until}, ${d.allowed_diff_pct === '' ? '0' : d.allowed_diff_pct}% allowed`;
}

/** The hint under the Agreed until box. */
export function agreedUntilHint(until, { venue = null, today = null } = {}) {
  const d = dayOf(until);
  if (!d) return 'Empty: the agreed price has no end date.';
  if (agreedEnded({ agreed_until: d }, today)) return `This day has passed: invoices after ${dayText(d, venue)} are not checked.`;
  return `The agreed price holds to ${dayText(d, venue)}.`;
}

/**
 * The saves of Set agreed terms on a supplier's Items tab: one stock_save_supplier_item per ticked
 * pack, with only the two fields (patch, from agreedPatch) so nothing else on the pack changes, its
 * row version, and a site it is ordered at in this login's list (the save checks rights at a site).
 * rows: stock_prices_page rows; siteIds: the sites the tab shows.
 */
export function agreedBulkSaves(rows, patch, siteIds = []) {
  const reach = new Set((siteIds || []).map(String));
  return (rows || []).filter((r) => r && r.supplier_item_id).map((r) => {
    const at = (r.sites || []).find((x) => x && x.on && reach.has(String(x.location_id)));
    return {
      si: { id: r.supplier_item_id, ...(at ? { location_id: at.location_id } : {}), ...(patch || {}) },
      version: r.row_version ?? null,
      name: r.item_name || 'An item',
    };
  });
}

/** What Set agreed terms says when it has finished: { words, tone }. failed: [{ name, message }]. */
export function agreedBulkWords(total, failed = []) {
  const items = (k) => (k === 1 ? '1 item' : `${k} items`);
  if (!failed.length) return { words: `Agreed terms saved on ${items(total)}.`, tone: 'success' };
  const first = failed[0];
  const why = `${first.name}: ${String(first.message || 'it did not save').replace(/\.\s*$/, '')}.`;
  if (failed.length === total) return { words: `Nothing saved. ${why}`, tone: 'error' };
  return { words: `Saved on ${total - failed.length} of ${items(total)}. ${failed.length === 1 ? '1 did' : `${failed.length} did`} not save. ${why}`, tone: 'warning' };
}
