// 5.12.229: promo codes on online gift cards (supabase/functions/_shared/giftPromo.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanPromos, quotePromo, expectedCharge, cardTerms, promoUsable, publicPromo } from '../../supabase/functions/_shared/giftPromo.js';

// Peter's tiers, 7 Dec 2026.
const PETER = [{
  code: ' xmas ', active: true, terms: 'Promotional card. No cash value.',
  tiers: [
    { value_minor: 50000, off_minor: 20000 },
    { value_minor: 5000, off_minor: 1000 },
    { value_minor: 10000, off_minor: 2500 },
    { value_minor: 25000, off_minor: 7500 },
  ],
}];

test('Peter\'s tiers save, sorted, code upper case', () => {
  const c = cleanPromos(PETER);
  assert.equal(c.ok, true);
  assert.equal(c.promos[0].code, 'XMAS');
  assert.deepEqual(c.promos[0].tiers.map((t) => t.value_minor), [5000, 10000, 25000, 50000]);
});

test('each card value pays the right price: 20, 25, 30 and 40 percent off', () => {
  const { promos } = cleanPromos(PETER);
  const pay = (v) => quotePromo(promos, 'xmas', v, '2026-12-07').charge_minor;
  assert.equal(pay(5000), 4000);
  assert.equal(pay(10000), 7500);
  assert.equal(pay(25000), 17500);
  assert.equal(pay(50000), 30000);
});

test('a value the code has no tier for is refused, with the values it does work on', () => {
  const { promos } = cleanPromos(PETER);
  const q = quotePromo(promos, 'XMAS', 6000, '2026-12-07');
  assert.equal(q.ok, false); assert.equal(q.reason, 'wrong_value'); assert.equal(q.tiers.length, 4);
});

test('bad promos are refused', () => {
  assert.equal(cleanPromos([{ code: 'A', tiers: [{ value_minor: 5000, off_minor: 1000 }] }]).ok, false);
  assert.equal(cleanPromos([{ code: 'FREE', tiers: [{ value_minor: 5000, off_minor: 5000 }] }]).ok, false);
  assert.equal(cleanPromos([{ code: 'NONE', tiers: [] }]).ok, false);
  assert.equal(cleanPromos([{ code: 'DUP', tiers: [{ value_minor: 5000, off_minor: 1 }] }, { code: 'dup', tiers: [{ value_minor: 5000, off_minor: 1 }] }]).ok, false);
  assert.equal(cleanPromos([{ code: 'DATES', tiers: [{ value_minor: 5000, off_minor: 1 }], starts_on: '2026-12-10', ends_on: '2026-12-01' }]).ok, false);
});

test('off, archived, not started and ended codes do not work at checkout', () => {
  const base = { tiers: [{ value_minor: 5000, off_minor: 1000 }] };
  const { promos } = cleanPromos([
    { ...base, code: 'OFF', active: false },
    { ...base, code: 'GONE', archived: true },
    { ...base, code: 'SOON', starts_on: '2026-12-20' },
    { ...base, code: 'PAST', ends_on: '2026-12-01' },
    { ...base, code: 'LIVE', starts_on: '2026-12-01', ends_on: '2026-12-31' },
  ]);
  for (const c of ['OFF', 'GONE', 'SOON', 'PAST', 'NOPE']) assert.equal(promoUsable(promos, c, '2026-12-07').ok, false, c);
  assert.equal(promoUsable(promos, 'LIVE', '2026-12-07').ok, true);
  assert.equal(promoUsable(promos, 'LIVE', '2026-12-31').ok, true);
});

test('fulfilment prices from the config, never the row: a forged row cannot buy a big card cheap', () => {
  const { promos } = cleanPromos(PETER);
  assert.equal(expectedCharge({ amount_minor: 5000 }, promos), 5000);                         // no promo: full price
  assert.equal(expectedCharge({ amount_minor: 5000, promo_code: 'XMAS', charge_minor: 1 }, promos), 4000);
  assert.equal(expectedCharge({ amount_minor: 50000, promo_code: 'XMAS' }, promos), 30000);    // raised value: raised price
  assert.equal(expectedCharge({ amount_minor: 60000, promo_code: 'XMAS' }, promos), null);     // no tier: refused
  assert.equal(expectedCharge({ amount_minor: 5000, promo_code: 'MADEUP' }, promos), null);    // unknown code: refused
  // A promo turned off after the customer paid still prices that purchase.
  const off = promos.map((p) => ({ ...p, active: false, archived: true }));
  assert.equal(expectedCharge({ amount_minor: 10000, promo_code: 'XMAS' }, off), 7500);
});

test('card terms: the promo\'s own first, then the venue\'s', () => {
  assert.equal(cardTerms('Venue terms.', { terms: 'Promo terms.' }), 'Promo terms.\n\nVenue terms.');
  assert.equal(cardTerms('Venue terms.', null), 'Venue terms.');
  assert.equal(cardTerms('', null), null);
});

test('the public view shows this code\'s prices only', () => {
  const { promos } = cleanPromos(PETER);
  const p = publicPromo(promos[0]);
  assert.deepEqual(Object.keys(p).sort(), ['code', 'ends_on', 'expiry_months', 'terms', 'tiers']);
  assert.equal(p.tiers[0].charge_minor, 4000);
});

// Wiring
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
test('webhook and fulfil price promo purchases from the config', () => {
  const wh = read('../../supabase/functions/adyen-webhook/index.ts');
  assert.match(wh, /want = expectedCharge\(p, /);
  const gf = read('../../supabase/functions/gift-fulfill/index.ts');
  assert.match(gf, /want = expectedCharge\(purchase, /);
  assert.match(gf, /adyenLedgerProvesPurchase\(led, \{ \.\.\.purchase, amount_minor: want \}\)/);
  // The card is still worth the full value.
  assert.match(gf, /initial_amount_minor: purchase\.amount_minor/);
});

test('the public config never returns the promo codes', () => {
  const pub = read('../../supabase/functions/gift-branding-public/index.ts');
  assert.doesNotMatch(pub, /[^_]promos:/);
  assert.match(pub, /has_promos:/);
});

test('5.12.229 at the top, plain words, names the Platform SQL', () => {
  assert.match(read('../lib/version.js'), /'5\.12\.229'/);
  const cl = read('../lib/changelog.js');
  assert.ok(cl.indexOf("v: '5.12.229'") > 0 && cl.indexOf("v: '5.12.229'") < cl.indexOf("v: '5.12.228'"));
  const entry = cl.slice(cl.indexOf("v: '5.12.229'"), cl.indexOf("v: '5.12.228'"));
  assert.doesNotMatch(entry, /[\u2013\u2014]|\btills?\b/i);
  assert.match(entry, /20270112b_PLATFORM_gift_promos\.sql/);
});
