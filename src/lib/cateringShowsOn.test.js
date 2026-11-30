// 5.12.169 (Peter, 30 Nov 2026): "because we dont have a tag for catering I have to have these set to
// online but we only want certain things to show on the catering side". Catering is its own place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cateringShown, SHOWN_ON_KEYS, SHOWN_ON_WORDS, applyNotShownOn } from './soldAs.js';
import { cateringVisible } from './cateringPricing.js';
import { channelVisible } from './channelMenu.js';

test('Catering is a Shows on place of its own', () => {
  assert.ok(SHOWN_ON_KEYS.includes('catering'));
  assert.equal(SHOWN_ON_WORDS.catering, 'Catering');
});

test('on the catering page only, off online', () => {
  const v = applyNotShownOn({ pos: true, kiosk: true, online: true, onlineDelivery: true }, ['online', 'onlineDelivery']);
  const row = { visibility: v };
  assert.equal(channelVisible(row, 'online'), false);
  assert.equal(cateringVisible(row), true);
  assert.equal(channelVisible(row, 'catering'), true);
});

test('online only, off the catering page', () => {
  const row = { visibility: applyNotShownOn({ pos: true, kiosk: true, online: true, onlineDelivery: true }, ['catering']) };
  assert.equal(channelVisible(row, 'online'), true);
  assert.equal(cateringVisible(row), false);
});

test('a row nobody set a Catering choice on follows Online, as before', () => {
  assert.equal(cateringShown({ visibility: { online: false } }), false);
  assert.equal(cateringShown({ visibility: { online: true } }), true);
  assert.equal(cateringShown({}), true);
});
