import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  hexToRgb, passColours, passBarcodeMessage, passAboutText, buildApplePassJson, passFileName,
} from '../../supabase/functions/_shared/walletPass.js';
import { wwdrToPem } from '../../supabase/functions/_shared/walletPassPack.js';
import {
  createWalletCode, verifyWalletCode, createHandoffCode, createSessionToken, verifySessionToken,
} from '../../supabase/functions/_shared/loyalty-session.ts';
import { parseCustomerScan } from './customerScan.js';
import { walletAvailability, resetWalletAvailability, openWalletPass } from './walletLink.js';

const IDS = { passTypeId: 'pass.app.serv-os.loyalty', teamId: 'LYQ8K25MGZ', companyId: 'co-1' };
const CB_THEME = { color: { accent: '#000000', onAccent: '#FFFFFF' } };

test('colours come from the app theme, near black without one', () => {
  assert.deepEqual(hexToRgb('#007667'), [0, 118, 103]);
  assert.equal(hexToRgb('red'), null);
  const c = passColours(CB_THEME);
  assert.deepEqual(c.background, [0, 0, 0]);
  assert.deepEqual(c.foreground, [255, 255, 255]);
  assert.deepEqual(c.label, [166, 166, 166]);
  assert.deepEqual(passColours(null).background, [14, 14, 16]);
});

test('the QR holds the member code the app shows, and the POS reads it', () => {
  assert.equal(passBarcodeMessage('SRV-22A8HG', 'c'), 'SRV-22A8HG');
  assert.deepEqual(parseCustomerScan(passBarcodeMessage('SRV-22A8HG', 'c')), { memberCode: 'SRV-22A8HG' });
  const id = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
  assert.equal(passBarcodeMessage(null, id), `loyalty:${id}`);
  assert.deepEqual(parseCustomerScan(passBarcodeMessage('', id)), { customerId: id });
});

test('the back of the card names what the company runs', () => {
  assert.match(passAboutText('Coffee Boy', { stamps_enabled: true, points_enabled: false }), /collect your stamps at Coffee Boy/);
  assert.match(passAboutText('X', { stamps_enabled: true, points_enabled: true }), /points and stamps/);
  assert.match(passAboutText('X', { points_enabled: true }), /collect points/);
  assert.match(passAboutText('X', {}), /be recognised/);
});

test('a Coffee Boy pass: logo, name, member code, no counts', () => {
  const p = buildApplePassJson({
    brand: { name: 'Coffee Boy', theme: CB_THEME, hasLogo: true },
    customer: { id: 'cust-1', name: 'Sam Smith' },
    memberCode: 'SRV-22A8HG',
    flags: { stamps_enabled: true, points_enabled: false },
    ids: IDS,
  });
  assert.equal(p.passTypeIdentifier, 'pass.app.serv-os.loyalty');
  assert.equal(p.teamIdentifier, 'LYQ8K25MGZ');
  assert.equal(p.serialNumber, 'loyalty-co-1-cust-1');
  assert.equal(p.organizationName, 'Coffee Boy');
  assert.equal(p.logoText, undefined, 'the logo carries the name');
  assert.equal(p.backgroundColor, 'rgb(0, 0, 0)');
  assert.equal(p.barcodes[0].message, 'SRV-22A8HG');
  assert.equal(p.barcodes[0].format, 'PKBarcodeFormatQR');
  assert.equal(p.barcodes[0].altText, 'SRV-22A8HG');
  assert.deepEqual(p.barcode, p.barcodes[0]);
  assert.equal(p.storeCard.secondaryFields[0].value, 'Sam Smith');
  assert.equal(p.storeCard.auxiliaryFields[0].value, 'SRV-22A8HG');
  assert.equal(p.sharingProhibited, true);
  const text = JSON.stringify(p);
  assert.doesNotMatch(text, /POINTS|points_balance|stamps:/i, 'no counts that go out of date');
});

test('no logo: the name is written; no code: no code field; no name: Loyalty member', () => {
  const p = buildApplePassJson({ brand: { name: 'Habitum', theme: null, hasLogo: false }, customer: { id: 'c' }, memberCode: null, flags: {}, ids: IDS });
  assert.equal(p.logoText, 'Habitum');
  assert.deepEqual(p.storeCard.auxiliaryFields, []);
  assert.equal(p.storeCard.secondaryFields[0].value, 'Loyalty member');
  assert.equal(p.barcodes[0].message, 'loyalty:c');
  assert.equal(p.barcodes[0].altText, undefined);
});

test('file name is safe', () => {
  assert.equal(passFileName('Hot Chick & Twisted Burger'), 'Hot_Chick_Twisted_Burger_card.pkpass');
  assert.equal(passFileName(''), 'Loyalty_card.pkpass');
});

test('the WWDR certificate is read as PEM or as base64 DER', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
  assert.equal(wwdrToPem(pem), pem.trim());
  const fromB64 = wwdrToPem('A'.repeat(100));
  assert.match(fromB64, /^-----BEGIN CERTIFICATE-----\nA{64}\nA{36}\n-----END CERTIFICATE-----\n$/);
  assert.equal(wwdrToPem(''), '');
});

