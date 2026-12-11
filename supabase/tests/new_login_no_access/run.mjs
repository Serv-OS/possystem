#!/usr/bin/env node
// run.mjs: proves 20270118a (a new login starts with no access) on a local, throwaway PostgreSQL,
// before Peter runs it on the Ops database. It never connects to Supabase.
//
//   node supabase/tests/new_login_no_access/run.mjs
//
// It starts its own cluster in a temp folder (initdb and pg_ctl from PATH or /opt/homebrew/bin),
// builds the part of the live shape this file touches (auth.users, user_profiles with its live
// defaults, the live handle_new_user and its trigger, the live role guard, user_locations) and
// stops it at the end. What it proves, in order:
//   1. BEFORE: a new login that is not a device is born 'owner' with Back Office on (the fault);
//   2. the migration applies, and its check row reads as documented;
//   3. NOTHING THAT EXISTS BREAKS: every login with a company, every owner link, ServOS staff and
//      every device login is byte for byte what it was; no site link is added or removed;
//   4. only the logins that hold nothing are relabelled 'staff' with the switch off, and an
//      'owner' label with no company and only manager links becomes 'manager';
//   5. AFTER: a device login is born exactly as before; any other login is born with nothing;
//      a row made by hand gets the same; the API still cannot give itself a profile;
//   6. the three makers still work on the new starting point: create-user (manager, switched on),
//      signup-provision (owner, switched on), staff-portal (staff, switched off);
//   7. a second run changes nothing;
//   8. the ROLLBACK puts the old starting point back, and the migration applies again after it;
//   9. run on the Platform database it refuses and changes nothing.
// Exit code 0 only when every check holds.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const MIGRATION = join(repo, 'supabase/migrations/20270118a_OPS_new_login_no_access.sql');
const ROLLBACK = join(repo, 'supabase/migrations/20270118a_OPS_new_login_no_access_ROLLBACK.sql');

const bin = (name) => (existsSync(`/opt/homebrew/bin/${name}`) ? `/opt/homebrew/bin/${name}` : name);
const env = { ...process.env, LC_ALL: 'en_US.UTF-8', PGOPTIONS: '-c client_min_messages=warning' };
let failures = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); } };

