-- 20261220a_OPS_quickbooks_daily_cron.sql  (Ops DB tbetcegmszzotrwdtqhi)  5.12.138, QuickBooks D2
--
-- The QuickBooks morning post: every hour (at 20 past, after the Xero run at 10 past) each site
-- whose QuickBooks morning post is switched on (qbo_site_links.auto_daily, set on Back Office,
-- QuickBooks, Daily sales) asks qbo-sales to send its last business day that ended at least
-- 4 hours ago. qbo-sales picks the day on the venue's own clock, sends it once (a day already in
-- QuickBooks answers at once), waits up to 16 hours for card fees still on their way, and never
-- sends a day before the site's start date. Sites with the switch off are never called.
--
-- It uses the SAME vault key as the Xero nightly run ('xero_cron_key', the service key both
-- functions accept). Nothing new to store.
--
-- Bare, idempotent statements, no transaction block (the SQL editor). ASCII only.

create or replace function public.qbo_morning_post() returns void
language plpgsql security definer set search_path = public as $$
declare
  loc record;
  key text;
begin
  select decrypted_secret into key from vault.decrypted_secrets where name = 'xero_cron_key' limit 1;
  if key is null then return; end if;
  for loc in
    select l.location_id
    from public.qbo_site_links l
    where l.auto_daily = true and l.connection_id is not null
  loop
    perform net.http_post(
      url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/qbo-sales',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
      body    := jsonb_build_object('locationId', loc.location_id, 'action', 'post', 'auto', true)
    );
  end loop;
end $$;

revoke all on function public.qbo_morning_post() from public, anon, authenticated;

do $$ begin perform cron.unschedule('qbo-morning-sales'); exception when others then null; end $$;
select cron.schedule('qbo-morning-sales', '20 * * * *', $$select public.qbo_morning_post()$$);

-- Check: one row, the job at '20 * * * *'.
select jobname, schedule from cron.job where jobname = 'qbo-morning-sales';
