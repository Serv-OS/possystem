// v5.12.181: the CRM sets each venue's ServOS plan from its monthly invoice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideCrmPlan, sameSecret } from '../../supabase/functions/_shared/crmPlanSyncRules.js';
import { crmLink } from '../../supabase/functions/_shared/boBillingRules.js';

const GBP = { plans: { starter: { monthly: 99 }, growth: { monthly: 199 }, scale: { monthly: 299 }, free: { monthly: 0, legacy: true } }, delivery_apps_monthly: 45 };
const USD = { plans: { starter: { monthly: 149 }, growth: { monthly: 299 }, scale: { monthly: 399 }, free: { monthly: 0, legacy: true } }, delivery_apps_monthly: null };

test('a new plan from the CRM is set', () => {
  assert.deepEqual(decideCrmPlan({ plan: 'scale', extra_devices: 2, hubrise: true, currency: 'GBP' }, 'GBP', GBP, { plan: 'starter', extra_devices: 0, hubrise: false }),
    { action: 'set', plan: 'scale', extra_devices: 2, delivery_apps: true, monthly_fee: null }, 'a CRM that still sends the old name hubrise is read the same');
  assert.deepEqual(decideCrmPlan({ plan: 'scale', extra_devices: 2, delivery_apps: true, currency: 'GBP' }, 'GBP', GBP, { plan: 'starter', extra_devices: 0, hubrise: false }),
    { action: 'set', plan: 'scale', extra_devices: 2, delivery_apps: true, monthly_fee: null });
  assert.equal(decideCrmPlan({ plan: 'scale', delivery_apps: false, hubrise: true }, 'GBP', GBP, null).delivery_apps, false, 'the new name wins');
  assert.equal(decideCrmPlan({ plan: 'growth', currency: 'GBP' }, 'GBP', GBP, null).action, 'set');
});

test('the same plan is left alone', () => {
  assert.equal(decideCrmPlan({ plan: 'growth', extra_devices: 0, hubrise: false }, 'GBP', GBP, { plan: 'growth', extra_devices: 0, hubrise: false }).action, 'unchanged');
});

test('wrong currency, unknown or old plans are skipped, never written', () => {
  assert.equal(decideCrmPlan({ plan: 'scale', currency: 'USD' }, 'GBP', GBP, null).reason, 'currency');
  assert.equal(decideCrmPlan({ plan: 'gold' }, 'GBP', GBP, null).reason, 'plan');
  assert.equal(decideCrmPlan({ plan: 'free' }, 'GBP', GBP, null).reason, 'plan');
  assert.equal(decideCrmPlan(null, 'GBP', GBP, null).reason, 'bad_entry');
});

test('Delivery apps is never switched on where it has no price (a test catalog); bad device counts become 0', () => {
  assert.deepEqual(decideCrmPlan({ plan: 'starter', extra_devices: -3, delivery_apps: true, currency: 'USD' }, 'USD', USD, null),
    { action: 'set', plan: 'starter', extra_devices: 0, delivery_apps: false, monthly_fee: null });
});

test('the secret compare needs an exact, non empty match', () => {
  assert.equal(sameSecret('abc', 'abc'), true);
  assert.equal(sameSecret('abc', 'abd'), false);
  assert.equal(sameSecret('', ''), false);
  assert.equal(sameSecret('abc', ''), false);
});

test('Back Office billing trusts the CRM old and new addresses only', () => {
  assert.ok(crmLink('https://billing.serv-os.app/i/x'));
  assert.ok(crmLink('https://posupject.vercel.app/i/x'));
  assert.equal(crmLink('https://evil.test/i/x'), null);
  assert.equal(crmLink('https://billing.serv-os.app.evil.test/i/x'), null);
});

test('payments-admin takes the secret path only for crm_plan_sync, before the login check', () => {
  const fn = readFileSync(new URL('../../supabase/functions/payments-admin/index.ts', import.meta.url), 'utf8');
  const secretAt = fn.indexOf("req.headers.get('x-servos-billing-secret')");
  const authAt = fn.indexOf('// ── Auth: super_admin (Ops DB)');
  assert.ok(secretAt > 0 && secretAt < authAt);
  assert.match(fn, /body\?\.action !== 'crm_plan_sync'/);
});

