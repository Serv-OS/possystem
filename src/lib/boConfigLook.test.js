// 5.12.244: Discounts, Tax and Challenge ID in the new look (Design Language v1, batch 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const FILES = ['../backoffice/sections/DiscountManager.jsx', '../backoffice/sections/TaxManager.jsx',
  '../backoffice/sections/Challenge21.jsx', '../backoffice/sections/Challenge21Report.jsx'];

test('Discounts, Tax and Challenge ID: nothing under 15px, no shouting labels', () => {
  for (const f of FILES) {
    const src = read(f);
    for (const m of src.matchAll(/fontSize:\s*([0-9.]+)/g)) assert.ok(Number(m[1]) >= 15, `${f} fontSize ${m[1]}`);
    assert.doesNotMatch(src, /textTransform:\s*'uppercase'/, f);
  }
});

test('each page is in the kit: full width, the hello header, the kit tabs', () => {
  for (const f of FILES.slice(0, 3)) {
    const src = read(f);
    assert.match(src, /className="sv bo-wide sv-page sv-form"/, f);
    assert.match(src, /<style>\{SV_CSS\}<\/style>/, f);
    assert.match(src, /className="sv-hello"/, f);
    assert.match(src, /className="sv-tab"/, f);
  }
});

test('no dashes in the words these pages show', () => {
  for (const f of FILES) {
    const lines = read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).map((l) => l.split(' // ')[0]);
    for (const l of lines) assert.doesNotMatch(l, / — |–/, `${f}: ${l.trim().slice(0, 80)}`);
  }
});
