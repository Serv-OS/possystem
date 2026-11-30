// tipLedger.js (5.12.149): payroll shared core, part 3. One place that says, per person per pay
// period, which tips they earned, which were already handed over, and which payroll must pay.
// Payroll (workforce-compute payroll.period), the Xero UK sender and the QuickBooks US file all
// read these numbers. Research: "US restaurant payroll to QuickBooks" (29 Nov 2026), six numbers:
// payroll must tax every reported tip but pay out only the ones the business still holds, or staff
// are paid twice and Tips payable never clears.
//
//   recorded      tips taken at the POS on this person's checks (card and cash tenders)
//   refunded      the tip part of refunds made in the period on this person's checks
//   direct        their own share of the net tips (tip mode direct or hybrid; 0 in pool mode)
//   tronc         their share of the tip pool (tronc runs, as before)
//   paidCash      tips already handed to them in cash from the drawer (wf_tip_payouts)
//   onPayroll     what payroll still pays: direct + tronc - paidCash (never below 0; the rest is
//                 flagged as paid out more than owed)
//   declaredCash  cash tips they declared at clock out (US): taxed, never paid by the venue
//   byRole        net direct tips by the job the check was sold in (US tipped occupation codes)
//
// The tip on each tender and refund comes from the accounting layer (accountingDay.js), the same
// split the daily sales journal posts, so the ledger and the books agree. Amounts in and out are
// major units (pounds, dollars), worked in minor units inside.
// The card fee on tips is not taken here yet (a later part: it needs the actual fee per payment).
//
// PURE: imports only accountingDay.js; runs under node --test and in Deno.

import { checkTenders, refundParts, isVoidedCheck, refundAtMs } from './accountingDay.js';

const toMinor = (v) => Math.round((Number(v) || 0) * 100);
const toMajor = (m) => Math.round(m) / 100;

/**
 * Who sold a check: the POS user id, else the exact name, else a first name only one person has.
 * The same matching payroll has used since the tronc build. Returns (check) => wf_staff id or null.
 */
export function sellerIndex(wfRows = []) {
  const byPos = new Map(); const byName = new Map(); const byFirst = new Map();
  for (const w of wfRows) {
    if (!w?.id) continue;
    if (w.pos_user_id) byPos.set(String(w.pos_user_id), w.id);
    const full = String(w.name || '').trim().toLowerCase();
    if (!full) continue;
    byName.set(full, w.id);
    const first = full.split(/\s+/)[0];
    byFirst.set(first, byFirst.has(first) ? false : w.id);
  }
  return (c) => {
    if (c?.staff_id && byPos.has(String(c.staff_id))) return byPos.get(String(c.staff_id));
    const server = String(c?.server || '').trim().toLowerCase();
    if (server && byName.has(server)) return byName.get(server);
    if (server && byFirst.get(server)) return byFirst.get(server);
    return null;
  };
}

/** The tip on each tender of a check, by kind: { card, cash, other } in minor units. */
export function checkTipsByKind(row) {
  const out = { card: 0, cash: 0, other: 0 };
  let tenders = [];
  try { ({ tenders } = checkTenders(row)); } catch { tenders = []; }
  let seen = 0;
  for (const t of tenders) {
    const tip = Math.max(0, Math.round(Number(t.tip) || 0));
    if (!tip) continue;
    seen += tip;
    if (t.kind === 'card') out.card += tip; else if (t.kind === 'cash') out.cash += tip; else out.other += tip;
  }
  // A check whose tenders carry no tip split (older rows): the whole tip, as card unless the
  // check was paid only in cash.
  const whole = Math.max(0, toMinor(row?.tip));
  if (seen < whole) {
    const rest = whole - seen;
    const onlyCash = tenders.length > 0 && tenders.every((t) => t.kind === 'cash');
    if (onlyCash) out.cash += rest; else out.card += rest;
  }
  return out;
}

/** The tip part of one refund entry in minor units (the accounting layer's split). */
export function refundTipMinor(entry, row) {
  try {
    const r = refundParts(entry, row, null);
    if (r.skipped) return 0;
    return (r.parts || []).reduce((s, p) => s + Math.max(0, p.tip || 0), 0);
  } catch {
    return Math.max(0, toMinor(entry?.tipAmount));
  }
}

// 5.12.152: the POS writes refunds with a NUMBER timestamp (Date.now()); Date.parse of a number is
// NaN, so every POS refund was skipped. The accounting layer's reader takes numbers, digit
// strings, ISO text and the card legs' times.
const refundAt = (e) => {
  const ms = refundAtMs(e);
  if (ms != null) return ms;
  const iso = Date.parse(e?.createdAt || '');
  return Number.isFinite(iso) ? iso : null;
};

/**
 * The ledger for one site and one pay period.
 *   saleRows     closed checks that closed in the window (tip, tenders, staff_id, server, status, closed_at)
 *   refundRows   checks carrying refunds (their refunds are taken by refund time inside the window)
 *   window       { fromMs, toMs } (toMs exclusive)
 *   sellerOf     sellerIndex(...) result
 *   directShare  0..1 (pool 0, direct 1, hybrid its percent)
 *   roleAt       (staffId, ms) => job key or null (the timesheet that covers the sale)
 *   tronc        { staffId: major }   declared { staffId: major }   payouts [{ staff_id, amount }]
 * Returns { lines: { staffId: {...} }, unattributed, totals, flags }.
 */
