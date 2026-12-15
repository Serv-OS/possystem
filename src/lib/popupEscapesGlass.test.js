// 5.12.306: a pop up inside a frosted glass card must cover the screen, not the card.
// Peter, 16 Dec 2026: the contract template editor (Workforce > Settings) showed squashed inside
// its card, because backdrop-filter makes the card the box a position:fixed child is placed in.
// Proven in Chromium and WebKit: 1280x236 inside the card before, 1280x800 (the screen) after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8');

test('a glass card holding an open pop up drops its blur, so the pop up covers the screen', () => {
  const m = css.match(/:is\(\[style\*="backdrop-filter"\], \.sv-glass\):has\(\.modal-back, \[style\*="position: fixed"\]\) \{([^}]*)\}/);
  assert.ok(m, 'the escape rule is in globals.css');
  assert.match(m[1], /-webkit-backdrop-filter: none !important;/, 'Safari needs the -webkit- form');
  assert.match(m[1], /(^|\s)backdrop-filter: none !important;/);
});

test('the Workforce card is still a glass card (the rule matches its inline style)', () => {
  const ui = readFileSync(new URL('../staff/wfUi.jsx', import.meta.url), 'utf8');
  assert.match(ui, /export function Card[\s\S]{0,200}backdropFilter:/);
});
