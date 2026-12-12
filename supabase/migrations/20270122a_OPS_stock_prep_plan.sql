-- 20270122a_OPS_stock_prep_plan.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds two tables and three functions. Changes   #
-- #  nothing that exists. Safe to run twice, safe during service.            #
-- ############################################################################
--
-- WHY (the stock forecast flow, spec v3, steps 4 and 5): the prep list looked at today only and at
-- past use, so a new site saw nothing and nobody was told a made item would run out. This gives the
-- next 7 days for every item a site makes in batches, for any venue:
--   need by day      = stock_forecast_plan (the sales forecast x the item mix, through the recipes,
--                      plus what other made items take). Today is scaled down by the sales already taken.
--   days made ahead  = a batch made on Wednesday with 2 days made ahead is ready on Friday
--   keeps for        = the recipe's shelf life, counted from the day it is ready. Never make more
--                      than it keeps for
--   prep days        = the days this site makes it (any day, or picked days). A prep day covers the
--                      need up to the day before the next prep day's batch is ready
--   whole batches    = the recipe's yield. What is on hand, scheduled or planned comes off first
--   a person decides = an amount set by hand for a day replaces the suggestion, sticks, and is kept
--                      with who set it and when. The days after it are worked out again around it
--   runs out         = the day what is on hand now is used up if nothing more is made, and any day
--                      the plan still falls short (it cannot be ready in time, or it will not keep)
-- stock_prep_rules holds the days made ahead and the prep days per site and recipe.
-- stock_prep_plan_changes holds the amounts set by hand. Both are closed: only these functions
-- read or write them. stock_prep_list, the Done ticks and making a batch are not changed.
-- ROLLBACK: 20270122a_OPS_stock_prep_plan_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_forecast_plan(uuid,date,integer)') is null
     or position('v_good' in pg_get_functiondef('public.stock_forecast_plan(uuid,date,integer)'::regprocedure)) = 0 then
    raise exception 'Run 20270120a and 20270121a (stock_forecast_plan) first. Nothing was changed.';
  end if;
  if to_regclass('public.stock_prep_ticks') is null or to_regprocedure('public.stock_qty_to_base(numeric,text,uuid)') is null
     or to_regprocedure('public.stock_co__read_scope(uuid,uuid[])') is null then
    raise exception 'The prep list tables or the stock functions are missing here. Nothing was changed.';
  end if;
end
$guard$;

create table if not exists public.stock_prep_rules (
  location_id     uuid not null references public.locations(id) on delete cascade,
  recipe_id       uuid not null references public.stock_co_recipes(id) on delete cascade,
  org_id          uuid not null,
  lead_days       integer not null default 0 check (lead_days between 0 and 14),
  prep_days       integer[] check (prep_days is null or (cardinality(prep_days) between 1 and 7 and prep_days <@ array[0, 1, 2, 3, 4, 5, 6])),
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_by_name text,
  primary key (location_id, recipe_id)
);
comment on table public.stock_prep_rules is 'How one site preps one made item: days made ahead, and the days of the week it is made (null = any day; 0 = Sunday). Read and written only by the stock_prep_ functions.';
alter table public.stock_prep_rules enable row level security;
revoke all on table public.stock_prep_rules from public, anon, authenticated;

create table if not exists public.stock_prep_plan_changes (
  location_id uuid not null references public.locations(id) on delete cascade,
  recipe_id   uuid not null references public.stock_co_recipes(id) on delete cascade,
  org_id      uuid not null,
  make_day    date not null,
  qty         numeric not null check (qty >= 0),
  set_by      uuid,
  set_by_name text,
  set_at      timestamptz not null default now(),
  primary key (location_id, recipe_id, make_day)
);
comment on table public.stock_prep_plan_changes is 'An amount a person set for one made item on one day (in the item''s base unit): it replaces the suggestion for that day. Read and written only by the stock_prep_ functions.';
alter table public.stock_prep_plan_changes enable row level security;
revoke all on table public.stock_prep_plan_changes from public, anon, authenticated;

