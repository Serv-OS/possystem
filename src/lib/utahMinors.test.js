// 5.12.351: Utah's under 18 break rule (Utah Admin. Code R610-2-3) and the alcohol server permit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { usBreakRule, usMealBreakMinsFor, isUnder18, usBreakWords, US_STATE_BREAKS } from '../../supabase/functions/_shared/usBreaks.js';
import { breakShortfall, venueBreakPolicy } from '../staff/breaks.js';
import { regionPack, DOC_INFO, docLabel } from '../../supabase/functions/_shared/regionPack.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const AT = Date.parse('2027-01-15T18:00:00Z');

test('under 18 is worked out from the date of birth, on the birthday itself too', () => {
  assert.equal(isUnder18('2010-06-01', AT), true);
  assert.equal(isUnder18('2009-01-16', AT), true, 'turns 18 tomorrow');
  assert.equal(isUnder18('2009-01-15', AT), false, '18 today');
  assert.equal(isUnder18('1990-01-01', AT), false);
  assert.equal(isUnder18(null, AT), false, 'no date of birth: the adult rule');
  assert.equal(isUnder18('not a date', AT), false);
});

test('Utah: Utah is in the state list; no adult meal break; under 18s get 30 minutes on shifts over 5 hours', () => {
  assert.equal(US_STATE_BREAKS.UT.label, 'Utah');
  const ut = usBreakRule({ usBreaks: { state: 'UT' } });
  assert.equal(ut.meal, null);
  assert.equal(usMealBreakMinsFor(8, ut, false), 0);
  assert.equal(usMealBreakMinsFor(5, ut, true), 0, 'exactly 5 hours: not more than 5');
  assert.equal(usMealBreakMinsFor(5.5, ut, true), 30);
  assert.equal(usMealBreakMinsFor(4, ut, true), 0);
});

test('another state keeps its adult rule for everyone; no state picked means nothing for under 18s either', () => {
  const ca = usBreakRule({ usBreaks: { state: 'CA' } });
  assert.equal(usMealBreakMinsFor(6, ca, true), 30);
  assert.equal(usMealBreakMinsFor(6, ca, false), 30);
  const none = usBreakRule({ usBreaks: { state: '' } });
  assert.equal(usMealBreakMinsFor(9, none, true), 0);
  assert.equal(none.minor, null);
});

test('timesheets and the Manager app flag a 16 year old in Utah with no meal break on a 6 hour shift', () => {
  const policy = venueBreakPolicy({ usBreaks: { state: 'UT' } }, 'US');
  const teen = breakShortfall({ grossHours: 6, breakMins: 0, dob: '2010-03-03', policy, atMs: AT });
  assert.equal(teen.statutory, 30);
  assert.equal(teen.level, 'statutory');
  const adult = breakShortfall({ grossHours: 6, breakMins: 0, dob: '1995-03-03', policy, atMs: AT });
  assert.equal(adult.statutory, 0);
  const taken = breakShortfall({ grossHours: 6, breakMins: 30, dob: '2010-03-03', policy, atMs: AT });
  assert.equal(taken.shortStatutory, 0);
  // A past shift is judged by their age that day: 17 then, 18 now.
  const past = breakShortfall({ grossHours: 6, breakMins: 0, dob: '2009-02-01', policy, atMs: AT });
  assert.equal(past.statutory, 30);
  assert.equal(breakShortfall({ grossHours: 6, breakMins: 0, dob: '2009-02-01', policy, atMs: Date.parse('2027-03-01T18:00:00Z') }).statutory, 0);
});

test('the Manager app: a teen\'s open shift and a finished timesheet in Utah are flagged; the screens pass the shift time', async () => {
  const { timesheetBreakShortfall } = await import('./manager/timesheets.js');
  const policy = venueBreakPolicy({ usBreaks: { state: 'UT' } }, 'US');
  const inMs = AT - 6 * 3600000;
  const sf = timesheetBreakShortfall({ inMs, outMs: AT, breakMins: 0, dob: '2010-03-03' }, { policy }, AT);
  assert.equal(sf.statutory, 30);
  assert.ok(read('src/lib/manager/team.js').includes('atMs: nowMs,'));
  assert.ok(read('src/backoffice/sections/workforce/WfTimesheets.jsx').includes('atMs: r.ts?.clockIn ? Date.parse(r.ts.clockIn) : null'));
  assert.ok(read('src/backoffice/sections/workforce/WfSettings.jsx').includes('<option value="">No state rule (federal)</option>'));
});

test('the words on Workforce settings say the under 18 rule and that it needs a date of birth', () => {
  const w = usBreakWords(usBreakRule({ usBreaks: { state: 'UT' } }));
  assert.match(w, /No state meal break rule for adults/);
  assert.match(w, /Under 18s: a 30 minute meal break on shifts of more than 5 hours/);
  assert.match(w, /paid 10 minute rest break for every 4 hours, never more than 3 hours in a row without one/);
  assert.match(w, /date of birth/);
  assert.ok(!/Under 18s/.test(usBreakWords(usBreakRule({ usBreaks: { state: 'NY' } }))));
});

test('clock out floors the auto break at the under 18 rule too', () => {
  const fn = read('supabase/functions/workforce-clock/index.ts');
  assert.ok(fn.includes('usMealBreakMinsFor(grossHrs, usBreakRule(vs), isUnder18(staff?.dob, now.getTime()))'));
});

test('US venues can file an alcohol server permit; UK venues do not see it', () => {
  assert.equal(docLabel('alcoholPermit'), 'Alcohol server permit');
  assert.equal(DOC_INFO.alcoholPermit.group, 'training');
  assert.ok(regionPack({ currency: 'USD' }).documentTypes.includes('alcoholPermit'));
  assert.ok(!regionPack({ currency: 'GBP' }).documentTypes.includes('alcoholPermit'));
});
