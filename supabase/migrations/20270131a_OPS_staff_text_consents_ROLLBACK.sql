-- ROLLBACK of 20270131a_OPS_staff_text_consents.sql: takes off the trigger, its function and the table.
-- OPS DB ONLY. Safe to run twice. One paste is one transaction. ASCII only.
-- The table is the proof of who agreed to texts: it is dropped only when it is empty, and kept otherwise.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

drop trigger if exists wf_staff_text_consent_close_trg on public.wf_staff;
drop function if exists public.wf_staff_text_consent_close();

-- The table goes only when it is empty: a saved yes is kept.
do $tbl$
declare n bigint := 0;
begin
  if to_regclass('public.wf_staff_text_consents') is not null then
    execute 'select count(*) from public.wf_staff_text_consents' into n;
    if n = 0 then
      execute 'drop table public.wf_staff_text_consents';
    else
      raise notice 'wf_staff_text_consents holds % choices, so it was kept. Nothing reads it without the new app.', n;
    end if;
  end if;
end
$tbl$;

notify pgrst, 'reload schema';

select not exists (select 1 from pg_trigger where tgname = 'wf_staff_text_consent_close_trg') as rolled_back;
