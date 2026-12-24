import test from 'node:test';
import assert from 'node:assert/strict';
import { readDeletionParams } from './accountDeletion.js';

test('reads the app name and a plain email', () => {
  assert.deepEqual(readDeletionParams('?app=Sample%20Cafe&email=hello@example.com'), { app: 'Sample Cafe', email: 'hello@example.com' });
});
test('drops an email that is not a plain address', () => {
  assert.equal(readDeletionParams('?email=javascript:alert(1)').email, '');
  assert.equal(readDeletionParams('?email=a@b.com?bcc=x@y.com').email, '');
  assert.equal(readDeletionParams('?email=<a>@b.com').email, '');
});
test('trims, strips control characters and caps the app name', () => {
  assert.equal(readDeletionParams('?app=%20Cafe%0A%20').app, 'Cafe');
  assert.equal(readDeletionParams('?app=' + 'x'.repeat(100)).app.length, 60);
});
test('works with nothing given', () => {
  assert.deepEqual(readDeletionParams(''), { app: '', email: '' });
});
