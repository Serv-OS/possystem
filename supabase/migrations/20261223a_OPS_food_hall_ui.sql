-- 5.12.330 FOOD HALL screens (Peter approved the mockup, 19 Dec 2026).
-- The hall's ways to order (to the table, collect at the counter), whether closed kitchens show,
-- and each kitchen's short description and food type for its tile. Set in the admin portal
-- (ServOS only, like the rest of the food hall); read by the customer page.
-- Safe to run twice.

alter table public.food_hall_company add column if not exists table_service   boolean not null default true;
alter table public.food_hall_company add column if not exists counter_collect boolean not null default true;
alter table public.food_hall_company add column if not exists show_closed     boolean not null default true;
alter table public.food_hall_venues  add column if not exists tagline text;
alter table public.food_hall_venues  add column if not exists cuisine text;

alter table public.food_hall_company drop constraint if exists food_hall_company_one_way;
alter table public.food_hall_company add constraint food_hall_company_one_way check (table_service or counter_collect);
alter table public.food_hall_venues drop constraint if exists food_hall_venues_text_len;
alter table public.food_hall_venues add constraint food_hall_venues_text_len check (char_length(coalesce(tagline, '')) <= 120 and char_length(coalesce(cuisine, '')) <= 30);

create or replace function public.food_hall_admin_status(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  perform public.food_hall__require_servos();
  return jsonb_build_object(
    'enabled', coalesce((select c.enabled from public.food_hall_company c where c.org_id = p_org), false),
    'hall_location_id', (select c.hall_location_id from public.food_hall_company c where c.org_id = p_org),
    'enabled_at', (select c.enabled_at from public.food_hall_company c where c.org_id = p_org),
    'table_service', coalesce((select c.table_service from public.food_hall_company c where c.org_id = p_org), true),
    'counter_collect', coalesce((select c.counter_collect from public.food_hall_company c where c.org_id = p_org), true),
    'show_closed', coalesce((select c.show_closed from public.food_hall_company c where c.org_id = p_org), true),
    'venues', coalesce((select jsonb_agg(v.location_id order by v.sort, v.added_at) from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'venue_text', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'tagline', v.tagline, 'cuisine', v.cuisine) order by v.sort, v.added_at)
                              from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name)
                         from public.locations l where l.org_id = p_org), '[]'::jsonb));
end
$fn$;

-- The hall's ways to order and each kitchen's tile words. At least one way to order stays on.
-- p_venue_text: [{location_id, tagline, cuisine}] for kitchens already in the hall.
create or replace function public.food_hall_admin_settings(p_org uuid, p_table boolean, p_collect boolean, p_show_closed boolean, p_venue_text jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  e jsonb;
begin
  perform public.food_hall__require_servos();
  if p_org is null or not exists (select 1 from public.organisations o where o.id = p_org) then
    raise exception 'No such company.' using errcode = '22023';
  end if;
  if not (coalesce(p_table, false) or coalesce(p_collect, false)) then
    raise exception 'Keep at least one way to order switched on.' using errcode = '22023';
  end if;
  insert into public.food_hall_company as c (org_id, table_service, counter_collect, show_closed, updated_at)
  values (p_org, coalesce(p_table, false), coalesce(p_collect, false), coalesce(p_show_closed, true), now())
  on conflict (org_id) do update
     set table_service = excluded.table_service, counter_collect = excluded.counter_collect,
         show_closed = excluded.show_closed, updated_at = now();
  if jsonb_typeof(p_venue_text) = 'array' then
    for e in select value from jsonb_array_elements(p_venue_text) loop
      update public.food_hall_venues v
         set tagline = nullif(left(btrim(coalesce(e ->> 'tagline', '')), 120), ''),
             cuisine = nullif(left(btrim(coalesce(e ->> 'cuisine', '')), 30), '')
       where v.org_id = p_org and v.location_id::text = (e ->> 'location_id');
    end loop;
  end if;
  return public.food_hall_admin_status(p_org);
end
$fn$;
revoke all on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) from public, anon;
grant execute on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) to authenticated;

-- The customer page. Only an enabled hall answers; anything else is {hall:false}.
create or replace function public.food_hall_public(p_location_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select coalesce(
    (select jsonb_build_object(
              'hall', true,
              'hall_location_id', c.hall_location_id,
              'table_service', c.table_service,
              'counter_collect', c.counter_collect,
              'show_closed', c.show_closed,
              'venues', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'name', l.name,
                                                                      'tagline', v.tagline, 'cuisine', v.cuisine) order by v.sort)
                                    from public.food_hall_venues v join public.locations l on l.id = v.location_id
                                   where v.org_id = c.org_id), '[]'::jsonb))
       from public.food_hall_company c
      where c.enabled and c.hall_location_id = p_location_id),
    jsonb_build_object('hall', false));
$fn$;
grant execute on function public.food_hall_public(uuid) to anon, authenticated;

-- Each kitchen's tracking key (the same token its own online checkout gets), so the customer can
-- follow every kitchen's part even after the POS takes it off the board. The function below is
-- 20261222a's text with one line added (track_token in each placed order).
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
                 'amount_minor', v_amt - v_gifts[i + 1], 'gift_minor', v_gifts[i + 1], 'total_minor', v_amt,
                 'track_token', v_res ->> 'track_token'));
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

-- Check after running: every row should say true.
select 'ways to order' as what, exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_company' and column_name = 'table_service') as ok
union all select 'kitchen words', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_venues' and column_name = 'tagline')
union all select 'settings function', to_regprocedure('public.food_hall_admin_settings(uuid,boolean,boolean,boolean,jsonb)') is not null
union all select 'tracking key', position('track_token' in (select prosrc from pg_proc where oid = 'public.place_food_hall_order(uuid,text,jsonb,uuid[])'::regprocedure)) > 0;