create or replace function public.stock_prep_plan(p_loc uuid, p_days integer default 7)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_today date;
  v_n integer := least(greatest(coalesce(p_days, 7), 1), 7);
  v_h constant integer := 14;
  v_fp jsonb;
  v_by jsonb;
  v_share numeric;
  v_rows jsonb := '[]'::jsonb;
  m record;
  v_need numeric[];
  v_fixed numeric[];
  v_chg jsonb;
  v_arrive numeric[];
  v_make numeric[];
  v_sugg numeric[];
  v_short numeric[];
  v_avail numeric;
  v_s numeric;
  v_ro integer;
  v_first integer;
  v_prep boolean;
  v_r integer;
  v_nk integer;
  v_to integer;
  v_sum numeric;
  v_p numeric;
  v_gap numeric;
  v_sg numeric;
  v_mk numeric;
  v_any boolean;
  v_tk record;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  perform public.stock_co__read_scope(v_org, array[p_loc]);
  v_today := public.stock_co__today(p_loc);

  -- the need of every stock item for the next 14 days (the plan shows 7; the rest is the look ahead)
  v_fp := public.stock_forecast_plan(p_loc, v_today, v_h);
  select coalesce(jsonb_object_agg(s ->> 'inventory_item_id', s), '{}'::jsonb) into v_by from jsonb_array_elements(v_fp -> 'stock') s;

  -- today: the part of the day still to come, by the sales already taken against today's forecast
  select greatest(0, 1 - coalesce((select sum(s.net) from sales_day_sums s where s.location_id = p_loc and s.business_day = v_today), 0)
                       / nullif((v_fp -> 'days' -> 0 ->> 'amount')::numeric, 0))
    into v_share;
  v_share := coalesce(v_share, 1);

  for m in
    select r.id as recipe_id, s.site_recipe_id, si.site_item_id as item, r.name, ii.base_unit as unit,
           greatest(coalesce(ii.on_hand, 0), 0) as on_hand, r.yield_qty, r.yield_unit,
           nullif(r.shelf_life_days, 0) as keeps, coalesce(pr.lead_days, 0) as lead, pr.prep_days,
           case when r.yield_qty > 0 then public.stock_qty_to_base(r.yield_qty, r.yield_unit, si.site_item_id) end as batch
      from stock_co_recipe_sites s
      join stock_co_recipes r on r.id = s.recipe_id and r.archived_at is null and r.kind in ('batch', 'prep') and r.output_item_id is not null
      join stock_co_item_sites si on si.item_id = r.output_item_id and si.location_id = p_loc and si.supply_mode = 'batches'
      join inventory_items ii on ii.id = si.site_item_id
      left join stock_prep_rules pr on pr.location_id = p_loc and pr.recipe_id = r.id
     where s.location_id = p_loc and s.on_here
     order by lower(r.name), r.id
     limit 1000
  loop
    select array_agg(round(coalesce((v_by -> m.item::text -> 'direct' ->> g.k::text)::numeric, 0)
                         + coalesce((v_by -> m.item::text -> 'via' ->> g.k::text)::numeric, 0), 4) order by g.k)
      into v_need from generate_series(0, v_h - 1) g(k);
    v_need[1] := round(v_need[1] * v_share, 4);

    -- already decided for a day: the site's fixed prep schedule and batches planned by hand
    select array_agg(
             coalesce((select sum(p.qty) from prep_schedule p
                        where p.location_id = p_loc and p.active and p.output_item_id = m.item
                          and (p.days_of_week is null or extract(dow from v_today + g.k)::integer = any(p.days_of_week))), 0)
           + coalesce((select sum(b.planned_qty) from production_batches b
                        where b.location_id = p_loc and b.output_item_id = m.item and b.status = 'PLANNED' and b.schedule_id is null
                          and coalesce(b.planned_for, b.created_at::date) = v_today + g.k), 0)
             order by g.k)
      into v_fixed from generate_series(0, v_h - 1) g(k);

    select coalesce(jsonb_object_agg((c.make_day - v_today)::text, jsonb_build_object('qty', c.qty, 'by_name', c.set_by_name, 'at', c.set_at)), '{}'::jsonb)
      into v_chg
      from stock_prep_plan_changes c
     where c.location_id = p_loc and c.recipe_id = m.recipe_id and c.make_day >= v_today and c.make_day < v_today + v_h;

    v_any := v_chg <> '{}'::jsonb or exists (select 1 from unnest(v_need) x where x > 0) or exists (select 1 from unnest(v_fixed) x where x > 0);
    continue when not v_any;

    -- when what is on hand now is used up, if nothing more is made
    v_ro := null;
    v_s := m.on_hand;
    for k in 0 .. v_h - 1 loop
      v_s := v_s - v_need[k + 1];
      if v_s < -0.0001 then v_ro := k; exit; end if;
    end loop;

    v_arrive := array_fill(0::numeric, array[v_h + 15]);
    v_make := array_fill(0::numeric, array[v_h]);
    v_sugg := array_fill(0::numeric, array[v_h]);
    v_short := array_fill(0::numeric, array[v_h]);
    v_avail := m.on_hand;
    v_first := null;
    for k in 0 .. v_h - 1 loop
      v_prep := m.prep_days is null or extract(dow from v_today + k)::integer = any(m.prep_days);
      v_r := k + m.lead;
      v_sg := v_fixed[k + 1];
      if v_prep and v_r <= v_h - 1 then
        if v_first is null then v_first := v_r; end if;
        -- this batch covers from the day it is ready to the day before the next prep day's is ready,
        -- and never longer than it keeps
        v_nk := k + 14;
        for j in k + 1 .. k + 14 loop
          if m.prep_days is null or extract(dow from v_today + j)::integer = any(m.prep_days) then v_nk := j; exit; end if;
        end loop;
        v_to := least(v_nk + m.lead - 1, v_h - 1);
        if m.keeps is not null then v_to := least(v_to, v_r + m.keeps - 1); end if;
        v_sum := 0;
        for j in v_r .. v_to loop v_sum := v_sum + v_need[j + 1]; end loop;
        -- what will be on the shelf at the start of the day it is ready
        v_p := v_avail;
        for j in k .. v_r - 1 loop v_p := greatest(0, v_p + v_arrive[j + 1] - v_need[j + 1]); end loop;
        v_gap := v_sum - (v_p + v_arrive[v_r + 1]) - v_fixed[k + 1];
        if v_gap > 0.0001 then
          v_sg := v_fixed[k + 1] + case when m.batch > 0 then ceil(v_gap / m.batch - 0.000001) * m.batch
                                         when lower(coalesce(m.unit, '')) = 'each' then ceil(v_gap - 0.000001)
                                         else round(v_gap, 2) end;
        end if;
      end if;
      v_sugg[k + 1] := v_sg;
      v_mk := case when v_chg ? k::text then (v_chg -> k::text ->> 'qty')::numeric else v_sg end;
      v_make[k + 1] := v_mk;
      v_arrive[k + m.lead + 1] := v_arrive[k + m.lead + 1] + v_mk;
      if v_avail + v_arrive[k + 1] < v_need[k + 1] - 0.0001 then
        v_short[k + 1] := round(v_need[k + 1] - v_avail - v_arrive[k + 1], 4);
      end if;
      v_avail := greatest(0, v_avail + v_arrive[k + 1] - v_need[k + 1]);
    end loop;

    select coalesce(sum(t.qty), 0) as qty,
           coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'qty', t.qty, 'by_name', t.done_by_name, 'at', t.done_at) order by t.done_at, t.id), '[]'::jsonb) as ticks
      into v_tk
      from stock_prep_ticks t
     where t.location_id = p_loc and t.business_day = v_today and t.recipe_id = m.recipe_id;

    v_rows := v_rows || jsonb_build_object(
      'recipe_id', m.recipe_id, 'site_recipe_id', m.site_recipe_id, 'output_item_id', m.item, 'name', m.name, 'unit', m.unit,
      'on_hand', m.on_hand, 'batch', m.batch, 'yield_qty', m.yield_qty, 'yield_unit', m.yield_unit,
      'lead_days', m.lead, 'keeps_days', m.keeps, 'prep_days', to_jsonb(m.prep_days),
      'need', to_jsonb(v_need[1:v_n]), 'make', to_jsonb(v_make[1:v_n]), 'suggested', to_jsonb(v_sugg[1:v_n]),
      'short', to_jsonb(v_short[1:v_n]),
      'changed', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v_chg) e where e.key::integer < v_n),
      'runs_out_k', v_ro, 'runs_out', case when v_ro is not null then v_today + v_ro end,
      'first_ready_k', v_first,
      'late', v_ro is not null and (v_first is null or v_ro < v_first),
      'done_qty', v_tk.qty, 'ticks', v_tk.ticks);
  end loop;

  return jsonb_build_object(
    'business_day', v_today, 'today_share', round(v_share, 3),
    'days', (select coalesce(jsonb_agg(d order by (d ->> 'k')::integer), '[]'::jsonb) from jsonb_array_elements(v_fp -> 'days') d where (d ->> 'k')::integer < v_n),
    'basis', v_fp -> 'basis', 'rows', v_rows);
