// supabase/functions/_shared/qboDailyPlan.js
//
// D2 (5.12.138): THE DAILY SALES JOURNAL ENTRY for QuickBooks Online, one site, one business day.
// The US model (report "US QuickBooks daily sales model", proven on a test company 29 Nov 2026),
// posted "the Xero way" (Peter, 29 Nov: "yes build D2 the xero way"): the same day, the same
// sales groups and the same card fees as the Xero daily invoice, and every payment into its
// clearing account. The bookkeeper records each Adyen bank payout as a Transfer from card
// clearing, as in Xero, until the Adyen payout feed (C1) lets ServOS post the deposit itself.
//
// One balanced journal entry (credits = debits, to the cent):
//   CREDIT  sales per menu category account, net of sales tax (before discounts)
//   DEBIT   discounts and comps (loyalty and promo credits included), net of tax
//   CREDIT  sales tax the POS charged (one line), gift cards sold, tips owed, service charges
//   DEBIT   each payment method's money into its clearing account (gross, tips included)
//   refunds made that day: the same lines the other way round, each "Refund: ..."
//   card fees (when read): DEBIT card fees, CREDIT card clearing, so card clearing holds what
//   Adyen pays out for the day
// Every figure comes from _shared/accountingGroups.js buildGroupedDay (the Xero invoice's own
// source), so the two can be read side by side. Pure JS, no network: qbo-sales posts what this
// plans, and src/lib/accounting/qboDailyPlan.test.js drives it under node --test.
//
// Tax per rate r (minor units), as xeroInvoicePlan.js: T money tax, CT loyalty or promo credit
// tax, S money goods, C credit goods, D_d discount group d. Added-on tax (US): all of T + CT is
// tax on the money, carried by the goods; discounts carry none. Included tax (VAT): a discount
// carries DT_d = round(D_d x (T + CT) / (S + C - gift)), and the goods share T + CT + sum(DT).
// Either way the tax line is exactly what the POS booked at r.

import { allocate, MONEY_KINDS } from './accountingDay.js';
import { OTHER_GROUP, DISCOUNT_GROUPS, DISCOUNT_GROUP_NAMES } from './accountingGroups.js';
import { salesAccountFor, methodLabel } from './qboPlan.js';
import { ONLINE_GIFT_POST_FROM } from './giftPromo.js';

