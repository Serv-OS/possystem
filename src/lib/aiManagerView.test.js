// 5.12.237: the new AI Manager page (Design Language v1): words, lanes, buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firstName, helloLine, lanes, waitingWords, buttonWords, yesDoes, agentName, OPEN_SECTIONS, ringOf } from './aiManagerView.js';

const NOW = Date.parse('2026-12-08T15:00:00Z');
const ago = (m) => new Date(NOW - m * 60000).toISOString();
const KINDS = ['timesheet.approve', 'timeoff.decide', 'po.raise', 'timesheet.clock_out', 'swap.decide', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip'];

test('hello by first name, never an email; the count, or All clear', () => {
  assert.equal(firstName('peter roberts'), 'Peter');
  assert.equal(firstName('peter@x.co'), '');
  assert.deepEqual(helloLine({ hour: 9, userName: 'Peter Roberts', waiting: 3 }), { hi: 'Good morning, Peter.', need: '3 things need you.' });
  assert.deepEqual(helloLine({ hour: 14, userName: 'a@b.c', waiting: 1 }), { hi: 'Good afternoon.', need: '1 thing needs you.' });
  assert.equal(helloLine({ hour: 20, waiting: 0 }).need, 'All clear.');
});

test('urgent goes to Do now, the rest to Today, oldest first', () => {
  const l = lanes([{ id: 'b', created_at: ago(5) }, { id: 'u', urgent: true, created_at: ago(1) }, { id: 'a', created_at: ago(50) }]);
  assert.deepEqual(l.now.map((i) => i.id), ['u']);
  assert.deepEqual(l.today.map((i) => i.id), ['a', 'b']);
});

test('waiting words', () => {
  assert.equal(waitingWords(ago(3), NOW), 'waiting 3 min');
  assert.equal(waitingWords(ago(60), NOW), 'waiting 1 hour');
  assert.equal(waitingWords(ago(60 * 50), NOW), 'waiting 2 days');
});

test('every write kind has buttons that say what happens, and a line on what Yes does', () => {
  for (const kind of KINDS) {
    const w = buttonWords({ is_write: true, kind });
    assert.match(w.yes, /^Yes, /, kind);
    assert.ok(yesDoes({ is_write: true, kind }).startsWith('Tap Yes'), kind);
  }
  assert.deepEqual(buttonWords({ is_write: false, kind: 'note' }), { yes: 'Got it', no: 'Dismiss' });
  assert.equal(yesDoes({ is_write: false }), '');
  assert.equal(buttonWords({ is_write: true, kind: 'timeoff.decide', decision: 'denied' }).yes, 'Yes, turn it down');
  assert.equal(agentName('cards_cash'), 'Cards and cash');
  assert.deepEqual(ringOf(3, 1), { done: 3, total: 4, part: 0.75 });
});

test('no dashes and never "till" in any word the page shows', () => {
  const src = readFileSync(new URL('./aiManagerView.js', import.meta.url), 'utf8') + readFileSync(new URL('../backoffice/sections/AiManager.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ''), /[–—]/);
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ''), /\btill\b/i);
  for (const o of Object.values(OPEN_SECTIONS)) assert.match(o.label, /^Open /);
});

test('the page follows the design language: 48px buttons, 56 for Do now, nothing under 15px', () => {
  const ui = readFileSync(new URL('../backoffice/sections/AiManager.jsx', import.meta.url), 'utf8');
  const page = ui.slice(ui.indexOf('export default function AiManager'));
  const css = ui.slice(ui.indexOf('const PAGE_CSS'), ui.indexOf('`;', ui.indexOf('const PAGE_CSS')));
  assert.match(css, /\.aim-b\{[^}]*min-height:48px/);
  assert.match(css, /\.aim-b-lg\{min-height:56px/);
  for (const m of css.matchAll(/font-size:(\d+)px/g)) assert.ok(Number(m[1]) >= 15, `font ${m[1]}px`);
  for (const m of page.matchAll(/fontSize: (\d+)/g)) assert.ok(Number(m[1]) >= 15, `fontSize ${m[1]}`);
  assert.match(page, /decideAiAction/);
});
