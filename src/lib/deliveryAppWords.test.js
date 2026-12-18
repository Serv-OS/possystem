/**
 * deliveryAppWords.test.js (UrbanPiper round 2, 17 Dec 2026, words fixer):
 *
 *   1. Staff sentences name the delivery apps, not HubRise as the pipe (print routing, the routing
 *      notice, the receipt printer warning, the recipe allergens note).
 *   2. UK only apps (Deliveroo, Just Eat) never at a US venue; US only apps (DoorDash, Grubhub)
 *      never at a UK one: the Multi site menu reminder, the order screen settings, the reports tile.
 *   3. The HubRise card hides at a US venue and at a site on UrbanPiper (unless HubRise is still
 *      connected there, so it can be disconnected).
 *   4. Order screens: DoorDash and Grubhub have their own keys, the JS and the SQL in step
 *      (20270205a), the md5 guards of the file and its rollback agree.
 *   5. Demo mode: a few made up delivery app sales in the shape the POS books.
 *
 * Run: `node --test src/lib/deliveryAppWords.test.js`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { nowhereNotice } from './routingScreenModel.js';
import { deliveryAppReminder, REMINDER_APPS } from './msm/msmPublishHelp.js';
import { CHANNELS, channelKeyOf, channelsForVenue, UK_ONLY_CHANNELS, US_ONLY_CHANNELS } from './orderScreen/orderScreenStatus.js';
import { demoDeliveryAppSales, isDemoCheck, DEMO_US_TAX_RATE } from '../../supabase/functions/_shared/demoHistory.js';
import { isDeliveryAppSource, channelCheckId, deliveryProvider } from '../../supabase/functions/_shared/deliveryApp.js';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
// Built from code points so this file never carries a long dash itself (en 0x2013, em 0x2014).
const LONG_DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
const UK_ONLY = /Deliveroo|Just Eat/;
const US_ONLY = /DoorDash|Grubhub/;

// ── 1. HubRise is no longer named as the pipe in staff sentences ───────────────────────────────────

test('print routing, routing notice, receipt warning and allergens note name the delivery apps', () => {
  const pr = read('src/backoffice/sections/PrintRouting.jsx');
  assert.ok(pr.includes("'Used for online and delivery app receipts. POS and handheld receipts use the printer set on each device.'"));
  assert.ok(pr.includes("'Online and delivery app receipts have nowhere to print. Pick a printer above.'"));
  assert.doesNotMatch(pr, /HubRise/);
  const notice = nowhereNotice({ nowhereCount: 1, nowhereNames: ['Gift Card'], fallbackCentre: { id: 'c1', name: 'Bar' } }, () => 'Bar');
  assert.equal(notice, '1 item does not print or show at any center when rung up on a POS: Gift Card. Kiosk, online, QR, delivery app and catering orders send it to Bar.');
  assert.doesNotMatch(read('src/lib/routingScreenModel.js'), /HubRise/);
  const printer = read('src/lib/printer.js');
  assert.ok(printer.includes('Online and delivery app receipts will not print until one is chosen.'));
  assert.doesNotMatch(printer, /HubRise/);
  const allergens = read('src/backoffice/sections/produce/RecipeAllergensTab.jsx');
  assert.ok(allergens.includes('Every channel reads it: POS, kiosk, online, QR, printed menus and the delivery apps.'));
  assert.doesNotMatch(allergens, /HubRise/);
  for (const t of [notice]) assert.doesNotMatch(t, LONG_DASH);
});

// ── 2. Country rules ───────────────────────────────────────────────────────────────────────────────

test('Multi site menu reminder: the right path, auto send named, the venue country apps only', () => {
  const ch = [{ target: 'product', op: 'update', after: { default_price: 3 } }];
  const uk = deliveryAppReminder(ch, false);
  const us = deliveryAppReminder(ch, true);
  assert.ok(uk.startsWith(REMINDER_APPS.uk) && us.startsWith(REMINDER_APPS.us));
  assert.doesNotMatch(us, UK_ONLY);
  assert.doesNotMatch(uk, US_ONLY);
  for (const t of [uk, us]) {
    assert.match(t, /automatic menu sending on/);
    assert.match(t, /Back Office, 3rd Party orders, Menu and stock, Send menu\./);
    assert.doesNotMatch(t, /HubRise|Integrations/);
    assert.doesNotMatch(t, LONG_DASH);
  }
  const page = read('src/backoffice/sections/msm/MsmPublish.jsx');
  assert.ok(page.includes('{preview?.total > 0 && deliveryAppReminder(rows) && <div style={{ ...ui.sub, marginTop: 8 }}>{deliveryAppReminder(rows)}</div>}'));
  assert.doesNotMatch(page, /hubriseReminder/);
});

test('order screen settings list the venue country channels only', () => {
  const us = channelsForVenue(true).map((c) => c.label).join(', ');
  const uk = channelsForVenue(false).map((c) => c.label).join(', ');
  assert.doesNotMatch(us, UK_ONLY);
  assert.doesNotMatch(uk, US_ONLY);
  assert.match(us, /DoorDash/); assert.match(us, /Grubhub/); assert.match(us, /Uber Eats/);
  assert.match(uk, /Deliveroo/); assert.match(uk, /Just Eat/); assert.match(uk, /Uber Eats/);
  const page = read('src/backoffice/sections/OrderScreens.jsx');
  assert.ok(page.includes('const group = (g) => channelsForVenue().filter(c => c.group === g);'));
  assert.doesNotMatch(page, /\bCHANNELS\b/, 'the settings never list every country');
});

test('reports tile: UK names the UK apps, US the US apps', () => {
  const s = read('src/backoffice/sections/reports/Catalog.jsx');
  assert.ok(s.includes("desc:'Sales by POS/surface and each delivery app (Deliveroo, Uber Eats, Just Eat)'"));
  assert.ok(s.includes("descUs:'Sales by POS/surface and each delivery app (DoorDash, Uber Eats, Grubhub)'"));
});

// ── 3. The HubRise card ─────────────────────────────────────────────────────────────────────────────

test('HubRise card: hidden at a US venue and at a site on UrbanPiper, kept while HubRise is connected', () => {
  const s = read('src/backoffice/sections/HubRise.jsx');
  // The rule itself, run from the file's own text (the page is JSX, node cannot import it).
  const start = s.indexOf('function showHubriseCard(');
  const end = s.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start, 'the rule is in the page');
  const showHubriseCard = new Function(`${s.slice(start, end + 2)}; return showHubriseCard;`)();
  const cases = [
    [{ usVenue: false, urbanpiperConnected: false, hubriseConnected: false }, true],
    [{ usVenue: true, urbanpiperConnected: false, hubriseConnected: false }, false],
    [{ usVenue: false, urbanpiperConnected: true, hubriseConnected: false }, false],
    [{ usVenue: true, urbanpiperConnected: true, hubriseConnected: false }, false],
    [{ usVenue: true, urbanpiperConnected: false, hubriseConnected: true }, true],
    [{ usVenue: false, urbanpiperConnected: true, hubriseConnected: true }, true],
  ];
  for (const [input, want] of cases) assert.equal(showHubriseCard(input), want, JSON.stringify(input));
  // The page reads the UrbanPiper card's connected flag and gates the HubRise card on the rule.
  assert.ok(s.includes("import { isUrbanpiperConnected, URBANPIPER_STATUS_EVENT } from '../../lib/deliveryAppPush';"));
  assert.ok(s.includes('window.addEventListener(URBANPIPER_STATUS_EVENT, read);') && !s.includes('setInterval(read'), 'it listens for the flag, no polling');
  assert.ok(s.includes('const read = () => setUpConnected(!!isUrbanpiperConnected(locId));'));
  assert.ok(s.includes('const showHubrise = showHubriseCard({ usVenue, urbanpiperConnected: upConnected, hubriseConnected: connected });'));
  assert.ok(s.includes('{showHubrise && (\n      <div style={S.card}>'));
  // The UrbanPiper card and ezCater stay as they were.
  assert.ok(s.includes("<UrbanPiperCard locationId={locId} country={usVenue ? 'US' : 'GB'} />"));
  assert.ok(s.includes('{ezShow && ('));
});

// ── 4. Order screen keys, JS and SQL in step ────────────────────────────────────────────────────────

const UP_SQL = read('supabase/migrations/20270205a_OPS_delivery_app_source.sql');
const RB_SQL = read('supabase/migrations/20270205a_OPS_delivery_app_source_ROLLBACK.sql');
const fnBody = (sql, name) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const j = sql.indexOf('$function$\n;', i);
  return sql.slice(i, j);
};

test('order screens: DoorDash and Grubhub keys in the JS and in _osd_channel_key, nowhere else changed', () => {
  assert.deepEqual(CHANNELS.filter((c) => c.group === 'apps').map((c) => c.key), ['deliveroo', 'ubereats', 'justeat', 'doordash', 'grubhub', 'other_app', 'ezcater']);
  assert.deepEqual([...UK_ONLY_CHANNELS], ['deliveroo', 'justeat']);
  assert.deepEqual([...US_ONLY_CHANNELS], ['doordash', 'grubhub']);
  const body = fnBody(UP_SQL, '_osd_channel_key');
  // every delivery app key the JS gives back, the SQL gives back, in the same order of checks
  const keys = [...body.matchAll(/like '%([a-z]+)%' then '([a-z_]+)'/g)].map((m) => m[2]);
  assert.deepEqual(keys, ['deliveroo', 'ubereats', 'justeat', 'doordash', 'grubhub']);
  for (const k of keys) assert.equal(channelKeyOf('delivery_app', k), k);
  assert.match(body, /else 'other_app'/);
  // the rollback writes the live text back (no new keys)
  const back = fnBody(RB_SQL, '_osd_channel_key');
  assert.doesNotMatch(back, /doordash|grubhub/);
});

test('20270205a: the guard and the ready check agree on the written md5, and the rollback starts from it', () => {
  const guardRow = /\('public\._osd_channel_key\(text,text\)', '([0-9a-f]{32})', '([0-9a-f]{32})'\)/;
  const [, fromUp, toUp] = UP_SQL.match(guardRow);
  const [, fromRb, toRb] = RB_SQL.match(guardRow);
  assert.equal(fromUp, 'fe1019a5b8306e95461f972c046294be', 'the live body of 17 Dec 2026');
  assert.equal(fromRb, toUp, 'the rollback starts from what the file writes');
  assert.equal(toRb, fromUp, 'the rollback writes the live body back');
  assert.ok(UP_SQL.includes(`to_regprocedure('public._osd_channel_key(text,text)')) = '${toUp}'`), 'the ready check');
  assert.ok(RB_SQL.includes(`to_regprocedure('public._osd_channel_key(text,text)')) = '${fromUp}'`), 'the rolled back check');
  // order_status_feed is untouched by this change: 20270205b still guards on its body
  assert.ok(UP_SQL.includes("('public.order_status_feed(uuid)', '53828aa476b087664bc6d9158600d8f2', '5c1e443b70884f555045a73d5a2d752e')"));
});

test('20270205a: a saved section that takes other apps also takes DoorDash and Grubhub; the rollback gives other_app back', () => {
  const step = UP_SQL.slice(UP_SQL.indexOf('do $screens$'), UP_SQL.indexOf('$screens$;'));
  assert.match(step, /\(e\.sec -> 'channels'\) \? 'other_app'/);
  assert.match(step, /'\["doordash"\]'::jsonb/);
  assert.match(step, /'\["grubhub"\]'::jsonb/);
  assert.match(step, /not \(\(x\.sec -> 'channels'\) \?& array\['doordash', 'grubhub'\]\)/, 'only sections missing a key: run twice changes nothing');
  const back = RB_SQL.slice(RB_SQL.indexOf('do $screens$'), RB_SQL.indexOf('$screens$;'));
  assert.match(back, /\?\| array\['doordash', 'grubhub'\]/);
  assert.match(back, /'\["other_app"\]'::jsonb/);
  for (const f of [UP_SQL, RB_SQL]) assert.doesNotMatch(f, /[^\x00-\x7F]/, 'ASCII only');
});

// ── 5. Demo mode delivery app sales ─────────────────────────────────────────────────────────────────

test('demo mode: a few made up delivery app sales in the shape the POS books, by country', () => {
  const now = Date.parse('2026-12-17T18:00:00Z');
  const uk = demoDeliveryAppSales({ country: 'UK', now, locationId: 'loc-demo' });
  const us = demoDeliveryAppSales({ country: 'US', now });
  assert.deepEqual(uk.map((c) => c.customer.channel), ['Deliveroo', 'Uber Eats', 'Just Eat']);
  assert.deepEqual(us.map((c) => c.customer.channel), ['DoorDash', 'Grubhub']);
  assert.deepEqual(demoDeliveryAppSales({ now }).map((c) => c.customer.channel), uk.map((c) => c.customer.channel), 'UK by default');
  for (const c of [...uk, ...us]) {
    assert.equal(c.source, 'delivery_app');
    assert.ok(isDeliveryAppSource(c.source));
    assert.equal(c.customer.provider, 'urbanpiper');
    assert.equal(deliveryProvider(c), 'urbanpiper');
    assert.equal(c.id, channelCheckId(c), 'the id the POS books: chk-up-<ref>');
    assert.equal(isDemoCheck(c), false, 'demo mode shows them (only the demo files\' history is left out)');
    assert.ok(c.closedAt < now && c.closedAt > now - 6 * 3600000, 'earlier today');
    assert.equal(c.status, 'paid');
    assert.equal(c.customer.paid, true);
    const goods = +c.items.reduce((t, i) => t + i.price * i.qty, 0).toFixed(2);
    assert.equal(c.subtotal, goods);
    for (const k of ['channel', 'channelCode', 'collectionCode', 'serviceType', 'deliveryType', 'payments', 'upState']) assert.ok(k in c.customer, k);
  }
  for (const c of uk) {
    assert.equal(c.total, c.subtotal, 'UK prices include VAT');
    assert.equal(c.taxAmount, +(c.subtotal - c.subtotal / 1.2).toFixed(2));
    assert.equal(c.locationId, 'loc-demo');
  }
  for (const c of us) {
    assert.equal(c.taxAmount, +(c.subtotal * DEMO_US_TAX_RATE).toFixed(2));
    assert.equal(c.total, +(c.subtotal + c.taxAmount).toFixed(2), 'US tax on top');
    assert.equal(c.customer.addedTax, c.taxAmount);
  }
  assert.doesNotMatch(JSON.stringify(us), UK_ONLY);
  assert.doesNotMatch(JSON.stringify(uk), US_ONLY);
});

// ── No long dash on any line this change wrote ─────────────────────────────────────────────────────

test('no long dash in the words this change wrote', () => {
  assert.doesNotMatch(read('src/lib/deliveryAppWords.test.js'), LONG_DASH);
  assert.doesNotMatch(read('src/lib/parity/urbanpiper.parity.test.js'), LONG_DASH);
  const demo = read('supabase/functions/_shared/demoHistory.js');
  assert.doesNotMatch(demo.slice(demo.indexOf('Made up delivery app sales')), LONG_DASH);
  const help = read('src/lib/msm/msmPublishHelp.js');
  assert.doesNotMatch(help.slice(help.indexOf('REMINDER_APPS')), LONG_DASH);
  const hr = read('src/backoffice/sections/HubRise.jsx');
  for (const l of hr.split('\n').filter((x) => /showHubrise|upConnected|UP_FLAG_EVERY_MS|UrbanPiper round 2/.test(x))) assert.doesNotMatch(l, LONG_DASH, l);
});
