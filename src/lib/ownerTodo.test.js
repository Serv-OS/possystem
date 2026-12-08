// 5.12.232: the Owner app's AI To do button. Sales first; the AI waits at the bottom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todoPill, readSeen, markSeen } from './ownerTodo.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('items waiting: the count and the first one named', () => {
  const one = todoPill({ waiting: [{ venue: 'Preston', title: 'Approve 2 timesheets' }] });
  assert.equal(one.kind, 'todo'); assert.equal(one.title, '1 thing needs you'); assert.equal(one.sub, 'Preston: Approve 2 timesheets');
  const two = todoPill({ waiting: [{ venue: 'Preston', title: 'A' }, { venue: 'Leeds', title: 'B' }, { venue: 'Leeds', title: 'C' }] });
  assert.equal(two.title, '3 things need you'); assert.equal(two.sub, 'Across 2 venues'); assert.equal(two.count, 3);
  assert.equal(todoPill({ waiting: [{ title: 'A' }, { title: 'B' }] }).sub, 'A');
});

test('nothing waiting: a brief not yet opened, then All done', () => {
  const briefs = [{ id: 'b1', venue: 'Preston' }];
  assert.equal(todoPill({ briefs }).kind, 'brief');
  assert.equal(todoPill({ briefs }).sub, 'Preston');
  assert.equal(todoPill({ briefs, seen: ['b1'] }).kind, 'clear');
  assert.equal(todoPill({}).title, 'All done');
});

test('opened briefs are remembered on the phone, and a broken store never breaks the button', () => {
  const s = mem();
  const seen = markSeen(s, [], [{ id: 'b1' }, { id: 'b2' }]);
  assert.deepEqual(readSeen(s), ['b1', 'b2']); assert.deepEqual(seen, ['b1', 'b2']);
  const bad = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
  assert.deepEqual(readSeen(bad), []);
  assert.deepEqual(markSeen(bad, [], [{ id: 'x' }]), ['x']);
  assert.equal(markSeen(s, Array.from({ length: 60 }, (_, i) => `o${i}`), []).length, 50);
});

test('the Owner home is sales only: no AI cards between the group card and the venues', () => {
  const home = readFileSync(new URL('../surfaces/OwnerSurface.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /<AiActionItems|<AiImpactCard/);
  assert.ok(home.indexOf('<OwnerTodo') > home.indexOf('<VenueCard key='), 'after the venues');
  for (const p of ['../surfaces/owner/OwnerTodo.jsx', './ownerTodo.js']) {
    const src = readFileSync(new URL(p, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /[–—]/, p);
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, p);
    assert.doesNotMatch(src, /\btills?\b/i, p);
  }
});
