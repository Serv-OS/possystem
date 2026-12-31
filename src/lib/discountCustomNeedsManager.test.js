// 5.12.353: a custom discount on the POS always needs a manager PIN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discountNeedsManager } from './discountApprover.js';

const MGR = { id: 'm1', name: 'Sam', role: 'Manager' };

test('a custom discount needs a manager when none is signed in', () => {
  assert.equal(discountNeedsManager({ custom: true }), true);
  assert.equal(discountNeedsManager({ custom: true, preset: null, manager: null }), true);
});

test('a manager signed in approves a custom discount themselves', () => {
  assert.equal(discountNeedsManager({ custom: true, manager: MGR }), false);
});

test('presets keep their own Back Office setting', () => {
  assert.equal(discountNeedsManager({ preset: { requiresManager: true } }), true);
  assert.equal(discountNeedsManager({ preset: { requiresManager: false } }), false);
  assert.equal(discountNeedsManager({ preset: { requiresManager: true }, manager: MGR }), false);
});

test('nothing chosen needs nothing', () => {
  assert.equal(discountNeedsManager(), false);
});

test('the POS and bar discount screen uses the rule for custom discounts', () => {
  const src = readFileSync(new URL('../components/DiscountModal.jsx', import.meta.url), 'utf8');
  assert.match(src, /discountNeedsManager\(\{ custom: isCustom, preset, manager \}\)/);
  assert.match(src, /const isCustom = selected === 'custom'/);
  assert.match(src, /if \(needPin\) \{ setStep\('pin'\); return; \}/);
  assert.match(src, /isCustom \? 'A custom discount' : preset\?\.label/);
});
