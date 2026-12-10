// src/lib/portalSignUp.test.js (5.12.278): the sign up form's details are never lost to a resend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pendingSignUp } from './portalSignUp.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const form = { name: 'Maria Lopez', phone: '801 555 0142', email: 'maria@example.com', birthday: '', marketingOptIn: true };

test('details typed for this number are saved when the code is accepted', () => {
  assert.equal(pendingSignUp(form, '8015550142'), form);
  assert.equal(pendingSignUp(form, '801 555 0142'), form);
  assert.equal(pendingSignUp(form, '(801) 555-0142'), form);
});

test('no details, no name, or a different number: nothing is saved', () => {
  assert.equal(pendingSignUp(null, '8015550142'), null);
  assert.equal(pendingSignUp({ ...form, name: '  ' }, '8015550142'), null);
  assert.equal(pendingSignUp(form, '8015550199'), null);
  assert.equal(pendingSignUp(form, ''), null);
  assert.equal(pendingSignUp({ ...form, phone: '' }, '8015550142'), null);
});

test('the page: a resend stays on the sign up code screen, and the save does not depend on the screen', () => {
  const page = read('src/surfaces/customer/CustomerPortal.jsx');
  assert.match(page, /setScreen\(\(cur\) => \(cur === 'register_otp' \? 'register_otp' : 'otp'\)\);/);
  assert.match(page, /const signUp = pendingSignUp\(regData, phone\);\n\s+if \(signUp\) \{/);
  assert.doesNotMatch(page, /if \(screen === 'register_otp' && regData\)/, 'the old screen test is gone');
  // A save that fails asks for the details again: no account is left with no name.
  assert.match(page, /setScreen\(savedOk \|\| data\.customer\?\.name \? 'dashboard' : 'register'\);/);
});
