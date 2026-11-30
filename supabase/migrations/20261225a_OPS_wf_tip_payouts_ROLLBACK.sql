-- 20261225a_OPS_wf_tip_payouts_ROLLBACK.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20261225a. This DELETES every tip payout recorded
-- since: export them first if any were entered.

drop table if exists public.wf_tip_payouts;
drop function if exists public.wf_tip_payout_closed_lock();

-- CHECK. Expected: payouts false.
select to_regclass('public.wf_tip_payouts') is not null as payouts;
