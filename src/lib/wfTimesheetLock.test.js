// 5.12.147: payroll shared core part 1. A paid timesheet is locked in the database, every change is
// kept in wf_timesheet_history, and a new timesheet keeps the job it was worked in. Runs the real
// SQL file (20261223a) against a throwaway Postgres. Without pg_ctl (GitHub) the Postgres test is
// skipped; the text checks still run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasPg, startPg } from './marketingPgHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(here, '../../supabase/migrations/20261223a_OPS_wf_timesheet_lock_history.sql'), 'utf8');

const LOC = '33333333-3333-3333-3333-333333333333';
const ORG = '11111111-1111-1111-1111-111111111111';
const SAM = '44444444-4444-4444-4444-444444444444';
const USER = '55555555-5555-5555-5555-555555555555';

const STUBS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create table public.wf_staff (id uuid primary key, location_id uuid, role_key text);
create table public.wf_timesheets (
  id uuid default gen_random_uuid() primary key, location_id uuid not null, org_id uuid not null, staff_id uuid not null,
  clock_in timestamptz, clock_out timestamptz, actual_hours numeric(6,2), pay_amount numeric(10,2),
  status text default 'pending' not null, payroll_run_id uuid, overtime_hours numeric default 0, overtime_premium numeric default 0,
  updated_at timestamptz default now() not null);
create function public.user_accessible_locations() returns setof text language sql stable as $$ select '${LOC}'::text $$;
create function public.wf_ot_recompute(p_staff uuid, p_at timestamptz) returns integer language plpgsql as $f$
begin update public.wf_timesheets set overtime_hours = 2.5, overtime_premium = 12.34 where staff_id = p_staff; return 1; end $f$;
insert into public.wf_staff values ('${SAM}', '${LOC}', 'server');
`;

test('the SQL file states its order, undo and visible check', () => {
  assert.match(SQL, /OPS DB ONLY/);
  assert.match(SQL, /UNDO: 20261223a_OPS_wf_timesheet_lock_history_ROLLBACK\.sql/);
  assert.match(SQL, /VISIBLE CHECK/);
  assert.doesNotMatch(SQL, /^\s*(begin|commit)\s*;/im, 'bare statements, the SQL editor runs one transaction');
});

test('paid lock, history and job at clock in, against a real Postgres', { skip: !hasPg && 'no local Postgres (pg_ctl) on this machine' }, (t) => {
  const sql = startPg(t);
  sql(STUBS, { tuples: false });
  sql(SQL, { tuples: false });
  sql(SQL, { tuples: false }); // safe to run twice

  // The visible check row.
  const check = sql(SQL.slice(SQL.indexOf('select\n  exists')));
  assert.equal(check, 't|t|t|4|f');

  // A new timesheet keeps the job at clock in.
  const id = sql(`insert into public.wf_timesheets (location_id, org_id, staff_id, clock_in) values ('${LOC}', '${ORG}', '${SAM}', '2026-12-01T09:00:00Z') returning id;`);
  assert.equal(sql(`select role_key from public.wf_timesheets where id = '${id}';`), 'server');
  sql(`update public.wf_staff set role_key = 'bartender' where id = '${SAM}';`);
  assert.equal(sql(`select role_key from public.wf_timesheets where id = '${id}';`), 'server', 'a later job change leaves the timesheet as worked');

  // An edit by a Back Office user with a reason is kept, before and after.
  sql(`select set_config('request.jwt.claims', '{"sub":"${USER}","role":"authenticated"}', false);
       update public.wf_timesheets set clock_out = '2026-12-01T17:00:00Z', actual_hours = 8, edit_reason = 'Forgot to clock out' where id = '${id}';`);
  const h = JSON.parse(sql(`select row_to_json(x) from (select action, changed, before, after, reason, by_user, by_role from public.wf_timesheet_history where timesheet_id = '${id}' and action = 'update') x;`));
  assert.deepEqual(h.changed, ['actual_hours', 'clock_out']);
  assert.deepEqual(h.before, { actual_hours: null, clock_out: null });
  assert.equal(h.after.actual_hours, 8);
  assert.equal(h.reason, 'Forgot to clock out');
  assert.equal(h.by_user, USER);
  assert.equal(h.by_role, 'authenticated');
  assert.equal(sql(`select count(*) from public.wf_timesheet_history where timesheet_id = '${id}' and action = 'insert';`), '1');

  // Overtime the database works out is not an edit.
  sql(`select public.wf_ot_recompute('${SAM}', now());`);
  assert.equal(sql(`select count(*) from public.wf_timesheet_history where timesheet_id = '${id}';`), '2');

  // Approve, then close the pay run (approved to paid): allowed and kept.
  sql(`update public.wf_timesheets set status = 'approved' where id = '${id}';
       update public.wf_timesheets set status = 'paid', payroll_run_id = gen_random_uuid() where id = '${id}' and status = 'approved';`);
  assert.equal(sql(`select status from public.wf_timesheets where id = '${id}';`), 'paid');

  // Paid: no edit, no status change back, no delete.
  assert.throws(() => sql(`update public.wf_timesheets set clock_out = '2026-12-01T18:00:00Z' where id = '${id}';`), /closed pay run/);
  assert.throws(() => sql(`update public.wf_timesheets set status = 'approved' where id = '${id}';`), /closed pay run/);
  assert.throws(() => sql(`delete from public.wf_timesheets where id = '${id}';`), /closed pay run/);
  // A no change write (updated_at only) and the overtime recompute still go through.
  sql(`update public.wf_timesheets set updated_at = now() where id = '${id}';`);
  sql(`update public.wf_timesheets set overtime_hours = overtime_hours where staff_id = '${SAM}';`);
  sql(`select public.wf_ot_recompute('${SAM}', now());`);
  assert.equal(sql(`select overtime_hours from public.wf_timesheets where id = '${id}';`), '2.5');

  // A pending timesheet can still be deleted, and the delete keeps the row and its reason.
  const id2 = sql(`insert into public.wf_timesheets (location_id, org_id, staff_id, clock_in) values ('${LOC}', '${ORG}', '${SAM}', '2026-12-02T09:00:00Z') returning id;`);
  sql(`update public.wf_timesheets set edit_reason = 'Duplicate of the clock in' where id = '${id2}';
       delete from public.wf_timesheets where id = '${id2}';`);
  const d = JSON.parse(sql(`select row_to_json(x) from (select before, reason from public.wf_timesheet_history where timesheet_id = '${id2}' and action = 'delete') x;`));
  assert.equal(d.reason, 'Duplicate of the clock in');
  assert.equal(d.before.role_key, 'bartender');

  // The history is append only.
  assert.throws(() => sql(`delete from public.wf_timesheet_history;`), /append only/);
  assert.throws(() => sql(`update public.wf_timesheet_history set reason = 'x';`), /append only/);
});
