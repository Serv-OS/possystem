// Website self serve sign up, stage 2 (3 Dec 2026): the rules signup-provision runs on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSignup, ownerFits, slugify, siteTimezone, usTaxRows, passwordEmail, MAX_SITES } from '../../supabase/functions/_shared/signupProvisionRules.js';

const site = (o = {}) => ({ key: 'leeds', name: 'Coffee Co Leeds', address: '1 High St', currency: 'GBP', plan: 'growth', monthly_fee: 199, ...o });
const body = (o = {}) => ({ request_id: 'signup-abc123', org: { name: 'Coffee Co Ltd' }, owner: { email: 'Owner@Coffee.co ', full_name: 'Sam Owner' }, sites: [site()], ...o });

test('a new company sign up is accepted and tidied', () => {
  const v = validateSignup(body());
  assert.equal(v.ok, true);
  assert.equal(v.input.ownerEmail, 'owner@coffee.co');
  assert.equal(v.input.orgId, null);
  assert.equal(v.input.sites[0].timezone, 'Europe/London');
  assert.equal(v.input.sites[0].taxRows, null);
});

test('an existing company is named by id', () => {
  const v = validateSignup(body({ org: { id: '7ec5b68b-348f-436a-875b-bad043d061c2' } }));
  assert.equal(v.ok, true);
  assert.equal(v.input.orgId, '7ec5b68b-348f-436a-875b-bad043d061c2');
  assert.equal(validateSignup(body({ org: { id: 'nope' } })).ok, false);
  assert.equal(validateSignup(body({ org: {} })).ok, false);
});

test('refuses what would make a broken account', () => {
  assert.equal(validateSignup(null).ok, false);
  assert.equal(validateSignup(body({ request_id: '' })).ok, false);
  assert.equal(validateSignup(body({ owner: { email: 'not an email' } })).ok, false);
  assert.equal(validateSignup(body({ sites: [] })).ok, false);
  assert.equal(validateSignup(body({ sites: [site({ name: '' })] })).ok, false);
  assert.equal(validateSignup(body({ sites: [site({ plan: 'extra' })] })).ok, false);
  assert.equal(validateSignup(body({ sites: [site({ monthly_fee: '' })] })).ok, false);
  assert.equal(validateSignup(body({ sites: [site({ currency: 'AUD' })] })).ok, false);
  assert.equal(validateSignup(body({ sites: [site(), site()] })).ok, false, 'the same site key twice');
  assert.equal(validateSignup(body({ sites: Array.from({ length: MAX_SITES + 1 }, (_, i) => site({ key: 's' + i })) })).ok, false);
});

test('a US site must name its time zone and may send its sales tax', () => {
  assert.equal(validateSignup(body({ sites: [site({ currency: 'USD' })] })).ok, false);
  const v = validateSignup(body({ sites: [site({ currency: 'USD', timezone: 'America/Denver', us_tax_rate: '7.45' })] }));
  assert.equal(v.ok, true);
  assert.equal(v.input.sites[0].taxRows[0].rate, 0.0745);
  assert.equal(v.input.sites[0].taxRows[0].code, 'US_SALES');
  assert.equal(v.input.sites[0].taxRows[1].code, 'EXEMPT');
  assert.equal(validateSignup(body({ sites: [site({ currency: 'USD', timezone: 'America/Denver', us_tax_rate: '45' })] })).ok, false);
});

test('several sites, each with its own plan', () => {
  const v = validateSignup(body({ sites: [site({ key: 'a', plan: 'starter', monthly_fee: 99 }), site({ key: 'b', name: 'York', plan: 'scale', monthly_fee: 299 })] }));
  assert.equal(v.ok, true);
  assert.deepEqual(v.input.sites.map((s) => s.plan), ['starter', 'scale']);
});

test('time zones and slugs', () => {
  assert.equal(siteTimezone('EUR', ''), 'Europe/Dublin');
  assert.equal(siteTimezone('USD', ''), null);
  assert.equal(siteTimezone('USD', 'America/New_York'), 'America/New_York');
  assert.equal(siteTimezone('GBP', 'not a zone'), null);
  assert.equal(slugify('Coffee Co. Ltd!'), 'coffee-co-ltd');
  assert.equal(slugify('!!!'), 'company');
});

test('US tax rows match the TaxManager seed', () => {
  assert.equal(usTaxRows('', 'x'), null);
  assert.equal(usTaxRows(-1), null);
  assert.equal(usTaxRows('6.1%')[0].rate, 0.061);
  assert.equal(usTaxRows(7, '')[0].name, 'Sales tax');
});

test('who may own the account', () => {
  const org = 'o1';
  assert.equal(ownerFits(null, null, false).ok, true, 'a new email for a new company');
  assert.equal(ownerFits({ org_id: null, role: 'owner' }, null, false).ok, true, 'a login with no company yet');
  assert.equal(ownerFits({ org_id: 'other', role: 'owner' }, null, false).status, 409, 'already has an account elsewhere');
  assert.equal(ownerFits({ org_id: org, role: 'owner' }, org, false).ok, true, 'a retry of the same sign up');
  assert.equal(ownerFits(null, org, true).status, 403, 'adding a site needs a login');
  assert.equal(ownerFits({ org_id: org, role: 'manager' }, org, true).status, 403, 'a manager cannot add a paid site');
  assert.equal(ownerFits({ org_id: 'other', role: 'owner' }, org, true).status, 403, 'an owner of another company');
  assert.equal(ownerFits({ org_id: org, role: 'owner' }, org, true).ok, true);
});

test('the password email escapes what the customer typed', () => {
  const m = passwordEmail({ fullName: 'Sam <b>', company: 'A & B', link: 'https://x/y?a=1&b=2', siteNames: ['Leeds'] });
  assert.match(m.subject, /A & B/);
  assert.match(m.html, /Hi Sam,/);
  assert.match(m.html, /A &amp; B/);
  assert.match(m.html, /a=1&amp;b=2/);
});

test('the function checks the CRM secret before anything else and never takes a login', () => {
  const src = readFileSync(new URL('../../supabase/functions/signup-provision/index.ts', import.meta.url), 'utf8');
  const secret = src.indexOf("sameSecret(req.headers.get('x-servos-billing-secret')");
  assert.ok(secret > 0);
  assert.ok(secret < src.indexOf('req.json()'), 'secret checked before the body is read');
  assert.ok(!/getUser\(/.test(src), 'no login path');
  assert.ok(!/inviteUserByEmail|\bpassword: /.test(src.replace(/\/\/.*$/gm, '')), 'no invite, no password set for the owner');
});