import { cardFigures, monthRange, buyRateFor, servosBillingSummary } from '../../supabase/functions/_shared/crmCardFiguresRules.js';
test('card figures per venue and currency, Adyen cost estimated where not yet reported', () => {
  const rows = [
    { store: 'SV-1013', currency: 'GBP', amount_minor: 1000, commission_minor: 9, fee_minor: 4, rate_category: 'card_present_debit', channel: 'pos' },
    { store: 'SV-1013', currency: 'GBP', amount_minor: 1000, commission_minor: 9, fee_minor: null },
    { store: 'SV-1013', currency: 'GBP', amount_minor: 500, commission_minor: 5, fee_minor: null, success: false },
    { store: 'SV-1018', currency: 'USD', amount_minor: 3000, commission_minor: 80, fee_minor: 50 },
  ];
  const [uk, us] = [...cardFigures(rows, { percent: 0.10, fixedMinor: 2 })].sort((a, b) => a.currency.localeCompare(b.currency));
  assert.equal(uk.payments, 2); assert.equal(uk.volume, 2000); assert.equal(uk.venue_fees, 18);
  assert.equal(uk.adyen_cost_known, 4); assert.equal(uk.adyen_cost, 8); assert.equal(uk.adyen_cost_estimated, true);
  assert.equal(uk.franpos, 2 + 4); assert.equal(uk.servos_keeps, 18 - 8 - 6);
  assert.deepEqual(uk.by_type['card_present_debit|pos'], { payments: 1, volume: 1000, venue_fees: 9 });
  assert.equal(us.currency, 'USD'); assert.equal(us.adyen_cost_estimated, false);
  assert.deepEqual(monthRange('2026-11'), ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z']);
  assert.equal(monthRange('Nov'), null);
});

test('FranPOS fixed fee is per currency, from the rate that governed the month', () => {
  const st = { adyen_reseller_buy_percent: 0.10, adyen_reseller_buy_fixed_minor: 5,
    adyen_reseller_rate_history: [{ from_month: '2026-08', percent: 0.1, fixed_minor: 5, fixed_minor_by_currency: { GBP: 2, USD: 5, EUR: 5 } }] };
  const buy = buyRateFor('2026-11', st);
  assert.equal(buy.fixedByCurrency.GBP, 2);
  const [uk] = cardFigures([{ store: 'SV-1', currency: 'GBP', amount_minor: 1000, commission_minor: 9, fee_minor: 1 }], buy);
  assert.equal(uk.franpos, 1 + 2);
  const [us] = cardFigures([{ store: 'SV-2', currency: 'USD', amount_minor: 1000, commission_minor: 9, fee_minor: 1 }], buy);
  assert.equal(us.franpos, 1 + 5);
  assert.equal(buyRateFor('2026-07', st).fixedMinor, 5);
});

test('the CRM real monthly price is kept, and picks the nearest plan when none is named', () => {
  assert.deepEqual(decideCrmPlan({ plan: null, monthly_fee: 349, currency: 'USD' }, 'USD', USD, { plan: 'starter', extra_devices: 0, hubrise: false, monthly_fee: '149.00' }),
    { action: 'set', plan: 'growth', extra_devices: 0, delivery_apps: false, monthly_fee: 349 });
  assert.deepEqual(decideCrmPlan({ plan: 'scale', monthly_fee: 399, currency: 'USD' }, 'USD', USD, null),
    { action: 'set', plan: 'scale', extra_devices: 0, delivery_apps: false, monthly_fee: 399 });
  assert.equal(decideCrmPlan({ plan: 'growth', monthly_fee: 149 }, 'GBP', GBP, { plan: 'growth', extra_devices: 0, hubrise: false, monthly_fee: '149.00' }).action, 'unchanged');
  assert.equal(decideCrmPlan({ plan: 'growth', monthly_fee: 120 }, 'GBP', GBP, { plan: 'growth', extra_devices: 0, hubrise: false, monthly_fee: '149.00' }).action, 'set');
});

test('a complete CRM send sets the fee of every venue it does not bill to 0', () => {
  const fn = readFileSync(new URL('../../supabase/functions/payments-admin/index.ts', import.meta.url), 'utf8');
  assert.match(fn, /if \(body\.complete === true\)/);
  assert.match(fn, /monthly_fee: '0\.00'/);
});

test('CRM invoice payments are kept out of venue card figures and reported apart', () => {
  const rows = [
    { store: 'SV-1013', currency: 'GBP', amount_minor: 1000, commission_minor: 9, fee_minor: 4 },
    { store: null, merchant_reference: 'inv-7315f047-8c77-4392-9d0b-a9866265071d', currency: 'GBP', amount_minor: 342348, fee_minor: 14878 },
  ];
  const v = cardFigures(rows, { percent: 0.1, fixedMinor: 2 });
  assert.equal(v.length, 1); assert.equal(v[0].venue_code, 'SV-1013');
  assert.deepEqual(servosBillingSummary(rows), { GBP: { payments: 1, volume: 342348, adyen_cost: 14878 } });
});
