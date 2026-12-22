-- 20270210a_OPS_bamboohr_link_ROLLBACK.sql  (undo 5.12.338, the BambooHR link)
--
-- Stops the timed jobs, takes the triggers off the Workforce tables, removes the functions,
-- the BambooHR keys in the vault and the four bamboohr_ tables (their log and matches go with them).
-- Nothing in BambooHR itself is changed. Safe to run twice. ASCII only.

do $undo$
declare
  j record;
begin
  if to_regclass('cron.job') is not null then
    for j in select c.jobid from cron.job c where c.jobname in ('bamboohr-run', 'bamboohr-nightly') loop
      perform cron.unschedule(j.jobid);
    end loop;
  end if;
end
$undo$;

drop trigger if exists bamboohr_on_change on public.wf_staff;
drop trigger if exists bamboohr_on_change on public.wf_time_off;
drop trigger if exists bamboohr_on_change on public.wf_onboarding;
drop trigger if exists bamboohr_on_change on public.wf_roles;

drop function if exists public.bamboohr__on_change();
drop function if exists public.bamboohr__dirty_staff(uuid);
drop function if exists public.bamboohr_mark(uuid, text[], boolean);
drop function if exists public.bamboohr_cron_run();
drop function if exists public.bamboohr_nightly();
drop function if exists public.bamboohr_cron_ok(text);
drop function if exists public.bamboohr_key_put(uuid, text);
drop function if exists public.bamboohr_key_get(uuid);
drop function if exists public.bamboohr_key_drop(uuid);

delete from vault.secrets s where s.name = 'bamboohr_cron_key' or s.name like 'bamboohr\_key:%';

drop table if exists public.bamboohr_log;
drop table if exists public.bamboohr_sent;
drop table if exists public.bamboohr_people;
drop table if exists public.bamboohr_connections;

select
  (to_regclass('public.bamboohr_connections') is null) as tables_gone,
  (select count(*) from pg_trigger t where t.tgname = 'bamboohr_on_change')::integer as triggers_0,
  (select count(*) from vault.secrets s where s.name like 'bamboohr%')::integer as keys_0;
