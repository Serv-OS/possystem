// 5.12.241: Menu manager in the new look (Design Language v1), and category names never cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const FILES = ['../backoffice/sections/MenuManager.jsx', '../backoffice/sections/MenuNameBox.jsx', '../backoffice/sections/MenuOnePrice.jsx',
  '../backoffice/sections/PerMenuPricingTiers.jsx', '../backoffice/sections/ComboStepsTab.jsx', '../backoffice/sections/stock/MenuItemFactsPanel.jsx'];

test('Menu manager: nothing under 15px, no shouting labels', () => {
  for (const f of FILES) {
    const src = read(f);
    for (const m of src.matchAll(/fontSize:\s*([0-9.]+)/g)) assert.ok(Number(m[1]) >= 15, `${f} fontSize ${m[1]}`);
  }
  const mm = read(FILES[0]);
  assert.doesNotMatch(mm, /textTransform:\s*'uppercase'/);
  assert.match(mm, /const inp = \{[^}]*minHeight:48[^}]*fontSize:17/);
});

test('category names wrap, never cut off; the hover buttons sit over the row, not in a fixed gap', () => {
  const mm = read(FILES[0]);
  for (const who of ['cat', 'sub']) {
    const m = mm.match(new RegExp(`<span title=\\{${who}\\.label\\} style=\\{\\{([^}]*)\\}\\}>\\{${who}\\.label\\}</span>`));
    assert.ok(m, who);
    assert.doesNotMatch(m[1], /ellipsis|nowrap/, `${who} name is never cut`);
    assert.match(m[1], /whiteSpace:'normal'/);
  }
  assert.doesNotMatch(mm, /position:'relative', width:118/);
  assert.match(mm, /\.mm-zone \.mm-acts \{ background:var\(--bg1\)/);
});

test('no dashes in the words Menu manager shows', () => {
  const lines = read(FILES[0]).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).map((l) => l.split(' // ')[0]);
  for (const l of lines) assert.doesNotMatch(l, / — |–/, l.trim().slice(0, 80));
});
