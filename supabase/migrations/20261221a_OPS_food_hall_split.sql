-- 20261221a_OPS_food_hall_split.sql  (Ops database)  Food halls part 2 (5.12.328)
--
-- Run AFTER 20261220a_OPS_food_hall.sql. Safe to run twice.
-- 1. food_hall_payments: one row per hall card payment. The card is only APPROVED (held) at
--    checkout; adyen-checkout hall_settle captures it for the orders the counters took, split to
--    each counter's own Adyen balance account (its card fee to ServOS), or cancels the hold when
--    no counter took the order.
-- 2. place_food_hall_order: PARTIAL. Each counter is tried on its own; the ones that say yes keep
--    their orders, the customer pays only for those.
-- 3. food_hall_refund_claim: a counter refunds at most its own share of a hall payment.
-- Undo: 20261221a_OPS_food_hall_split_ROLLBACK.sql.

create table if not exists public.food_hall_payments (
  id               uuid primary key default gen_random_uuid(),
  hall_location_id uuid not null,
  hall_ref         text not null,
  hall_proof_id    uuid not null unique,
  psp_reference    text not null,
  currency         text,
  authorised_minor bigint not null,
  placed_minor     bigint not null default 0,
  placed           jsonb not null default '[]'::jsonb,
  refused          jsonb not null default '[]'::jsonb,
  refunded         jsonb not null default '{}'::jsonb,
  status           text not null default 'to_capture'
                   check (status in ('to_capture','to_cancel','settling','capture_sent','cancel_sent','captured','cancelled','failed')),
  splits           jsonb,
  attempts         integer not null default 0,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists food_hall_payments_psp on public.food_hall_payments (psp_reference);
create index if not exists food_hall_payments_open on public.food_hall_payments (status, updated_at)
  where status in ('to_capture','to_cancel','settling');
comment on table public.food_hall_payments is 'Food hall part 2 (19 Dec 2026): one row per hall card payment; written by place_food_hall_order, settled by adyen-checkout hall_settle (service role).';
alter table public.food_hall_payments enable row level security;
revoke all on table public.food_hall_payments from public, anon, authenticated;
grant select on table public.food_hall_payments to authenticated;
grant all on table public.food_hall_payments to service_role;
drop policy if exists food_hall_payments_read on public.food_hall_payments;
create policy food_hall_payments_read on public.food_hall_payments as permissive for select to authenticated
  using ((select public.is_super_admin()));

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
  v_refused jsonb := '[]'::jsonb;
  v_placed  bigint := 0;
  v_pay     public.food_hall_payments%rowtype;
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
     and p.location_id = v_hall and p.kind = 'preauth'
   order by p.verified_at desc limit 1
   for update;
  -- Asked again for an order already placed (the answer was lost on the way back): the same answer.
  if v_proof.id is not null and v_proof.used_by_ref = v_hall || ':' || v_ref then
    select * into v_pay from public.food_hall_payments f where f.hall_proof_id = v_proof.id;
    return jsonb_build_object('ok', coalesce(v_pay.placed_minor, 0) > 0, 'idempotent', true, 'hall_ref', v_ref,
      'reason', case when coalesce(v_pay.placed_minor, 0) > 0 then null else 'refused' end,
      'message', case when coalesce(v_pay.placed_minor, 0) > 0 then null else 'None of the counters could take your order. You have not been charged.' end,
      'charged_minor', coalesce(v_pay.placed_minor, 0),
      'orders', coalesce(v_pay.placed, '[]'::jsonb), 'refused', coalesce(v_pay.refused, '[]'::jsonb));
  end if;
  if jsonb_typeof(p_orders) is distinct from 'array' or jsonb_array_length(p_orders) not between 1 and 30 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
  end if;
  v_n := jsonb_array_length(p_orders);
  if v_proof.id is null or v_proof.used_by_ref is not null
     or v_proof.verified_at < now() - interval '24 hours'
     or not public._public_order_proof_bound(v_hall, v_ref, null, 'preauth', v_proof.payment_ref, v_proof.meta) then
    return jsonb_build_object('ok', false, 'reason', 'not_paid', 'message', 'We could not confirm your card. You have not been charged. Please try again.');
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

  -- PARTIAL (Peter, 19 Dec 2026): each counter is tried on its own. A counter that says no
  -- (or fails) is rolled back alone; the others keep their orders, and the card is captured
  -- for exactly the orders placed (adyen-checkout hall_settle). None placed: the hold is cancelled.
  for i in 0 .. v_n - 1 loop
    v_o := p_orders -> i;
    v_loc := (v_o ->> 'location_id')::uuid;
    v_amt := round(public._fence_num(v_o -> 'order' ->> 'total') * 100);
    v_vref := v_ref || '-' || (i + 1)::text;
    v_res := null;
    begin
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
      -- Not counted as paid (an item came off the menu, a price changed) is a no too.
      if not coalesce((v_res ->> 'ok')::boolean, false) or not coalesce((v_res ->> 'paid')::boolean, false) then
        raise exception 'food hall venue refused' using errcode = 'FH001';
      end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object('location_id', v_loc, 'ref', v_vref, 'amount_minor', v_amt));
      v_placed := v_placed + v_amt;
    exception when others then
      v_refused := v_refused || jsonb_build_array(jsonb_build_object(
        'location_id', v_loc, 'amount_minor', v_amt,
        'reason', coalesce(v_res ->> 'reason', 'venue'),
        'message', coalesce(v_res ->> 'message', 'This counter could not take the order.')));
    end;
  end loop;

  update public.payment_proofs set used_by_ref = v_hall || ':' || v_ref, used_at = now() where id = v_proof.id;
  insert into public.food_hall_payments (hall_location_id, hall_ref, hall_proof_id, psp_reference, currency,
                                         authorised_minor, placed_minor, placed, refused, status)
  values (p_hall_location_id, v_ref, v_proof.id, v_proof.payment_ref, v_proof.currency,
          v_proof.amount_minor, v_placed, v_out, v_refused,
          case when v_placed > 0 then 'to_capture' else 'to_cancel' end);

  if v_placed = 0 then
    return jsonb_build_object('ok', false, 'reason', 'refused', 'hall_ref', v_ref, 'charged_minor', 0,
      'orders', '[]'::jsonb, 'refused', v_refused,
      'message', 'None of the counters could take your order. You have not been charged.');
  end if;
  return jsonb_build_object('ok', true, 'hall_ref', v_ref, 'charged_minor', v_placed, 'orders', v_out, 'refused', v_refused);