const major = (m) => (Math.round(m) / 100) || 0;
const totalsByRate = (t) => (t?.byRate && Object.keys(t.byRate).length ? t.byRate : ((t?.sales || t?.tax) ? { default: { sales: t.sales || 0, tax: t.tax || 0 } } : {}));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A short, stable hash (FNV 1a, 8 hex) for request ids and change checks. */
export function shortHash(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** The journal number: SOS-<YYYYMMDD>-<6 of the site>, 19 characters (QuickBooks takes 21, test 10). */
export function journalNumber(locationId, ymd) {
  return `SOS-${String(ymd).replace(/-/g, '')}-${shortHash(locationId).slice(0, 6).toUpperCase()}`;
}

export function dayWords(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return `${d} ${MONTHS[m - 1] || ''} ${y}`;
}

const discountAccountKey = (d) => (d === 'comp' ? 'comps' : 'discounts');

/**
 * Plan one day.
 *   grouped    buildGroupedDay(...) of the day ({ summary, groups })
 *   mapping    qbo_site_links.mapping { accounts, tenders, categories }
 *   date       the business day, YYYY-MM-DD
 *   siteName   for the memo
 *   locationId for the journal number
 *   qboLocationId  the site's QuickBooks Location (Department) id, on every line, or null
 *   cardFees   loadCardFees(...) of the day, or null (card fees not read)
 *   rent       5.12.355, a food hall OFFICE SITE only: { pence, kitchens } the rent from its kitchens
 *              that day (_shared/hallRentTakings.js), else null. Two lines: CREDIT Rent income,
 *              DEBIT Rent due from kitchens (accounts.rentIncome, accounts.rentDue). Either account
 *              not chosen: no rent lines and a "map Rent income" warning (never the wrong account),
 *              and the rest of the day still posts. An office site with no checks still posts its rent.
 * Returns { number, memo, lines, totals, blocked, warnings, fee, payload, hash, empty }.
 * lines: { kind, description, account, amount } in minor units, + credit, - debit.
 */
export function planJournalDay(grouped, { mapping = {}, date, siteName = '', locationId = '', qboLocationId = null, cardFees = null, rent = null } = {}) {
  const summary = grouped?.summary || {};
  const groups = grouped?.groups || {};
  const acc = mapping?.accounts || {};
  const tenders = mapping?.tenders || {};
  const blocked = [];
  const warnings = [];
  const block = (code, message, extra = {}) => { if (!blocked.some((b) => b.code === code && b.message === message)) blocked.push({ code, message, ...extra }); };
  const need = (key, label) => { const a = acc[key]; if (!a) block(`account_${key}`, `Choose the ${label} account in Setup. Nothing was posted.`); return a || null; };

  const exclusive = summary.defaultTaxBucket?.key === 'excl';
  const bucketList = Array.isArray(summary.taxBuckets) ? summary.taxBuckets : [];
  const rank = new Map(bucketList.map((b, i) => [b.key, i]));
  const lines = [];
  const push = (kind, description, account, amount) => { if (amount) lines.push({ kind, description, account, amount }); };
  const groupName = (g) => groups.names?.[g] || (g === OTHER_GROUP ? 'Other sales' : g);

  // One side of the day (sales, or refunds with sign -1): goods, discounts, tax per rate.
  const side = (byRate, totals, credits, withDiscounts, sign, prefix) => {
    const money = totalsByRate(totals), cred = totalsByRate(credits);
    const keys = [...new Set([...Object.keys(money), ...Object.keys(cred), ...Object.keys(byRate || {})])]
      .sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9) || a.localeCompare(b));
    const goodsBy = new Map();   // account -> { amount, names[] }
    const discBy = new Map();    // discount group -> amount
    let taxAll = 0;
    for (const r of keys) {
      const g = byRate?.[r] || { goods: {}, discounts: {}, credits: {}, gift: 0 };
      const T = money[r]?.tax || 0, S = money[r]?.sales || 0, CT = cred[r]?.tax || 0, C = cred[r]?.sales || 0;
      const tillTax = exclusive ? T + CT : T;
      const disc = {};
      if (withDiscounts) for (const [d, v] of Object.entries(g.discounts || {})) if (v) disc[d] = (disc[d] || 0) + v;
      const credBy = {};
      for (const [d, v] of Object.entries(g.credits || {})) if (v) credBy[d] = (credBy[d] || 0) + v;
      const goods = Object.entries(g.goods || {}).filter(([, v]) => v);
      const discKeys = [...new Set([...Object.keys(disc), ...Object.keys(credBy)])].sort((a, b) => DISCOUNT_GROUPS.indexOf(a) - DISCOUNT_GROUPS.indexOf(b) || a.localeCompare(b));
      const credKeys = discKeys.filter((d) => credBy[d]);
      const credTax = allocate(CT, credKeys.map((d) => credBy[d]));
      const base = S + C - (g.gift || 0);
      const DT = {};
      for (const d of discKeys) {
        if (exclusive) { DT[d] = 0; continue; }
        const dt = disc[d] && base > 0 ? Math.round((disc[d] * (T + CT)) / base) : 0;
        DT[d] = dt + (credKeys.includes(d) ? credTax[credKeys.indexOf(d)] : 0);
      }
      const sumDT = discKeys.reduce((s, d) => s + DT[d], 0);
      if (!goods.length && tillTax + sumDT) block('tax_unplaced', `Sales tax was booked at ${r} with no sales to carry it (only gift cards or discounts). Check the day's checks. Nothing was posted.`);
      const goodsTax = allocate(tillTax + sumDT, goods.map(([, v]) => v));
      goods.forEach(([grp, v], i) => {
        const a = salesAccountFor(grp, mapping);
        if (!a) need('otherSales', 'Sales (everything else)');
        const k = a || '?';
        const e = goodsBy.get(k) || { amount: 0, names: [] };
        e.amount += v - goodsTax[i];
        const n = groupName(grp);
        if (!e.names.includes(n)) e.names.push(n);
        goodsBy.set(k, e);
      });
      for (const d of discKeys) discBy.set(d, (discBy.get(d) || 0) + (disc[d] || 0) + (credBy[d] || 0) - DT[d]);
      taxAll += tillTax;
    }
    // Sales lines: one per account (several categories on one account share a line).
    for (const [account, e] of goodsBy) {
      const names = e.names.length > 3 ? `${e.names.slice(0, 3).join(', ')} and ${e.names.length - 3} more` : e.names.join(', ');
      push(prefix ? 'refund_sales' : 'sales', `${prefix}Sales: ${names}`, account === '?' ? null : account, sign * e.amount);
    }
    for (const [d, amt] of discBy) {
      const key = discountAccountKey(d);
      push(prefix ? 'refund_discount' : 'discount', `${prefix}${DISCOUNT_GROUP_NAMES[d] || d}`, need(key, key === 'comps' ? 'comps' : 'discounts'), -sign * amt);
    }
    if (taxAll) push(prefix ? 'refund_tax' : 'tax', `${prefix}Sales tax the POS charged`, need('salesTax', 'sales tax owed'), sign * taxAll);
  };

  const st = summary.sales?.totals || { gross: 0, tip: 0, service: 0 };
  const rt = summary.refunds?.totals || { gross: 0, tip: 0, service: 0 };
  side(groups.sales, st, summary.sales?.credits, true, 1, '');
  const giftSold = Object.values(groups.sales || {}).reduce((s, b) => s + (b.gift || 0), 0) + (groups.giftSold || 0);
  if (giftSold) push('gift', 'Gift cards sold', need('giftCards', 'gift cards'), giftSold);
  if (st.tip > 0) push('tip', 'Card tips (owed to staff)', need('tipsPayable', 'tips owed to staff'), st.tip);
  if (st.service > 0) push('service', 'Service charges', need('serviceCharge', 'service charges'), st.service);

  side(groups.refunds, rt, summary.refunds?.credits, false, -1, 'Refund: ');
  const giftBack = Object.values(groups.refunds || {}).reduce((s, b) => s + (b.gift || 0), 0) + (groups.giftRefunded || 0);
  if (giftBack) push('refund_gift', 'Refund: Gift cards', need('giftCards', 'gift cards'), -giftBack);
  if (rt.tip > 0) push('refund_tip', 'Refund: Tips', need('tipsPayable', 'tips owed to staff'), -rt.tip);
  if (rt.service > 0) push('refund_service', 'Refund: Service charges', need('serviceCharge', 'service charges'), -rt.service);

  // The money: each payment method into its account (taken less refunded, one line each way).
  const moneyLines = (rows, sign, prefix) => {
    const by = new Map();
    for (const row of rows || []) {
      if (!MONEY_KINDS.has(row.kind) || !row.gross) continue;
      const a = tenders[row.method];
      if (!a) { block(`tender_${row.method}`, `No account is chosen for ${methodLabel(row.method).toLowerCase()} payments (${major(row.gross).toFixed(2)}${sign < 0 ? ' refunded' : ''}). Choose one in Setup. Nothing was posted.`); continue; }
      const e = by.get(a) || { amount: 0, names: [], kinds: new Set() };
      e.amount += row.gross;
      const n = methodLabel(row.method);
      if (!e.names.includes(n)) e.names.push(n);
      e.kinds.add(row.kind);
      by.set(a, e);
    }
    for (const [a, e] of by) push(prefix ? 'refund_payment' : 'payment', `${prefix}${e.names.join(' and ')} payments`, a, -sign * e.amount);
    return by;
  };
  const salesMoney = moneyLines(summary.sales?.byMethod, 1, '');
  moneyLines(summary.refunds?.byMethod, -1, 'Refund: ');

  // 5.12.231: gift cards sold ONLINE that day (groups.onlineGift, read by qbo-sales from the
  // Platform database). The full card value goes to Gift cards, like a POS gift card sale, the
  // promo discount to Discounts, and the money the customer paid into card clearing.
  const og = groups.onlineGift;
  if (og?.value > 0) {
    push('gift_online', `Gift cards sold online (${og.count})`, need('giftCards', 'gift cards'), og.value);
    if (og.discount > 0) push('gift_online_promo', 'Promo discount on gift cards sold online', need('discounts', 'discounts'), -og.discount);
    if (og.paid > 0) {
      const cardAcct = tenders.card || [...salesMoney.entries()].find(([, e]) => e.kinds.has('card'))?.[0] || Object.entries(tenders).find(([k]) => /card/i.test(k) && !/gift/i.test(k))?.[1] || null;
      if (!cardAcct) block('tender_card', `No account is chosen for card payments (gift cards sold online, ${major(og.paid).toFixed(2)}). Choose one in Setup. Nothing was posted.`);
      else push('gift_online_payment', 'Card payments for gift cards sold online', cardAcct, -og.paid);
    }
  }

  // Card fees (the Xero rule): carried only when they were read for exactly the card money on
  // the card clearing account, so the fee and the payout agree.
  let fee = null;
  if (cardFees) {
    const cardAcct = tenders.card || [...salesMoney.entries()].find(([, e]) => e.kinds.has('card'))?.[0] || null;
    const int = (v) => Math.round(Number(v) || 0);
    const charged = Math.max(0, int(cardFees.charged)), returned = Math.max(0, int(cardFees.returned));
    const net = charged - returned;
    const cardOn = (rows) => (rows || []).filter((r) => r.kind === 'card' && r.gross && cardAcct && tenders[r.method] === cardAcct).reduce((s, r) => s + r.gross, 0);
    const same = cardOn(summary.sales?.byMethod) === int(cardFees.cardSales) && cardOn(summary.refunds?.byMethod) === int(cardFees.cardRefunds);
    const reason = net === 0 ? 'none' : !cardAcct ? 'no_card_account' : !same ? 'sales_differ' : !acc.cardFees ? 'no_fee_account' : null;
    fee = { line: !reason, reason, charged, returned, net, account: acc.cardFees || null, cardAccount: cardAcct,
      unknown: Array.isArray(cardFees.unknown) ? cardFees.unknown : [] };
    if (fee.line) {
      push('fee', net > 0 ? 'Card fees (Adyen)' : 'Card fees returned (Adyen)', acc.cardFees, -net);
      push('fee', net > 0 ? 'Card fees taken from the payout' : 'Card fees returned to the payout', cardAcct, net);
    } else if (reason === 'sales_differ') {
      warnings.push({ code: 'card_fees_not_posted', message: 'The card fees were read for different card money than this day holds (a payment on another account, or the day changed), so no fee line was sent. Card clearing will be short of the payout by the fees.' });
    } else if (reason === 'no_fee_account') {
      block('account_cardFees', 'Choose the card fees account in Setup. Nothing was posted.');
    }
    if (fee.unknown.length) {
      const n = fee.unknown.reduce((s, u) => s + (u.count || 0), 0);
      const amt = fee.unknown.reduce((s, u) => s + (u.amount || 0), 0);
      warnings.push({ code: 'card_fees_missing', message: `${n === 1 ? '1 card payment has' : `${n} card payments have`} no fee on record (${major(amt).toFixed(2)}), so the fees line leaves them out.` });
    }
  }

  // 5.12.355: the food hall office site's takings, the rent from its kitchens.
  const rentLines = rentJournalLines(rent, acc);
  for (const l of rentLines.lines) push(l.kind, l.description, l.account, l.amount);
  if (rentLines.warning) warnings.push(rentLines.warning);

  // Holds the accounting day names (a sale with no tax recorded) stop the day, as in Xero.
  for (const h of Array.isArray(summary.holds) ? summary.holds : []) block(h.code, h.message, { checkIds: h.checkIds || [] });
  // The accounting day's own notes, in QuickBooks words (5.12.140: they named Xero), and never one
  // that only repeats a hold above (no VAT recorded) or a Xero only setting (tax_no_rates).
  const held = new Set((summary.holds || []).map((h) => h.code));
  for (const w of Array.isArray(summary.warnings) ? summary.warnings : []) {
    if (!w?.message || w.code === 'tax_no_rates' || (w.code === 'tax_not_recorded' && held.has('vat_not_recorded'))) continue;
    warnings.push({ code: w.code, message: String(w.message).replace(/\bXero\b/g, 'QuickBooks'), count: w.count || 0 });
  }
  // 5.12.153 (review): money taken BEFORE the day is not in any daily entry yet. A deposit or a gift
  // card used today is paid from its liability account, so the money taken earlier must be put in
  // by hand, or that account goes below zero and card clearing is short when the payout arrives.
  if ((summary.sales?.byMethod || []).some((r) => r.kind === 'deposit' && r.gross)) {
    warnings.push({ code: 'deposits_seen', message: 'Booking or catering deposits were used as payment today. They come off Customer deposits, but ServOS does not send deposits when they are TAKEN yet: record those in QuickBooks by hand (a deposit into card clearing from Customer deposits), or Customer deposits goes below zero.' });
  }
  if (og?.paid > 0 && fee?.line) {
    warnings.push({ code: 'online_gift_fees', message: 'The card fees line covers POS card payments only. Card fees on gift cards sold online are taken from the payout too, so card clearing may be a little over the payout.' });
  }
  if (!og && date < ONLINE_GIFT_POST_FROM && (summary.sales?.byMethod || []).some((r) => r.kind === 'gift_card' && r.gross)) {
    warnings.push({ code: 'online_gift_not_posted', message: 'Gift cards were used as payment today. Gift cards sold on the POS are in the daily entry, but gift cards sold ONLINE before 7 Dec 2026 were not sent: record those in QuickBooks by hand (Back Office, Gift cards, Balances shows money taken, promo discount and value owed), or the gift cards account goes below zero.' });
  }
  if (groups.unresolved?.goods > 0 && groups.goodsTotal > 0 && groups.unresolved.goods / groups.goodsTotal > 0.02) {
    warnings.push({ code: 'other_sales', message: `${Math.round((groups.unresolved.goods / groups.goodsTotal) * 100)}% of the day's sales are in categories with no account, so they post to Sales (everything else).` });
  }

  const credit = lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0);
  const debit = -lines.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0);
  if (credit !== debit && !blocked.length) block('not_balanced', `The entry does not balance (credits ${major(credit).toFixed(2)}, debits ${major(debit).toFixed(2)}). Nothing was posted.`);
  const empty = !lines.length;
  const number = journalNumber(locationId, date);
  const memo = `ServOS daily sales, ${String(siteName || 'site').slice(0, 80)}, ${dayWords(date)}`;
  const payloadLines = lines.map((l) => ({
    Amount: major(Math.abs(l.amount)), DetailType: 'JournalEntryLineDetail', Description: l.description.slice(0, 4000),
    JournalEntryLineDetail: { PostingType: l.amount > 0 ? 'Credit' : 'Debit', AccountRef: { value: String(l.account || '') }, ...(qboLocationId ? { DepartmentRef: { value: String(qboLocationId) } } : {}) },
  }));
  const payload = { TxnDate: date, DocNumber: number, PrivateNote: memo, Line: payloadLines };
  const hash = shortHash(JSON.stringify(payloadLines));
  return {
    number, memo, lines, blocked, warnings, fee, payload, hash, empty,
    totals: {
      credit, debit, sales: st.gross || 0, refunds: rt.gross || 0,
      tax: lines.filter((l) => l.kind === 'tax' || l.kind === 'refund_tax').reduce((s, l) => s + l.amount, 0),
      ...(og?.value > 0 ? { onlineGift: og.value, onlineGiftPaid: og.paid } : {}),
      ...(fee?.line ? { fees: fee.net } : {}),
      ...(rentLines.lines.length ? { rent: rentLines.pence } : {}),
    },
  };
}

