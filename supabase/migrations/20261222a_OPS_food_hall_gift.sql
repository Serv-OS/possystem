-- 20261222a_OPS_food_hall_gift.sql  (Ops database)  Food halls part 3 (5.12.329): gift cards
--
-- Run AFTER 20261220a and 20261221a. Safe to run twice. Undo: 20261222a_OPS_food_hall_gift_ROLLBACK.sql.
-- 1. food_hall_company.gift_balance_account_id: the hall's "gift account" on Adyen (no payout), where
--    money for gift cards sold at the hall is kept until it is spent.
-- 2. food_hall_payments: a hall basket may be paid by gift card, card, or both. The gift is shared
--    across the counters in proportion; a counter that says no gets its gift part put back on the card
--    (adyen-checkout hall_settle). amount_minor in `placed` stays the CARD part, so captures and
--    refunds are unchanged; gift_minor and total_minor sit beside it.
-- 3. food_hall_gift_transfers: each night, the gift money spent at each counter is moved by Adyen
--    internal transfer from where the card's money is kept to the counter (adyen-capture-sweep).

alter table public.food_hall_company add column if not exists gift_balance_account_id text;

alter table public.food_hall_payments add column if not exists has_card boolean not null default true;
alter table public.food_hall_payments add column if not exists gift_proof_id uuid;
alter table public.food_hall_payments add column if not exists gift_key text;
alter table public.food_hall_payments add column if not exists gift_minor bigint not null default 0;
alter table public.food_hall_payments add column if not exists placed_gift_minor bigint not null default 0;
alter table public.food_hall_payments add column if not exists gift_return_minor bigint not null default 0;
alter table public.food_hall_payments add column if not exists gift_returned boolean not null default false;
create unique index if not exists food_hall_payments_gift_proof on public.food_hall_payments (gift_proof_id) where gift_proof_id is not null;

create table if not exists public.food_hall_gift_transfers (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null,
  business_date          date not null,
  venue_location_id      uuid not null,
  source                 text not null,          -- 'hall_gift' or 'venue:<ops location id>'
  source_balance_account text,
  dest_balance_account   text,
  amount_minor           bigint not null check (amount_minor <> 0),   -- below 0: gift given back on a later night, taken off the next move
  sent_minor             bigint,                 -- fixed once, before the first send
  send_key               text,
  first_sent_at          timestamptz,
  currency               text not null,
  status                 text not null default 'to_send' check (status in ('to_send','sending','sent','failed','carried','netted','check')),
  adyen_transfer_id      text,
  attempts               integer not null default 0,
  last_error             text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (org_id, business_date, venue_location_id, source)
);
-- Safe on a database where an earlier copy of this table exists.
alter table public.food_hall_gift_transfers add column if not exists sent_minor bigint;
alter table public.food_hall_gift_transfers add column if not exists send_key text;
alter table public.food_hall_gift_transfers add column if not exists first_sent_at timestamptz;
alter table public.food_hall_gift_transfers add column if not exists next_try_at timestamptz;
alter table public.food_hall_gift_transfers drop constraint if exists food_hall_gift_transfers_status_check;
alter table public.food_hall_gift_transfers add constraint food_hall_gift_transfers_status_check
  check (status in ('to_send','sending','sent','failed','carried','netted','check'));
alter table public.food_hall_gift_transfers drop constraint if exists food_hall_gift_transfers_amount_minor_check;
alter table public.food_hall_gift_transfers add constraint food_hall_gift_transfers_amount_minor_check check (amount_minor <> 0);

