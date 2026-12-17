-- Undo of 20270204a: one call to every site at ten past the hour, no daily tidy.
create or replace function public.xero_nightly_post()
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  loc record;
  key text;
begin
  select decrypted_secret into key from vault.decrypted_secrets where name = 'xero_cron_key' limit 1;
  if key is null then return; end if;
  for loc in
    select c.location_id
    from public.xero_connections c
    join public.xero_config g on g.location_id = c.location_id
    where g.auto_daily = true
  loop
    perform net.http_post(
      url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/xero-sales',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
      body    := jsonb_build_object('locationId', loc.location_id, 'date', to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD'), 'auto', true)
    );
  end loop;
end
$function$;
revoke all on function public.xero_nightly_post() from public, anon, authenticated;
do $cron$
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('xero-nightly-sales', 'xero-tidy-connections');
  perform cron.schedule('xero-nightly-sales', '10 * * * *', 'select public.xero_nightly_post()');
end
$cron$;
drop function if exists public.xero_tidy_connections();
drop table if exists public.xero_app_watch;
select count(*) = 1 as xero_jobs_undone from cron.job where jobname = 'xero-nightly-sales' and schedule = '10 * * * *';
