// Back Office, Settings, Billing (v5.12.180): who may see a venue's ServOS bills, and what of the
// CRM's answer reaches the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decideBillingAccess, normalizeVenueCode, crmLink, shapeVenueBilling, amountDue, CRM_SITE,
} from '../../supabase/functions/_shared/boBillingRules.js';
import { canOpenRoute } from './boSections.js';

const U = { id: 'u1' };
const ORG = 'org-1';

test('venue codes are cleaned, anything else refused', () => {
  assert.equal(normalizeVenueCode(' sv-1012 '), 'SV-1012');
  assert.equal(normalizeVenueCode(null), '');
  assert.equal(normalizeVenueCode('SV-1012; drop'), '');
});

test('an owner or manager linked to the venue may see billing', () => {
  assert.deepEqual(decideBillingAccess({ user: U, profile: { role: 'manager', org_id: ORG, bo_sections: null }, linked: true, venueOrgId: ORG }), { ok: true, reason: null });
  assert.equal(decideBillingAccess({ user: U, profile: { role: 'owner', org_id: ORG }, linked: false, venueOrgId: ORG }).ok, true);
  assert.equal(decideBillingAccess({ user: U, profile: { role: 'super_admin' }, linked: false, venueOrgId: 'x' }).ok, true);
});

test('never another company, never staff, never anonymous', () => {
  assert.deepEqual(decideBillingAccess({ user: U, profile: { role: 'owner', org_id: ORG }, linked: false, venueOrgId: 'org-2' }), { ok: false, reason: 'venue' });
  assert.deepEqual(decideBillingAccess({ user: U, profile: { role: 'staff', org_id: ORG }, linked: true, venueOrgId: ORG }), { ok: false, reason: 'role' });
  assert.equal(decideBillingAccess({ user: { id: 'a', is_anonymous: true }, profile: { role: 'owner' }, linked: true, venueOrgId: ORG }).ok, false);
  assert.equal(decideBillingAccess({ user: U, profile: null, linked: true, venueOrgId: ORG }).ok, false);
  assert.equal(decideBillingAccess({}).ok, false);
});

test('a manager limited away from Settings is refused; an owner never is', () => {
  assert.deepEqual(decideBillingAccess({ user: U, profile: { role: 'manager', bo_sections: ['reports', 'team'] }, linked: true, venueOrgId: ORG }), { ok: false, reason: 'section' });
  assert.equal(decideBillingAccess({ user: U, profile: { role: 'manager', bo_sections: ['settings'] }, linked: true, venueOrgId: ORG }).ok, true);
  assert.equal(decideBillingAccess({ user: U, profile: { role: 'owner', org_id: ORG, bo_sections: [] }, linked: true, venueOrgId: ORG }).ok, true);
});

test('the sidebar shows Billing to owners and managers with Settings, nobody else', () => {
  assert.equal(canOpenRoute('billing', { role: 'owner', sections: null }), true);
  assert.equal(canOpenRoute('billing', { role: 'manager', sections: null }), true);
  assert.equal(canOpenRoute('billing', { role: 'manager', sections: ['settings'] }), true);
  assert.equal(canOpenRoute('billing', { role: 'manager', sections: ['reports'] }), false);
  assert.equal(canOpenRoute('billing', { role: 'staff', sections: null }), false);
  assert.equal(canOpenRoute('billing', null), false);
});

test('links are kept only when they point at the CRM', () => {
  assert.equal(crmLink(`${CRM_SITE}/i/abc`), `${CRM_SITE}/i/abc`);
  assert.equal(crmLink('https://evil.example/i/abc'), null);
  assert.equal(crmLink(`${CRM_SITE}.evil.example/i/abc`), null);
  assert.equal(crmLink('javascript:alert(1)'), null);
  assert.equal(crmLink(null), null);
});

test('the CRM answer is cut down to what the page shows', () => {
  const out = shapeVenueBilling({
    location_name: 'Headingly', company_name: 'Coffee Boy', currency: 'GBP', free: false, cards_on: true, secret_field: 'x',
    card: { brand: 'visa', last4: '4242', expiry: '03/30', company_wide: true, stored_payment_method_id: 'pm' },
    invoices: [
      { id: 'i1', number: 'INV-1', issue_date: '2026-11-01', due_date: '2026-11-15', total: 89, balance: 89, currency: 'GBP', status: 'overdue', site_wide: false, pay_url: `${CRM_SITE}/i/t1`, public_token: 't1' },
      { id: 'i2', number: 'INV-2', total: '10.005', balance: 0, status: 'weird', pay_url: 'https://elsewhere.example/x' },
      { number: 'no id' },
    ],
  });
  assert.equal(out.locationName, 'Headingly');
  assert.equal(out.secret_field, undefined);
  assert.deepEqual(out.card, { brand: 'visa', last4: '4242', expiry: '03/30', companyWide: true });
  assert.equal(out.invoices.length, 2);
  assert.equal(out.invoices[0].payUrl, `${CRM_SITE}/i/t1`);
  assert.equal(out.invoices[0].status, 'overdue');
  assert.equal(out.invoices[0].public_token, undefined);
  assert.equal(out.invoices[1].payUrl, null);
  assert.equal(out.invoices[1].status, 'open');
  assert.equal(out.invoices[1].total, 10.01);
  assert.equal(shapeVenueBilling(null), null);
});

test('the amount to pay adds only open balances, per currency', () => {
  assert.deepEqual(amountDue([
    { status: 'open', balance: 89, currency: 'GBP' },
    { status: 'overdue', balance: 10.5, currency: 'GBP' },
    { status: 'paid', balance: 0, currency: 'GBP' },
    { status: 'open', balance: 20, currency: 'USD' },
  ]), { GBP: 99.5, USD: 20 });
  assert.deepEqual(amountDue([]), {});
});

test('the edge function reads the code from our own venue row and checks access first', () => {
  const src = readFileSync(new URL('../../supabase/functions/bo-billing/index.ts', import.meta.url), 'utf8');
  assert.match(src, /from\('locations'\)\.select\('id, org_id, venue_code'\)/);
  assert.ok(src.indexOf('decideBillingAccess(') < src.indexOf("askCrm({ action: 'load'"), 'access is decided before the CRM is asked');
  assert.ok(!/body\??\.(venue_code|code)\b/.test(src), 'never takes a code from the browser');
  assert.match(src, /secondStepRefusal/);
});
