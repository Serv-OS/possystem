// Food halls part 2 (19 Dec 2026): how ONE hall card payment is shared out.
//
// The card is held (authorised) at the hall site. After the counters take their orders,
// adyen-checkout hall_settle captures it for exactly the orders placed, with one split per
// counter: the counter's share less its own card fee goes to the counter's Adyen balance
// account, the fee goes to ServOS (Commission, the liable account). No fee split is sent, so
// Adyen's own fees fall on the liable account, as every ServOS split profile does today
// (splitLogicFor: paymentFee deductFromLiableAccount). Pure: no Deno, no network, so the same
// file is tested under node (src/lib/foodHall/hallSplits.test.js).

// The fee for one payment at one counter: its rate card tier on the amount, rounded half up.
// KEEP IN SYNC with commissionForAmount in _shared/adyen.ts.
export function hallCommission(amountMinor, tier) {
  if (!tier || (tier.percent == null && tier.fixed_pence == null)) return 0;
  const amt = Number(amountMinor);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  const pct = Number(tier.percent ?? 0);
  const fixed = Math.round(Number(tier.fixed_pence ?? 0));
  const fee = Math.floor((amt * pct) / 100 + 0.5) + fixed;
  return Math.max(0, Math.min(amt, Number.isFinite(fee) ? fee : 0));
}

const ref = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);

/**
 * venues: [{ location_id, name?, amount_minor, balance_account_id, tier }]
 * Answers { ok, captureMinor, splits, shares, fallback } or { ok:false, reason }.
 * A counter with no balance account of its own (not set up for cards) is paid into the hall's
 * balance account instead and listed in `fallback`, so nobody's money lands with ServOS.
 */
export function buildHallSplits({ hallRef, venues, hallBalanceAccountId = null } = {}) {
  const list = Array.isArray(venues) ? venues : [];
  if (!hallRef || !list.length) return { ok: false, reason: 'nothing' };
  const splits = [];
  const shares = [];
  const fallback = [];
  let total = 0;
  list.forEach((v, i) => {
    const amount = Math.round(Number(v.amount_minor));
    if (!Number.isFinite(amount) || amount <= 0) return;
    let account = v.balance_account_id ? String(v.balance_account_id) : null;
    if (!account) { account = hallBalanceAccountId ? String(hallBalanceAccountId) : null; fallback.push(v.location_id); }
    if (!account) { shares.push(null); return; }
    const fee = hallCommission(amount, v.tier);
    const net = amount - fee;
    total += amount;
    if (net > 0) {
      splits.push({ type: 'BalanceAccount', account, amount: { value: net }, reference: ref(`${hallRef}-${i + 1}-sale`),
        description: String(`Food hall ${hallRef} ${v.name || ''}`).trim().slice(0, 80) });
    }
    if (fee > 0) splits.push({ type: 'Commission', amount: { value: fee }, reference: ref(`${hallRef}-${i + 1}-fee`) });
    shares.push({ location_id: v.location_id, amount_minor: amount, fee_minor: fee, net_minor: net, account });
  });
  if (shares.some((s) => s === null)) return { ok: false, reason: 'no_account' };
  if (!total) return { ok: false, reason: 'nothing' };
  const sum = splits.reduce((a, s) => a + s.amount.value, 0);
  if (sum !== total) return { ok: false, reason: 'sum' };
  return { ok: true, captureMinor: total, splits, shares, fallback };
}

/**
 * A refund of part of one counter's share, taken back in the same ratio it was paid out
 * (today's split rule: refund deductAccordingToSplitRatio): mostly from the counter, the fee
 * part from ServOS. share: one entry of buildHallSplits' shares.
 */
export function buildHallRefundSplits({ reference, amountMinor, share } = {}) {
  const amt = Math.round(Number(amountMinor));
  if (!share || !share.account || !Number.isFinite(amt) || amt <= 0 || amt > share.amount_minor) return null;
  const fromFee = share.amount_minor > 0 ? Math.floor((amt * share.fee_minor) / share.amount_minor + 0.5) : 0;
  const fromVenue = amt - fromFee;
  const out = [];
  if (fromVenue > 0) out.push({ type: 'BalanceAccount', account: share.account, amount: { value: fromVenue }, reference: ref(`${reference}-sale`) });
  if (fromFee > 0) out.push({ type: 'Commission', amount: { value: fromFee }, reference: ref(`${reference}-fee`) });
  return out;
}