/**
 * 5.12.355: a food hall office site's rent lines (QuickBooks journal and, the same rule, the Xero
 * manual journal). rent { pence, kitchens } in minor units; acc the mapping's accounts.
 * Returns { lines: [{ kind, description, account, amount }] (+ credit, - debit), pence, warning }.
 */
export function rentJournalLines(rent, acc = {}, words = 'QuickBooks') {
  const pence = Math.max(0, Math.round(Number(rent?.pence) || 0));
  if (!pence) return { lines: [], pence: 0, warning: null };
  if (!acc?.rentIncome || !acc?.rentDue) {
    const tail = words === 'Xero' ? 'The rent was not sent; the rest of the day was. Once they are chosen, push the day again to send it.'
      : 'This day waits until they are chosen, then goes in with the rent (the nightly run and Send again both post it).';
    return { lines: [], pence, warning: { code: 'rent_not_mapped', message: `This is the food hall office site: its takings are the rent from the kitchens (${major(pence).toFixed(2)} this day). Map Rent income and Rent due from kitchens in ${words} Setup to send it. ${tail}` } };
  }
  const n = Number(rent?.kitchens) || 0;
  const from = n ? ` (${n === 1 ? '1 kitchen' : `${n} kitchens`})` : '';
  return {
    pence, warning: null,
    lines: [
      { kind: 'rent', description: `Rent income from the food hall kitchens${from}`, account: acc.rentIncome, amount: pence },
      { kind: 'rent', description: 'Rent due from the food hall kitchens', account: acc.rentDue, amount: -pence },
    ],
  };
}

/** The day a nightly run posts: the venue's last business day that ended at least 4 hours ago. */
export function autoDay(nowMs, currentDay, currentDayStartMs, addDays) {
  const last = addDays(currentDay, -1);
  return nowMs - currentDayStartMs >= 4 * 3600 * 1000 ? last : addDays(currentDay, -2);
}
