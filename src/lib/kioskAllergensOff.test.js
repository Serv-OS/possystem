// 5.12.337 (Peter 21 Dec 2026: "Be able to turn allergens off at kiosks" ... "show the ask staff
// line"). One switch per kiosk profile (device_profiles.kiosk_show_allergens, on by default).
// Off: no chips, no allergen button or filter, no may contain lines, no allergen check box; a UK
// kiosk shows "Ask a member of staff about allergens". POS, online and QR are not touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AllergenChips, { AllergenDisplayContext } from '../components/AllergenChips.js';
import { kioskShowsAllergens, kioskAskStaffAboutAllergens } from './kioskAllergens.js';

const src = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the switch is on unless the profile says false (missing column reads as on)', () => {
  assert.equal(kioskShowsAllergens(null), true);
  assert.equal(kioskShowsAllergens({}), true);
  assert.equal(kioskShowsAllergens({ kiosk_show_allergens: true }), true);
  assert.equal(kioskShowsAllergens({ kiosk_show_allergens: null }), true);
  assert.equal(kioskShowsAllergens({ kiosk_show_allergens: false }), false);
});

test('the ask staff line shows only when allergens are off, and never at a US kiosk', () => {
  const off = { kiosk_show_allergens: false };
  assert.equal(kioskAskStaffAboutAllergens(off, 'UK'), true);
  assert.equal(kioskAskStaffAboutAllergens(off, 'IE'), true);
  assert.equal(kioskAskStaffAboutAllergens(off, 'US'), false);
  assert.equal(kioskAskStaffAboutAllergens({}, 'UK'), false);
  assert.equal(kioskAskStaffAboutAllergens({ kiosk_show_allergens: true }, 'UK'), false);
});

test('a chip row inside a kiosk with allergens off renders nothing; everywhere else unchanged', () => {
  const chips = createElement(AllergenChips, { ids: ['milk', 'gluten'], size: 'card', country: 'UK' });
  const plain = renderToStaticMarkup(chips);
  assert.match(plain, /Milk/);
  assert.equal(renderToStaticMarkup(createElement(AllergenDisplayContext.Provider, { value: true }, chips)), plain);
  assert.equal(renderToStaticMarkup(createElement(AllergenDisplayContext.Provider, { value: false }, chips)), '');
});

test('both kiosk designs are wrapped in the switch, and the old design hides its buttons', () => {
  const app = src('surfaces/KioskApp.jsx');
  assert.equal((app.match(/<AllergenDisplayContext\.Provider value=\{showAllergens\}>/g) || []).length, 2);
  assert.match(app, /const showAllergens = kioskShowsAllergens\(profile\);/);
  assert.match(app, /\{allergensShown \? \(\s*<button\s+onClick=\{onShowAllergenPicker\}/);
  assert.match(app, /\{allergensShown && \(\s*<button\s+onClick=\{onShowAllergenPicker\}/);
  assert.match(app, /showAllergenPicker && showAllergens && \(/);
  assert.match(app, /<KioskAskStaffAllergens /);
});

test('new design: menu button, allergen sheet and both check boxes follow the switch', () => {
  assert.match(src('surfaces/kiosk/KioskMenuScreen.jsx'), /\{kioskShowsAllergens\(engine\.profile\) \? \(/);
  assert.match(src('surfaces/kiosk/KioskMenuScreen.jsx'), /<KioskAskStaffAllergens /);
  const flow = src('surfaces/kiosk/KioskFlowV2.jsx');
  assert.match(flow, /overlay === 'allergens' && kioskShowsAllergens\(engine\.profile\)/);
  assert.match(flow, /ackRequired=\{kioskShowsAllergens\(engine\.profile\) && engine\.profile\?\.kiosk_allergen_required === true\}/);
  assert.match(src('surfaces/kiosk/useKioskCheckout.js'), /allergenAckRequired = kioskShowsAllergens\(profile\) && profile\?\.kiosk_allergen_required === true/);
});

test('may contain and check lines hide with the chips on both item screens', () => {
  assert.match(src('surfaces/kiosk/KioskItemSheet.jsx'), /allergensShown && facts\?\.mayContain\?\.length/);
  assert.match(src('surfaces/kiosk/KioskItemSheet.jsx'), /allergensShown && facts\?\.needsCheck/);
  assert.match(src('surfaces/KioskProductModal.jsx'), /\{allergensShown && \(shownIds\.length > 0 \|\| mayContainLine \|\| facts\?\.needsCheck\)/);
});

test('Back Office: the switch saves only after the SQL, and only when changed', () => {
  const ks = src('backoffice/sections/KioskSettings.jsx');
  assert.match(ks, /allergenSwitchReady = !!profile && Object\.prototype\.hasOwnProperty\.call\(profile, 'kiosk_show_allergens'\)/);
  assert.match(ks, /if \(!allergenSwitchReady \|\| !touchedRef\.current\.has\('kiosk_show_allergens'\)\) delete patch\.kiosk_show_allergens;/);
  assert.equal((ks.match(/<ShowAllergensRow /g) || []).length, 2);
  assert.equal((ks.match(/disabled=\{draft\.kiosk_show_allergens === false\}/g) || []).length, 2);
});

test('the ask staff words exist in all seven kiosk languages', () => {
  assert.equal((src('lib/i18n.js').match(/'k2\.menu\.askStaffAllergens':/g) || []).length, 7);
  assert.match(src('lib/i18n.js'), /'k2\.menu\.askStaffAllergens': 'Ask a member of staff about allergens'/);
});

test('the SQL adds the column on by default and the rollback drops it', () => {
  const sql = src('../supabase/migrations/20270209a_OPS_kiosk_show_allergens.sql');
  assert.match(sql, /add column if not exists kiosk_show_allergens boolean not null default true/);
  assert.match(src('../supabase/migrations/20270209a_OPS_kiosk_show_allergens_ROLLBACK.sql'), /drop column if exists kiosk_show_allergens/);
  assert.doesNotMatch(sql, /[^\x00-\x7F]/);
});
