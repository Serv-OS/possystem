-- ROLLBACK for 20261219a_OPS_quickbooks_connect.sql
-- Removes the QuickBooks tables. Any connected company is lost (connect again after).
-- Revoke at Intuit first from Back Office (Disconnect) if a real company is connected.
drop table if exists public.qbo_sync_log;
drop table if exists public.qbo_site_links;
drop table if exists public.qbo_connections;
