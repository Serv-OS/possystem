// 5.12.168 (Mozz feedback, 30 Nov 2026): three rota bugs.
//   1. An open shift deleted while someone had asked for it left them "Waiting for approval".
//   2. A change to a published rota (a shift moved, changed or deleted) told nobody.
//   3. Staff on hold were still texted rota and announcements (only leavers were left out).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { textShiftRemoved } from '../../supabase/functions/_shared/openShiftRules.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const rota = read('../backoffice/sections/workforce/WfRota.jsx');
const fn = read('../../supabase/functions/manager-approve/index.ts');

test('1. a removed shift closes the requests on it and tells those people, before the delete', () => {
  assert.match(fn, /if \(action === 'shift\.removed'\) \{/);
  assert.match(fn, /\.update\(\{ status: 'cancelled', decided_at: new Date\(\)\.toISOString\(\), decided_how: 'shift_removed'/);
  assert.match(fn, /notifyStaff\(venue, who, textShiftRemoved\(venue\.name, sh, country\)/);
  const at = rota.indexOf('await wf.shiftRemoved(ctx.locationId, shift.id');
  assert.ok(at > 0 && at < rota.indexOf('await wf.deleteShift(shift.id);'), 'closed before the delete empties the link');
  assert.match(rota, /wf\.shiftRemoved\(ctx\.locationId, 'orphans'\)/, 'requests left by shifts deleted before this are closed too');
  assert.match(textShiftRemoved('Mozz', { date: '2026-12-07', start: '09:00', finish: '22:00' }, 'US'), /^Mozz: the shift .+ has been taken off the schedule, so your request for it is closed\.$/);
  assert.match(textShiftRemoved('Leeds', { date: '2026-12-07', start: '09:00', finish: '22:00' }), /^Leeds: the shift .+ has been taken off the rota, so your request for it is closed\.$/);
});

test('2. a change to the published rota is kept and sent on the next publish', () => {
  assert.match(rota, /const moved = live && \['staffId', 'date', 'start', 'finish', 'breakMins', 'section'\]/);
  assert.match(rota, /noteRotaChange\(\{ kind: 'removed'/);
  assert.match(rota, /action: 'rota\.changes_sent'/);
  assert.match(rota, /disabled=\{publishing \|\| \(!draftIds\.length && !rotaChanges\.length\)\}/);
  assert.match(rota, /your \[\[rota\]\] for \$\{weekWords\} has changed:/);
  assert.match(rota, /No longer working:/);
});

test('3. a person on hold is not texted', () => {
  assert.match(read('./wfData.js'), /const list = \(staff \|\| \[\]\)\.filter\(s => s && s\.status !== 'leaver' && s\.status !== 'onHold'\);/);
  assert.match(rota, /if \(member\.status === 'onHold'\) return;/);
});