end
$fn$;


revoke all on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) from public;
grant execute on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) to anon, authenticated;

-- A counter refunding part of a hall payment: at most what it was paid, less what it already
-- refunded. Claimed BEFORE the refund goes to Adyen; adyen-modify gives it back if Adyen refuses.
create or replace function public.food_hall_refund_claim(p_psp text, p_location_id uuid, p_amount_minor bigint)
returns jsonb language plpgsql security definer set search_path = 'public' as $fn$
declare
  v_pay   public.food_hall_payments%rowtype;
  v_share bigint;
  v_done  bigint;
begin
  select * into v_pay from public.food_hall_payments f where f.psp_reference = p_psp for update;
  if v_pay.id is null then return jsonb_build_object('ok', false, 'reason', 'not_hall'); end if;
  select coalesce(sum((e ->> 'amount_minor')::bigint), 0) into v_share
    from jsonb_array_elements(v_pay.placed) e where e ->> 'location_id' = p_location_id::text;
  if v_share = 0 then return jsonb_build_object('ok', false, 'reason', 'other_venue'); end if;
  if v_pay.status not in ('capture_sent', 'captured') then return jsonb_build_object('ok', false, 'reason', 'not_captured'); end if;
  v_done := coalesce((v_pay.refunded ->> p_location_id::text)::bigint, 0);
  if p_amount_minor is null or p_amount_minor <= 0 or v_done + p_amount_minor > v_share then
    return jsonb_build_object('ok', false, 'reason', 'too_much', 'left_minor', greatest(v_share - v_done, 0));
  end if;
  update public.food_hall_payments
     set refunded = refunded || jsonb_build_object(p_location_id::text, v_done + p_amount_minor), updated_at = now()
   where id = v_pay.id;
  return jsonb_build_object('ok', true, 'hall_location_id', v_pay.hall_location_id, 'currency', v_pay.currency,
                            'share_minor', v_share, 'refunded_minor', v_done + p_amount_minor);
end
$fn$;
create or replace function public.food_hall_refund_unclaim(p_psp text, p_location_id uuid, p_amount_minor bigint)
returns void language sql security definer set search_path = 'public' as $fn$
  update public.food_hall_payments
     set refunded = refunded || jsonb_build_object(p_location_id::text,
                      greatest(coalesce((refunded ->> p_location_id::text)::bigint, 0) - p_amount_minor, 0)),
         updated_at = now()
   where psp_reference = p_psp;
$fn$;
revoke all on function public.food_hall_refund_claim(text, uuid, bigint) from public, anon, authenticated;
revoke all on function public.food_hall_refund_unclaim(text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.food_hall_refund_claim(text, uuid, bigint) to service_role;
grant execute on function public.food_hall_refund_unclaim(text, uuid, bigint) to service_role;

-- Check after running: every row should say true.
select 'food_hall_payments' as what, to_regclass('public.food_hall_payments') is not null as ok
union all select 'partial orders', position('v_refused' in pg_get_functiondef('public.place_food_hall_order(uuid,text,jsonb,uuid[])'::regprocedure)) > 0
union all select 'refund cap', to_regprocedure('public.food_hall_refund_claim(text,uuid,bigint)') is not null;
