/**
 * Agreed prices on a supplier pack (Stock items > Suppliers, the supplier's Items tab).
 *
 * A company supplier with "Accept price changes from this supplier" unticked has agreed prices. Each of
 * its packs may carry an Agreed until date (empty = no end) and an Allowed difference % (empty = 0).
 * When an invoice is posted, a line charged above the agreed price x (1 + allowed %) while the date has
 * not passed raises a credit request. stock_save_supplier_item already writes both fields
 * (agreed_until as a date, allowed_diff_pct as a percent from 0 to 100; an empty value clears it).
 * The boxes show ONLY for a supplier with agreed prices. A one site company has no such box.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True only when the supplier says agreed prices (the box is unticked). Unknown is not agreed. */
export const hasAgreedPrices = (supplier) => supplier?.accepts_price_changes === false;

/** The two boxes as text for a form, from a supplier pack row. */
export function agreedDraft(si) {
  const until = si?.agreed_until ? String(si.agreed_until).slice(0, 10) : '';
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

/** "31 Mar 2027" from 2027-03-31. */
export function dayText(day) {
  const m = DAY.test(String(day || '').slice(0, 10)) ? String(day).slice(0, 10).split('-') : null;
  return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1]} ${m[0]}` : '';
}

/** The cell in the supplier list of an item: "Until 31 Mar 2027, 2% allowed" or "No end date, 0% allowed". */
export function agreedWords(si) {
  const d = agreedDraft(si);
  const until = d.agreed_until ? `Until ${dayText(d.agreed_until)}` : 'No end date';
  return `${until}, ${d.allowed_diff_pct === '' ? '0' : d.allowed_diff_pct}% allowed`;
}
