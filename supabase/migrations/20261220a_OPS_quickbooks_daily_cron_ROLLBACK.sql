-- Rollback of 20261220a_OPS_quickbooks_daily_cron.sql: stops the QuickBooks morning post.
do $$ begin perform cron.unschedule('qbo-morning-sales'); exception when others then null; end $$;
drop function if exists public.qbo_morning_post();
