-- 20261220a_OPS_food_hall.sql  (Ops database)
--
-- FOOD HALL, RELEASE 1 (19 Dec 2026). Peter: "one food hall will be one company and multiple
-- locations under one roof you can scan the QR code and order from all locations in one place
-- with one payment" and "this will only be able to be turned on from the admin portal on a
-- company level". Plan: Google Doc "Food halls: the plan" v3.
--
--   food_hall_company        the switch, one row per company, written only by ServOS (super admin
--                            with the second sign in step), like msm_company. Not an organisations
--                            column: owners can update organisations.
--   food_hall_venues         the venues in the hall.
--   food_hall_admin_set      ServOS turns it on or off and picks the hall site and its venues.
--   food_hall_admin_status   what the admin card shows.
--   food_hall_public         the customer page: is this site a hall, and its venues. No sign in.
--   place_food_hall_order    ONE card payment made at the hall site becomes one order per venue,
--                            each through the normal place_public_order (same prices, VAT,
--                            checks and kitchens). All or nothing.
--
-- Release 1 money: the whole payment is in the hall site's Adyen account. Release 2 splits it.
-- Safe to run twice. Undo: 20261220a_OPS_food_hall_ROLLBACK.sql.

create table if not exists public.food_hall_company (
  org_id            uuid primary key references public.organisations(id) on delete cascade,
  enabled           boolean not null default false,
  hall_location_id  uuid references public.locations(id) on delete set null,
  enabled_by        uuid,
  enabled_at        timestamptz,
  updated_at        timestamptz not null default now()
);
comment on table public.food_hall_company is 'Food hall (19 Dec 2026): is the company a food hall, and which site is the hall. Written only by public.food_hall_admin_set (ServOS).';

create table if not exists public.food_hall_venues (
  org_id       uuid not null references public.organisations(id) on delete cascade,
  location_id  uuid not null references public.locations(id) on delete cascade,
  sort         integer not null default 0,
  added_by     uuid,
  added_at     timestamptz not null default now(),
  primary key (org_id, location_id)
);
create unique index if not exists food_hall_venues_one_hall on public.food_hall_venues (location_id);
comment on table public.food_hall_venues is 'Food hall (19 Dec 2026): the venues in a company''s hall. Written only by public.food_hall_admin_set.';

do $rls$
declare t text;
begin
  foreach t in array array['food_hall_company', 'food_hall_venues'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I as permissive for select to authenticated using ((select public.is_super_admin()))', t || '_read', t);
  end loop;
end
$rls$;

-- ServOS staff with the second step (same words as the Multi site menu).
create or replace function public.food_hall__require_servos()
returns void language plpgsql stable security definer set search_path = '' as $fn$
declare v_ok boolean := true;
begin
  if auth.uid() is null or public.is_anon_session() or not public.is_super_admin() then
    raise exception 'Only ServOS staff can change this.' using errcode = '42501';
  end if;
  if to_regprocedure('public.second_step_ok()') is not null then
    execute 'select public.second_step_ok()' into v_ok;
  end if;
  if not coalesce(v_ok, false) then
    raise exception 'Your sign in needs its second step first.' using errcode = '42501';
  end if;
end
$fn$;

create or replace function public.food_hall_admin_status(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  perform public.food_hall__require_servos();
  return jsonb_build_object(
    'enabled', coalesce((select c.enabled from public.food_hall_company c where c.org_id = p_org), false),
    'hall_location_id', (select c.hall_location_id from public.food_hall_company c where c.org_id = p_org),
    'enabled_at', (select c.enabled_at from public.food_hall_company c where c.org_id = p_org),
    'venues', coalesce((select jsonb_agg(v.location_id order by v.sort, v.added_at) from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name)
                         from public.locations l where l.org_id = p_org), '[]'::jsonb));
end
$fn$;

-- p_venues in the order the customer sees them. The hall site cannot also be a venue.
create or replace function public.food_hall_admin_set(p_org uuid, p_on boolean, p_hall uuid, p_venues uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  v_venues uuid[] := coalesce(p_venues, '{}'::uuid[]);
  i integer;
begin
  perform public.food_hall__require_servos();
  if p_org is null or not exists (select 1 from public.organisations o where o.id = p_org) then
    raise exception 'No such company.' using errcode = '22023';
  end if;
  if p_hall is not null and not exists (select 1 from public.locations l where l.id = p_hall and l.org_id = p_org) then
    raise exception 'The hall site must be a site of this company.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_venues) u(id) where not exists (select 1 from public.locations l where l.id = u.id and l.org_id = p_org)) then
    raise exception 'Every venue must be a site of this company.' using errcode = '22023';
  end if;
  if p_hall = any(v_venues) then
    raise exception 'The hall site cannot also be one of its venues.' using errcode = '22023';
  end if;
  if (select count(distinct u) from unnest(v_venues) u) <> cardinality(v_venues) then
    raise exception 'A venue is listed twice.' using errcode = '22023';
  end if;
  if coalesce(p_on, false) and (p_hall is null or cardinality(v_venues) < 1) then
    raise exception 'Pick the hall site and at least one venue before switching it on.' using errcode = '22023';
  end if;

  insert into public.food_hall_company as c (org_id, enabled, hall_location_id, enabled_by, enabled_at, updated_at)
  values (p_org, coalesce(p_on, false), p_hall, auth.uid(), case when p_on then now() end, now())
  on conflict (org_id) do update
     set enabled = coalesce(p_on, false),
         hall_location_id = p_hall,
         enabled_by = auth.uid(),
         enabled_at = case when p_on then coalesce(case when c.enabled then c.enabled_at end, now()) else c.enabled_at end,
         updated_at = now();

  delete from public.food_hall_venues v where v.org_id = p_org and not (v.location_id = any(v_venues));
  for i in 1 .. coalesce(cardinality(v_venues), 0) loop
    insert into public.food_hall_venues (org_id, location_id, sort, added_by)
    values (p_org, v_venues[i], i, auth.uid())
    on conflict (org_id, location_id) do update set sort = excluded.sort;
  end loop;
  return public.food_hall_admin_status(p_org);
end
$fn$;

-- The customer page. Only an enabled hall answers; anything else is {hall:false}.
create or replace function public.food_hall_public(p_location_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select coalesce(
    (select jsonb_build_object(
              'hall', true,
              'hall_location_id', c.hall_location_id,
              'venues', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'name', l.name) order by v.sort)
                                    from public.food_hall_venues v join public.locations l on l.id = v.location_id
                                   where v.org_id = c.org_id), '[]'::jsonb))
       from public.food_hall_company c
      where c.enabled and c.hall_location_id = p_location_id),
    jsonb_build_object('hall', false));