test('a wallet link code lives 10 minutes and cannot stand in for a session or handoff', async () => {
  const s = 'secret';
  const code = await createWalletCode('cust', 'comp', s);
  assert.match(code, /^[A-Za-z0-9_-]+\.[0-9a-f]+$/, 'URL safe');
  assert.deepEqual(await verifyWalletCode(code, s), { customerId: 'cust', companyId: 'comp' });
  assert.equal(await verifyWalletCode(code, 'other'), null);
  assert.equal(await verifyWalletCode(await createWalletCode('a', 'b', s, Date.now() - 11 * 60000), s), null);
  assert.ok(await verifyWalletCode(await createWalletCode('a', 'b', s, Date.now() - 9 * 60000), s));
  assert.equal(await verifyWalletCode(await createHandoffCode('a', 'b', s), s), null);
  assert.equal(await verifyWalletCode(await createSessionToken('a', 'b', null, s), s), null);
  assert.equal(await verifySessionToken(code, s), null, 'a link code is not a session');
});

test('the member token the app holds is what the function accepts (the old check never matched)', async () => {
  const tok = await createSessionToken('cust', 'comp', '+447000000000', 's');
  assert.deepEqual(await verifySessionToken(tok, 's'), { customerId: 'cust', companyId: 'comp', phone: '+447000000000' });
});

test('the function reads the real tables and the shared token check', () => {
  const src = fs.readFileSync(new URL('../../supabase/functions/wallet-pass/index.ts', import.meta.url), 'utf8');
  assert.match(src, /from\('customer_loyalty'\)/);
  assert.doesNotMatch(src, /from\('loyalty_members'\)/);
  assert.match(src, /verifySessionToken\(body\.token, OTP_SECRET\)/);
  assert.match(src, /verifyWalletCode\(code, OTP_SECRET\)/);
  assert.match(src, /from\('tenant_app_config'\)\.select\('payload'\)/);
  assert.match(src, /from\('locations'\)\.select\('ops_location_id'\)/, 'org found the loginOrg way when ids differ');
  assert.match(src, /customer\.deleted_at/);
  assert.match(src, /deno\.land\/x\/imagescript/);
  assert.doesNotMatch(src, /npm:imagescript/);
  // The Platform key has one name on every function (loyalty-otp, customer-app); 5.12.347.
  assert.match(src, /Deno\.env\.get\('PLATFORM_SUPABASE_SERVICE_ROLE_KEY'\)/);
  assert.doesNotMatch(src, /'PLATFORM_SERVICE_KEY'/);
  assert.match(src, /logo\?\.dark/);
});

function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    if (reply instanceof Error) throw reply;
    return { ok: reply.status === 200, status: reply.status, json: async () => reply.json };
  };
  fn.calls = calls;
  return fn;
}

test('web: availability is asked once, and a failure is not remembered', async () => {
  resetWalletAvailability();
  const f = fakeFetch({ status: 200, json: { apple: true, google: false } });
  assert.deepEqual(await walletAvailability('u', {}, f), { apple: true, google: false });
  assert.deepEqual(await walletAvailability('u', {}, f), { apple: true, google: false });
  assert.equal(f.calls.length, 1);
  resetWalletAvailability();
  const bad = fakeFetch(new Error('offline'));
  assert.deepEqual(await walletAvailability('u', {}, bad), { apple: false, google: false });
  const good = fakeFetch({ status: 200, json: { apple: true, google: true } });
  assert.deepEqual(await walletAvailability('u', {}, good), { apple: true, google: true });
  resetWalletAvailability();
});

test('web: Apple asks for the link and opens it; errors carry the server words', async () => {
  const f = fakeFetch({ status: 200, json: { url: 'https://x/functions/v1/wallet-pass?pass=abc' } });
  const opened = [];
  await openWalletPass({ type: 'apple', fnUrl: 'u', token: 't', fetchImpl: f, open: (u) => opened.push(u) });
  assert.deepEqual(f.calls[0].body, { action: 'apple_link', token: 't' });
  assert.deepEqual(opened, ['https://x/functions/v1/wallet-pass?pass=abc']);

  const g = fakeFetch({ status: 200, json: { url: 'https://pay.google.com/x' } });
  await openWalletPass({ type: 'google', fnUrl: 'u', token: 't', fetchImpl: g, open: () => {} });
  assert.equal(g.calls[0].body.action, 'google');

  const e = fakeFetch({ status: 401, json: { error: 'Please sign in again' } });
  await assert.rejects(openWalletPass({ type: 'apple', fnUrl: 'u', token: 't', fetchImpl: e, open: () => {} }), /sign in again/);
  await assert.rejects(openWalletPass({ type: 'apple', fnUrl: 'u', token: '', fetchImpl: e, open: () => {} }), /sign in again/);
});
