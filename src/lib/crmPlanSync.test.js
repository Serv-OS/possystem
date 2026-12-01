// v5.12.181: the CRM sets each venue's ServOS plan from its monthly invoice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideCrmPlan, sameSecret } from '../../supabase/functions/_shared/crmPlanSyncRules.js';
import { crmLink } from '../../supabase/functions/_shared/boBillingRules.js';

const GBP = { plans: { starter: { monthly: 99 }, growth: { monthly: 149 }, scale: { monthly: 299 }, free: { monthly: 0, legacy: true } }, hubrise_monthly: 45 };
const USD = { plans: { starter: { monthly: 149 }, growth: { monthly: 299 }, scale: { monthly: 399 }, free: { monthly: 0, legacy: true } }, hubrise_monthly: null };

test('a new plan from the CRM is set', () => {
  assert.deepEqual(decideCrmPlan({ plan: 'scale', extra_devices: 2, hubrise: true, currency: 'GBP' }, 'GBP', GBP, { plan: 'starter', extra_devices: 0, hubrise: false }),
    { action: 'set', plan: 'scale', extra_devices: 2, hubrise: true });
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

test('HubRise is never switched on for a US venue; bad device counts become 0', () => {
  assert.deepEqual(decideCrmPlan({ plan: 'starter', extra_devices: -3, hubrise: true, currency: 'USD' }, 'USD', USD, null),
    { action: 'set', plan: 'starter', extra_devices: 0, hubrise: false });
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