end
$function$;

create or replace function public.stock_prep_rule_save(p_loc uuid, p_recipe uuid, p_lead_days integer, p_prep_days integer[], p_section text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_g jsonb;
  v_id uuid := public.stock_co__company_id('recipe', p_recipe);
  v_days integer[];
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null or v_id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_g := public.stock_co__guard(v_org, public.stock_co__section(p_section, array['produce', 'inventory']), 'site_facts', array[p_loc]);
  if not exists (select 1 from stock_co_recipes x where x.id = v_id and x.org_id = v_org)
     or not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = v_id and s.location_id = p_loc and s.on_here) then
    raise exception 'That recipe is not on at this site.' using errcode = '55000';
  end if;
  if coalesce(p_lead_days, 0) < 0 or coalesce(p_lead_days, 0) > 14 then
    raise exception 'Days made ahead must be from 0 to 14.' using errcode = '22023';
  end if;
  if p_prep_days is not null and exists (select 1 from unnest(p_prep_days) d where d is null or d < 0 or d > 6) then
    raise exception 'A prep day must be a day of the week.' using errcode = '22023';
  end if;
  select array_agg(distinct d order by d) into v_days from unnest(p_prep_days) d;
  if cardinality(v_days) = 7 then v_days := null; end if;   -- every day = any day
  insert into stock_prep_rules (location_id, recipe_id, org_id, lead_days, prep_days, updated_at, updated_by, updated_by_name)
  values (p_loc, v_id, v_org, coalesce(p_lead_days, 0), v_days, now(), (v_g ->> 'uid')::uuid, v_g ->> 'name')
  on conflict (location_id, recipe_id) do update
     set lead_days = excluded.lead_days, prep_days = excluded.prep_days, updated_at = now(),
         updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name;
  return jsonb_build_object('ok', true, 'recipe_id', v_id, 'lead_days', coalesce(p_lead_days, 0), 'prep_days', to_jsonb(v_days));
