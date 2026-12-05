// 5.12.173 (Mozz feedback): one A to Z switch for Staff, Rota, Time off and Availability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const wf = readFileSync(new URL('../backoffice/sections/Workforce.jsx', import.meta.url), 'utf8');

test('the Workforce screens share one A to Z switch, remembered on the computer', () => {
  // 5.12.219: Onboarding and Compliance joined.
  assert.match(wf, /\['staff', 'rota', 'timeoff', 'availability', 'onboarding', 'compliance'\]\.includes\(key\)/);
  assert.match(wf, /localStorage\.setItem\('servos-wf-staff-az'/);
  assert.match(wf, /const staffView = useMemo\(\(\) => ordered\.map/);
  assert.match(wf, /<WfRota \{\.\.\.sectionProps\} staff=\{rotaStaffOf\(ordered, settings\)\} \/>/);
});
