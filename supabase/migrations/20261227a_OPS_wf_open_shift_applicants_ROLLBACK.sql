-- 20261227a_OPS_wf_open_shift_applicants_ROLLBACK.sql
-- Puts the Ops database back as it was before 20261227a_OPS_wf_open_shift_applicants.sql.
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. One transaction: any error and nothing changes. #
-- #  Deploy the 5.12.173 staff-portal and manager-approve first, then this.   #
-- ############################################################################
--
-- It refuses while any shift has more than one live request (several people waiting on one open
-- shift): the one live request per shift index cannot come back with such rows. Pick or decline in
-- Back Office (Workforce, Rota) first; the refusal says how many shifts.
-- What it puts back: the index wf_swap_requests_one_live and 20261031a's wf_shift_claim and
-- wf_swap_decide, word for word (the live text on 30 Nov 2026). Requests already decided keep their
-- rows (decided_how 'picked_other' stays as history).

begin;

do $guard$
declare
  v_many int;
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This is not the Ops database (tbetcegmszzotrwdtqhi). Nothing was changed.';
  end if;
  if to_regclass('public.wf_swap_requests_one_ask') is null then
    raise exception '20261227a has not run here, so there is nothing to roll back. Nothing was changed.';
  end if;
  select count(*)::int into v_many from (
    select shift_id from public.wf_swap_requests
     where status in ('open', 'pending') and shift_id is not null group by shift_id having count(*) > 1) x;
  if v_many > 0 then
    raise exception '% shift(s) have more than one person waiting. Pick or decline them in Back Office first. Nothing was changed.', v_many;
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

drop index if exists public.wf_swap_requests_one_ask;
drop index if exists public.wf_swap_requests_one_live_swap;
create unique index wf_swap_requests_one_live on public.wf_swap_requests (shift_id)
  where status in ('open', 'pending') and shift_id is not null;

-- A member of staff claims a shift (an open shift, a shift dropped to everyone, or one offered to
-- them). Locks the shift so the first claim wins. Answers { ok, code } or
-- { ok, outcome: 'assigned' | 'pending', request_id, from_staff_id }.
create or replace function public.wf_shift_claim(p_staff_id uuid, p_shift_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  sh public.wf_shifts;
  rq public.wf_swap_requests;
  v_code text;
  v_mode text;
  v_req uuid;
begin
  if p_staff_id is null or p_shift_id is null then
    raise exception using errcode = '22023', message = 'wf_shift_claim needs a staff member and a shift';
  end if;
  select * into sh from public.wf_shifts where id = p_shift_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_published'); end if;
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

-- A manager approves or declines a pending request at p_location_id. Approving checks every rule
-- again under the lock (the rota may have moved since the claim). p_actor: { id, name } of the
-- manager, proven by the edge function (PIN or Back Office login).
create or replace function public.wf_swap_decide(p_location_id uuid, p_request_id uuid, p_decision text, p_actor jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  rq public.wf_swap_requests;
  sh public.wf_shifts;
  v_shift uuid;
  v_code text;
  v_by_id text := nullif(left(coalesce(p_actor ->> 'id', ''), 80), '');
  v_by_name text := coalesce(nullif(left(coalesce(p_actor ->> 'name', ''), 120), ''), 'Manager');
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
  v_code := public._wf_claim_problem(sh.id, rq.to_staff_id, rq.id, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  perform public._wf_assign(sh.id, rq.to_staff_id);
  update public.wf_swap_requests set status = 'approved', decided_at = now(), decided_how = 'manager',
         decided_by_id = v_by_id, decided_by_name = v_by_name, updated_at = now() where id = rq.id;
  return jsonb_build_object('ok', true, 'outcome', 'assigned', 'shift_id', sh.id, 'from_staff_id', sh.staff_id, 'to_staff_id', rq.to_staff_id);
end
$f$;

notify pgrst, 'reload schema';

commit;

-- VISIBLE CHECK. Expected: one_live true, new_indexes 0, claim_back true, decide_back true.
select
  to_regclass('public.wf_swap_requests_one_live') is not null as one_live,
  (select count(*)::int from pg_class where relname in ('wf_swap_requests_one_ask', 'wf_swap_requests_one_live_swap')) as new_indexes,
  position('already_asked' in pg_get_functiondef('public.wf_shift_claim(uuid,uuid)'::regprocedure)) = 0 as claim_back,
  position('picked_other' in pg_get_functiondef('public.wf_swap_decide(uuid,uuid,text,jsonb)'::regprocedure)) = 0 as decide_back;
