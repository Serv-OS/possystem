-- 20270111a_OPS_device_doctor_heal.sql  (possystem 5.12.227, Device doctor self heal, Peter 7 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270110a_OPS_device_doctor.sql FIRST (this stops cleanly if not).   #
-- #  Safe to run twice. One transaction. Any time, in service too: it only    #
-- #  widens two checks. No data is changed, nothing to copy.                  #
-- ############################################################################
--
-- WHY
--   "I think if anywhere the device doctor should be part of the POS under status so it can self
--   heal and you can see that." The Device doctor now fixes a printer that MOVED address by itself,
--   but only when it is sure (its learned hardware address seen in UniFi at exactly one new address,
--   failing at the old one, the new address no other printer's). Everything else still waits for a
--   Yes. Each fix it makes by itself is still written to ai_actions, the audit log, with
--   decided_by_name 'Device doctor (automatic)'.
--
-- WHAT THIS CHANGES
--   1  ai_agent_settings.autonomy may also be 'heal' (the Device doctor's new default: no row means
--      heal). 'suggest' = everything waits for a Yes. 'off' = the doctor does not run.
--      Owners and admins change it in Back Office, AI Assistant, Action items.
--   2  ai_actions.decided_by_kind may also be 'automatic' (the doctor's own fix).
--
-- BEFORE THIS RUNS the functions still work: a self heal cannot write its audit row, so the doctor
-- suggests instead (as 5.12.226), and the Back Office switch answers "needs 20270111a".
--
-- ORDER (either order is safe): run this file, then deploy ai-device-doctor and ai-actions.

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.device_doctor_state') is null or to_regclass('public.device_doctor_printers') is null
     or to_regprocedure('public.ai_device_doctor_cron_ok(text)') is null then
    raise exception 'Run 20270110a_OPS_device_doctor.sql first (the Device doctor). Nothing was changed.';
  end if;
  if to_regclass('public.ai_actions') is null or to_regclass('public.ai_agent_settings') is null then
    raise exception 'Run 20270109a_OPS_ai_actions.sql first (ai_actions). Nothing was changed.';
  end if;
end
$guard$;

-- ── 1. the agent levels ──────────────────────────────────────────────────────
alter table public.ai_agent_settings drop constraint if exists ai_agent_settings_autonomy_check;
alter table public.ai_agent_settings add constraint ai_agent_settings_autonomy_check
  check (autonomy in ('off', 'suggest', 'heal'));

comment on table public.ai_agent_settings is
  '5.12.227: per company, per AI agent: off, suggest (a person decides everything) or heal (Device doctor only, its default when no row: fixes a moved printer by itself when sure; everything else waits for a Yes). Service role only.';

-- ── 2. who decided: the doctor itself ────────────────────────────────────────
alter table public.ai_actions drop constraint if exists ai_actions_decided_by_kind_check;
alter table public.ai_actions add constraint ai_actions_decided_by_kind_check
  check (decided_by_kind is null or decided_by_kind in ('staff_pin', 'office', 'automatic'));

commit;

-- Check (expect the two widened checks)
select conname, pg_get_constraintdef(oid) as rule from pg_constraint
 where conname in ('ai_agent_settings_autonomy_check', 'ai_actions_decided_by_kind_check') order by 1;

-- UNDO (by hand, only if asked): set every 'heal' row to 'suggest' first, then put the two checks
-- back as they were in 20270109a. Rows already written by the doctor ('automatic') must stay: they
-- are the audit log, so the decided_by_kind check would then have to stay widened.
