// node --test: the ONE goods in temperature rule (supabase/functions/_shared/deliveryTempRule.js), and that
// every screen that receives a delivery uses it: the Back Office receive panel (through receiveRules), the
// Manager app phone (ManagerKitchen.jsx, managerReceivePO) and the server behind the phone (manager-approve,
// run for real in stockEdgeRoles.test.js). Before it the phone and its server checked a C figure against
// 8 C at every venue, so a US kitchen typing 38 F was told to turn a cold delivery away.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as R from './deliveryTempRule.js';
import * as Shared from '../../../supabase/functions/_shared/deliveryTempRule.js';
import { receiveTempRule, receiveTempCheck, tooWarmHint, receiveBlock, ACCEPT_MAX_F } from './receiveRules.js';
import { ACCEPT_MAX_C, tempCheck } from './purchasingWords.js';
import { US_TYPE_DEFAULTS, TYPE_DEFAULTS, fToC } from '../ops/temp.js';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('the rule follows the venue: F and 45 F at a US venue, C and 8 C everywhere else', () => {
  assert.deepEqual({ ...R.deliveryTempRule('USD') }, { unit: 'F', max: 45, label: 'Temperature (F)' });
  for (const c of ['GBP', 'EUR', null, undefined, '', 'gbp']) assert.deepEqual({ ...R.deliveryTempRule(c) }, { unit: 'C', max: 8, label: 'Temperature (C)' }, String(c));
  assert.equal(R.deliveryTempRule('usd').unit, 'F', 'any case');
  // the same figures as the food safety pages
  assert.match(US_TYPE_DEFAULTS.delivery.guidance, /reject above 45°F/);
  assert.match(TYPE_DEFAULTS.delivery.guidance, /≤8°C/);
  assert.ok(fToC(R.ACCEPT_MAX_F) < R.ACCEPT_MAX_C, '45 F is under 8 C: the US line is not looser than the UK one');
});

test('the check is in the unit typed, so the limit itself is in and a hair over is out', () => {
  assert.deepEqual(R.deliveryTempCheck('45', false, 'USD'), { known: true, tooWarm: false });
  assert.deepEqual(R.deliveryTempCheck('45.1', false, 'USD'), { known: true, tooWarm: true });
  assert.deepEqual(R.deliveryTempCheck('38', false, 'USD'), { known: true, tooWarm: false }, 'a cold US delivery (8 C turned it away)');
  assert.deepEqual(R.deliveryTempCheck('8', false, 'GBP'), { known: true, tooWarm: false });
  assert.deepEqual(R.deliveryTempCheck('8.1', false, 'GBP'), { known: true, tooWarm: true });
  assert.deepEqual(R.deliveryTempCheck('-18', false, 'GBP'), { known: true, tooWarm: false }, 'frozen');
  assert.deepEqual(R.deliveryTempCheck('', false, 'USD'), { known: false, tooWarm: false });
  assert.deepEqual(R.deliveryTempCheck('warm', false, 'GBP'), { known: false, tooWarm: false });
  assert.deepEqual(R.deliveryTempCheck('', true, 'USD'), { known: true, tooWarm: false }, 'dry goods need no reading');
  assert.deepEqual(R.deliveryTempCheck('99', true, 'GBP'), { known: true, tooWarm: false });
});

test('the words, in the venue\'s unit', () => {
  assert.equal(R.tooWarmHint('USD'), 'Over 45 F: turn it away.');
  assert.equal(R.tooWarmHint('GBP'), 'Over 8 C: turn it away.');
  assert.equal(R.tooWarmWords('USD'), 'Over 45 F: turn the delivery away. Nothing is booked.');
  assert.equal(R.tooWarmWords(null), 'Over 8 C: turn the delivery away. Nothing is booked.');
  assert.equal(R.rejectionReason('USD'), 'Over 45 F on arrival');
  assert.equal(R.rejectionReason('GBP'), 'Over 8 C on arrival', 'the reason the phone\'s server always wrote');
  for (const w of [R.tooWarmHint('USD'), R.tooWarmWords('USD'), R.rejectionReason('USD')]) { assert.doesNotMatch(w, /[–—]/); assert.doesNotMatch(w, /\btill\b/i); }
});

test('the goods in record keeps C: a reading typed in F goes in as C and comes back out as F', () => {
  assert.equal(R.readingToC(41, 'F'), 5);
  assert.equal(R.readingToC('44', 'F'), 6.67);
  assert.equal(R.readingToC(4, 'C'), 4);
  assert.equal(R.readingToC('', 'F'), null);
  assert.equal(R.readingToC('x', 'F'), null);
  assert.equal(R.readingIn(6.67, 'USD'), 44);
  assert.equal(R.readingIn(3.61, 'USD'), 38.5);
  assert.equal(R.readingIn(4, 'GBP'), 4);
  assert.equal(R.readingIn(null, 'USD'), null);
});

