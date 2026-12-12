-- 20270124a_OPS_stock_prep_runouts.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Splits two functions into a guard and a body,  #
-- #  and adds one function for the AI Stock agent. No table, no data.        #
-- #  Safe to run twice, safe during service.                                 #
-- ############################################################################
--
-- WHY (the stock forecast flow, step 4: run out warnings on the manager's To do list): the AI Stock
-- agent runs on the server every 15 minutes with no person signed in. stock_forecast_plan and
-- stock_prep_plan both begin by checking the signed in person, so the agent could not read them.
--   stock_forecast_plan_core, stock_prep_plan_core   the two bodies, word for word, without the
--       check. Closed: no browser role may call them.
--   stock_forecast_plan, stock_prep_plan             the same names, arguments and answers as today:
--       the same check first, then the body. A screen sees no difference.
--   stock_prep_runouts(sites)                        for the AI Stock agent only (the service role,
--       checked inside as well as by grant): per site, the made items whose stock on hand runs out
--       today or tomorrow, or that the plan is short of today or tomorrow. It reads; it writes
--       nothing.
-- ROLLBACK: 20270124a_OPS_stock_prep_runouts_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_prep_plan(uuid,integer,date)') is null or to_regprocedure('public.stock_forecast_plan(uuid,date,integer)') is null then
    raise exception 'Run 20270120a to 20270123a (the forecast plan and the prep plan) first. Nothing was changed.';
  end if;
end
$guard$;

create or replace function public.stock_forecast_plan_core(p_loc uuid, p_from date default null, p_days integer default 7)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_today date;
  v_from date;
  v_n integer := least(greatest(coalesce(p_days, 7), 1), 14);
  v_win constant integer := 56;
  v_own integer;
  v_seed boolean;
  v_w numeric;
  v_floor numeric;
  v_good date[];
  v_days jsonb;
  v_qty jsonb;
  v_unit jsonb;
  v_direct jsonb;
  v_coef jsonb;
  v_via jsonb;
  v_menu jsonb;
  v_stock jsonb;
  v_norec jsonb;
begin
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_today := public.stock_co__today(p_loc);
  v_from := coalesce(p_from, v_today);

  -- a day with almost no sales (a test sale before opening, a closed day with one stray sale) is
  -- not a trading day and is not learned from: under 5% of a normal day here. A normal day = the
  -- saved forecast of the 28 days from the first day asked for, else the site's own average day.
  select 0.05 * coalesce(
           (select avg(f.amount) from wf_sales_forecast f
             where f.location_id = p_loc and f.forecast_date >= v_from and f.forecast_date < v_from + 28 and f.amount > 0),
           (select avg(h.net) from (select sum(s.net) as net from sales_day_sums s
                                     where s.location_id = p_loc and s.business_day >= v_today - v_win and s.business_day < v_today
                                     group by s.business_day having sum(s.net) > 0) h),
           0)
    into v_floor;
  select coalesce(array_agg(h.business_day), '{}'::date[]) into v_good
    from (select s.business_day from sales_day_sums s
           where s.location_id = p_loc and s.business_day >= v_today - v_win and s.business_day < v_today
           group by s.business_day having sum(s.net) > 0 and sum(s.net) >= v_floor) h;

  -- the days, each with its sales forecast: the saved one, else the usual sales of that weekday
  with hist as (
    select s.business_day, sum(s.net) as net from sales_day_sums s
     where s.location_id = p_loc and s.business_day = any(v_good)
     group by 1
  ), usual as (
    select extract(dow from h.business_day)::integer as dow, avg(h.net) as net from hist h group by 1
  ), d as (
    select k, v_from + k as day, extract(dow from v_from + k)::integer as dow from generate_series(0, v_n - 1) k
  )
  select (select count(*) from hist),
         jsonb_agg(jsonb_build_object('k', d.k, 'day', d.day, 'dow', d.dow,
                                      'amount', coalesce(f.amount, round(u.net, 2), 0),
                                      'source', case when f.amount is not null then 'saved' when u.net is not null then 'usual' else 'none' end)
                   order by d.k)
    into v_own, v_days
    from d
    left join wf_sales_forecast f on f.location_id = p_loc and f.forecast_date = d.day
    left join usual u on u.dow = d.dow;

  v_seed := exists (select 1 from stock_forecast_seed s where s.location_id = p_loc);
  v_w := case when not v_seed then 1 when coalesce(v_own, 0) = 0 then 0 else least(v_own, 28) / 28.0 end;

  -- items by day: the mix of each weekday (own, blended with the seed while the site is new) x the forecast
  with sdow as (
    select extract(dow from s.business_day)::integer as dow, sum(s.net) as net from sales_day_sums s
     where s.location_id = p_loc and s.business_day = any(v_good)
     group by 1 having sum(s.net) > 0
  ), own as (
    select s.menu_item_id as mid, public.stock_norm_order_type(s.order_type) as ot,
           extract(dow from s.business_day)::integer as dow, sum(s.qty) as q
      from sales_day_sums s
     where s.location_id = p_loc and s.business_day = any(v_good) and s.menu_item_id is not null
       -- only what is on the menu now: an open price line or a gift card is not an item to plan for
       and exists (select 1 from menu_items mi where mi.id = s.menu_item_id and mi.location_id = p_loc::text)
     group by 1, 2, 3 having sum(s.qty) > 0
  ), own_rate as (
    select o.mid, o.ot, o.dow, o.q / sd.net * 1000 as r from own o join sdow sd on sd.dow = o.dow
  ), seed as (
    select s.menu_item_id as mid, 'dine-in'::text as ot, s.per_1000 as r from stock_forecast_seed s
     where s.location_id = p_loc
       and exists (select 1 from menu_items mi where mi.id = s.menu_item_id and mi.location_id = p_loc::text)
  ), keys as (
    select o.mid, o.ot from own_rate o union select s.mid, s.ot from seed s
  ), d as (
    select x.k, x.dow, x.amount from jsonb_to_recordset(v_days) as x(k integer, dow integer, amount numeric)
  ), q as (
    select d.k, kx.mid, kx.ot,
           round((case when se.r is null then coalesce(orr.r, 0)
                       else v_w * coalesce(orr.r, 0) + (1 - v_w) * se.r end) * d.amount / 1000, 3) as q
      from d
     cross join keys kx
      left join own_rate orr on orr.mid = kx.mid and orr.ot = kx.ot and orr.dow = d.dow
      left join seed se on se.mid = kx.mid and se.ot = kx.ot
  )
  select coalesce(jsonb_agg(jsonb_build_object('k', q.k, 'mid', q.mid, 'ot', q.ot, 'q', q.q)), '[]'::jsonb)
    into v_qty from q where q.q > 0;

  -- what one of each item takes, through the venue's own recipes (the function a real sale uses)
  with kk as (
    select distinct x.mid, x.ot from jsonb_to_recordset(v_qty) as x(mid text, ot text)
  ), ots as (
    select distinct kk.ot from kk
  )
  select coalesce(jsonb_agg(jsonb_build_object('mid', e.menu_item_id, 'ot', o.ot, 'item', e.inventory_item_id, 'u', e.unit_qty_base)), '[]'::jsonb)
    into v_unit
    from ots o
   cross join lateral public.stock_explode_lines(
           p_loc, (select jsonb_agg(jsonb_build_object('itemId', kk.mid, 'qty', 1)) from kk where kk.ot = o.ot), o.ot, 'qty') e
   where e.inventory_item_id is not null and e.unit_qty_base > 0;

  -- stock needed by day, straight from the items sold
  select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'item', z.item, 'q', z.q)), '[]'::jsonb)
    into v_direct
    from (select q.k, u.item, sum(q.q * u.u) as q
            from jsonb_to_recordset(v_qty) as q(k integer, mid text, ot text, q numeric)
            join jsonb_to_recordset(v_unit) as u(mid text, ot text, item uuid, u numeric) on u.mid = q.mid and u.ot = q.ot
           group by 1, 2) z;

  -- what one unit of each made item (made in batches here) takes, at any depth
  with made as (
    select si.site_item_id as item
      from stock_co_item_sites si
      join inventory_items ii on ii.id = si.site_item_id and ii.location_id = p_loc and ii.archived_at is null
     where si.location_id = p_loc and si.supply_mode = 'batches'
       and exists (select 1 from recipes r where r.location_id = p_loc and r.output_item_id = si.site_item_id and r.archived_at is null)
     order by si.site_item_id
     limit 500
  ), base as (
    select m.item as made, z.inventory_item_id as comp, sum(z.qty_base) as c
      from made m
     cross join lateral public._stock_explode_made(p_loc, m.item, 1, null, '{}'::uuid[]) z
     where z.inventory_item_id is not null and z.inventory_item_id <> m.item and z.qty_base > 0
     group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object('made', b.made, 'comp', b.comp, 'c', b.c)), '[]'::jsonb) into v_coef from base b;

  with recursive base as (
    select x.made, x.comp, x.c from jsonb_to_recordset(v_coef) as x(made uuid, comp uuid, c numeric)
  ), cl(made, comp, c, depth) as (
    select b.made, b.comp, b.c, 1 from base b
    union all
    select cl.made, b.comp, cl.c * b.c, cl.depth + 1 from cl join base b on b.made = cl.comp where cl.depth < 5
  )
  select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'item', z.item, 'q', z.q)), '[]'::jsonb)
    into v_via
    from (select dn.k, cl.comp as item, sum(dn.q * cl.c) as q
            from jsonb_to_recordset(v_direct) as dn(k integer, item uuid, q numeric)
            join cl on cl.made = dn.item
           group by 1, 2) z;

  -- the answer: items sold
  select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', t.mid, 'name', t.name, 'has_recipe', t.has_recipe, 'total', t.total, 'by_day', t.by_day)
                            order by t.total desc, t.name, t.mid), '[]'::jsonb)
    into v_menu
    from (select a.mid, coalesce(mi.name, a.mid) as name, round(sum(a.q), 2) as total,
                 jsonb_object_agg(a.k::text, round(a.q, 2)) as by_day,
                 exists (select 1 from jsonb_to_recordset(v_unit) as u(mid text) where u.mid = a.mid) as has_recipe
            from (select q.k, q.mid, sum(q.q) as q from jsonb_to_recordset(v_qty) as q(k integer, mid text, q numeric) group by 1, 2) a
            left join menu_items mi on mi.id = a.mid and mi.location_id = p_loc::text
           group by a.mid, mi.name
           order by sum(a.q) desc
           limit 500) t;

  -- the answer: stock
  select coalesce(jsonb_agg(jsonb_build_object(
           'inventory_item_id', i.id, 'name', i.name, 'unit', i.base_unit, 'category', i.category, 'on_hand', i.on_hand,
           'made', coalesce(si.supply_mode, '') in ('batches', 'to_order'), 'how', si.supply_mode,
           'count_pack', (select jsonb_build_object('name', p.name, 'qty_in_base', p.qty_in_base)
                            from stock_co_packs p where p.item_id = i.company_ref and p.is_count_default and p.archived_at is null
                           order by p.id limit 1),
           'direct', t.direct, 'via', t.via, 'total', t.total)
           order by (coalesce(si.supply_mode, '') in ('batches', 'to_order')) desc, lower(i.name), i.id), '[]'::jsonb)
    into v_stock
    from (select x.item,
                 jsonb_object_agg(x.k::text, round(x.dq, 4)) filter (where x.dq > 0) as direct,
                 jsonb_object_agg(x.k::text, round(x.vq, 4)) filter (where x.vq > 0) as via,
                 round(sum(x.dq + x.vq), 4) as total
            from (select coalesce(a.k, b.k) as k, coalesce(a.item, b.item) as item, coalesce(a.q, 0) as dq, coalesce(b.q, 0) as vq
                    from jsonb_to_recordset(v_direct) as a(k integer, item uuid, q numeric)
                    full join jsonb_to_recordset(v_via) as b(k integer, item uuid, q numeric) on b.k = a.k and b.item = a.item) x
           group by x.item
           limit 2000) t
    join inventory_items i on i.id = t.item and i.location_id = p_loc
    left join stock_co_item_sites si on si.site_item_id = i.id and si.location_id = p_loc;

  -- items forecast to sell that no recipe takes any stock for (the most sold first)
  select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', m ->> 'menu_item_id', 'name', m ->> 'name', 'total', (m ->> 'total')::numeric)), '[]'::jsonb)
    into v_norec
    from (select m from jsonb_array_elements(v_menu) m where not (m ->> 'has_recipe')::boolean limit 20) z;

  return jsonb_build_object(
    'location_id', p_loc, 'today', v_today, 'from', v_from, 'days', v_days,
    'basis', jsonb_build_object('own_days', coalesce(v_own, 0), 'window_days', v_win, 'seed', v_seed, 'own_weight', round(v_w, 3), 'add_ons', false, 'quiet_day_floor', round(v_floor, 2)),
    'menu', v_menu, 'stock', v_stock, 'no_recipe', v_norec);
