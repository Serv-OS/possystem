-- 20270216a_OPS_staff_texts_daily.sql  (Ops database)   5.12.357
--
-- STAFF SHIFT TEXTS, ONE A DAY (1 Jan 2027, from the Twilio bill).
-- Owner, 1 Jan 2027: "if someone has the staff app then they dont need texts", and one text a day
-- instead of one per change. So a text about a shift (an open shift, a swap, a request, a published
-- schedule) now goes:
--   1. as an app alert to anyone with the staff app, and NO text;
--   2. as a text straight away when the shift starts within 24 hours;
--   3. else it waits here, and at 6pm on the site's clock each person gets ONE text with all of it.
-- Example: a manager edits Sam's shifts 5 times on Monday afternoon. Sam has no app, so at 6pm Sam gets
-- one text listing the week. If the manager moves Sam's shift for tomorrow morning, Sam is texted at once.
--
--   1. wf_staff_text_queue     the waiting lines (written by the edge functions, service role only).
--   2. staff_texts_cron_ok     does the key the cron sent match the vault's? (service role only)
--   3. staff_texts_digest_run  pg_cron every 15 minutes: posts to the staff-texts-digest edge function
--                              with the vault key, only when a line is waiting; clears done lines after
--                              30 days.
--   4. the vault key staff_texts_cron_key (made here, never typed) and the cron job.
-- The edge functions work before this runs: a line that cannot be written here is texted at once, as
-- before. Safe to run twice. Undo: 20270216a_OPS_staff_texts_daily_ROLLBACK.sql.

do $guard$
begin
  if to_regprocedure('vault.create_secret(text,text,text,uuid)') is null
     or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null
     or to_regprocedure('cron.schedule(text,text,text)') is null
     or to_regprocedure('cron.unschedule(bigint)') is null then
    raise exception 'The vault, pg_net or pg_cron is missing here. Nothing was changed.';
  end if;
end
$guard$;

begin;
set local lock_timeout = '3s';

-- 1. The waiting lines --------------------------------------------------------------------------
create table if not exists public.wf_staff_text_queue (
  id             bigint generated always as identity primary key,
  org_id         uuid,
  location_id    uuid not null references public.locations(id) on delete cascade,
  staff_id       uuid not null references public.wf_staff(id) on delete cascade,
  mobile         text not null,
  message        text not null,
  type           text not null default 'rota_notification',
  kind           text,
  topic          text,
  shift_id       uuid,
  request_id     uuid,
  shift_start_at timestamptz,
  ref            text,
  created_at     timestamptz not null default now(),
  status         text not null default 'waiting',
  claimed_at     timestamptz,
  done_at        timestamptz
);
-- Kept in step on a second run (the status list and claimed_at were added while this file was built).
alter table public.wf_staff_text_queue add column if not exists claimed_at timestamptz;
alter table public.wf_staff_text_queue drop constraint if exists wf_staff_text_queue_status_check;
alter table public.wf_staff_text_queue add constraint wf_staff_text_queue_status_check
  check (status in ('waiting', 'sending', 'sent', 'pushed', 'dropped', 'failed'));
comment on table public.wf_staff_text_queue is
  '5.12.357: staff shift texts waiting for the 6pm text (staff-texts-digest). Written and read by the edge functions only.';
create index if not exists wf_staff_text_queue_waiting on public.wf_staff_text_queue (location_id, staff_id, created_at) where status = 'waiting';
drop index if exists public.wf_staff_text_queue_done;
create index wf_staff_text_queue_done on public.wf_staff_text_queue (done_at) where status not in ('waiting', 'sending');

alter table public.wf_staff_text_queue enable row level security;
revoke all on table public.wf_staff_text_queue from public, anon, authenticated;
grant select, insert, update, delete on table public.wf_staff_text_queue to service_role;

-- 2. The cron's key check -----------------------------------------------------------------------
create or replace function public.staff_texts_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'staff_texts_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

-- 3. The runner ---------------------------------------------------------------------------------
create or replace function public.staff_texts_digest_run()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  k text;
  req bigint;
begin
  if not pg_try_advisory_xact_lock(hashtext('staff_texts_digest_run')) then
    return null;
  end if;
  delete from public.wf_staff_text_queue q
   where q.id in (select x.id from public.wf_staff_text_queue x
                   where x.status not in ('waiting', 'sending') and x.done_at < now() - interval '30 days' order by x.id limit 5000);
  -- A run that stopped half way leaves its lines 'sending': an hour after they were taken they are marked
  -- failed, never sent twice.
  update public.wf_staff_text_queue q set status = 'failed', done_at = now()
   where q.status = 'sending' and coalesce(q.claimed_at, q.created_at) < now() - interval '1 hour';
  if not exists (select 1 from public.wf_staff_text_queue q where q.status = 'waiting') then
    return null;
  end if;
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'staff_texts_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'staff_texts_digest_run: no staff_texts_cron_key in the vault (run 20270216a again).';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/staff-texts-digest',
    body := '{"action": "run"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 60000
  ) into req;
  return req;
end
$fn$;

revoke all on function public.staff_texts_cron_ok(text) from public, anon, authenticated;
grant execute on function public.staff_texts_cron_ok(text) to service_role;
revoke all on function public.staff_texts_digest_run() from public, anon, authenticated, service_role;

-- 4. The key and the job ------------------------------------------------------------------------
do $vault$
begin
  if not exists (select 1 from vault.secrets s where s.name = 'staff_texts_cron_key') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'staff_texts_cron_key',
      'pg_cron staff-texts-digest proves itself to the staff-texts-digest edge function with this (20270216a). Made by the database, never typed.');
  end if;
end
$vault$;

do $cron$
declare
  j record;
begin
  for j in select c.jobid from cron.job c where c.jobname = 'staff-texts-digest' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('staff-texts-digest', '*/15 * * * *', 'select public.staff_texts_digest_run();');
end
$cron$;

commit;

-- Checks: every row should say true.
select 'waiting list' as check_name, to_regclass('public.wf_staff_text_queue') is not null as ok
union all
select 'waiting list is closed to logins',
       not has_table_privilege('authenticated', 'public.wf_staff_text_queue', 'select')
       and not has_table_privilege('anon', 'public.wf_staff_text_queue', 'select')
union all
select 'vault key made', exists (select 1 from vault.secrets s where s.name = 'staff_texts_cron_key')
union all
select 'key check answers no to a wrong key', public.staff_texts_cron_ok(repeat('x', 40)) = false
union all
select 'runs every 15 minutes', exists (select 1 from cron.job c where c.jobname = 'staff-texts-digest' and c.schedule = '*/15 * * * *');
