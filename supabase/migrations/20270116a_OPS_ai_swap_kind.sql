-- 20270116a_OPS_ai_swap_kind.sql  (possystem 5.12.255, AI Manager: the "coming later" agents, Peter 9 Dec 2026)
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270114a FIRST.                                                     #
-- #  Safe to run twice. One transaction. Any time, in service too.            #
-- ############################################################################
-- WHY
--   The Shift manager now asks a manager about shift swaps and claims that have waited an hour:
--   Yes approves the swap (manager-approve swap.decide; the database judge checks every rule again).
-- WHAT THIS CHANGES
--   ai_actions.kind may also be 'swap.decide'. Nothing else.
-- BEFORE THIS RUNS: swap items are not saved (the check refuses them); everything else works.

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.ai_actions') is null then
    raise exception 'Run 20270109a_OPS_ai_actions.sql first. Nothing was changed.';
  end if;
end
$guard$;

alter table public.ai_actions drop constraint if exists ai_actions_kind_check;
alter table public.ai_actions add constraint ai_actions_kind_check
  check (kind in ('timesheet.approve', 'timeoff.decide', 'po.raise', 'note', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip', 'timesheet.clock_out', 'swap.decide'));

commit;

select 'Done: AI items may now ask about shift swaps.' as result;
