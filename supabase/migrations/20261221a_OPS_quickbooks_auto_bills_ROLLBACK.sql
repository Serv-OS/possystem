-- Rollback of 20261221a_OPS_quickbooks_auto_bills.sql: stops QuickBooks bills sending by themselves.
do $$ begin perform cron.unschedule('qbo-auto-bills'); exception when others then null; end $$;
drop function if exists public.qbo_auto_bills_post();