end
$function$;

create or replace function public.stock_prep_plan_core(p_loc uuid, p_days integer default 7, p_from date default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_today date;
  v_from date;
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
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_today := public.stock_co__today(p_loc);
  -- the first day of the plan: today, or a later day to look ahead (a site that has not opened yet)
  v_from := coalesce(p_from, v_today);
  if v_from < v_today or v_from > v_today + 400 then
    raise exception 'The plan starts today or on a later day.' using errcode = '22023';
  end if;

  -- the need of every stock item for the next 14 days (the plan shows 7; the rest is the look ahead)
  v_fp := public.stock_forecast_plan_core(p_loc, v_from, v_h);
  select coalesce(jsonb_object_agg(s ->> 'inventory_item_id', s), '{}'::jsonb) into v_by from jsonb_array_elements(v_fp -> 'stock') s;

  -- today: the part of the day still to come, by the sales already taken against today's forecast
  select greatest(0, 1 - coalesce((select sum(s.net) from sales_day_sums s where s.location_id = p_loc and s.business_day = v_today), 0)
                       / nullif((v_fp -> 'days' -> 0 ->> 'amount')::numeric, 0))
    into v_share;
  v_share := case when v_from = v_today then coalesce(v_share, 1) else 1 end;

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
                          and (p.days_of_week is null or extract(dow from v_from + g.k)::integer = any(p.days_of_week))), 0)
           + coalesce((select sum(b.planned_qty) from production_batches b
                        where b.location_id = p_loc and b.output_item_id = m.item and b.status = 'PLANNED' and b.schedule_id is null
                          and coalesce(b.planned_for, b.created_at::date) = v_from + g.k), 0)
             order by g.k)
      into v_fixed from generate_series(0, v_h - 1) g(k);

    select coalesce(jsonb_object_agg((c.make_day - v_from)::text, jsonb_build_object('qty', c.qty, 'by_name', c.set_by_name, 'at', c.set_at)), '{}'::jsonb)
      into v_chg
      from stock_prep_plan_changes c
     where c.location_id = p_loc and c.recipe_id = m.recipe_id and c.make_day >= v_from and c.make_day < v_from + v_h;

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
      v_prep := m.prep_days is null or extract(dow from v_from + k)::integer = any(m.prep_days);
      v_r := k + m.lead;
      v_sg := v_fixed[k + 1];
      if v_prep and v_r <= v_h - 1 then
        if v_first is null then v_first := v_r; end if;
        -- this batch covers from the day it is ready to the day before the next prep day's is ready,
        -- and never longer than it keeps
        v_nk := k + 14;
        for j in k + 1 .. k + 14 loop
          if m.prep_days is null or extract(dow from v_from + j)::integer = any(m.prep_days) then v_nk := j; exit; end if;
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
     where t.location_id = p_loc and t.business_day = v_today and v_from = v_today and t.recipe_id = m.recipe_id;

    v_rows := v_rows || jsonb_build_object(
      'recipe_id', m.recipe_id, 'site_recipe_id', m.site_recipe_id, 'output_item_id', m.item, 'name', m.name, 'unit', m.unit,
      'on_hand', m.on_hand, 'batch', m.batch, 'yield_qty', m.yield_qty, 'yield_unit', m.yield_unit,
      'lead_days', m.lead, 'keeps_days', m.keeps, 'prep_days', to_jsonb(m.prep_days),
      'need', to_jsonb(v_need[1:v_n]), 'make', to_jsonb(v_make[1:v_n]), 'suggested', to_jsonb(v_sugg[1:v_n]),
      'short', to_jsonb(v_short[1:v_n]),
      'changed', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v_chg) e where e.key::integer < v_n),
      'runs_out_k', v_ro, 'runs_out', case when v_ro is not null then v_from + v_ro end,
      'first_ready_k', v_first,
      'late', v_ro is not null and (v_first is null or v_ro < v_first),
      'done_qty', v_tk.qty, 'ticks', v_tk.ticks);
  end loop;

  return jsonb_build_object(
    'business_day', v_today, 'from', v_from, 'ahead', v_from - v_today, 'today_share', round(v_share, 3),
    'days', (select coalesce(jsonb_agg(d order by (d ->> 'k')::integer), '[]'::jsonb) from jsonb_array_elements(v_fp -> 'days') d where (d ->> 'k')::integer < v_n),
    'basis', v_fp -> 'basis', 'rows', v_rows);
