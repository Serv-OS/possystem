// 19 Dec 2026: the Back Office fits the screen (lib/boFit.js). Peter: "it should auto adjust based
// on the screen size rather than fixed".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { boFitScale, boToPage, boPx, BO_FIT } from './boFit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, f), 'utf8');

test('the rule: full size from 1600 by 1000, smaller in step below, never under 72%', () => {
  assert.equal(boFitScale(2013, 1089), 1, 'a big screen is untouched');
  assert.equal(boFitScale(1600, 1000), 1);
  assert.equal(boFitScale(1440, 900), 0.9, 'a 13 inch laptop');
  assert.equal(boFitScale(1280, 800), 0.8);
  assert.equal(boFitScale(1366, 768), 0.77, 'a short wide laptop counts its height');
  assert.equal(boFitScale(1024, 700), 0.72, 'never under the floor');
  assert.equal(boFitScale(0, 0), 1);
  assert.equal(BO_FIT.min, 0.72);
  for (let w = 800; w <= 2600; w += 37) {
    const a = boFitScale(w, 900), b = boFitScale(w + 37, 900);
    assert.ok(b >= a, 'a bigger window is never drawn smaller');
  }
});

test('off the Back Office positions are left as measured', () => {
  assert.equal(boPx(120), 120);
  const r = boToPage({ left: 10, top: 20, right: 110, bottom: 60, width: 100, height: 40 });
  assert.equal(r.left, 10); assert.equal(r.width, 100);
});

test('only the Back Office fits itself, and pop ups and drags use the page scale', () => {
  const bo = read('../backoffice/BackOfficeApp.jsx');
  assert.match(bo, /applyBoFit\(\);\n {4}window\.addEventListener\('resize', fit\);/);
  assert.match(bo, /clearBoFit\(\); \};/, 'leaving the Back Office puts the page back');
  assert.match(bo, /height:'calc\(var\(--bo-vh, 1vh\) \* 100\)'/, 'the shell fills the window at any scale');
  for (const f of ['../App.jsx', '../surfaces/StaffSurface.jsx']) assert.doesNotMatch(read(f), /applyBoFit/, f);
  assert.match(read('../backoffice/sections/msm/msmUi.jsx'), /boToPage\(el\.getBoundingClientRect\(\)\)/);
  assert.match(read('../backoffice/sections/produce/RecipeLinesEditor.jsx'), /boToPage\(el\.getBoundingClientRect\(\)\)/);
  assert.equal((read('../backoffice/sections/FloorPlanBuilder.jsx').match(/boPx\(e\.client/g) || []).length, 4);
});
