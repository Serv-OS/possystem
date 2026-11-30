-- 20261227a_OPS_wf_open_shift_applicants.sql
-- Release 5.12.177, Workforce: several people can ask for one open shift, and a manager picks.
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  One transaction: any error and nothing changes. It refuses a second run. #
-- #  Lock wait 3 s (it gives up, nothing changes).                            #
-- #  Run it BEFORE the 5.12.177 staff-portal and manager-approve are deployed.#
-- ############################################################################
--
-- WHY (Mozz feedback, 30 Nov 2026)
--   At a venue where a manager approves claims, only ONE person could ask for an open shift: the
--   first ask locked it ("Someone has already asked for this shift"). Mozz wants everyone who is
--   interested to be able to ask, to see them in the order they asked with their pay rate, and to
--   pick the one who costs less. The others are told they did not get it.
--
-- WHAT IT CHANGES
--   1. The one live request per shift index (wf_swap_requests_one_live) is split in two:
--        * wf_swap_requests_one_live_swap: still ONE live drop or offer per shift (unchanged rule);
--        * wf_swap_requests_one_ask: ONE waiting ask per PERSON per open shift (a claim), so several
--          people can wait on the same open shift, but nobody twice.
--   2. wf_shift_claim: an OPEN shift (nobody on it) at a venue where a manager approves adds the
--      person to the shift's list (outcome 'pending', and 'place': 1 for the first to ask, 2 for the
--      second ...). Asking twice answers 'already_asked'. Every other case (the venue setting
--      'instant': first come, first served; a shift someone dropped or offered) is the old text,
--      word for word.
--   3. wf_swap_decide: approving (picking) one ask on an open shift puts that person on the shift
--      and declines every other waiting ask on it in the same locked step (decided_how
--      'picked_other'); the answer lists them ('others') so manager-approve texts each one. Approving
--      an ask on a shift that someone has since been put on (in the rota) is refused ('not_offered':
--      "The shift has changed hands since they asked") instead of moving the shift to them.
--      Everything else is the old text, word for word.
--   wf_swap_cancel is not touched: a person withdrawing closes only their own ask.
--
-- WHAT IT NEVER DOES
--   It changes no shift, timesheet, pay figure or staff row, and no existing request.
--
-- ROLLBACK
--   20261227a_OPS_wf_open_shift_applicants_ROLLBACK.sql (the one index and the two old functions
--   back; it refuses while any shift has more than one live request, and names how many).

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This is not the Ops database (tbetcegmszzotrwdtqhi). Nothing was changed.';
  end if;
  if to_regprocedure('public.wf_shift_claim(uuid,uuid)') is null or to_regprocedure('public.wf_swap_decide(uuid,uuid,text,jsonb)') is null then
    raise exception 'Open shifts (20261031a) has not run here. Nothing was changed.';
  end if;
  if to_regclass('public.wf_swap_requests_one_ask') is not null then
    raise exception 'Open shift applicants (20261227a) has run already. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ============================================================================
-- 1. THE INDEXES
-- ============================================================================
-- The old index already holds at most one live request per shift, so both new ones build cleanly.
drop index if exists public.wf_swap_requests_one_live;
create unique index wf_swap_requests_one_live_swap on public.wf_swap_requests (shift_id)
  where status in ('open', 'pending') and shift_id is not null and kind <> 'claim';
create unique index wf_swap_requests_one_ask on public.wf_swap_requests (shift_id, to_staff_id)
  where status = 'pending' and shift_id is not null and kind = 'claim';

comment on column public.wf_swap_requests.decided_how is
  'manager (approved or declined in Back Office or the Manager app), picked_other (a manager picked someone else for the open shift, 20261227a), automatic (the venue setting: straight away), colleague (declined an offer), owner (cancelled by the person who asked), shift_removed (the shift was taken off the rota).';

