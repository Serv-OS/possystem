// supabase/functions/_shared/qboBillPlan.js
//
// D5 (5.12.141): supplier bills and supplier credits to QuickBooks Online, the same records the
// Xero bills send (xero-bills): a POSTED supplier invoice (supplier_invoices + lines) becomes a
// QuickBooks Bill; a supplier credit note (stock_credit_notes) a Vendor Credit. Pure rules, no
// network: qbo-bills sends what these plan; src/lib/accounting/qboBillPlan.test.js drives them.
//
// Each line goes to the cost account of its stock category (Setup, Supplier bills: one account per
// company stock category, "Food Cost", "Beer Cost"...), else the Purchases account. Tax on the
// invoice is one more line on the Purchases account (US sales tax paid on a purchase is part of its
// cost). The bill's total is the supplier's total to the cent, or it is not sent (the bookkeeper
// pays the supplier's figure). The site's QuickBooks Location goes on the bill.
// QuickBooks itself takes the same bill number twice (sandbox test 13, 29 Nov 2026), so qbo-bills
// looks the number up first; numbers are cut to 21 characters (test 10) with the whole number kept
// in the memo.

export const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cents = (n) => Math.round((Number(n) || 0) * 100);
const short = (id) => String(id || '').slice(0, 8);

export const BILL_ROLE = { key: 'purchases', label: 'Purchases', name: 'ServOS Purchases', type: 'Cost of Goods Sold', sub: 'SuppliesMaterialsCogs',
  allow: ['Cost of Goods Sold', 'Expense', 'Other Expense'] };
export const INVENTORY_ROLE = { key: 'inventory', label: 'Stock on hand', name: 'ServOS Stock on Hand', type: 'Other Current Asset', sub: 'Inventory',
  allow: ['Other Current Asset'] };
export const COST_ALLOW = ['Cost of Goods Sold', 'Expense', 'Other Expense'];

/** What Supplier bills still needs in Setup (empty = bills can be sent). */
export function billGaps(mapping) {
  return mapping?.bills?.purchases ? [] : ['Choose the Purchases account (Setup, Supplier bills).'];
}

/** The bill number QuickBooks takes (21 characters) and the memo that keeps the whole number. */
export function docNumberFor(number) {
  const s = String(number || '').trim();
  return s ? s.slice(0, 21) : null;
}
export const billMemo = (invoiceId, number) => `ServOS invoice ${short(invoiceId)}${number && String(number).length > 21 ? `, supplier number ${number}` : ''}`;
export const creditMemo = (noteId, number) => `ServOS credit note ${short(noteId)}${number && String(number).length > 21 ? `, supplier number ${number}` : ''}`;

