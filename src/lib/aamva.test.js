import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAamva, ageOn, idVerdict, looksLikeAamva, partsToYmd, ymdText } from './aamva.js';

// A made up card in the AAMVA layout (no real person).
const CARD = '@\n\x1e\rANSI 636045090002DL00410278ZW03190008DLDAQSAMPLE123456\nDCSDOE\nDDEN\nDACJANE\nDDFN\nDADMARIE\nDDGN\nDCAC\nDCBNONE\nDCDNONE\nDBD01152024\nDBB06301990\nDBA06302029\nDBC2\nDAU066 in\nDAYBRO\nDAG123 MAIN ST\nDAIPROVO\nDAJUT\nDAK846040000\nDCF0000000\nDCGUSA\r';

test('a scanned card is read: name, date of birth, expiry, state, licence', () => {
  const c = parseAamva(CARD);
  assert.equal(c.ok, true);
  assert.deepEqual([c.firstName, c.lastName, c.dob, c.expiry, c.state, c.licence], ['Jane', 'Doe', '1990-06-30', '2029-06-30', 'UT', 'SAMPLE123456']);
});

test('a scanner that sends no line breaks still reads', () => {
  const flat = CARD.replace(/[\n\r\x1e]/g, '');
  const c = parseAamva(flat);
  assert.equal(c.ok, true);
  assert.equal(c.dob, '1990-06-30');
  assert.equal(c.firstName.startsWith('Jane'), true);
});

test('a Canadian card writes dates year first', () => {
  const c = parseAamva('@\nANSI 636012080002DL00410266ZO03070014DLDAQX1234\nDCSSMITH\nDACJOHN\nDBB19800115\nDBA20300115\nDAJON\n');
  assert.deepEqual([c.dob, c.expiry, c.state], ['1980-01-15', '2030-01-15', 'ON']);
});

test('not a licence', () => {
  assert.equal(looksLikeAamva('5012345678900'), false);
  assert.equal(parseAamva('5012345678900').ok, false);
});

test('age and verdict: under 21, 21 today, expired', () => {
  assert.equal(ageOn('2005-12-03', '2026-12-02'), 20);
  assert.equal(ageOn('2005-12-02', '2026-12-02'), 21);
  assert.equal(idVerdict({ dob: '2005-12-03', expiry: '2030-01-01' }, '2026-12-02', 21).result, 'under_age');
  assert.equal(idVerdict({ dob: '2005-12-02', expiry: '2030-01-01' }, '2026-12-02', 21).result, 'passed');
  assert.equal(idVerdict({ dob: '1990-01-01', expiry: '2026-12-01' }, '2026-12-02', 21).result, 'expired');
  assert.equal(idVerdict({ dob: '2008-01-01', expiry: null }, '2026-12-02', 18).result, 'passed');
});

test('5.12.199: a typed date of birth', () => {
  assert.equal(partsToYmd('1990', '6', '30'), '1990-06-30');
  assert.equal(partsToYmd('1990', '02', '30'), null);
  assert.equal(partsToYmd('90', '06', '30'), null);
  assert.equal(partsToYmd('', '', ''), null);
});

test('5.12.201: dates shown the venue way', () => {
  assert.equal(ymdText('1990-06-30', true), '06/30/1990');
  assert.equal(ymdText('1990-06-30', false), '30/06/1990');
  assert.equal(ymdText(null, true), '');
});
