// 5.12.155: the screens say Multi site menu, never "group menu" (Peter's rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusalWords, msmName } from './msmData.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (statSync(p).isDirectory()) return n === 'fixtures' || n === 'node_modules' ? [] : walk(p);
  return /\.(jsx?|tsx?)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
});

test('no app or function file says "group menu" outside a comment about the old database words', () => {
  const bad = [];
  for (const f of [...walk(join(root, 'src')), ...walk(join(root, 'supabase/functions'))]) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/group menu/i.test(line) && !/still say "group menu"/.test(line) && !/\\bgroup menu\/gi/.test(line)) bad.push(`${f.slice(root.length)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

test('database messages that still say group menu reach the screen as Multi site menu', () => {
  assert.equal(refusalWords({ message: 'ERROR: No such group menu.' }), 'No such Multi site menu.');
  assert.equal(refusalWords({ message: 'A group menu still has another menu.' }), 'A Multi site menu still has another menu.');
  assert.equal(msmName('a product this Group menu does not manage'), 'a product this Multi site menu does not manage');
  assert.match(readFileSync(join(root, 'supabase/functions/msm-publish/index.ts'), 'utf8'), /\.replace\(\/\\bgroup menu\/gi, 'Multi site menu'\)/);
});
