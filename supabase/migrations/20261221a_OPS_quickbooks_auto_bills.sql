-- 20261221a_OPS_quickbooks_auto_bills.sql  (Ops DB tbetcegmszzotrwdtqhi)  5.12.141, QuickBooks D5
--
-- Supplier bills by themselves: every 15 minutes (at 7, 22, 37 and 52 past) each site whose
-- QuickBooks "Send by themselves" switch is on (Back Office, QuickBooks, Bills; kept in
-- qbo_site_links.detail.autoBills) asks qbo-bills to send the supplier invoices and credit notes
-- posted since the switch went on that are not in QuickBooks yet (10 of each a run; a refused one
-- again after 2 hours, 6 times at most). Sites with the switch off are never called.
--
-- Same vault key as the Xero runs ('xero_cron_key'). Nothing new to store.
-- Bare, idempotent statements, no transaction block (the SQL editor). ASCII only.

create or replace function public.qbo_auto_bills_post() returns void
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
    where l.connection_id is not null and coalesce(l.detail->>'autoBills', 'false') = 'true'
  loop
    perform net.http_post(
      url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/qbo-bills',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
      body    := jsonb_build_object('locationId', loc.location_id, 'action', 'auto')
    );
  end loop;
end $$;

revoke all on function public.qbo_auto_bills_post() from public, anon, authenticated;

do $$ begin perform cron.unschedule('qbo-auto-bills'); exception when others then null; end $$;
select cron.schedule('qbo-auto-bills', '7,22,37,52 * * * *', $$select public.qbo_auto_bills_post()$$);

-- Check: one row, the job at '7,22,37,52 * * * *'.
select jobname, schedule from cron.job where jobname = 'qbo-auto-bills';