$fn$;

-- One card payment at the hall site, one order per venue.
--   p_orders: [{ location_id, order: <the same body place_public_order takes>, check: <optional> }]
--   p_hall_ref: the hall order reference the card payment was made with.
-- Every venue order goes through place_public_order with its own proof for exactly its share,
-- so each venue's basket is priced and checked by the server as today. If any venue says no,
-- nothing is placed and the card proof stays unused.
create or replace function public.place_food_hall_order(p_hall_location_id uuid, p_hall_ref text, p_orders jsonb, p_proof_ids uuid[])
returns jsonb language plpgsql security definer set search_path = 'public' as $fn$
declare
  v_hall    text := p_hall_location_id::text;
  v_ref     text := btrim(coalesce(p_hall_ref, ''));
  v_org     uuid;
  v_proof   public.payment_proofs%rowtype;
  v_n       integer;
  v_sum     bigint := 0;
  v_o       jsonb;
  v_loc     uuid;
  v_vref    text;
  v_amt     bigint;
  v_child   uuid;
  v_res     jsonb;
  v_out     jsonb := '[]'::jsonb;
  v_fail    jsonb;
  i         integer;
begin
  select c.org_id into v_org from public.food_hall_company c
   where c.enabled and c.hall_location_id = p_hall_location_id;
  if v_org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_hall', 'message', 'This food hall is not taking orders right now.');
  end if;
  if v_ref = '' or length(v_ref) > 60 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
  end if;

  -- The card payment: made at the hall, unused, fresh, and for this hall order.
  select * into v_proof from public.payment_proofs p
   where p.id = any(coalesce(p_proof_ids, '{}'::uuid[]))
     and p.location_id = v_hall and p.kind = 'card'
   order by p.verified_at desc limit 1
   for update;
  -- Asked again for an order already placed (the answer was lost on the way back): the same answer.
  if v_proof.id is not null and v_proof.used_by_ref = v_hall || ':' || v_ref then
    return jsonb_build_object('ok', true, 'idempotent', true, 'hall_ref', v_ref,
      'orders', coalesce((select jsonb_agg(jsonb_build_object('location_id', q.location_id, 'ref', q.ref) order by q.ref)
                            from public.order_queue q
                           where q.customer ->> 'food_hall_ref' = v_ref
                             and q.customer ->> 'food_hall_location_id' = v_hall), '[]'::jsonb));
  end if;
  if jsonb_typeof(p_orders) is distinct from 'array' or jsonb_array_length(p_orders) not between 1 and 30 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
  end if;
  v_n := jsonb_array_length(p_orders);
  if v_proof.id is null or v_proof.used_by_ref is not null
     or v_proof.verified_at < now() - interval '24 hours'
     or not public._public_order_proof_bound(v_hall, v_ref, null, 'card', v_proof.payment_ref, v_proof.meta) then
    return jsonb_build_object('ok', false, 'reason', 'not_paid', 'message', 'We could not confirm your payment. You have not been charged twice. Please ask a member of staff.');
  end if;

  -- Each venue is in this hall, once, and its share adds up to the card payment.
  for i in 0 .. v_n - 1 loop
    v_o := p_orders -> i;
    v_loc := nullif(v_o ->> 'location_id', '')::uuid;
    if v_loc is null or not exists (select 1 from public.food_hall_venues v where v.org_id = v_org and v.location_id = v_loc) then
      return jsonb_build_object('ok', false, 'reason', 'venue', 'message', 'One of the counters is not part of this food hall. Please refresh and try again.');
    end if;
    if (select count(*) from jsonb_array_elements(p_orders) e where e ->> 'location_id' = v_loc::text) > 1 then
      return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
    end if;
    v_amt := round(public._fence_num(v_o -> 'order' ->> 'total') * 100);
    if v_amt is null or v_amt <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
    end if;
    v_sum := v_sum + v_amt;
  end loop;
  if v_sum <> v_proof.amount_minor then
    return jsonb_build_object('ok', false, 'reason', 'amount', 'message', 'The amount paid does not match the order. Please ask a member of staff.');
  end if;

  begin
    for i in 0 .. v_n - 1 loop
      v_o := p_orders -> i;
      v_loc := (v_o ->> 'location_id')::uuid;
      v_amt := round(public._fence_num(v_o -> 'order' ->> 'total') * 100);
      v_vref := v_ref || '-' || (i + 1)::text;
      insert into public.payment_proofs (processor, payment_ref, kind, location_id, amount_minor, currency, verified_at, verified_by, meta)
      values ('food_hall', v_proof.payment_ref || ':' || v_loc::text, 'card', v_loc::text, v_amt, v_proof.currency, now(), 'food_hall',
              jsonb_build_object('order_ref', v_vref, 'hall_ref', v_ref, 'hall_location_id', v_hall, 'hall_proof_id', v_proof.id))
      returning id into v_child;
      v_res := public.place_public_order(
                 v_loc,
                 (v_o -> 'order') || jsonb_build_object('ref', v_vref,
                   'customer', coalesce(v_o -> 'order' -> 'customer', '{}'::jsonb)
                               || jsonb_build_object('food_hall_ref', v_ref, 'food_hall_location_id', v_hall)),
                 case when jsonb_typeof(v_o -> 'check') = 'object' then v_o -> 'check' end,
                 array[v_child]);
      -- A venue order the server does not count as paid (an item came off the menu, a price
      -- changed) is a refusal too: the customer paid for all of it, so all or nothing.
      if not coalesce((v_res ->> 'ok')::boolean, false) or not coalesce((v_res ->> 'paid')::boolean, false) then
        v_fail := jsonb_build_object('ok', false, 'reason', coalesce(v_res ->> 'reason', 'venue'),
                                     'location_id', v_loc,
                                     'message', coalesce(v_res ->> 'message', 'One of the counters could not take the order. Please refresh the menus and try again.'));
        raise exception 'food hall venue refused' using errcode = 'FH001';
      end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object('location_id', v_loc, 'ref', v_vref, 'result', v_res));
    end loop;
    update public.payment_proofs set used_by_ref = v_hall || ':' || v_ref, used_at = now() where id = v_proof.id;
  exception when sqlstate 'FH001' then
    return v_fail;
  end;

  return jsonb_build_object('ok', true, 'hall_ref', v_ref, 'orders', v_out);
end
$fn$;

revoke all on function public.food_hall__require_servos() from public, anon, authenticated;
revoke all on function public.food_hall_admin_status(uuid) from public, anon;
revoke all on function public.food_hall_admin_set(uuid, boolean, uuid, uuid[]) from public, anon;
grant execute on function public.food_hall_admin_status(uuid) to authenticated;
grant execute on function public.food_hall_admin_set(uuid, boolean, uuid, uuid[]) to authenticated;
grant execute on function public.food_hall_public(uuid) to anon, authenticated;
revoke all on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) from public;
grant execute on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) to anon, authenticated;

-- Check after running: every row should say true.
select 'tables' as what, to_regclass('public.food_hall_company') is not null and to_regclass('public.food_hall_venues') is not null as ok
union all select 'place_food_hall_order', to_regprocedure('public.place_food_hall_order(uuid,text,jsonb,uuid[])') is not null
union all select 'switch off everywhere', not exists (select 1 from public.food_hall_company where enabled);