/** A Vendor DisplayName: no colon (QuickBooks names refuse it), at most 100 characters. */
export function vendorName(name) {
  return String(name || 'Unknown supplier').replace(/:/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Unknown supplier';
}

const line = (amount, account, description) => ({
  Amount: money(amount), DetailType: 'AccountBasedExpenseLineDetail', Description: String(description || 'Line').slice(0, 4000),
  AccountBasedExpenseLineDetail: { AccountRef: { value: String(account) } },
});

/**
 * Plan one supplier invoice as a Bill.
 *   inv        supplier_invoices row (status POSTED, subtotal, tax, total, invoice_number, invoice_date)
 *   lines      supplier_invoice_lines (line_total NET, line_tax, description, qty, unit, matched_item_id)
 *   catOfItem  { [inventory item id]: company stock category id }
 *   catNames   { [category id]: name }
 *   mapping    qbo_site_links.mapping (bills: { purchases, categories: { [catId]: accountId } })
 * Returns { payload (without VendorRef), total, blocked: [message], byAccount: [{ account, amount, names }] }.
 */
export function planBill({ inv, lines = [], catOfItem = {}, catNames = {}, mapping = {}, qboLocationId = null, dueDays = 30 }) {
  const blocked = [];
  const bills = mapping?.bills || {};
  const purchases = bills.purchases || null;
  if (!purchases) blocked.push('Choose the Purchases account in Setup, Supplier bills. Nothing was sent.');
  if (String(inv?.status || '').toUpperCase() !== 'POSTED') blocked.push('This invoice is not posted yet. Post it in Purchasing first.');
  const out = [];
  const byAccount = new Map();
  const note = (account, amount, name) => {
    const e = byAccount.get(account) || { account, amount: 0, names: [] };
    e.amount += cents(amount);
    if (name && !e.names.includes(name)) e.names.push(name);
    byAccount.set(account, e);
  };
  const real = (lines || []).filter((l) => l && cents(l.line_total) !== 0);
  if (real.length) {
    for (const l of real) {
      const cat = catOfItem[l.matched_item_id] || null;
      const account = (cat && bills.categories?.[cat]) || purchases;
      const desc = [l.description, l.qty && l.unit ? `(${l.qty} ${l.unit})` : null].filter(Boolean).join(' ') || 'Line';
      out.push(line(l.line_total, account || '', desc));
      note(account, l.line_total, cat ? catNames[cat] || 'Stock' : 'Purchases');
    }
  } else {
    const sub = inv?.subtotal ?? (Number(inv?.total || 0) - Number(inv?.tax || 0));
    out.push(line(sub, purchases || '', `Supplier invoice ${inv?.invoice_number || ''}`.trim()));
    note(purchases, sub, 'Purchases');
  }
  const linesNet = out.reduce((s, l) => s + cents(l.Amount), 0);
  const taxFromLines = (lines || []).reduce((s, l) => s + cents(l?.line_tax), 0);
  const total = inv?.total != null ? cents(inv.total) : linesNet + (inv?.tax != null ? cents(inv.tax) : taxFromLines);
  let tax = total - linesNet;
  if (tax < 0) blocked.push(`The invoice lines come to ${money(linesNet / 100).toFixed(2)}, more than the invoice total ${money(total / 100).toFixed(2)}. Check the invoice in Purchasing. Nothing was sent.`);
  const statedTax = inv?.tax != null ? cents(inv.tax) : taxFromLines;
  if (tax >= 0 && Math.abs(tax - statedTax) > 5) blocked.push(`The invoice lines plus tax (${money((linesNet + statedTax) / 100).toFixed(2)}) do not make its total ${money(total / 100).toFixed(2)}. Check the invoice in Purchasing. Nothing was sent.`);
  if (tax > 0) { out.push(line(tax / 100, purchases || '', tax === statedTax ? 'Tax on this invoice' : 'Tax on this invoice (and rounding)')); note(purchases, tax / 100, 'Tax'); }
  if (total <= 0) blocked.push('This invoice comes to nothing, so there is no bill to send.');
  const date = inv?.invoice_date || null;
  const due = date ? new Date(Date.parse(`${date}T00:00:00Z`) + (Number(dueDays) || 30) * 86400000).toISOString().slice(0, 10) : null;
  const payload = {
    ...(date ? { TxnDate: date } : {}), ...(due ? { DueDate: due } : {}),
    ...(docNumberFor(inv?.invoice_number) ? { DocNumber: docNumberFor(inv.invoice_number) } : {}),
    PrivateNote: billMemo(inv?.id, inv?.invoice_number),
    ...(qboLocationId ? { DepartmentRef: { value: String(qboLocationId) } } : {}),
    Line: out,
  };
  return { payload, total: total / 100, blocked, byAccount: [...byAccount.values()].map((e) => ({ ...e, amount: e.amount / 100 })) };
}

/**
 * Plan one supplier credit note as a Vendor Credit: its net on Purchases (or the one category it
 * names), its tax on Purchases, total = the note's amount. The bookkeeper applies it to the bill
 * when paying the supplier (QuickBooks sets credits against bills at payment).
 */
export function planVendorCredit({ note, mapping = {}, qboLocationId = null, reason = null, invoiceNumber = null }) {
  const blocked = [];
  const purchases = mapping?.bills?.purchases || null;
  if (!purchases) blocked.push('Choose the Purchases account in Setup, Supplier bills. Nothing was sent.');
  const gross = cents(note?.amount), tax = cents(note?.tax);
  if (gross <= 0) blocked.push('The credit note comes to nothing.');
  if (tax > gross) blocked.push('The credit note tax is more than its amount. Check the note before sending it.');
  const words = [`Credit note${note?.number ? ` ${note.number}` : ''}`, reason, invoiceNumber ? `against invoice ${invoiceNumber}` : null].filter(Boolean).join(', ');
  const Line = [line((gross - tax) / 100, purchases || '', words)];
  if (tax > 0) Line.push(line(tax / 100, purchases || '', 'Tax on this credit note'));
  const payload = {
    ...(note?.note_date ? { TxnDate: note.note_date } : {}),
    ...(docNumberFor(note?.number) ? { DocNumber: docNumberFor(note.number) } : {}),
    PrivateNote: creditMemo(note?.id, note?.number),
    ...(qboLocationId ? { DepartmentRef: { value: String(qboLocationId) } } : {}),
    Line: Line.filter((l) => cents(l.Amount) > 0),
  };
  return { payload, total: gross / 100, blocked };
}

/** A bill QuickBooks already holds under this number from this supplier: ours to adopt, or someone else's (refuse). */
export function sameNumberVerdict(found, memoStart) {
  if (!found) return 'none';
  return String(found.PrivateNote || '').startsWith(memoStart) ? 'ours' : 'theirs';
}

// ── D5 part 2 (5.12.142): the month end stock journal, the Xero way ───────────────────────────
// One journal entry per site per LOCKED month (Inventory, Counts: the month's snapshot), as the
// Xero closing stock journal: the stock movement (closing stock less opening stock) between Stock
// on hand and Purchases. A rise in stock is a debit on Stock on hand and a credit on Purchases (less
// food cost); a fall the other way. QuickBooks has no draft journal, so it is posted when a person
// presses Send; Send again changes it in place.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthWindow(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const from = `${m[1]}-${m[2]}-01`;
  const to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from, to, words: `${MONTHS[mo - 1]} ${y}` };
}
export const stockNumber = (ym, locationHash) => `SOS-S-${String(ym).replace('-', '')}-${String(locationHash).slice(0, 6).toUpperCase()}`;