const port = String(55700 + Math.floor(Math.random() * 80));
const dir = mkdtempSync(join(tmpdir(), 'pgn.'));
const data = join(dir, 'data');
{
  let r = spawnSync(bin('initdb'), ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
  r = spawnSync(bin('pg_ctl'), ['-D', data, '-l', join(dir, 'pg.log'), '-w', '-o', `-p ${port} -c listen_addresses='' -k ${dir} -c timezone=UTC`, 'start'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
}
function stop() { spawnSync(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { env, encoding: 'utf8' }); rmSync(dir, { recursive: true, force: true }); }
process.on('uncaughtException', (e) => { console.error(e); stop(); process.exit(2); });

function psql({ input, args = [], allowFail = false }) {
  const r = spawnSync(bin('psql'), ['-h', dir, '-p', port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', ...args], { env, input, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) { console.error('psql failed:\n', input?.slice(0, 400), '\n', r.stderr || r.stdout); stop(); process.exit(2); }
  return r;
}
const sql = (q) => psql({ input: q }).stdout.trim();
const lit = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const id = (p, n) => `${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The live shape, cut down to what the file touches. The function, the trigger, the defaults and
// the role guard are the LIVE texts read from the Ops database on 11 Dec 2026.
const SCHEMA = `
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, is_anonymous boolean not null default false, encrypted_password text);
create table public.organisations (id uuid primary key, name text);
create table public.locations (id uuid primary key, org_id uuid, name text);
create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text, full_name text,
  role text default 'owner', bo_access boolean default true,
  org_id uuid references public.organisations(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null);
create table public.user_locations (user_id uuid, location_id uuid, role text, primary key (user_id, location_id));
create table public.wf_staff (id uuid primary key, portal_user_id uuid);
create function public.is_anon_session() returns boolean language sql stable as $$
  select coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'is_anonymous')::boolean, false) $$;
create function public.is_super_admin() returns boolean language sql stable as $$
  select not public.is_anon_session()
     and coalesce((select role = 'super_admin' from public.user_profiles
                    where id = (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid), false) $$;
create function public.user_profiles_role_guard() returns trigger language plpgsql as $$
declare
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
begin
  if v_jwt_role not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.role is distinct from 'owner' and not public.is_super_admin() then
      raise exception 'Only a super admin can give a profile this role' using errcode = '42501';
    end if;
  elsif new.role is distinct from old.role and not public.is_super_admin() then
    raise exception 'Only a super admin can change a profile role' using errcode = '42501';
  end if;
  return new;
end; $$;
create trigger user_profiles_role_guard before insert or update on public.user_profiles
  for each row execute function public.user_profiles_role_guard();
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public, pg_temp as $function$
  begin
    insert into public.user_profiles (id, email, full_name, role, bo_access)
    values (new.id, new.email,
            coalesce(new.raw_user_meta_data->>'full_name', new.email),
            'owner',  -- SERVER-SIDE LITERAL. Never from raw_user_meta_data.
            case when new.is_anonymous then false else true end)
    on conflict (id) do update set email = coalesce(public.user_profiles.email, excluded.email);
    return new;
  end;
$function$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
`;

const ORG = id('0a000000', 1), ORG2 = id('0a000000', 2);
const A = id('a0000000', 1), B = id('a0000000', 2);
// Every kind of login that was live on 11 Dec 2026.
const U = {
  device1: id('d0000000', 1), device2: id('d0000000', 2),              // POS, kiosk, online: anonymous
  staffOn: id('50000000', 1), staffOn2: id('50000000', 2),            // staff app logins, Back Office "on"
  staffOff: id('50000000', 3),                                        // the 11 Dec login: switched off by hand
  owner: id('10000000', 1),          // company + an owner link
  ownerMgrLinks: id('10000000', 2),  // company, only manager links (a real owner whose links say manager)
  ownerNoLink: id('10000000', 3),    // company, no site link at all
  testLogin: id('10000000', 4),      // 'owner' label, NO company, one manager link (the 3 at Provo)
  manager: id('10000000', 5),        // company, manager link, profile manager
  superAdmin: id('10000000', 6),     // ServOS staff with no company and no link
  ownerLinkNoCompany: id('10000000', 7), // 'owner' label, no company, but an OWNER link: left alone
  siteOnlyOwner: id('10000000', 8),  // 'owner' label, no company, a home site set, no link: left alone
};
const rowOf = (u) => sql(`select row_to_json(p)::text from public.user_profiles p where id = ${lit(u)}`);
const lab = (u) => sql(`select role || '/' || bo_access from public.user_profiles where id = ${lit(u)}`);
const newLogin = (u, { anon = false, meta = null } = {}) => sql(
  `insert into auth.users (id, email, raw_user_meta_data, is_anonymous) values (${lit(u)}, ${anon ? 'null' : lit(`${u.slice(0, 8)}@example.test`)}, ${meta ? `${lit(JSON.stringify(meta))}::jsonb` : 'null'}, ${anon})`);
const apiAs = (role, sub, body) => {
  const claims = JSON.stringify(role === 'service_role' ? { role } : { role, sub, is_anonymous: false });
  const r = psql({ allowFail: true, input: `\\set VERBOSITY verbose\nbegin;\nselect set_config('request.jwt.claims', ${lit(claims)}, true) \\g /dev/null\n${body.trim().replace(/;?$/, ';')}\ncommit;\n` });
  const m = /ERROR:\s+([0-9A-Z]{5}):\s*(.*)/.exec(r.stderr || '');
  return { status: r.status, sqlstate: m ? m[1] : null, message: m ? m[2] : (r.stderr || '').trim() };
};
const runFile = (f) => psql({ args: ['-f', f], allowFail: true });
const checkRow = (r) => (r.stdout.trim().split('\n').pop() || '').split('|');

try {
  console.log('the live shape, and every kind of login that exists today');
  psql({ input: SCHEMA });
  sql(`insert into public.organisations values (${lit(ORG)}, 'Coffee Co'), (${lit(ORG2)}, 'Test Org');
       insert into public.locations values (${lit(A)}, ${lit(ORG)}, 'Leeds'), (${lit(B)}, ${lit(ORG)}, 'Barnsley');`);
  newLogin(U.device1, { anon: true }); newLogin(U.device2, { anon: true });
  for (const k of ['staffOn', 'staffOn2', 'staffOff']) newLogin(U[k], { meta: { staff_portal: true } });
  for (const k of ['owner', 'ownerMgrLinks', 'ownerNoLink', 'testLogin', 'manager', 'superAdmin', 'ownerLinkNoCompany', 'siteOnlyOwner']) newLogin(U[k]);
  sql(`update public.user_profiles set bo_access = false where id = ${lit(U.staffOff)};
       update public.user_profiles set org_id = ${lit(ORG)}, location_id = ${lit(A)} where id in (${lit(U.owner)}, ${lit(U.manager)});
       update public.user_profiles set role = 'manager' where id = ${lit(U.manager)};
       update public.user_profiles set org_id = ${lit(ORG2)} where id in (${lit(U.ownerMgrLinks)}, ${lit(U.ownerNoLink)});
       update public.user_profiles set role = 'super_admin' where id = ${lit(U.superAdmin)};
       update public.user_profiles set location_id = ${lit(B)} where id = ${lit(U.siteOnlyOwner)};
       insert into public.user_locations values
         (${lit(U.owner)}, ${lit(A)}, 'owner'), (${lit(U.owner)}, ${lit(B)}, 'manager'),
         (${lit(U.ownerMgrLinks)}, ${lit(A)}, 'manager'), (${lit(U.ownerMgrLinks)}, ${lit(B)}, 'manager'),
         (${lit(U.testLogin)}, ${lit(A)}, 'manager'), (${lit(U.manager)}, ${lit(A)}, 'manager'),
         (${lit(U.ownerLinkNoCompany)}, ${lit(A)}, 'owner');
       insert into public.wf_staff values (${lit(id('5a000000', 1))}, ${lit(U.staffOn)}), (${lit(id('5a000000', 2))}, ${lit(U.staffOff)});`);

  console.log('1. BEFORE: the fault');
  ok(lab(U.staffOn) === 'owner/true', 'a staff app login is born owner with Back Office on');
  ok(lab(U.device1) === 'owner/false', 'a device login is born owner with Back Office off');

  const KEEP = ['device1', 'device2', 'owner', 'ownerMgrLinks', 'ownerNoLink', 'manager', 'superAdmin', 'ownerLinkNoCompany', 'siteOnlyOwner'];
  const before = Object.fromEntries(Object.keys(U).map((k) => [k, rowOf(U[k])]));
  const linksBefore = sql(`select string_agg(user_id::text || location_id::text || role, ',' order by user_id, location_id) from public.user_locations`);
  const usersBefore = sql(`select md5(string_agg(u::text, ',' order by id)) from auth.users u`);

  console.log('2. the migration applies');
  let r = runFile(MIGRATION);
  ok(r.status === 0, `it runs clean${r.status === 0 ? '' : `: ${(r.stderr || '').trim().slice(0, 200)}`}`);
  let c = checkRow(r);
  ok(c.join('|') === 't|t|\'staff\'::text|false|0|0|0|3', `the check row reads as documented (${c.join('|')})`);

  console.log('3. nothing that exists breaks');
  for (const k of KEEP) ok(rowOf(U[k]) === before[k], `${k}: untouched`);
  ok(sql(`select string_agg(user_id::text || location_id::text || role, ',' order by user_id, location_id) from public.user_locations`) === linksBefore, 'no site link added, removed or changed');
  ok(sql(`select md5(string_agg(u::text, ',' order by id)) from auth.users u`) === usersBefore, 'no login row (email, password) touched');

  console.log('4. only what holds nothing is relabelled');
  for (const k of ['staffOn', 'staffOn2', 'staffOff']) ok(lab(U[k]) === 'staff/false', `${k}: staff, Back Office off`);
  ok(lab(U.testLogin) === 'manager/true', 'owner label + no company + a manager link: manager, switch as it was');
  ok(sql(`select count(*) from public.wf_staff where portal_user_id in (${lit(U.staffOn)}, ${lit(U.staffOff)})`) === '2', 'the staff app link (wf_staff.portal_user_id) is untouched');

  console.log('5. AFTER: the new starting point');
  const N = { device: id('e0000000', 1), staff: id('e0000000', 2), bo: id('e0000000', 3), ownerNew: id('e0000000', 4), hand: id('e0000000', 5), forged: id('e0000000', 6), self: id('e0000000', 7) };
  newLogin(N.device, { anon: true });
  ok(rowOf(N.device) === before.device1.replaceAll(U.device1, N.device), 'a device login is born EXACTLY as before');
  newLogin(N.staff, { meta: { staff_portal: true } });
  ok(lab(N.staff) === 'staff/false', 'a new staff app login is born with nothing');
  newLogin(N.forged, { meta: { role: 'super_admin', full_name: 'Mallory' } });
  ok(lab(N.forged) === 'staff/false', 'a role sent by the client is ignored, as before');
  sql(`alter table public.user_profiles disable trigger user_profiles_role_guard; delete from public.user_profiles where id = ${lit(N.forged)}; alter table public.user_profiles enable trigger user_profiles_role_guard;`);
  let a = apiAs('service_role', null, `insert into public.user_profiles (id, email) values (${lit(N.forged)}, 'hand@example.test')`);
  ok(a.status === 0 && lab(N.forged) === 'staff/false', 'a row made by hand with no role gets nothing too (the column defaults)');
  newLogin(N.self);
  sql(`delete from public.user_profiles where id = ${lit(N.self)}`);
  a = apiAs('authenticated', N.self, `insert into public.user_profiles (id, email) values (${lit(N.self)}, 'self@example.test')`);
  ok(a.sqlstate === '42501', `a signed in person still cannot make their own profile (${a.sqlstate})`);
  a = apiAs('authenticated', N.staff, `update public.user_profiles set role = 'owner' where id = ${lit(N.staff)}`);
  ok(a.sqlstate === '42501' && lab(N.staff) === 'staff/false', 'and cannot relabel themselves an owner');

  console.log('6. the three makers work on the new starting point');
  newLogin(N.bo);
  a = apiAs('service_role', null, `insert into public.user_profiles (id, email, org_id, location_id, role, bo_access, full_name)
       values (${lit(N.bo)}, 'bo@example.test', ${lit(ORG)}, ${lit(A)}, 'manager', true, 'Mo')
       on conflict (id) do update set email = excluded.email, org_id = excluded.org_id, location_id = excluded.location_id, role = excluded.role, bo_access = excluded.bo_access, full_name = excluded.full_name`);
  ok(a.status === 0 && lab(N.bo) === 'manager/true', 'create-user: a new Back Office login lands as manager, switched ON');
  a = apiAs('service_role', null, `insert into public.user_profiles (id, email, org_id, location_id, role, bo_access, full_name)
       values (${lit(N.staff)}, 'x@example.test', ${lit(ORG)}, ${lit(A)}, 'manager', true, 'Sam')
       on conflict (id) do update set org_id = excluded.org_id, location_id = excluded.location_id, role = excluded.role, bo_access = excluded.bo_access, full_name = excluded.full_name`);
  ok(a.status === 0 && lab(N.staff) === 'manager/true', 'create-user: an EMPTY staff app login given access lands as manager (not owner), switched ON');
  newLogin(N.ownerNew);
  a = apiAs('service_role', null, `insert into public.user_profiles (id, email, org_id, role, bo_access, full_name)
       values (${lit(N.ownerNew)}, 'o@example.test', ${lit(ORG2)}, 'owner', true, 'Olive')
       on conflict (id) do update set org_id = excluded.org_id, role = excluded.role, bo_access = excluded.bo_access, full_name = excluded.full_name`);
  ok(a.status === 0 && lab(N.ownerNew) === 'owner/true', 'signup-provision: a new owner lands as owner, switched ON');
  newLogin(N.hand, { meta: { staff_portal: true } });
  a = apiAs('service_role', null, `update public.user_profiles set role = 'staff', bo_access = false where id = ${lit(N.hand)}`);
  ok(a.status === 0 && lab(N.hand) === 'staff/false', 'staff-portal: its own label on a new login is a no-op that still succeeds');

  console.log('7. a second run changes nothing');
  const mid = sql(`select md5(string_agg(p::text, ',' order by id)) from public.user_profiles p`);
  r = runFile(MIGRATION);
  ok(r.status === 0 && sql(`select md5(string_agg(p::text, ',' order by id)) from public.user_profiles p`) === mid, 'every profile row identical after a second run');
  ok(lab(N.bo) === 'manager/true' && lab(N.ownerNew) === 'owner/true', 'logins given access since the first run are left alone');

  console.log('8. the ROLLBACK, then the migration again');
  r = runFile(ROLLBACK);
  c = checkRow(r);
  ok(r.status === 0 && c.join('|') === 't|\'owner\'::text|true|0', `the rollback runs and its check row reads as documented (${c.join('|')})`);
  ok(lab(U.staffOn) === 'owner/true' && lab(U.staffOff) === 'owner/true', 'the empty logins are back on the old label');
  ok(lab(U.testLogin) === 'manager/true', 'the manager label stays (right under either starting point)');
  ok(lab(N.bo) === 'manager/true' && lab(N.staff) === 'manager/true', 'logins that were given access are untouched by the rollback');
  for (const k of KEEP) ok(rowOf(U[k]) === before[k], `${k}: still untouched`);
  const R = id('e0000000', 9);
  newLogin(R);
  ok(lab(R) === 'owner/true', 'after the rollback a new login is born as it was before');
  r = runFile(MIGRATION);
  ok(r.status === 0 && lab(U.staffOn) === 'staff/false' && lab(R) === 'staff/false', 'the migration applies again after the rollback');

  console.log('9. the wrong database');
  sql(`create table public.billing_state (id int)`);
  const snap = sql(`select md5(string_agg(p::text, ',' order by id)) from public.user_profiles p`);
  r = runFile(ROLLBACK);
  ok(r.status !== 0 && /Platform database/.test(r.stderr || ''), 'on the Platform database the rollback refuses');
  r = runFile(MIGRATION);
  ok(r.status !== 0 && /Platform database/.test(r.stderr || ''), 'and so does the migration');
  ok(sql(`select md5(string_agg(p::text, ',' order by id)) from public.user_profiles p`) === snap, 'and nothing was changed');
} finally {
  stop();
}
console.log(`\n${passes} ok, ${failures} failed`);
process.exit(failures ? 1 : 0);