-- ============================================================================
-- 2. wf_shift_claim: an open shift keeps a list of everyone who asked
-- ============================================================================
create or replace function public.wf_shift_claim(p_staff_id uuid, p_shift_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  sh public.wf_shifts;
  rq public.wf_swap_requests;
  v_code text;
  v_mode text;
  v_req uuid;
  v_place int;
begin
  if p_staff_id is null or p_shift_id is null then
    raise exception using errcode = '22023', message = 'wf_shift_claim needs a staff member and a shift';
  end if;
  select * into sh from public.wf_shifts where id = p_shift_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_published'); end if;

  -- 20261227a: an OPEN shift where a manager approves. Everyone who asks goes on its list, in the
  -- order they asked; the manager picks one (wf_swap_decide). Lock order as before: shift, then person.
  select case when vs.settings -> 'shiftSwaps' ->> 'approval' = 'instant' then 'instant' else 'manager' end
    into v_mode from public.wf_venue_settings vs where vs.location_id = sh.location_id;
  if coalesce(v_mode, 'manager') = 'manager' and sh.staff_id is null then
    perform 1 from public.wf_staff where id = p_staff_id for update;
    if exists (select 1 from public.wf_swap_requests r
                where r.shift_id = sh.id and r.kind = 'claim' and r.status = 'pending' and r.to_staff_id = p_staff_id) then
      return jsonb_build_object('ok', false, 'code', 'already_asked');
    end if;
    v_code := public._wf_claim_problem(sh.id, p_staff_id, null, false);
    if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
    insert into public.wf_swap_requests (location_id, org_id, shift_id, from_staff_id, to_staff_id, kind, status, claimed_at, shift_snapshot)
    values (sh.location_id, sh.org_id, sh.id, null, p_staff_id, 'claim', 'pending', now(), public._wf_shift_snapshot(sh))
    returning id into v_req;
    select count(*)::int into v_place from public.wf_swap_requests r
     where r.shift_id = sh.id and r.kind = 'claim' and r.status = 'pending';
    return jsonb_build_object('ok', true, 'outcome', 'pending', 'request_id', v_req, 'from_staff_id', null, 'shift_id', sh.id, 'place', v_place);
  end if;

  -- Every other case: 20261031a's text, word for word.
  select * into rq from public.wf_swap_requests
   where shift_id = sh.id and status in ('open', 'pending') order by created_at desc limit 1 for update;
  -- The claimer too: two claims by one person on two overlapping shifts must not both pass the
  -- overlap check. Always shift first, then the person (wf_swap_decide takes them in that order).
  perform 1 from public.wf_staff where id = p_staff_id for update;
  v_code := public._wf_claim_problem(sh.id, p_staff_id, rq.id, false);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;

  select case when vs.settings -> 'shiftSwaps' ->> 'approval' = 'instant' then 'instant' else 'manager' end
    into v_mode from public.wf_venue_settings vs where vs.location_id = sh.location_id;
  v_mode := coalesce(v_mode, 'manager');

  if v_mode = 'manager' then
    if rq.id is null then
      insert into public.wf_swap_requests (location_id, org_id, shift_id, from_staff_id, to_staff_id, kind, status, claimed_at, shift_snapshot)
      values (sh.location_id, sh.org_id, sh.id, null, p_staff_id, 'claim', 'pending', now(), public._wf_shift_snapshot(sh))
      returning id into v_req;
    else
      update public.wf_swap_requests set to_staff_id = p_staff_id, status = 'pending', claimed_at = now(), updated_at = now()
       where id = rq.id;
      v_req := rq.id;
    end if;
    return jsonb_build_object('ok', true, 'outcome', 'pending', 'request_id', v_req, 'from_staff_id', sh.staff_id, 'shift_id', sh.id);
  end if;

  perform public._wf_assign(sh.id, p_staff_id);
  if rq.id is null then
    insert into public.wf_swap_requests (location_id, org_id, shift_id, from_staff_id, to_staff_id, kind, status, claimed_at,
                                         decided_at, decided_how, decided_by_name, shift_snapshot)
    values (sh.location_id, sh.org_id, sh.id, null, p_staff_id, 'claim', 'approved', now(), now(), 'automatic',
            'Venue setting: straight away', public._wf_shift_snapshot(sh))
    returning id into v_req;
  else
    update public.wf_swap_requests
       set to_staff_id = p_staff_id, status = 'approved', claimed_at = now(), decided_at = now(),
           decided_how = 'automatic', decided_by_name = 'Venue setting: straight away', updated_at = now()
     where id = rq.id;
    v_req := rq.id;
  end if;
  return jsonb_build_object('ok', true, 'outcome', 'assigned', 'request_id', v_req, 'from_staff_id', sh.staff_id, 'shift_id', sh.id);
end
$f$;

-- ============================================================================
-- 3. wf_swap_decide: picking one ask declines the rest
-- ============================================================================
create or replace function public.wf_swap_decide(p_location_id uuid, p_request_id uuid, p_decision text, p_actor jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  rq public.wf_swap_requests;
  sh public.wf_shifts;
  v_shift uuid;
  v_code text;
  v_by_id text := nullif(left(coalesce(p_actor ->> 'id', ''), 80), '');
  v_by_name text := coalesce(nullif(left(coalesce(p_actor ->> 'name', ''), 120), ''), 'Manager');
  v_others jsonb := '[]'::jsonb;
begin
  if p_decision not in ('approved', 'declined') then
    raise exception using errcode = '22023', message = 'decision must be approved or declined';
  end if;
  -- Lock order as wf_shift_claim: the shift, then the request, then the person (no deadlock).
  select r.shift_id into v_shift from public.wf_swap_requests r where r.id = p_request_id and r.location_id = p_location_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if v_shift is not null then
    select * into sh from public.wf_shifts where id = v_shift for update;
  end if;
  select * into rq from public.wf_swap_requests where id = p_request_id for update;
  if rq.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  if rq.to_staff_id is not null then
    perform 1 from public.wf_staff where id = rq.to_staff_id for update;
  end if;
  if sh.id is null then
    update public.wf_swap_requests set status = 'cancelled', decided_at = now(), decided_how = 'manager',
           decided_by_id = v_by_id, decided_by_name = v_by_name, updated_at = now() where id = rq.id;
    return jsonb_build_object('ok', false, 'code', 'shift_gone');
  end if;
  if p_decision = 'declined' then
    -- A colleague's claim on a DROPPED shift (open to everyone in the position): declining that claim
    -- puts the shift back up for someone else, nobody on the request. The decline itself is in the
    -- audit (manager-approve writes it). A direct swap (an offer to one named colleague) or a claim on
    -- an open shift closes; the open shift itself stays open for others.
    if rq.kind = 'drop' then
      update public.wf_swap_requests set status = 'open', to_staff_id = null, claimed_at = null, updated_at = now() where id = rq.id;
      return jsonb_build_object('ok', true, 'outcome', 'reopened', 'shift_id', sh.id, 'from_staff_id', rq.from_staff_id, 'to_staff_id', rq.to_staff_id);
    end if;
    update public.wf_swap_requests set status = 'declined', decided_at = now(), decided_how = 'manager',
           decided_by_id = v_by_id, decided_by_name = v_by_name, updated_at = now() where id = rq.id;
    return jsonb_build_object('ok', true, 'outcome', 'declined', 'shift_id', sh.id, 'from_staff_id', rq.from_staff_id, 'to_staff_id', rq.to_staff_id);
  end if;
  if rq.kind <> 'claim' and sh.staff_id is distinct from rq.from_staff_id then
    return jsonb_build_object('ok', false, 'code', 'not_offered');
  end if;
  -- 20261227a: an ask on an open shift that someone has since been put on (in the rota) is not moved.
  if rq.kind = 'claim' and sh.staff_id is not null then
    return jsonb_build_object('ok', false, 'code', 'not_offered');
  end if;
  v_code := public._wf_claim_problem(sh.id, rq.to_staff_id, rq.id, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  perform public._wf_assign(sh.id, rq.to_staff_id);
  update public.wf_swap_requests set status = 'approved', decided_at = now(), decided_how = 'manager',
         decided_by_id = v_by_id, decided_by_name = v_by_name, updated_at = now() where id = rq.id;
  -- 20261227a: the manager picked this person. Everyone else who asked for the shift is declined in
  -- the same step, and named in the answer so each one is told.
  if rq.kind = 'claim' then
    with d as (
      update public.wf_swap_requests
         set status = 'declined', decided_at = now(), decided_how = 'picked_other',
             decided_by_id = v_by_id, decided_by_name = v_by_name, updated_at = now()
       where shift_id = sh.id and kind = 'claim' and status = 'pending' and id <> rq.id
      returning id, to_staff_id, claimed_at)
    select coalesce(jsonb_agg(jsonb_build_object('request_id', d.id, 'to_staff_id', d.to_staff_id) order by d.claimed_at), '[]'::jsonb)
      into v_others from d;
  end if;
  return jsonb_build_object('ok', true, 'outcome', 'assigned', 'shift_id', sh.id, 'from_staff_id', sh.staff_id, 'to_staff_id', rq.to_staff_id,
                            'others', v_others);
end
$f$;

-- create or replace keeps each function's grants (service role only, 20261031a). Said again, so a
-- database where they drifted is put right.
do $grants$
declare
  f text;
begin
  foreach f in array array['public.wf_shift_claim(uuid,uuid)', 'public.wf_swap_decide(uuid,uuid,text,jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$grants$;

notify pgrst, 'reload schema';

commit;

-- VISIBLE CHECK. Expected: old_index_gone true, swap_index true, ask_index true, claim_keeps_a_list true,
-- pick_declines_the_rest true, open_to_api false.
select
  to_regclass('public.wf_swap_requests_one_live') is null as old_index_gone,
  to_regclass('public.wf_swap_requests_one_live_swap') is not null as swap_index,
  to_regclass('public.wf_swap_requests_one_ask') is not null as ask_index,
  position('already_asked' in pg_get_functiondef('public.wf_shift_claim(uuid,uuid)'::regprocedure)) > 0 as claim_keeps_a_list,
  position('picked_other' in pg_get_functiondef('public.wf_swap_decide(uuid,uuid,text,jsonb)'::regprocedure)) > 0 as pick_declines_the_rest,
  exists (select 1 from pg_proc p where p.oid in ('public.wf_shift_claim(uuid,uuid)'::regprocedure, 'public.wf_swap_decide(uuid,uuid,text,jsonb)'::regprocedure)
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) as open_to_api;
