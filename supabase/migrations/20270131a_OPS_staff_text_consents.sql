-- 20270131a_OPS_staff_text_consents.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. One NEW table, one trigger on wf_staff.        #
-- #  Safe to run twice, safe during service. One paste is one transaction.   #
-- #  Run it before or after the release: until it runs, no box is shown.     #
-- ############################################################################
--
-- WHY (Peter, 16 Dec 2026): US staff can only be texted when they have said yes, and the carriers want proof
-- of it. The staff app at a US venue now has a box, never checked for anyone, "Text me my schedule and shift
-- changes". This table keeps each choice: who, when, which number, and the exact words they saw.
--
-- WHAT
--  1. wf_staff_text_consents: one row per choice, never changed afterwards. The newest row for a person is
--     what counts. Only our own server reads and writes it: no login and no browser can.
--     stopped: they replied STOP to a text, saved by our server when the text company says so.
--  2. A trigger on wf_staff: when a person's mobile changes to a different number, or they leave, a yes is
--     closed with a new row (number_changed, left). The same number typed another way changes nothing.
--     A fault in it never stops a staff record being saved.
--
-- NOTHING ELSE CHANGES: no column, no row, and no text is sent because of this. UK venues never use it.
-- Rollback: 20270131a_OPS_staff_text_consents_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.wf_staff') is null or to_regclass('public.locations') is null then
    raise exception 'wf_staff or locations is missing. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

create table if not exists public.wf_staff_text_consents (
  id          bigint generated always as identity primary key,
  staff_id    uuid not null references public.wf_staff(id) on delete cascade,
  org_id      uuid,
  location_id uuid not null references public.locations(id) on delete cascade,
  phone       text not null,
  consented   boolean not null,
  words       text not null,
  source      text not null check (source in ('staff_app', 'number_changed', 'left', 'stopped')),
  created_at  timestamptz not null default now()
);
comment on table public.wf_staff_text_consents is 'US staff texts: each choice a person made in the staff app, the number, and the exact words they saw. Newest row counts. Server only.';
create index if not exists wf_staff_text_consents_staff on public.wf_staff_text_consents (staff_id, id desc);
create index if not exists wf_staff_text_consents_phone on public.wf_staff_text_consents (location_id, phone, id desc);

alter table public.wf_staff_text_consents enable row level security;
revoke all on table public.wf_staff_text_consents from public, anon, authenticated, service_role;
grant select, insert on table public.wf_staff_text_consents to service_role;

create or replace function public.wf_staff_text_consent_close()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  c public.wf_staff_text_consents%rowtype;
  v_left boolean := new.status = 'leaver' and old.status is distinct from 'leaver';
begin
  if not v_left and right(regexp_replace(coalesce(new.mobile, ''), '\D', '', 'g'), 10)
                  = right(regexp_replace(coalesce(old.mobile, ''), '\D', '', 'g'), 10) then
    return null;
  end if;
  begin
    select * into c from public.wf_staff_text_consents t where t.staff_id = new.id order by t.id desc limit 1;
    if found and c.consented then
      insert into public.wf_staff_text_consents (staff_id, org_id, location_id, phone, consented, words, source)
      values (c.staff_id, c.org_id, c.location_id, c.phone, false, c.words, case when v_left then 'left' else 'number_changed' end);
    end if;
  exception when others then
    raise warning 'wf_staff_text_consent_close: %', sqlerrm;
  end;
  return null;
end
$function$;
revoke all on function public.wf_staff_text_consent_close() from public, anon, authenticated;

drop trigger if exists wf_staff_text_consent_close_trg on public.wf_staff;
create trigger wf_staff_text_consent_close_trg
  after update of mobile, status on public.wf_staff
  for each row when (old.mobile is distinct from new.mobile or old.status is distinct from new.status)
  execute function public.wf_staff_text_consent_close();

notify pgrst, 'reload schema';

select to_regclass('public.wf_staff_text_consents') is not null
       and exists (select 1 from pg_trigger where tgname = 'wf_staff_text_consent_close_trg' and tgrelid = 'public.wf_staff'::regclass)
       and not has_table_privilege('authenticated', 'public.wf_staff_text_consents', 'select') as staff_texts_ready;