test('what the server reads from the phone: the figure as typed with its unit, or C from an older phone', () => {
  assert.deepEqual(R.deliveryReading({ temperature: 44, temperature_unit: 'F', temperature_c: 6.67 }, 'USD'), { ok: true, tempC: 6.67, value: 44, tooWarm: false });
  assert.deepEqual(R.deliveryReading({ temperature: 45, temperature_unit: 'F' }, 'USD'), { ok: true, tempC: 7.22, value: 45, tooWarm: false }, '45 F is in, never lost to a rounding');
  assert.equal(R.deliveryReading({ temperature: 46, temperature_unit: 'f' }, 'USD').tooWarm, true);
  // an older phone: C only
  assert.equal(R.deliveryReading({ temperature_c: 7.5 }, 'USD').tooWarm, true, '7.5 C is 45.5 F');
  assert.equal(R.deliveryReading({ temperature_c: 7.5 }, 'GBP').tooWarm, false);
  assert.deepEqual(R.deliveryReading({ temperature_c: '8.1' }, 'GBP'), { ok: true, tempC: 8.1, value: 8.1, tooWarm: true });
  // a phone that showed C at a venue the server reads as US: still checked by the venue's rule
  assert.equal(R.deliveryReading({ temperature: 7.5, temperature_unit: 'C' }, 'USD').tooWarm, true);
  // no reading (dry goods), or not a number
  assert.deepEqual(R.deliveryReading({}, 'USD'), { ok: true, tempC: null, value: null, tooWarm: false });
  assert.deepEqual(R.deliveryReading({ temperature: '', temperature_unit: 'F', temperature_c: null }, 'USD'), { ok: true, tempC: null, value: null, tooWarm: false });
  assert.equal(R.deliveryReading({ temperature: 'warm', temperature_unit: 'C' }, 'GBP').ok, false);
  assert.equal(R.deliveryReading({ temperature_c: 'warm' }, 'GBP').ok, false);
});

test('ONE copy: the Back Office panel\'s rule is this file, and the 8 C figure is this file\'s', () => {
  assert.equal(Object.keys(R).sort().join(), Object.keys(Shared).sort().join(), 'the browser file re exports the shared one');
  assert.equal(receiveTempRule, Shared.deliveryTempRule);
  assert.equal(receiveTempCheck, Shared.deliveryTempCheck);
  assert.equal(tooWarmHint, Shared.tooWarmHint);
  assert.equal(ACCEPT_MAX_F, Shared.ACCEPT_MAX_F);
  assert.equal(ACCEPT_MAX_C, Shared.ACCEPT_MAX_C);
  assert.deepEqual(tempCheck('8.1'), Shared.deliveryTempCheck('8.1', false, 'GBP'));
  assert.equal(receiveBlock({ temp: '46', currency: 'USD' }).words, Shared.tooWarmWords('USD'));
  assert.equal(receiveBlock({ temp: '9', currency: 'GBP' }).words, Shared.tooWarmWords('GBP'));
  const shared = read('../../../supabase/functions/_shared/deliveryTempRule.js');
  assert.match(shared, /^import \{ regionOf \} from '\.\/regionPack\.js';$/m, 'pure: the only import is the region pack');
  assert.equal((shared.match(/^import /gm) || []).length, 1);
});

test('the Manager app phone types and checks the temperature with this rule, and sends the unit (source)', () => {
  const k = read('../../surfaces/manager/ManagerKitchen.jsx');
  assert.match(k, /import \{ deliveryTempRule, deliveryTempCheck, readingToC, readingIn \} from '\.\.\/\.\.\/lib\/stock\/deliveryTempRule';/);
  assert.match(k, /const tRule = deliveryTempRule\(cur\);/);
  assert.match(k, /const \{ known: tempKnown, tooWarm \} = deliveryTempCheck\(temp, dryGoods, cur\);/);
  assert.match(k, /Delivery temperature \(\{tRule\.unit\}\)/);
  // 16 Dec 2026 (round 3): an order part booked already sends no reading (nf: no temperature is asked)
  assert.match(k, /temperature: dryGoods \|\| nf \? null : tempNum, temperatureUnit: tRule\.unit, temperatureC: dryGoods \|\| nf \? null : readingToC\(tempNum, tRule\.unit\)/);
  assert.match(k, /Temperature check: \{readingIn\(d\.delivery\.temperatureC, cur\)\} \{tRule\.unit\}/, 'the last check is shown in the venue\'s unit');
  const code = k.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');   // the code, not its history notes
  assert.doesNotMatch(code, /ACCEPT_MAX_C|Delivery temperature \(C\)|over 8 C|Over 8 C|\} C\{d\.delivery/, 'no fixed C or 8 left on the phone');
  const data = read('../manager/data.js');
  assert.match(data, /accept, temperature, temperature_unit: temperatureUnit, temperature_c: temperatureC, rejection_reason: rejectionReason, receipts, scan,\n\s+delivery_id: deliveryId,/);
});

test('the server behind the phone reads this rule for the venue (source; run for real in stockEdgeRoles.test.js)', () => {
  const fn = read('../../../supabase/functions/manager-approve/index.ts');
  assert.match(fn, /^import \{ deliveryReading, tooWarmWords, rejectionReason \} from '\.\.\/_shared\/deliveryTempRule\.js';$/m);
  assert.doesNotMatch(fn, /DELIVERY_ACCEPT_MAX_C|<= 8\b/, 'no fixed 8 C left in the server');
  const recv = fn.slice(fn.indexOf("if (action === 'po.receive') {"), fn.indexOf("if (String(action).startsWith('stock.')) {"));
  assert.match(recv, /sb\.from\('locations'\)\.select\('org_id, currency'\)/);
  assert.match(recv, /const reading = deliveryReading\(body, currency\);/);
  assert.match(recv, /if \(accept && reading\.tooWarm\) return json\(\{ error: tooWarmWords\(currency\) \}, 400\);/);
  assert.ok(recv.indexOf('if (accept && reading.tooWarm)') < recv.indexOf(".from('deliveries').insert("), 'refused before anything is written');
  assert.match(recv, /rejection_reason: body\.rejection_reason \|\| rejectionReason\(currency\)/);
});
