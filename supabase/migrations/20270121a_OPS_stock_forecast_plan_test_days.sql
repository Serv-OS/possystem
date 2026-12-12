-- 20270121a_OPS_stock_forecast_plan_test_days.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Replaces ONE function (stock_forecast_plan).   #
-- #  No table, no data. Safe to run twice, safe during service.              #
-- ############################################################################
--
-- WHY (12 Dec 2026, found on Mozz - Sandy the day 5.12.291 went live): the site is not open, but one
-- test sale of 1.00 (an open price line, id 'custom') sat in its stored sales totals. The plan
-- learned from it: it counted as a day traded (so 1/28 of the mix came from it), and 'custom' sold
-- 1 per 1.00 of sales = 2,200 of them forecast on a 2,200 day. Two rules now, for any venue:
--   1. A day with almost no sales is not a trading day and is not learned from: under 5% of a
--      normal day (the saved forecast of the next 28 days, else the site's own average day).
--   2. Only what is on the menu now is planned: an open price line, a gift card or an item since
--      deleted is not an item to forecast. The same for a starting mix.
-- Everything else in the function is the text of 20270120a, unchanged.
-- ROLLBACK: 20270121a_OPS_stock_forecast_plan_test_days_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_forecast_plan(uuid,date,integer)') is null or to_regclass('public.stock_forecast_seed') is null then
    raise exception 'Run 20270120a_OPS_stock_forecast_plan.sql first. Nothing was changed.';
  end if;
end
$guard$;

create or replace function public.stock_forecast_plan(p_loc uuid, p_from date default null, p_days integer default 7)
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
  perform public.stock_co__guard(v_org, null, 'read', array[p_loc]);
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

revoke all on function public.stock_forecast_plan(uuid, date, integer) from public, anon;
grant execute on function public.stock_forecast_plan(uuid, date, integer) to authenticated;

notify pgrst, 'reload schema';

select position('v_good' in pg_get_functiondef('public.stock_forecast_plan(uuid,date,integer)'::regprocedure)) > 0 as test_days_ignored_ok,
       position('mi.location_id = p_loc::text)' in pg_get_functiondef('public.stock_forecast_plan(uuid,date,integer)'::regprocedure)) > 0 as menu_only_ok;
