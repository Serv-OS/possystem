// The pass (expediter) screen's cross out, 14 Dec 2026 (kdsPassReady.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readyUidsFor, withReadyLines, passWindowStartIso, passSignature, isPassCentre, PASS_POLL_MS } from './kdsPassReady.js';
import { normaliseKdsSettings } from './kdsSettings.js';
import { ticketView } from './kdsTicket.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Order R1: wings (Hot Chick) and a burger (Twisted). The pass ticket holds both lines.
// Line ids are per order, as on live: "i1", "i2".
const HOT = 'pc-hot', TWISTED = 'pc-twisted', PASS = 'pc-pass';
const wings = { uid: 'i1', name: 'Hot wings', qty: 1 };
const burger = { uid: 'i2', name: 'Smash burger', qty: 1 };
const T = (id, centreId, ref, status, items, sentAt = 1_800_000_000_000) =>
  ({ id, centreId, status, items, table: 'takeaway', sentAt, meta: { ref }, firedCourses: [0, 1], allCourses: [1] });
const pass = T('k3', PASS, 'R1', 'pending', [wings, burger]);
const others = (hot, twisted, extra = {}) => [
  T('k1', HOT, 'R1', hot, [{ ...wings, ...extra.wings }]),
  T('k2', TWISTED, 'R1', twisted, [{ ...burger, ...extra.burger }]),
];

test('nothing is ready while both kitchen screens are still cooking', () => {
  assert.equal(readyUidsFor(pass, others('pending', 'pending')).size, 0);
  assert.equal(withReadyLines(pass, others('pending', 'pending')), pass, 'the ticket is returned untouched');
});
test('a bump on one kitchen screen crosses out its lines, and only its lines', () => {
  assert.deepEqual([...readyUidsFor(pass, others('bumped', 'pending'))], ['i1']);
  assert.deepEqual([...readyUidsFor(pass, others('pending', 'bumped'))], ['i2']);
  const card = withReadyLines(pass, others('bumped', 'pending'));
  assert.equal(card.items[0]._ready, true);
  assert.equal(!!card.items[1]._ready, false);
});
test('both bumped: every line is crossed out, and the pass ticket itself is still open', () => {
  const card = withReadyLines(pass, others('bumped', 'bumped'));
  assert.deepEqual(card.items.map((i) => !!i._ready), [true, true]);
  assert.equal(card.status, 'pending', 'it stays on the pass until bumped there');
});
test('a line ticked on its kitchen screen is crossed out before the whole ticket is bumped', () => {
  assert.deepEqual([...readyUidsFor(pass, others('pending', 'pending', { wings: { _bumped: true } }))], ['i1']);
});
test('the same line id in ANOTHER order never crosses out (ids repeat between orders)', () => {
  const otherOrder = [T('x1', HOT, 'R2', 'bumped', [{ uid: 'i1', name: 'Fries', qty: 1 }, { uid: 'i2', name: 'Cola', qty: 1 }])];
  assert.equal(readyUidsFor(pass, otherOrder).size, 0);
  assert.equal(withReadyLines(pass, otherOrder), pass);
});
test('with no order ref, the same label sent in the same moment is the same order; a later send is not', () => {
  const noRef = { ...pass, meta: null, table: 'T4', sentAt: 1_800_000_000_000 };
  const same = [{ ...T('k1', HOT, null, 'bumped', [wings]), meta: null, table: 'T4', sentAt: 1_800_000_000_900 }];
  const later = [{ ...T('k1', HOT, null, 'bumped', [wings]), meta: null, table: 'T4', sentAt: 1_800_000_900_000 }];
  assert.deepEqual([...readyUidsFor(noRef, same)], ['i1']);
  assert.equal(readyUidsFor(noRef, later).size, 0);
});
test('a ticket of my own centre, voided lines and lines with no uid never count', () => {
  assert.equal(readyUidsFor(pass, [T('k9', PASS, 'R1', 'bumped', [wings, burger])]).size, 0);
  const odd = [T('k1', HOT, 'R1', 'bumped', [{ uid: 'i1', voided: true }, { name: 'no uid' }, null])];
  assert.equal(readyUidsFor(pass, odd).size, 0);
  assert.equal(readyUidsFor(null, odd).size, 0);
  assert.equal(readyUidsFor(pass, null).size, 0);
});
test('the pass screen\'s own ticks are left alone, and the board row is never changed', () => {
  const mine = T('k3', PASS, 'R1', 'pending', [{ ...wings, _bumped: false }, { ...burger, _bumped: true }]);
  const before = JSON.stringify(mine);
  const card = withReadyLines(mine, others('bumped', 'pending'));
  assert.equal(card.items[0]._bumped, false);
  assert.equal(card.items[1]._bumped, true);
  assert.equal(JSON.stringify(mine), before, 'the row the board saves from holds no _ready');
  assert.notEqual(card, mine);
});
test('a recall on the kitchen screen takes the cross out off again', () => {
  assert.equal(withReadyLines(pass, others('pending', 'pending')), pass);
});
test('the card view carries ready beside bumped', () => {
  const lines = ticketView(withReadyLines(pass, others('pending', 'bumped'))).groups.flatMap((g) => g.lines);
  assert.equal(lines.find((l) => l.name === 'Smash burger').ready, true);
  assert.equal(lines.find((l) => l.name === 'Hot wings').ready, false);
});
test('the window starts a little before the oldest ticket on the board', () => {
  assert.equal(passWindowStartIso([]), null);
  assert.equal(passWindowStartIso([{ sentAt: 1_800_000_000_000 }, { sentAt: 1_800_000_600_000 }], 120_000), new Date(1_800_000_000_000 - 120_000).toISOString());
});
test('the signature changes when a kitchen screen bumps or ticks, and not otherwise', () => {
  const a = passSignature(others('pending', 'pending'));
  assert.equal(passSignature(others('pending', 'pending')), a);
  assert.notEqual(passSignature(others('bumped', 'pending')), a);
  assert.notEqual(passSignature(others('pending', 'pending', { burger: { _bumped: true } })), a);
  assert.equal(passSignature(null), '');
});