export function tipLedger({ saleRows = [], refundRows = [], window, sellerOf = () => null, directShare = 0, roleAt = () => null, tronc = {}, declared = {}, payouts = [] } = {}) {
  const lines = {};
  const line = (id) => lines[id] || (lines[id] = { recorded: 0, card: 0, cash: 0, refunded: 0, net: 0, direct: 0, tronc: 0, paidCash: 0, onPayroll: 0, overPaid: 0, declaredCash: 0, byRole: {} });
  const roleNet = {};   // staffId -> { role: minor net (before the direct share) }
  const addRole = (id, role, m) => { const r = roleNet[id] || (roleNet[id] = {}); const k = role || 'unknown'; r[k] = (r[k] || 0) + m; };
  let unRecorded = 0; let unRefunded = 0;
  const inWindow = (ms) => ms != null && (!window || (ms >= window.fromMs && ms < window.toMs));

  for (const row of saleRows) {
    if (isVoidedCheck(row)) continue;
    const t = checkTipsByKind(row);
    const all = t.card + t.cash + t.other;
    if (!all) continue;
    const sid = sellerOf(row);
    if (!sid) { unRecorded += all; continue; }
    const l = line(sid);
    l.recorded += all; l.card += t.card; l.cash += t.cash + t.other;
    addRole(sid, roleAt(sid, Date.parse(row.closed_at)), all);
  }

  for (const row of refundRows) {
    if (isVoidedCheck(row)) continue;
    const entries = Array.isArray(row?.refunds) ? row.refunds : [];
    for (const e of entries) {
      const at = refundAt(e);
      if (!inWindow(at)) continue;
      const tip = refundTipMinor(e, row);
      if (!tip) continue;
      const sid = sellerOf(row);
      if (!sid) { unRefunded += tip; continue; }
      line(sid).refunded += tip;
      addRole(sid, roleAt(sid, Date.parse(row.closed_at)), -tip);
    }
  }

  for (const [id, v] of Object.entries(tronc || {})) line(id).tronc += toMinor(v);
  for (const [id, v] of Object.entries(declared || {})) line(id).declaredCash += toMinor(v);
  for (const p of payouts || []) if (p?.staff_id) line(p.staff_id).paidCash += Math.max(0, toMinor(p.amount));

  const flags = [];
  const totals = { recorded: 0, refunded: 0, direct: 0, tronc: 0, paidCash: 0, onPayroll: 0, overPaid: 0, declaredCash: 0 };
  const out = {};
  for (const [id, l] of Object.entries(lines)) {
    l.net = l.recorded - l.refunded;
    // 5.12.152: a refund of a tip from an EARLIER period can be bigger than this period's tips.
    // Tips never go below nothing (a negative tip would come out of wages): the rest is flagged.
    if (l.net < 0) flags.push({ staffId: id, code: 'refund_over_tips', amount: toMajor(-l.net) });
    l.direct = Math.round(Math.max(0, l.net) * directShare);
    const owed = l.direct + l.tronc;
    l.onPayroll = Math.max(0, owed - l.paidCash);
    l.overPaid = Math.max(0, l.paidCash - owed);
    if (l.overPaid) flags.push({ staffId: id, code: 'paid_out_more_than_owed', amount: toMajor(l.overPaid) });
    for (const [role, m] of Object.entries(roleNet[id] || {})) {
      const share = Math.round(Math.max(0, m) * directShare);
      if (share) l.byRole[role] = toMajor(share);
    }
    for (const k of Object.keys(totals)) totals[k] += l[k];
    out[id] = {
      recorded: toMajor(l.recorded), card: toMajor(l.card), cash: toMajor(l.cash), refunded: toMajor(l.refunded),
      net: toMajor(l.net), direct: toMajor(l.direct), tronc: toMajor(l.tronc), paidCash: toMajor(l.paidCash),
      onPayroll: toMajor(l.onPayroll), overPaid: toMajor(l.overPaid), declaredCash: toMajor(l.declaredCash), byRole: l.byRole,
    };
  }
  for (const k of Object.keys(totals)) totals[k] = toMajor(totals[k]);
  const unNet = Math.max(0, unRecorded - unRefunded);
  return { lines: out, unattributed: toMajor(Math.round(unNet * directShare)), totals, flags };
}

/** A tip paid out in cash, checked before it is saved. Returns { payout } or { error } in words. */
export function cleanTipPayout(input = {}) {
  if (!input.staffId) return { error: 'Choose who was paid.' };
  const s = String(input.amount ?? '').trim().replace(/^[$£€]/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s) || Number(s) <= 0) return { error: 'Type the amount paid, for example 24.50.' };
  if (Number(s) > 10000) return { error: 'That amount is too large for one payout.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date || ''))) return { error: 'Choose the day it was paid.' };
  return { payout: { staffId: input.staffId, amount: Math.round(Number(s) * 100) / 100, date: input.date, note: String(input.note ?? '').trim().slice(0, 200) || null } };
}