export function planStockJournal({ site = null, ym, mapping = {}, qboLocationId = null, siteName = '', locationHash = '' }) {
  const blocked = [];
  const w = monthWindow(ym);
  if (!w) return { blocked: ['Choose a month.'], payload: null };
  const stock = mapping?.bills?.inventory || null, cost = mapping?.bills?.purchases || null;
  if (!stock) blocked.push('Choose the Stock on hand account in Setup, Supplier bills.');
  if (!cost) blocked.push('Choose the Purchases account in Setup, Supplier bills.');
  if (stock && cost && String(stock) === String(cost)) blocked.push('Stock on hand and Purchases must be different accounts.');
  if (!site) blocked.push(`No stock figures for ${w.words} at this site.`);
  else if (site.locked !== true) blocked.push(`${w.words} is not locked at this site. Lock it in Inventory, Counts first, so the figures cannot change after they are sent.`);
  const opening = cents(site?.opening_value), closing = cents(site?.closing_value);
  const movement = Number.isFinite(Number(site?.movement)) && site?.movement != null ? cents(site.movement) : closing - opening;
  if (site?.locked === true && movement === 0) blocked.push('No change in stock this month: nothing to send.');
  const memo = `ServOS closing stock, ${String(siteName || 'site').slice(0, 80)}, ${w.words}`;
  const desc = `Stock movement ${w.words}: closing ${money(closing / 100).toFixed(2)}, opening ${money(opening / 100).toFixed(2)}`;
  const dep = qboLocationId ? { DepartmentRef: { value: String(qboLocationId) } } : {};
  const amt = money(Math.abs(movement) / 100);
  const up = movement > 0;
  const payload = movement === 0 ? null : {
    TxnDate: w.to, DocNumber: stockNumber(ym, locationHash), PrivateNote: memo,
    Line: [
      { Amount: amt, DetailType: 'JournalEntryLineDetail', Description: desc, JournalEntryLineDetail: { PostingType: up ? 'Debit' : 'Credit', AccountRef: { value: String(stock || '') }, ...dep } },
      { Amount: amt, DetailType: 'JournalEntryLineDetail', Description: desc, JournalEntryLineDetail: { PostingType: up ? 'Credit' : 'Debit', AccountRef: { value: String(cost || '') }, ...dep } },
    ],
  };
  return { blocked, payload, window: w, opening: opening / 100, closing: closing / 100, movement: movement / 100, memo };
}