end
$function$;

create or replace function public.stock_prep_plan_set(p_loc uuid, p_recipe uuid, p_day date, p_qty numeric, p_section text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_g jsonb;
  v_id uuid := public.stock_co__company_id('recipe', p_recipe);
  v_today date;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null or v_id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_g := public.stock_co__guard(v_org, public.stock_co__section(p_section, array['produce', 'inventory']), 'site_facts', array[p_loc]);
  if not exists (select 1 from stock_co_recipes x where x.id = v_id and x.org_id = v_org)
     or not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = v_id and s.location_id = p_loc and s.on_here) then
    raise exception 'That recipe is not on at this site.' using errcode = '55000';
  end if;
  v_today := public.stock_co__today(p_loc);
  if p_day is null or p_day < v_today or p_day > v_today + 13 then
    raise exception 'That day is not in the plan.' using errcode = '22023';
  end if;
  if p_qty is null then
    -- back to the suggested amount
    delete from stock_prep_plan_changes c where c.location_id = p_loc and c.recipe_id = v_id and c.make_day = p_day;
    return jsonb_build_object('ok', true, 'recipe_id', v_id, 'day', p_day, 'qty', null);
  end if;
  if p_qty < 0 or p_qty > 1000000000 then
    raise exception 'The amount must be 0 or more.' using errcode = '22023';
  end if;
  insert into stock_prep_plan_changes (location_id, recipe_id, org_id, make_day, qty, set_by, set_by_name, set_at)
  values (p_loc, v_id, v_org, p_day, p_qty, (v_g ->> 'uid')::uuid, v_g ->> 'name', now())
  on conflict (location_id, recipe_id, make_day) do update
     set qty = excluded.qty, set_by = excluded.set_by, set_by_name = excluded.set_by_name, set_at = now();
  return jsonb_build_object('ok', true, 'recipe_id', v_id, 'day', p_day, 'qty', p_qty, 'by_name', v_g ->> 'name');
end
$function$;

revoke all on function public.stock_prep_plan(uuid, integer) from public, anon;
revoke all on function public.stock_prep_rule_save(uuid, uuid, integer, integer[], text) from public, anon;
revoke all on function public.stock_prep_plan_set(uuid, uuid, date, numeric, text) from public, anon;
grant execute on function public.stock_prep_plan(uuid, integer) to authenticated;
grant execute on function public.stock_prep_rule_save(uuid, uuid, integer, integer[], text) to authenticated;
grant execute on function public.stock_prep_plan_set(uuid, uuid, date, numeric, text) to authenticated;

notify pgrst, 'reload schema';

select to_regclass('public.stock_prep_rules') is not null and to_regclass('public.stock_prep_plan_changes') is not null as tables_ok,
       to_regprocedure('public.stock_prep_plan(uuid,integer)') is not null
   and to_regprocedure('public.stock_prep_rule_save(uuid,uuid,integer,integer[],text)') is not null
   and to_regprocedure('public.stock_prep_plan_set(uuid,uuid,date,numeric,text)') is not null as functions_ok;