/**
 * PART 3: gift money owed to each counter for one night, by where the card's money is kept.
 * spends: [{ venue, amount_minor, sold_at, sale }] (venue and sold_at as Ops location ids; a
 * refund is a negative amount; sale = { net_minor, face_minor } when the card was bought with its
 * money paid into the hall gift account, else null). Where the money is:
 *   sale on record            'hall_gift': the hall gift account. It got the price paid less the
 *                             card fee, so a spend moves that share of itself (net / face, rounded
 *                             down), never more than went in.
 *   sold at a counter here    'venue:<id>': that counter's account, full value. A counter spending
 *                             its own card's money moves nothing.
 *   anything else             'hall': the hall's own account (sold at the hall before its gift
 *                             account, at the hall POS, imported, or given by the company).
 * Answers [{ venue, source, amount_minor }] sorted. Below 0 = more given back than spent that
 * night: carried and taken off the next move from the same source.
 */
export function giftOwed({ spends, venueIds } = {}) {
  const venues = new Set((venueIds || []).map(String));
  const sums = new Map();
  for (const s of Array.isArray(spends) ? spends : []) {
    const venue = String(s?.venue || '');
    let amt = Math.round(Number(s?.amount_minor));
    if (!venues.has(venue) || !Number.isFinite(amt) || amt === 0) continue;
    if (s?.source) {   // already split by splitCardSpends
      const src = String(s.source);
      if (src === `venue:${venue}` || (src === 'hall' && s.hall_self)) continue;
      const key = `${venue}|${src}`;
      sums.set(key, (sums.get(key) || 0) + amt);
      continue;
    }
    const sold = s?.sold_at ? String(s.sold_at) : null;
    const net = Number(s?.sale?.net_minor);
    const face = Number(s?.sale?.face_minor);
    let source;
    if (s?.sale && face > 0 && net >= 0) {
      source = 'hall_gift';
      amt = Math.sign(amt) * Math.floor((Math.abs(amt) * Math.min(net, face)) / face);
      if (amt === 0) continue;
    } else if (sold && venues.has(sold)) {
      if (sold === venue) continue;
      source = `venue:${sold}`;
    } else {
      source = 'hall';
      if (s?.hall_self) continue;   // the hall's own POS spending money kept in the hall's own account
    }
    const key = `${venue}|${source}`;
    sums.set(key, (sums.get(key) || 0) + amt);
  }
  return [...sums.entries()]
    .filter(([, a]) => a !== 0)
    .map(([k, a]) => { const [venue, source] = k.split('|'); return { venue, source, amount_minor: a }; })
    .sort((x, y) => (x.venue + x.source).localeCompare(y.venue + y.source));
}

/**
 * PART 3 (second review): one gift card's spends in time order, split by where the money is.
 * Only the card's first `face` of spending came from its hall sale, so only that part is drawn from
 * the hall gift account, scaled to what the sale put there (net), counted on the card's running
 * total so pennies never add up past net. Anything spent beyond face is money loaded later, sourced
 * from `loadSource`. prior = what the card spent (less given back) before these rows.
 * rows: [{ venue, amount_minor }] (refund = negative). Answers [{ venue, amount_minor, source }].
 */
export function splitCardSpends(rows, { face, net, prior = 0, loadSource = 'hall' } = {}) {
  const F = Math.max(0, Math.round(Number(face) || 0));
  const N = Math.max(0, Math.min(F, Math.round(Number(net) || 0)));
  const moved = (c) => (F > 0 ? Math.floor((Math.min(Math.max(c, 0), F) * N) / F) : 0);
  const within = (c) => Math.min(Math.max(c, 0), F);
  let c = Math.round(Number(prior) || 0);
  const out = [];
  for (const r of rows || []) {
    const a = Math.round(Number(r?.amount_minor) || 0);
    if (!a) continue;
    const next = c + a;
    const fromGift = moved(next) - moved(c);
    const beyond = a - (within(next) - within(c));
    if (fromGift) out.push({ venue: r.venue, amount_minor: fromGift, source: 'hall_gift' });
    if (beyond) out.push({ venue: r.venue, amount_minor: beyond, source: loadSource });
    c = next;
  }
  return out;
}
