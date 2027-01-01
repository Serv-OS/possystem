-- 20270216a_OPS_staff_texts_daily_ROLLBACK.sql  (Ops database)
-- Undoes 20270216a: the 6pm job stops and the waiting list goes. The edge functions then text at once,
-- as before 5.12.357 (a line they cannot write is texted straight away). Lines still waiting are lost,
-- so run this after 6pm on the site's clock. The vault key is left (harmless). Safe to run twice.

begin;
do $cron$
declare
  j record;
begin
  for j in select c.jobid from cron.job c where c.jobname = 'staff-texts-digest' loop
    perform cron.unschedule(j.jobid);
  end loop;
end
$cron$;
drop function if exists public.staff_texts_digest_run();
drop function if exists public.staff_texts_cron_ok(text);
drop table if exists public.wf_staff_text_queue;
commit;