end
$function$;

create or replace function public.stock_forecast_plan(p_loc uuid, p_from date default null, p_days integer default 7)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
begin
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  perform public.stock_co__guard(v_org, null, 'read', array[p_loc]);
  return public.stock_forecast_plan_core(p_loc, p_from, p_days);
end
$function$;

create or replace function public.stock_prep_plan(p_loc uuid, p_days integer default 7, p_from date default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  perform public.stock_co__read_scope(v_org, array[p_loc]);
  return public.stock_prep_plan_core(p_loc, p_days, p_from);
end
$function$;

create or replace function public.stock_prep_runouts(p_locs uuid[])
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_out jsonb := '{}'::jsonb;
  v_loc uuid;
  v_plan jsonb;
  v_rows jsonb;
begin
  -- the server only (the AI Stock agent, on its timer): never a browser, never a signed in person
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  for v_loc in select distinct x from unnest(coalesce(p_locs, '{}'::uuid[])) x where x is not null limit 500
  loop
    -- a site that makes nothing in batches has no prep plan: skip the work
    continue when not exists (select 1 from stock_co_item_sites si where si.location_id = v_loc and si.supply_mode = 'batches');
    begin
      v_plan := public.stock_prep_plan_core(v_loc, 7, null);
      -- what is on hand runs out today or tomorrow, or the plan is short today or tomorrow
      select coalesce(jsonb_agg(jsonb_build_object(
               'recipe_id', r ->> 'recipe_id', 'name', r ->> 'name', 'unit', r ->> 'unit', 'batch', r -> 'batch',
               'on_hand', r -> 'on_hand', 'runs_out_k', r -> 'runs_out_k', 'first_ready_k', r -> 'first_ready_k', 'late', r -> 'late',
               'make_today', r -> 'make' -> 0, 'done_today', r -> 'done_qty',
               'short_today', r -> 'short' -> 0, 'short_tomorrow', r -> 'short' -> 1)
               order by r ->> 'name'), '[]'::jsonb)
        into v_rows
        from jsonb_array_elements(v_plan -> 'rows') r
       where (r ->> 'runs_out_k')::integer <= 1
          or coalesce((r -> 'short' ->> 0)::numeric, 0) > 0
          or coalesce((r -> 'short' ->> 1)::numeric, 0) > 0;
      v_out := v_out || jsonb_build_object(v_loc::text, jsonb_build_object('business_day', v_plan -> 'business_day', 'rows', v_rows));
    exception when others then
      -- one site's fault never stops the others
      v_out := v_out || jsonb_build_object(v_loc::text, jsonb_build_object('error', sqlerrm));
    end;
  end loop;
  return v_out;
end
$function$;

revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;
revoke all on function public.stock_prep_plan_core(uuid, integer, date) from public, anon, authenticated;
revoke all on function public.stock_prep_runouts(uuid[]) from public, anon, authenticated;
grant execute on function public.stock_prep_runouts(uuid[]) to service_role;
revoke all on function public.stock_forecast_plan(uuid, date, integer) from public, anon;
revoke all on function public.stock_prep_plan(uuid, integer, date) from public, anon;
grant execute on function public.stock_forecast_plan(uuid, date, integer) to authenticated;
grant execute on function public.stock_prep_plan(uuid, integer, date) to authenticated;

notify pgrst, 'reload schema';

select to_regprocedure('public.stock_forecast_plan_core(uuid,date,integer)') is not null
   and to_regprocedure('public.stock_prep_plan_core(uuid,integer,date)') is not null as bodies_ok,
       to_regprocedure('public.stock_prep_runouts(uuid[])') is not null
   and not has_function_privilege('authenticated', 'public.stock_prep_runouts(uuid[])', 'execute')
   and not has_function_privilege('authenticated', 'public.stock_prep_plan_core(uuid,integer,date)', 'execute')
   and not has_function_privilege('authenticated', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute') as closed_ok;
