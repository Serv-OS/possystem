// 5.12.239: the Overview page in the new look (Design Language v1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posTone, salesWords, OV_CSS } from './overviewView.js';

test('POS tile: green when all on, red when any off, grey when none', () => {
  assert.deepEqual(posTone(3, 3), { tone: 'good', words: 'All 3 are on' });
  assert.deepEqual(posTone(1, 1), { tone: 'good', words: 'It is on' });
  assert.deepEqual(posTone(2, 3), { tone: 'bad', words: '1 is off' });
  assert.deepEqual(posTone(0, 4), { tone: 'bad', words: '4 are off' });
  assert.equal(posTone(0, 0).tone, 'quiet');
  assert.equal(salesWords(0), 'No sales yet');
  assert.equal(salesWords(1), '1 sale');
  assert.equal(salesWords(12), '12 sales');
});

test('the page follows the design language: 48px buttons, nothing under 15px, no dashes, never "till"', () => {
  for (const m of OV_CSS.matchAll(/font-size:(\d+)px/g)) assert.ok(Number(m[1]) >= 15, `font ${m[1]}px`);
  assert.match(OV_CSS, /\.ov-b\{[^}]*min-height:48px/);
  assert.match(OV_CSS, /\.ov-link\{min-height:48px/);
  const bo = readFileSync(new URL('../backoffice/BackOfficeApp.jsx', import.meta.url), 'utf8');
  const a = bo.indexOf('// Compact bar list card for the overview snapshots.');
  const page = bo.slice(a, bo.indexOf('// ── Online ordering section', a));
  assert.ok(page.length > 1000);
  assert.match(page, /className="ov bo-wide"/);
  for (const m of page.matchAll(/fontSize:\s*(\d+)/g)) assert.ok(Number(m[1]) >= 15, `fontSize ${m[1]}`);
  const words = page.replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*.*?\*\/\}/g, '');
  assert.doesNotMatch(words, /[–—]/);
  assert.doesNotMatch(words, /\btill\b/i);
  const strip = readFileSync(new URL('../backoffice/sections/AiManager.jsx', import.meta.url), 'utf8');
  const s = strip.slice(strip.indexOf('export function AiManagerStrip'), strip.indexOf('function Briefs'));
  for (const m of s.matchAll(/fontSize:\s*(\d+)/g)) assert.ok(Number(m[1]) >= 15, `strip fontSize ${m[1]}`);
  assert.match(s, /minHeight: 48/);
});
