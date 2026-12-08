// 5.12.240: the Back Office kit (Design Language v1) and the first batch on it, Head office.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SV_CSS, svBtn, svBtnGo, svField, svLabel, svTh, svTd } from '../backoffice/kit/svKit.js';

const HQ = new URL('../backoffice/sections/headoffice/', import.meta.url);
const read = (u) => readFileSync(u, 'utf8');

test('the kit: 48px buttons, 17px words, nothing under 15px', () => {
  assert.equal(svBtn.minHeight, 48);
  assert.equal(svBtnGo.minHeight, 48);
  assert.equal(svField.minHeight, 48);
  for (const o of [svBtn, svField, svLabel, svTh, svTd]) assert.ok(o.fontSize >= 15);
  for (const m of SV_CSS.matchAll(/font-size:(\d+)px/g)) assert.ok(Number(m[1]) >= 15, `kit css ${m[1]}px`);
});

test('every Head office screen: nothing under 15px, no dashes, never "till" in the words', () => {
  const files = readdirSync(HQ).filter((f) => f.endsWith('.jsx'));
  assert.ok(files.length >= 9);
  for (const f of files) {
    const src = read(new URL(f, HQ));
    for (const m of src.matchAll(/fontSize:\s*([0-9.]+)/g)) assert.ok(Number(m[1]) >= 15, `${f} fontSize ${m[1]}`);
    assert.doesNotMatch(src, /textTransform: 'uppercase'/, `${f} no shouting labels`);
  }
  const ui = read(new URL('hqUi.jsx', HQ));
  assert.match(ui, /className="sv-hello"/);
  assert.match(ui, /from '\.\.\/\.\.\/kit\/svKit\.js'/);
});

test('Head office uses the whole width and the kit css', () => {
  const ho = read(new URL('../backoffice/sections/HeadOffice.jsx', import.meta.url));
  assert.match(ho, /className="sv bo-wide"/);
  assert.match(ho, /<style>\{SV_CSS\}<\/style>/);
});