test('a screen is a pass only when its centre is set as Expo / Pass', () => {
  const routing = { centres: [{ id: HOT, type: 'kitchen' }, { id: TWISTED, type: 'kitchen' }, { id: PASS, type: 'expo' }, null] };
  assert.equal(isPassCentre(PASS, routing), true);
  assert.equal(isPassCentre(HOT, routing), false, 'two kitchen screens sharing categories are never a pass');
  assert.equal(isPassCentre('pc-unknown', routing), false);
  assert.equal(isPassCentre(null, routing), false);
  assert.equal(isPassCentre(PASS, null), false, 'no routing on the screen yet: nothing changes');
});
test('there is no setting for it', () => {
  assert.equal('passCrossOut' in normaliseKdsSettings({ passCrossOut: true }), false);
  assert.equal(read('src/surfaces/kds/KdsSettingsSheet.jsx').includes('passCrossOut'), false);
});
test('wiring: only on a pass centre, other screens only, read only, on the view not the rows', () => {
  const src = read('src/surfaces/kds/KDSSurface.jsx');
  assert.match(src, /import \{ withReadyLines, passWindowStartIso, passSignature, isPassCentre, PASS_POLL_MS \} from '..\/..\/lib\/kds\/kdsPassReady';/);
  assert.match(src, /\(\) => live && isPassCentre\(centreId, storeRouting\?\.centres\?\.length \? storeRouting : readJson\('rpos-print-routing'\)\),/);
  assert.ok(src.includes('if (live) return board.rows;'), 'the board rows are exactly the engine\'s');
  assert.match(src, /ticketView\(passOn \? withReadyLines\(t, passOthers\) : t,/, 'the mark goes on the view');
  const eff = src.slice(src.indexOf('const passOn = useMemo'), src.indexOf('const views = useMemo'));
  assert.match(eff, /await limitedRead\(/, 'a read with a time limit that is cancelled');
  assert.match(eff, /\.neq\('centre_id', centreId\)/, 'other screens only');
  assert.match(eff, /\.eq\('location_id', locationId\)/, 'this venue only');
  assert.doesNotMatch(eff, /\.update\(|\.insert\(|\.upsert\(|\.delete\(|ticketWrite\(/, 'read only');
  assert.ok(PASS_POLL_MS >= 2000, 'not a busy loop');
});
test('wiring: a ready line gets a READY mark and is NOT crossed out (that is the screen\'s own tick)', () => {
  const card = read('src/surfaces/kds/KdsTicketCard.jsx');
  assert.match(card, /const done = line\.bumped;\n\s*const ready = line\.ready === true;/);
  assert.equal(card.includes('line.bumped || line.ready'), false, 'ready never crosses a line out');
  assert.match(card, /\{ready && \(\s*<span role="status" aria-label="Ready on its kitchen screen"/);
  assert.match(card, /<Icon name="check"[^>]*\/>READY<\/span>/, 'an icon and a word, never an emoji');
});
