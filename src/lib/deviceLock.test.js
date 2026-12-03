// Device lock (5.12.215): the SQL is applied by hand, so these pin the rules that keep live venues safe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const sql = fs.readFileSync(new URL('../../supabase/migrations/20270103a_OPS_device_lock.sql', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../../supabase/functions/location-admin/index.ts', import.meta.url), 'utf8');

test('plans: Start 3, Grow 5, Scale 20; Free and no plan are not locked', () => {
  assert.match(sql, /when 'starter' then 3 when 'growth' then 5 when 'scale' then 20 else null end/);
  assert.match(sql, /if u->>'allowance' is null then return false; end if;/);
  assert.match(sql, /when coalesce\(v_demo, false\) then null/);
});

test('the check fails open', () => {
  assert.match(sql, /exception when others then\s+raise warning 'device limit check failed/);
});

test('only paired, bound POS, handheld, kiosk and KDS rows count; order ready screens are free', () => {
  assert.match(sql, /d\.type in \('pos', 'handheld', 'kiosk', 'kds'\)\s+and d\.status in \('active', 'online'\) and d\.device_uid is not null and d\.bound_via is not null/);
  assert.match(sql, /m\.status = 'paired' and m\.order_display_id is null/);
});

test('the live claim is patched at step 4 only, and stops if the function has changed', () => {
  assert.match(sql, /-- 4\. A live code on a free device: pair\./);
  assert.match(sql, /raise exception 'step 4 of _device_claim_core was not found/);
  assert.match(sql, /position\('Device lock \(20270103a\)' in v_def\) > 0/);
});

test('catering: an upsert of a site already on is never refused', () => {
  assert.match(sql, /not exists \(select 1 from public\.catering_site_settings c where c\.location_id = new\.location_id and c\.enabled\)/);
});

test('online and QR: only a switch from off to on is checked, and the Ops copy never fails the save', () => {
  assert.match(admin, /row\.online_enabled === true && !\(cur as any\)\?\.online_enabled \? 1 : 0/);
  assert.match(admin, /\[location-admin\] ops channel copy:/);
  assert.match(admin, /code: 'device_limit'/);
});

test('a venue cannot change its own plan', () => {
  assert.match(sql, /new\.plan is distinct from old\.plan or coalesce\(new\.extra_devices, 0\)/);
});