-- A night's moves are worked out once, then locked: the lock and the moves are written in one
-- step, so a later run (which may see a card's history differently) never adds to that night.
create table if not exists public.food_hall_gift_nights (
  org_id        uuid not null,
  business_date date not null,
  rows_made     integer not null default 0,
  note          text,                         -- money a card's history could not explain, for a person
  made_at       timestamptz not null default now(),
  primary key (org_id, business_date)
);
alter table public.food_hall_gift_nights enable row level security;   -- server only (no policies)
revoke all on public.food_hall_gift_nights from anon, authenticated;

create or replace function public.food_hall_gift_record_night(p_org uuid, p_date date, p_currency text, p_rows jsonb, p_note text default null)
returns integer language plpgsql security definer set search_path = 'public' as $fn$
declare
  r   jsonb;
  v_a bigint;
  v_n integer := 0;
begin
  insert into public.food_hall_gift_nights (org_id, business_date, note) values (p_org, p_date, p_note)
    on conflict (org_id, business_date) do nothing;
  if not found then return -1; end if;   -- already worked out
  for r in select value from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_a := coalesce((r->>'amount_minor')::bigint, 0);
    continue when v_a = 0;
    insert into public.food_hall_gift_transfers (org_id, business_date, venue_location_id, source, amount_minor, currency, status)
    values (p_org, p_date, (r->>'venue')::uuid, r->>'source', v_a, upper(coalesce(p_currency, 'GBP')), case when v_a > 0 then 'to_send' else 'carried' end)
    on conflict (org_id, business_date, venue_location_id, source) do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  update public.food_hall_gift_nights set rows_made = v_n where org_id = p_org and business_date = p_date;
  return v_n;
end
$fn$;
revoke all on function public.food_hall_gift_record_night(uuid, date, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.food_hall_gift_record_night(uuid, date, text, jsonb, text) to service_role;

-- A move's amount, fixed ONCE before its first send, in one step: gift given back on earlier
-- nights (same counter, same source) is taken off it, and those rows are used up together.
create or replace function public.food_hall_gift_plan(p_id uuid)
returns bigint language plpgsql security definer set search_path = 'public' as $fn$
declare
  r      public.food_hall_gift_transfers%rowtype;
  c      record;
  v_send bigint;
  v_take bigint;
begin
  select * into r from public.food_hall_gift_transfers t where t.id = p_id for update;
  if r.id is null then return null; end if;
  if r.sent_minor is not null then return r.sent_minor; end if;
  -- A give-back sent as a move of its own: what is left of it goes back as it is.
  if r.amount_minor < 0 then
    update public.food_hall_gift_transfers set sent_minor = r.amount_minor, updated_at = now() where id = p_id;
    return r.amount_minor;
  end if;
  v_send := r.amount_minor;
  for c in select t.id, t.amount_minor from public.food_hall_gift_transfers t
            where t.org_id = r.org_id and t.venue_location_id = r.venue_location_id and t.source = r.source
              and t.status = 'carried' order by t.business_date, t.id for update loop
    exit when v_send <= 0;
    v_take := least(v_send, -c.amount_minor);
    if c.amount_minor + v_take = 0 then
      update public.food_hall_gift_transfers set status = 'netted', last_error = 'taken off move ' || p_id, updated_at = now() where id = c.id;
    else
      update public.food_hall_gift_transfers set amount_minor = c.amount_minor + v_take, updated_at = now() where id = c.id;
    end if;
    v_send := v_send - v_take;
  end loop;
  update public.food_hall_gift_transfers set sent_minor = greatest(v_send, 0), updated_at = now() where id = p_id;
  return greatest(v_send, 0);
end
$fn$;
revoke all on function public.food_hall_gift_plan(uuid) from public, anon, authenticated;
grant execute on function public.food_hall_gift_plan(uuid) to service_role;

comment on table public.food_hall_gift_transfers is 'Food halls part 3 (19 Dec 2026): gift money moved each night to the counter it was spent at. Written by adyen-capture-sweep (service role).';
alter table public.food_hall_gift_transfers enable row level security;
revoke all on table public.food_hall_gift_transfers from public, anon, authenticated;
grant select on table public.food_hall_gift_transfers to authenticated;
grant all on table public.food_hall_gift_transfers to service_role;
drop policy if exists food_hall_gift_transfers_read on public.food_hall_gift_transfers;
create policy food_hall_gift_transfers_read on public.food_hall_gift_transfers as permissive for select to authenticated
  using ((select public.is_super_admin()));

-- Each gift card sale paid into a hall's gift account, written by adyen-checkout BEFORE Adyen is
-- asked (a sale with no row here was not split, so its money is in the hall's main account).
-- net_minor is what reached the gift account (paid less ServOS's card fee); a card from this sale
-- moves net/face of each spend to the counter, so the gift account never pays out more than it got.
create table if not exists public.food_hall_gift_sales (
  purchase_id             text primary key,
  org_id                  uuid not null,
  hall_location_id        uuid not null,
  gift_balance_account_id text not null,
  charged_minor           bigint not null,
  fee_minor               bigint not null,
  net_minor               bigint not null,
  created_at              timestamptz not null default now()
);
alter table public.food_hall_gift_sales enable row level security;
revoke all on table public.food_hall_gift_sales from public, anon, authenticated;
grant all on table public.food_hall_gift_sales to service_role;

-- The admin card: gift account and the last 60 nights of moves.
create or replace function public.food_hall_gift_status(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = 'public' as $fn$
begin
  perform public.food_hall__require_servos();
  return jsonb_build_object(
    'gift_balance_account_id', (select c.gift_balance_account_id from public.food_hall_company c where c.org_id = p_org),
    'transfers', coalesce((select jsonb_agg(to_jsonb(t) - 'org_id' order by t.business_date desc, t.venue_location_id)
                             from (select * from public.food_hall_gift_transfers g where g.org_id = p_org
                                    and g.business_date > current_date - 60 order by g.business_date desc limit 300) t), '[]'::jsonb),
    'to_check', coalesce((select jsonb_agg(jsonb_build_object('business_date', n.business_date, 'note', n.note) order by n.business_date desc)
                            from public.food_hall_gift_nights n where n.org_id = p_org and n.note is not null
                             and n.business_date > current_date - 60), '[]'::jsonb));
end
$fn$;
revoke all on function public.food_hall_gift_status(uuid) from public, anon;
grant execute on function public.food_hall_gift_status(uuid) to authenticated;

-- PART 3 version: card hold, gift card, or both.
create or replace function public.place_food_hall_order(p_hall_location_id uuid, p_hall_ref text, p_orders jsonb, p_proof_ids uuid[])
returns jsonb language plpgsql security definer set search_path = 'public' as $fn$
declare
  v_hall    text := p_hall_location_id::text;
  v_ref     text := btrim(coalesce(p_hall_ref, ''));
  v_org     uuid;
  v_card    public.payment_proofs%rowtype;
  v_gift    public.payment_proofs%rowtype;
  v_pay     public.food_hall_payments%rowtype;
  v_n       integer;
  v_sum     bigint := 0;
  v_card_amt bigint := 0;
  v_gift_amt bigint := 0;
  v_amts    bigint[] := '{}';
  v_gifts   bigint[] := '{}';
  v_left    bigint;
  v_o       jsonb;
  v_loc     uuid;
  v_vref    text;
  v_amt     bigint;
  v_child   uuid;
  v_children uuid[];
  v_res     jsonb;
  v_out     jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_placed  bigint := 0;
  v_placed_gift bigint := 0;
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

  -- Asked again for an order already placed (the answer was lost on the way back): the same answer.
  select * into v_pay from public.food_hall_payments f
   where f.hall_ref = v_ref and f.hall_location_id = p_hall_location_id
     and (f.hall_proof_id = any(coalesce(p_proof_ids, '{}'::uuid[])) or f.gift_proof_id = any(coalesce(p_proof_ids, '{}'::uuid[])));
  if v_pay.id is not null then
    return jsonb_build_object('ok', jsonb_array_length(v_pay.placed) > 0, 'idempotent', true, 'hall_ref', v_ref,
      'reason', case when jsonb_array_length(v_pay.placed) > 0 then null else 'refused' end,
      'message', case when jsonb_array_length(v_pay.placed) > 0 then null else 'None of the counters could take your order. You have not been charged.' end,
      'charged_minor', v_pay.placed_minor, 'gift_minor', v_pay.placed_gift_minor,
      'orders', v_pay.placed, 'refused', v_pay.refused);
  end if;

  -- The card hold (made at the hall, for this hall order) and/or the gift card spend (made at the
  -- hall with check id fh-<hall ref>). Locked, so a repeat waits and then gets the answer above.
  select * into v_card from public.payment_proofs p
   where p.id = any(coalesce(p_proof_ids, '{}'::uuid[])) and p.location_id = v_hall and p.kind = 'preauth'
   order by p.verified_at desc limit 1 for update;
  select * into v_gift from public.payment_proofs p
   where p.id = any(coalesce(p_proof_ids, '{}'::uuid[])) and p.location_id = v_hall and p.kind = 'gift' and p.processor = 'gift'
   order by p.verified_at desc limit 1 for update;
  if v_card.id is null and v_gift.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_paid', 'message', 'We could not confirm your payment. You have not been charged. Please try again.');
  end if;
  if v_card.id is not null and (v_card.used_by_ref is not null or v_card.verified_at < now() - interval '24 hours'
     or not public._public_order_proof_bound(v_hall, v_ref, null, 'preauth', v_card.payment_ref, v_card.meta)) then
    return jsonb_build_object('ok', false, 'reason', 'not_paid', 'message', 'We could not confirm your card. You have not been charged. Please try again.');
  end if;
  if v_gift.id is not null and (v_gift.used_by_ref is not null or v_gift.verified_at < now() - interval '24 hours'
     or split_part(v_gift.payment_ref, ':', 2) <> 'fh-' || v_ref) then
    return jsonb_build_object('ok', false, 'reason', 'not_paid', 'message', 'We could not confirm your gift card. Please try again.');
  end if;
  v_card_amt := coalesce(v_card.amount_minor, 0);
  v_gift_amt := coalesce(v_gift.amount_minor, 0);

  if jsonb_typeof(p_orders) is distinct from 'array' or jsonb_array_length(p_orders) not between 1 and 30 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request', 'message', 'Something went wrong. Please try again.');
  end if;
  v_n := jsonb_array_length(p_orders);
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
    v_amts := v_amts || v_amt;
    v_sum := v_sum + v_amt;
  end loop;
  if v_sum <> v_card_amt + v_gift_amt then
    return jsonb_build_object('ok', false, 'reason', 'amount', 'message', 'The amount paid does not match the order. Please ask a member of staff.');
  end if;

  -- The gift shared in proportion (rounded down), the pennies left over one each to the first
  -- counters with room. Never more than a counter's own total. KEEP IN SYNC with hallGiftShares
  -- in src/lib/foodHall/hallOrder.js (the screen shows the same numbers).
  v_left := v_gift_amt;
  for i in 1 .. v_n loop
    v_gifts := v_gifts || (case when v_sum > 0 then (v_gift_amt * v_amts[i]) / v_sum else 0 end);
    v_left := v_left - v_gifts[i];
  end loop;
  while v_left > 0 loop   -- ends: the gift is never more than the whole basket
    for i in 1 .. v_n loop
      exit when v_left = 0;
      if v_gifts[i] < v_amts[i] then v_gifts[i] := v_gifts[i] + 1; v_left := v_left - 1; end if;
    end loop;
  end loop;

  -- PARTIAL (Peter, 19 Dec 2026): each counter on its own; a no is rolled back alone.
  for i in 0 .. v_n - 1 loop
    v_o := p_orders -> i;
    v_loc := (v_o ->> 'location_id')::uuid;
    v_amt := v_amts[i + 1];
    v_vref := v_ref || '-' || (i + 1)::text;
    v_res := null;
    begin
      -- The venue's own proofs: its card part as 'card' and its gift part as 'gift', so its
      -- check keeps both tenders (and a POS refund knows which part went on which).
      v_children := '{}'::uuid[];
      if v_amt - v_gifts[i + 1] > 0 then
        insert into public.payment_proofs (processor, payment_ref, kind, location_id, amount_minor, currency, verified_at, verified_by, meta)
        values ('food_hall', v_card.payment_ref || ':' || v_loc::text, 'card', v_loc::text, v_amt - v_gifts[i + 1],
                v_card.currency, now(), 'food_hall',
                jsonb_build_object('order_ref', v_vref, 'hall_ref', v_ref, 'hall_location_id', v_hall, 'hall_proof_id', v_card.id))
        returning id into v_child;
        v_children := v_children || v_child;
      end if;
      if v_gifts[i + 1] > 0 then
        insert into public.payment_proofs (processor, payment_ref, kind, location_id, amount_minor, currency, verified_at, verified_by, meta)
        values ('food_hall', v_gift.payment_ref || ':' || v_loc::text, 'gift', v_loc::text, v_gifts[i + 1],
                coalesce(v_gift.currency, v_card.currency), now(), 'food_hall',
                jsonb_build_object('order_ref', v_vref, 'hall_ref', v_ref, 'hall_location_id', v_hall, 'hall_proof_id', v_gift.id))
        returning id into v_child;
        v_children := v_children || v_child;
      end if;
      v_res := public.place_public_order(
                 v_loc,
                 (v_o -> 'order') || jsonb_build_object('ref', v_vref,
                   'customer', coalesce(v_o -> 'order' -> 'customer', '{}'::jsonb)
                               || jsonb_build_object('food_hall_ref', v_ref, 'food_hall_location_id', v_hall)),
                 case when jsonb_typeof(v_o -> 'check') = 'object' then v_o -> 'check' end,
                 v_children);
      if not coalesce((v_res ->> 'ok')::boolean, false) or not coalesce((v_res ->> 'paid')::boolean, false) then
        raise exception 'food hall venue refused' using errcode = 'FH001';
      end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object('location_id', v_loc, 'ref', v_vref,
                 'amount_minor', v_amt - v_gifts[i + 1], 'gift_minor', v_gifts[i + 1], 'total_minor', v_amt));
      v_placed := v_placed + v_amt - v_gifts[i + 1];
      v_placed_gift := v_placed_gift + v_gifts[i + 1];
    exception when others then
      v_refused := v_refused || jsonb_build_array(jsonb_build_object(
        'location_id', v_loc, 'amount_minor', v_amt - v_gifts[i + 1], 'gift_minor', v_gifts[i + 1], 'total_minor', v_amt,
        'reason', coalesce(v_res ->> 'reason', 'venue'),
        'message', coalesce(v_res ->> 'message', 'This counter could not take the order.')));
    end;
  end loop;

  if v_card.id is not null then
    update public.payment_proofs set used_by_ref = v_hall || ':' || v_ref, used_at = now() where id = v_card.id;
  end if;
  if v_gift.id is not null then
    update public.payment_proofs set used_by_ref = v_hall || ':' || v_ref, used_at = now() where id = v_gift.id;
  end if;
  insert into public.food_hall_payments (hall_location_id, hall_ref, hall_proof_id, psp_reference, currency,
                                         authorised_minor, placed_minor, placed, refused, status,
                                         has_card, gift_proof_id, gift_key, gift_minor, placed_gift_minor, gift_return_minor)
  values (p_hall_location_id, v_ref, coalesce(v_card.id, v_gift.id),
          coalesce(v_card.payment_ref, 'gift:' || v_hall || ':' || v_ref), coalesce(v_card.currency, v_gift.currency),
          v_card_amt, v_placed, v_out, v_refused,
          case when v_card.id is null then (case when v_gift_amt - v_placed_gift > 0 then 'to_capture' else 'captured' end)
               when v_placed > 0 then 'to_capture' else 'to_cancel' end,
          v_card.id is not null, v_gift.id, v_gift.payment_ref, v_gift_amt, v_placed_gift, v_gift_amt - v_placed_gift);

  if jsonb_array_length(v_out) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'refused', 'hall_ref', v_ref, 'charged_minor', 0, 'gift_minor', 0,
      'orders', '[]'::jsonb, 'refused', v_refused,
      'message', 'None of the counters could take your order. You have not been charged.');
  end if;
  return jsonb_build_object('ok', true, 'hall_ref', v_ref, 'charged_minor', v_placed, 'gift_minor', v_placed_gift,
                            'orders', v_out, 'refused', v_refused);
end
$fn$;
revoke all on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) from public;
grant execute on function public.place_food_hall_order(uuid, text, jsonb, uuid[]) to anon, authenticated;

-- Check after running: every row should say true.
select 'gift account column' as what, exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_company' and column_name = 'gift_balance_account_id') as ok
union all select 'gift transfers table', to_regclass('public.food_hall_gift_transfers') is not null
union all select 'gift sales table', to_regclass('public.food_hall_gift_sales') is not null
union all select 'gift in hall orders', position('v_gift_amt' in pg_get_functiondef('public.place_food_hall_order(uuid,text,jsonb,uuid[])'::regprocedure)) > 0;
