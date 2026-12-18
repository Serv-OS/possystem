-- 20270205a_OPS_one_forecast.sql
--
--   +--------------------------------------------------------------------+
--   |  OPS DB ONLY (tbetcegmszzotrwdtqhi).                               |
--   |  Peter runs this BEFORE the 5.12.322 release. Safe to run twice.   |
--   +--------------------------------------------------------------------+
--
-- WHY. Peter, 18 Dec 2026, Coffee Boy Barnsley: "there is 2 opposing forecasts in the system". The rota's
-- AI figure was worked out from sales WITH VAT (closed_checks.total), the Forecast page's from net sales,
-- and the stock plan used a third figure (a plain weekday average) when no forecast was set. And a site
-- with no forecast set showed none on the Owner and Manager apps.
--
-- ONE RULE NOW: the forecast for a day is the saved one, else the AI one. Both are net sales (no VAT),
-- from the site's own sales day totals, on its business day.
--
-- WHAT
--  1. forecast__ai (new, closed to browsers): the AI forecast, the formula the Forecast page has always
--     shown (salesForecast.js suggestForecast) word for word, over the history stock_sales_history reads.
--  2. forecast__days (new, closed to browsers): each day's forecast, where it came from (saved or ai),
--     both figures, and the actual net sales of a day.
--  3. forecast_days (new): the same for one site, for a signed in person who reaches it.
--  4. forecast_days_many (new): the same for many sites, for the server only (Owner, Manager apps).
--  5. stock_forecast_plan_core: a day with no saved forecast uses the AI one (before: a plain average).
--     Only the 'amount' and 'source' of a day with no saved forecast change. Built from the live text (md5 checked).
--  6. stock_co__forecast_amount (stock budgets: the Budgets page, the Order pad bar, the Stock budget report):
--     a day with no saved forecast uses the AI one (before: the average of the last 4 same weekdays).
--  7. stock_co__forecast_sum (new, closed to browsers): that figure summed over a range with one AI read, so the
--     weekly budget and the budget report stay fast; stock_co__budget_of and stock_rp__budget call it.
-- Rollback: 20270205a_OPS_one_forecast_ROLLBACK.sql. ASCII only.

do $guard$
declare v_f text;
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  select md5(p.prosrc) into v_f from pg_proc p where p.oid = to_regprocedure('public.stock_forecast_plan_core(uuid,date,integer)');
  if v_f is null or v_f not in ('c8ec363281386fb1dd917a8ee93119e1', '5dc9cbbb554910aa0bb116ed1f666c4b') then
    raise exception 'The stock forecast is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v_f from pg_proc p where p.oid = to_regprocedure('public.stock_co__forecast_amount(uuid,date)');
  if v_f is null or v_f not in ('d053630f74304898193a12be973b0c8a', 'd5e1447b7914921f3a3774c148b81fe3') then
    raise exception 'The stock budget forecast is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v_f from pg_proc p where p.oid = to_regprocedure('public.stock_co__budget_of(uuid,date)');
  if v_f is null or v_f not in ('16d5b6d91a418d40245263a61eab11e4', '0d0d50f2d96f700383e6b7dca0a1de85') then
    raise exception 'The stock budget is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v_f from pg_proc p where p.oid = to_regprocedure('public.stock_rp__budget(uuid,date,date,boolean)');
  if v_f is null or v_f not in ('4c993226d42bd2840d34c8a5b7465c9c', 'f922660fee354e01efaea0299caab6cb') then
    raise exception 'The stock budget report is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
end
$guard$;

-- 1. The AI forecast for each day from p_from to p_to: { "YYYY-MM-DD": { "amount": n, "samples": k } }, a day
-- with no same weekday in the history left out. Word for word the Forecast page's suggestForecast: the history
-- is the 84 venue days before today (a site with under 28 days of its own borrows the site it was set to
-- borrow from, at its scale, as stock_sales_history); days with no sales are closed days and are ignored; the
-- same weekdays before the day, newest first, weighted 0.85 ^ i; times the trend (the last 4 weeks of the
-- history over the 4 before, kept between 0.85 and 1.15); rounded to the nearest 10. Doubles, in the same
-- order JavaScript adds them, so the figure is the screen's to the penny.
create or replace function public.forecast__ai(p_loc uuid, p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_today date;
  v_own integer;
  v_bor uuid;
  v_scale numeric;
  v_out jsonb;
  v_lo date;
begin
  if p_loc is null or p_from is null or p_to is null or p_to < p_from then
    return '{}'::jsonb;
  end if;
  if p_to - p_from > 400 then
    raise exception 'Ask for at most 400 days.' using errcode = '22023';
  end if;
  v_today := public.stock_co__today(p_loc);
  -- 5.12.322 review: each day is worked out AS OF that day, so a past day's AI forecast never moves. A day from
  -- today on reads the 84 days before today (the Forecast page's figure, word for word); a past day reads the 84
  -- days before itself, as it would have been worked out that morning.
  v_lo := least(p_from, v_today) - 84;
  select count(distinct d.business_day) into v_own from sales_day_sums d
   where d.location_id = p_loc and d.business_day >= v_today - 84 and d.business_day < v_today;
  if v_own < 28 then
    select s.borrow_from_location_id, s.scale into v_bor, v_scale from stock_co_site_forecast_source s where s.location_id = p_loc;
  end if;
  with h as materialized (
    select x.d, x.net::double precision as net
      from (select coalesce(o.d, b.d) as d, round(coalesce(o.net, b.net), 2) as net
              from (select d.business_day as d, sum(d.net) as net from sales_day_sums d
                     where d.location_id = p_loc and d.business_day >= v_lo and d.business_day < v_today group by 1) o
              full join (select d.business_day as d, round(sum(d.net) * v_scale, 2) as net from sales_day_sums d
                          where v_bor is not null and d.location_id = v_bor
                            and d.business_day >= v_lo and d.business_day < v_today group by 1) b on b.d = o.d) x
     where x.net > 0
  ), t as (
    select g.x::date as t, least(g.x::date, v_today) as a from generate_series(p_from, p_to, interval '1 day') g(x)
  ), lst as (
    select a.a, max(h.d) as last
      from (select distinct t.a from t) a join h on h.d >= a.a - 84 and h.d < a.a group by a.a
  ), tr as (
    select s.a, case when s.b > 0 and s.r > 0 then least(1.15::double precision, greatest(0.85::double precision, s.r / s.b)) else 1::double precision end as trend
      from (select l.a,
                   coalesce(sum(h.net order by h.d) filter (where h.d > l.last - 28), 0) as r,
                   coalesce(sum(h.net order by h.d) filter (where h.d > l.last - 56 and h.d <= l.last - 28), 0) as b
              from lst l join h on h.d >= l.a - 84 and h.d < l.a group by l.a, l.last) s
  ), w as (
    select t.t, t.a, h.net, (row_number() over (partition by t.t order by h.d desc) - 1)::double precision as i
      from t join h on extract(dow from h.d) = extract(dow from t.t) and h.d < t.t and h.d >= t.a - 84 and h.d < t.a
  ), z as (
    select w.t, w.a, sum(power(0.85::double precision, w.i) * w.net order by w.i) as num,
           sum(power(0.85::double precision, w.i) order by w.i) as den, count(*) as n
      from w group by w.t, w.a
  )
  select coalesce(jsonb_object_agg(to_char(z.t, 'YYYY-MM-DD'),
                                   jsonb_build_object('amount', (floor(z.num / z.den * tr.trend / 10 + 0.5) * 10)::numeric, 'samples', z.n)), '{}'::jsonb)
    into v_out
    from z join tr on tr.a = z.a;
  return v_out;
end
$function$;

-- 2. Each day from p_from to p_to (at most 400): the forecast (the saved one, else the AI one), where it came
-- from ('saved', 'ai' or 'none'), both figures, the saved day's reason and who set it, and the actual net sales
-- of a day up to today (the same net sales as the Forecast page and the reports).
create or replace function public.forecast__days(p_loc uuid, p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_today date;
  v_ai jsonb;
  v_days jsonb;
begin
  if p_loc is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Ask for a site and at most 400 days.' using errcode = '22023';
  end if;
  v_today := public.stock_co__today(p_loc);
  v_ai := public.forecast__ai(p_loc, p_from, p_to);
  select coalesce(jsonb_agg(jsonb_build_object(
           'day', to_char(d.day, 'YYYY-MM-DD'),
           'forecast', coalesce(f.amount, (v_ai -> to_char(d.day, 'YYYY-MM-DD') ->> 'amount')::numeric),
           'source', case when f.amount is not null then 'saved' when v_ai ? to_char(d.day, 'YYYY-MM-DD') then 'ai' else 'none' end,
           'saved', f.amount,
           'ai', (v_ai -> to_char(d.day, 'YYYY-MM-DD') ->> 'amount')::numeric,
           'samples', (v_ai -> to_char(d.day, 'YYYY-MM-DD') ->> 'samples')::integer,
           'reason', f.reason, 'reason_note', f.reason_note, 'edited_by_name', f.edited_by_name,
           'actual', case when d.day <= v_today then round(a.net, 2) end)
           order by d.day), '[]'::jsonb)
    into v_days
    from (select g.x::date as day from generate_series(p_from, p_to, interval '1 day') g(x)) d
    left join wf_sales_forecast f on f.location_id = p_loc and f.forecast_date = d.day
    left join (select s.business_day, sum(s.net) as net from sales_day_sums s
                where s.location_id = p_loc and s.business_day between p_from and least(p_to, v_today) group by 1) a on a.business_day = d.day;
  return jsonb_build_object('location_id', p_loc, 'today', to_char(v_today, 'YYYY-MM-DD'), 'days', v_days);
end
$function$;

-- 3. For one site, for a signed in person who reaches it (the Forecast page, the rota, the Order pad).
create or replace function public.forecast_days(p_loc uuid, p_from date, p_to date)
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
  return public.forecast__days(p_loc, p_from, p_to);
end
$function$;

-- 4. For many sites, for the server only (the Owner app, the Manager app, Daily trading): { "<site id>": answer }.
-- A site that cannot be worked out is left out; the others still come back.
create or replace function public.forecast_days_many(p_locs uuid[], p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_out jsonb := '{}'::jsonb;
  v_loc uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  for v_loc in select distinct x from unnest(coalesce(p_locs, '{}'::uuid[])) x where x is not null and exists (select 1 from locations l where l.id = x) limit 500
  loop
    begin
      v_out := v_out || jsonb_build_object(v_loc::text, public.forecast__days(v_loc, p_from, p_to));
    exception when others then
      null;
    end;
  end loop;
  return v_out;
end
$function$;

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
  v_adays integer;
  v_add jsonb;
  v_amenu jsonb;
  v_addvia jsonb := '[]';
  v_why jsonb;
  v_adish jsonb := '[]';
  v_ai jsonb;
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

  -- the days, each with its sales forecast: the saved one, else the AI one (20270205a: forecast__ai, the same
  -- figure the Forecast page, the rota, the Owner app and the Manager app show), else the usual sales of that weekday
  v_ai := public.forecast__ai(p_loc, v_from, v_from + v_n - 1);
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
                                      'amount', coalesce(f.amount, (v_ai -> to_char(d.day, 'YYYY-MM-DD') ->> 'amount')::numeric, round(u.net, 2), 0),
                                      'source', case when f.amount is not null then 'saved' when v_ai ? to_char(d.day, 'YYYY-MM-DD') then 'ai' when u.net is not null then 'usual' else 'none' end)
                   order by d.k)
    into v_own, v_days
    from d
    left join wf_sales_forecast f on f.location_id = p_loc and f.forecast_date = d.day
    left join usual u on u.dow = d.dow;

  v_seed := exists (select 1 from stock_forecast_seed s where s.location_id = p_loc);
  v_w := case when not v_seed then 1 when coalesce(v_own, 0) = 0 then 0 else least(v_own, 28) / 28.0 end;

  -- items by day: the mix of each weekday (own, blended with the seed while the site is new) x the forecast
  -- 20270127a: while a site is new, an item with a starting mix row is blended as one item over every order
  -- type, as the screen says (N% from its own sales so far, the rest from its starting mix): its own rate
  -- over every order type x v_w, plus its starting mix rate x (1 - v_w). That is then spread over the
  -- order types the item sells in here: that weekday, else every trading day, else dine in (no sales of
  -- its own yet). Before, the starting mix was added as dine in on top of the site's own rate in full for
  -- every other order type (35 a day where both said 20). An item the starting mix never had still goes
  -- at the site's own figure from its first sale, and a site with no starting mix is not changed.
  -- 20270127a: while a site with a starting mix is new, a weekday it has not traded yet reads its own
  -- rates over every trading day (dow -1). Its own share there is not known yet, not 0: before, that
  -- weekday planned (1 - v_w) of the starting mix and nothing of its own (17.86 where both said 20), and
  -- an item the starting mix never had planned nothing. A weekday it traded is read as before, an item
  -- it did not sell that weekday included (its own share really is 0 there).
  with sdow as (
    select extract(dow from s.business_day)::integer as dow, sum(s.net) as net from sales_day_sums s
     where s.location_id = p_loc and s.business_day = any(v_good)
     group by 1 having sum(s.net) > 0
  ), own as (
    -- 20270127a: the sales day totals keep a check with no order type as 'unknown'; a sale takes it with
    -- no order type (stock_norm_order_type of null: dine in), so the forecast reads it that way too.
    -- No POS screen or edge function sends the word 'unknown' as an order type.
    select s.menu_item_id as mid, public.stock_norm_order_type(nullif(s.order_type, 'unknown')) as ot,
           extract(dow from s.business_day)::integer as dow, sum(s.qty) as q
      from sales_day_sums s
     where s.location_id = p_loc and s.business_day = any(v_good) and s.menu_item_id is not null
       -- only what is on the menu now: an open price line or a gift card is not an item to plan for
       and exists (select 1 from menu_items mi where mi.id = s.menu_item_id and mi.location_id = p_loc::text)
     group by 1, 2, 3 having sum(s.qty) > 0
  ), own_rate as (
    select o.mid, o.ot, o.dow, o.q / sd.net * 1000 as r from own o join sdow sd on sd.dow = o.dow
    union all
    -- 20270127a: while a site with a starting mix is new, its own rate over every trading day (dow -1)
    select o.mid, o.ot, -1, sum(o.q) / (select sum(sd.net) from sdow sd) * 1000 from own o where v_seed and v_w < 1 group by 1, 2
  ), seed as (
    select s.menu_item_id as mid, 'dine-in'::text as ot, s.per_1000 as r from stock_forecast_seed s
     where s.location_id = p_loc
       and exists (select 1 from menu_items mi where mi.id = s.menu_item_id and mi.location_id = p_loc::text)
  ), own_day as (
    -- 20270127a: an item's own rate that weekday (or over every trading day: -1) over every order type
    select o.mid, o.dow, sum(o.r) as r from own_rate o group by 1, 2
  ), own_mix as (
    -- 20270127a: an item's own order type mix over every trading day (its parts add up to 1)
    select o.mid, o.ot, sum(o.q) / sum(sum(o.q)) over (partition by o.mid) as f from own o group by 1, 2
  ), keys as (
    -- 20270127a: the starting mix's dine in row only for an item with no sales of its own yet
    select o.mid, o.ot from own_rate o union select s.mid, s.ot from seed s where not exists (select 1 from own o where o.mid = s.mid)
  ), d as (
    -- 20270127a: rd = the weekday its own rates are read from: -1 (every trading day) for a weekday a new
    -- site with a starting mix has not traded yet, else its own weekday
    select x.k, x.dow, x.amount,
           case when v_seed and v_w < 1 and not exists (select 1 from sdow sd where sd.dow = x.dow) then -1 else x.dow end as rd
      from jsonb_to_recordset(v_days) as x(k integer, dow integer, amount numeric)
  ), q as (
    select d.k, kx.mid, kx.ot,
           round((case when se.r is null then coalesce(orr.r, 0)
                       else v_w * coalesce(orr.r, 0)
                            + (1 - v_w) * se.r * case when od.r > 0 then coalesce(orr.r, 0) / od.r else coalesce(om.f, 1) end end) * d.amount / 1000, 3) as q
      from d
     cross join keys kx
      left join own_rate orr on orr.mid = kx.mid and orr.ot = kx.ot and orr.dow = d.rd
      left join seed se on se.mid = kx.mid
      left join own_day od on od.mid = kx.mid and od.dow = d.rd
      left join own_mix om on om.mid = kx.mid and om.ot = kx.ot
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

  -- 20270127a add ons: how often each add on was picked with each item and order type, over the same
  -- trading days (stock_forecast_addon_days): by weekday where the item sold that weekday, else over
  -- all of them (dw -1). A forecast row with no count of its own order type goes by the item over
  -- every order type (ro ''), that weekday first, else every counted day; its take still goes through
  -- its own order type, so the order type rules of a recipe apply. stock_norm_order_type never gives
  -- ''. At a new site the starting mix share of a row is spread over the item's own order types like
  -- its own share (above), so both go at the rate of that order type: for the same orders, the plan
  -- is what the sale takes. A check with no order type is read as dine in, as a sale takes it.
  -- Kinds: p = the item's lines; c = each add on picked as a unit (a menu item on
  -- the menu now, not an instruction, above 0), br when it meets an option rule of the item; r = the
  -- lines whose add ons meet an option rule of their item (the take off's rule match), by the set of
  -- those add ons, read only for an item that has a rule here. A line takes its item's take with its
  -- rules, plus each other add on as a unit of its own (rule R2), so the set of rule add ons is all a
  -- rule line needs. The stock goes through the function a real sale uses, one call per order type:
  -- an add on of its own = how many go with the item x what one takes; a rule line = its take in
  -- place of the item's own take, for its share of the item's lines (one division per item, order
  -- type and day, so shares that make up every line give back the item's own take exactly).
  select count(*) into v_adays
    from stock_forecast_addon_built b where b.location_id = p_loc and b.business_day = any(v_good);
  with rk as materialized (
    select distinct r.menu_item_id as mid, rs.site_modifier_id as k
      from menu_item_recipes r
      join recipes rc on rc.id = r.recipe_id and rc.location_id = p_loc and rc.archived_at is null
      join stock_co_option_rules ru on ru.recipe_id = rc.company_ref and ru.archived_at is null
      join stock_co_option_rule_sites rs on rs.rule_id = ru.id and rs.location_id = p_loc and rs.site_modifier_id is not null
     where r.location_id = p_loc
  ), mn as materialized (
    select mi.id from menu_items mi where mi.location_id = p_loc::text
  ), qk as materialized (
    select x.k, x.mid, x.ot, x.q from jsonb_to_recordset(v_qty) as x(k integer, mid text, ot text, q numeric)
  ), ad0 as materialized (
    -- the item's lines (p) and its add ons sold as units (u), per weekday of the trading days
    select a.menu_item_id as mid, a.order_type as rot, extract(dow from a.business_day)::integer as dow, a.kind, a.key, sum(a.qty) as qty
      from stock_forecast_addon_days a
     where a.location_id = p_loc and a.business_day = any(v_good) and a.kind in ('p', 'u') and a.qty > 0
       and a.menu_item_id in (select qk.mid from qk)
     group by 1, 2, 3, 4, 5
  ), otm as materialized (
    -- 'unknown' is a check with no order type (as in the sales day totals): dine in, as a sale takes it
    select o.rot, public.stock_norm_order_type(nullif(o.rot, 'unknown')) as ot from (select distinct ad0.rot from ad0) o
  ), sh as materialized (
    -- the sets of add ons, read only for an item with an option rule here
    select a.menu_item_id as mid, otm.ot, extract(dow from a.business_day)::integer as dow, a.key as sig_key, a.sig, sum(a.qty) as qty
      from stock_forecast_addon_days a
      join otm on otm.rot = a.order_type
     where a.location_id = p_loc and a.business_day = any(v_good) and a.kind = 's' and a.qty > 0
       and a.menu_item_id in (select qk.mid from qk) and a.menu_item_id in (select rk.mid from rk)
     group by 1, 2, 3, 4, 5
  ), rl as (
    -- per set: its add ons that meet an option rule of the item (none: not a rule line)
    select sh.mid, sh.ot, sh.dow, sh.qty, jsonb_agg(e.v order by e.n) as rsig
      from sh
     cross join lateral jsonb_array_elements(sh.sig) with ordinality as e(v, n)
      join rk on rk.mid = sh.mid and rk.k = e.v ->> 'k'
     group by sh.mid, sh.ot, sh.dow, sh.sig_key, sh.qty
  ), sd as materialized (
    select 'p'::text as t, a.mid, otm.ot, a.dow as dw, null::text as i, null::jsonb as rsig, sum(a.qty) as n, false as br
      from ad0 a join otm on otm.rot = a.rot where a.kind = 'p'
     group by 2, 3, 4
    union all
    select 'c', a.mid, otm.ot, a.dow, a.key, null, sum(a.qty), bool_or(rk.k is not null)
      from ad0 a join otm on otm.rot = a.rot left join rk on rk.mid = a.mid and rk.k = a.key
     where a.kind = 'u' and a.key in (select mn.id from mn)
     group by 2, 3, 4, 5
    union all
    select 'r', x.mid, x.ot, x.dow, null, x.rsig, sum(x.qty), false
      from rl x group by 2, 3, 4, 6
  ), nf as materialized (
    -- the items forecast under an order type they have no count of their own for
    select distinct q.mid from qk q
     where not exists (select 1 from sd where sd.t = 'p' and sd.mid = q.mid and sd.ot = q.ot)
  ), st as materialized (
    select sd.t, sd.mid, sd.ot, sd.dw, sd.i, sd.rsig, sd.n, sd.br from sd
    union all
    select sd.t, sd.mid, sd.ot, -1, sd.i, sd.rsig, sum(sd.n), bool_or(sd.br) from sd group by sd.t, sd.mid, sd.ot, sd.i, sd.rsig
    union all
    -- those items over every order type (''), by weekday and over every counted day
    select sd.t, sd.mid, '', sd.dw, sd.i, sd.rsig, sum(sd.n), bool_or(sd.br) from sd
     where sd.mid in (select nf.mid from nf) group by sd.t, sd.mid, sd.dw, sd.i, sd.rsig
    union all
    select sd.t, sd.mid, '', -1, sd.i, sd.rsig, sum(sd.n), bool_or(sd.br) from sd
     where sd.mid in (select nf.mid from nf) group by sd.t, sd.mid, sd.i, sd.rsig
  ), pd as materialized (
    select s.mid, s.ot, s.dw, s.n from st s where s.t = 'p' and s.n > 0
  ), pk as materialized (
    -- each forecast row's count (ro: the order type it is from): its own order type that weekday, else
    -- every counted day; with none of its own, the item over every order type that weekday, else every day
    select q.k, q.mid, q.ot, q.q,
           case when coalesce(pw.n, pa.n) is not null then q.ot else '' end as ro,
           case when pw.n is not null then pw.dw when pa.n is not null then pa.dw when xw.n is not null then xw.dw else xa.dw end as dw,
           coalesce(pw.n, pa.n, xw.n, xa.n) as p
      from qk q
      join jsonb_to_recordset(v_days) as dd(k integer, dow integer) on dd.k = q.k
      left join pd pw on pw.mid = q.mid and pw.ot = q.ot and pw.dw = dd.dow
      left join pd pa on pa.mid = q.mid and pa.ot = q.ot and pa.dw = -1
      left join pd xw on xw.mid = q.mid and xw.ot = '' and xw.dw = dd.dow
      left join pd xa on xa.mid = q.mid and xa.ot = '' and xa.dw = -1
     where coalesce(pw.n, pa.n, xw.n, xa.n) is not null
  ), sn as materialized (
    -- the counts each forecast row goes by; ot = the forecast row's own order type (its take goes
    -- through that), ro = the order type the count is from (one ro per item, order type and day, so
    -- the joins below by item, order type, ro and day meet one count each)
    select s.t, s.mid, r.ot, s.ot as ro, s.dw, s.i, s.rsig, case when s.t = 'r' then md5(s.rsig::text) end as sk, s.n, s.br
      from st s
      join (select distinct pk.mid, pk.ot, pk.ro, pk.dw from pk) r on r.mid = s.mid and r.ro = s.ot and r.dw = s.dw
     where s.t <> 'p' and s.n > 0
  ), ln as materialized (
    select x.ot, jsonb_build_object('itemId', x.i, 'qty', 1) as l from (select distinct s.ot, s.i from sn s where s.t = 'c') x
    union all
    select s.ot, jsonb_build_object('itemId', s.mid, 'qty', 1, 'uid', s.sk,
                                    'mods', (select coalesce(jsonb_agg(jsonb_build_object('id', z.e ->> 'k', 'qty', z.e -> 'q')
                                                                       || case when z.e ->> 'i' is not null then jsonb_build_object('itemId', z.e ->> 'i') else '{}'::jsonb end
                                                                       || case when (z.e ->> 'x')::boolean then jsonb_build_object('_instruction', true) else '{}'::jsonb end
                                                                       order by z.n), '[]'::jsonb)
                                               from jsonb_array_elements(s.rsig) with ordinality as z(e, n)))
      from (select distinct on (x.ot, x.mid, x.sk) x.ot, x.mid, x.sk, x.rsig from sn x where x.t = 'r') s
  ), au as materialized (
    select e.menu_item_id as mid, e.line_uid as uid, o.ot, e.inventory_item_id as item, e.unit_qty_base as u
      from (select distinct ln.ot from ln) o
     cross join lateral public.stock_explode_lines(p_loc, (select jsonb_agg(ln.l) from ln where ln.ot = o.ot), o.ot, 'qty') e
     where e.inventory_item_id is not null and e.unit_qty_base > 0
  ), du as materialized (
    select x.mid, x.ot, x.item, x.u from jsonb_to_recordset(v_unit) as x(mid text, ot text, item uuid, u numeric)
  ), ax as materialized (
    -- the add ons by day, order type and add on: lines of the item x how many go with one; x = those
    -- sold as units of their own (no rule of the item), q = every one picked (the list of items)
    select pk.k, s.ot, s.i, coalesce(sum(pk.q * s.n / pk.p) filter (where not s.br), 0) as x, sum(pk.q * s.n / pk.p) as q, bool_or(s.br) as br
      from pk join sn s on s.t = 'c' and s.mid = pk.mid and s.ot = pk.ot and s.ro = pk.ro and s.dw = pk.dw
     group by 1, 2, 3
  ), pc as materialized (
    -- a rule line's take less the item's own, per set of rule add ons, times its lines
    select y.mid, y.ot, y.ro, y.dw, y.item, sum(y.c) as c
      from (select s.mid, s.ot, s.ro, s.dw, r.item, s.n * r.u as c from sn s join au r on r.uid = s.sk and r.mid = s.mid and r.ot = s.ot where s.t = 'r'
            union all
            select s.mid, s.ot, s.ro, s.dw, d.item, -(s.n * d.u) from sn s join du d on d.mid = s.mid and d.ot = s.ot where s.t = 'r') y
     group by 1, 2, 3, 4, 5
  ), mc as (
    select ax.k, ax.i, sum(ax.q) as q, bool_or(ax.br) as br from ax group by 1, 2
  )
  select (select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'item', z.item, 'q', z.q)), '[]'::jsonb)
            from (select y.k, y.item, sum(y.q) as q
                    from (select ax.k, u.item, ax.x * u.u as q from ax join au u on u.uid is null and u.mid = ax.i and u.ot = ax.ot where ax.x <> 0
                          union all
                          select pk.k, pc.item, pk.q * pc.c / pk.p from pk join pc on pc.mid = pk.mid and pc.ot = pk.ot and pc.ro = pk.ro and pc.dw = pk.dw) y
                   group by 1, 2) z
           where z.q <> 0),
         -- the add ons in the list of items, each under its own name, marked as an add on. It has a
         -- recipe when one of it takes stock, or when an option rule of its item decides what it takes.
         (select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', t.i, 'name', t.name, 'has_recipe', t.has_recipe, 'add_on', true,
                                                       'total', t.total, 'by_day', t.by_day)), '[]'::jsonb)
            from (select a.i, coalesce(mi.name, a.i) as name, round(sum(a.q), 2) as total,
                         jsonb_object_agg(a.k::text, round(a.q, 2)) as by_day,
                         bool_or(a.br) or exists (select 1 from au u where u.uid is null and u.mid = a.i) as has_recipe
                    from mc a
                    left join menu_items mi on mi.id = a.i and mi.location_id = p_loc::text
                   group by a.i, mi.name
                   order by sum(a.q) desc
                   limit 500) t),
         -- 20270201a: what each add on takes as a unit of its own, by add on and day (n = how many)
         (select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'mid', z.mid, 'item', z.item, 'n', z.n, 's', z.s)), '[]'::jsonb)
            from (select ax.k, ax.i as mid, u.item, sum(ax.x) as n, sum(ax.x * u.u) as s
                    from ax join au u on u.uid is null and u.mid = ax.i and u.ot = ax.ot
                   where ax.x > 0 group by 1, 2, 3) z)
    into v_add, v_amenu, v_adish;

  -- 20270127a: stock needed by day = the items sold and their add ons
  if v_add <> '[]'::jsonb then
    select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'item', z.item, 'q', z.q)), '[]'::jsonb)
      into v_direct
      from (select y.k, y.item, sum(y.q) as q
              from (select a.k, a.item, a.q from jsonb_to_recordset(v_direct) as a(k integer, item uuid, q numeric)
                    union all
                    select b.k, b.item, b.q from jsonb_to_recordset(v_add) as b(k integer, item uuid, q numeric)) y
             group by 1, 2) z
     where z.q > 0;
  end if;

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

  -- 20270127a: the part of that the add ons take, through the same made items (the Garlic in the
  -- garlic sauce of a garlic dip add on), for 'add_ons' per stock item
  if v_add <> '[]'::jsonb then
    with recursive base as (
      select x.made, x.comp, x.c from jsonb_to_recordset(v_coef) as x(made uuid, comp uuid, c numeric)
    ), cl(made, comp, c, depth) as (
      select b.made, b.comp, b.c, 1 from base b
      union all
      select cl.made, b.comp, cl.c * b.c, cl.depth + 1 from cl join base b on b.made = cl.comp where cl.depth < 5
    )
    select coalesce(jsonb_agg(jsonb_build_object('k', z.k, 'item', z.item, 'q', z.q)), '[]'::jsonb)
      into v_addvia
      from (select a.k, cl.comp as item, sum(a.q * cl.c) as q
              from jsonb_to_recordset(v_add) as a(k integer, item uuid, q numeric)
              join cl on cl.made = a.item
             group by 1, 2) z
     where z.q <> 0;
  end if;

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

  -- 20270127a: and the add ons picked with them, in the same order (the most sold first)
  if v_amenu <> '[]'::jsonb then
    select coalesce(jsonb_agg(z.m order by (z.m ->> 'total')::numeric desc, z.m ->> 'name', z.m ->> 'menu_item_id', z.m ->> 'add_on' nulls first), '[]'::jsonb)
      into v_menu
      from (select m from jsonb_array_elements(v_menu) as m
            union all
            select m from jsonb_array_elements(v_amenu) as m) z(m);
  end if;

  -- the answer: stock
  select coalesce(jsonb_agg(jsonb_build_object(
           'inventory_item_id', i.id, 'name', i.name, 'unit', i.base_unit, 'category', i.category, 'on_hand', i.on_hand,
           'made', coalesce(si.supply_mode, '') in ('batches', 'to_order'), 'how', si.supply_mode,
           'count_pack', (select jsonb_build_object('name', p.name, 'qty_in_base', p.qty_in_base)
                            from stock_co_packs p where p.item_id = i.company_ref and p.is_count_default and p.archived_at is null
                           order by p.id limit 1),
           'direct', t.direct, 'via', t.via, 'total', t.total)
           -- 20270127a: how much of the need the add ons take, straight and through made items (below 0
           -- where an option swaps this item out)
           || case when ad.am is not null then jsonb_build_object('add_ons', ad.am) else '{}'::jsonb end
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
    left join stock_co_item_sites si on si.site_item_id = i.id and si.location_id = p_loc
    left join (select b.item, jsonb_object_agg(b.k::text, round(b.q, 4)) as am
                 from (select y.item, y.k, sum(y.q) as q
                         from (select a.k, a.item, a.q from jsonb_to_recordset(v_add) as a(k integer, item uuid, q numeric)
                               union all
                               select v.k, v.item, v.q from jsonb_to_recordset(v_addvia) as v(k integer, item uuid, q numeric)) y
                        group by 1, 2
                       having sum(y.q) <> 0) b
                group by b.item) ad on ad.item = i.id;

  -- items forecast to sell that no recipe takes any stock for (the most sold first; add ons are not listed here)
  select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', m ->> 'menu_item_id', 'name', m ->> 'name', 'total', (m ->> 'total')::numeric)), '[]'::jsonb)
    into v_norec
    from (select m from jsonb_array_elements(v_menu) m where not (m ->> 'has_recipe')::boolean and not coalesce((m ->> 'add_on')::boolean, false) limit 20) z;

  -- 20270201a: the dishes behind the need of each item made in batches here, straight and through other made
  -- items, at any depth: how many of the dish each day (d) and how much of the item one takes (u). The 40
  -- that take the most. Read by the prep plan only (stock_forecast_plan leaves it out of its answer).
  with recursive base as (
    select x.made, x.comp, x.c from jsonb_to_recordset(v_coef) as x(made uuid, comp uuid, c numeric)
  ), cl(made, comp, c, depth) as (
    select b.made, b.comp, b.c, 1 from base b
    union all
    select cl.made, b.comp, cl.c * b.c, cl.depth + 1 from cl join base b on b.made = cl.comp where cl.depth < 5
  ), mk as (
    select si.site_item_id as item from stock_co_item_sites si where si.location_id = p_loc and si.supply_mode = 'batches'
  ), un as materialized (
    select u.mid, u.ot, u.item, u.u from jsonb_to_recordset(v_unit) as u(mid text, ot text, item uuid, u numeric)
  ), tk as (
    select y.mid, y.ot, y.item, sum(y.u) as u
      from (select un.mid, un.ot, un.item, un.u from un
            union all
            select un.mid, un.ot, cl.comp, un.u * cl.c from un join cl on cl.made = un.item) y
     where y.item in (select mk.item from mk) group by 1, 2, 3
  ), ad as materialized (
    select x.k, x.mid, x.item, x.n, x.s from jsonb_to_recordset(v_adish) as x(k integer, mid text, item uuid, n numeric, s numeric)
  ), dq as (
    select y.item, y.mid, y.k, sum(y.n) as n, sum(y.s) as s
      from (select tk.item, q.mid, q.k, sum(q.q) as n, sum(q.q * tk.u) as s
              from jsonb_to_recordset(v_qty) as q(k integer, mid text, ot text, q numeric) join tk on tk.mid = q.mid and tk.ot = q.ot
             group by 1, 2, 3
            union all
            -- the same item picked as an add on: an add on counts once, however many made items it goes through
            select z.item, z.mid, z.k, max(z.n), sum(z.s)
              from (select ad.item, ad.mid, ad.k, ad.n, ad.s from ad
                    union all
                    select cl.comp, ad.mid, ad.k, ad.n, ad.s * cl.c from ad join cl on cl.made = ad.item) z
             where z.item in (select mk.item from mk) group by 1, 2, 3) y
     group by 1, 2, 3
  ), ds as (
    select dq.item, dq.mid, round(sum(dq.s) / nullif(sum(dq.n), 0), 6) as u, jsonb_object_agg(dq.k::text, round(dq.n, 2)) as d,
           row_number() over (partition by dq.item order by sum(dq.s) desc, dq.mid) as rn
      from dq group by 1, 2
  ), rs as (
    -- past the 40: only how many dishes there are each day, so "and N more" is the true count
    select x.item, jsonb_object_agg(x.k::text, x.c) as d
      from (select dq.item, dq.k, count(*) as c from dq join ds on ds.item = dq.item and ds.mid = dq.mid where ds.rn > 40 group by 1, 2) x group by 1
  )
  select coalesce(jsonb_object_agg(z.item::text, z.w), '{}'::jsonb) into v_why
    from (select ds.item,
                 jsonb_agg(jsonb_build_object('u', ds.u, 'd', ds.d, 'name',
                   -- a size says its dish too: 'Large Margherita', never 'Large'
                   case when pa.id is null or position(lower(coalesce(nullif(pa.menu_name, ''), pa.name)) in lower(coalesce(nullif(mi.menu_name, ''), mi.name))) > 0
                        then coalesce(nullif(mi.menu_name, ''), mi.name, ds.mid)
                        else coalesce(nullif(mi.menu_name, ''), mi.name) || ' ' || coalesce(nullif(pa.menu_name, ''), pa.name) end) order by ds.rn)
                 || coalesce((select jsonb_build_array(jsonb_build_object('rest', rs.d)) from rs where rs.item = ds.item), '[]'::jsonb) as w
            from ds
            left join menu_items mi on mi.id = ds.mid and mi.location_id = p_loc::text
            left join menu_items pa on pa.id = mi.parent_id and pa.location_id = p_loc::text
           where ds.rn <= 40 group by ds.item) z;

  return jsonb_build_object(
    'location_id', p_loc, 'today', v_today, 'from', v_from, 'days', v_days,
    'basis', jsonb_build_object('own_days', coalesce(v_own, 0), 'window_days', v_win, 'seed', v_seed, 'own_weight', round(v_w, 3), 'add_ons', true, 'add_on_days', coalesce(v_adays, 0), 'quiet_day_floor', round(v_floor, 2)),
    'menu', v_menu, 'stock', v_stock, 'no_recipe', v_norec, 'why', v_why);
end
$function$;

-- 6. The stock budgets' forecast: saved, else AI, else the old average.
create or replace function public.stock_co__forecast_amount(p_loc uuid, p_day date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(
           (select f.amount from wf_sales_forecast f where f.location_id = p_loc and f.forecast_date = p_day),
           -- 20270205a: the AI forecast, the figure every screen shows when none is set
           (public.forecast__ai(p_loc, p_day, p_day) -> to_char(p_day, 'YYYY-MM-DD') ->> 'amount')::numeric,
           (select round(avg(x.net), 2) from (
               select sum(d.net) as net from sales_day_sums d
                where d.location_id = p_loc and d.business_day in (p_day - 7, p_day - 14, p_day - 21, p_day - 28)
                group by d.business_day) x),
           0);
$function$;

-- 7. The same summed over a range with one AI read, and the two budget functions on it.
create or replace function public.stock_co__forecast_sum(p_loc uuid, p_from date, p_to date)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
-- 20270205a: the sum of stock_co__forecast_amount over p_from..p_to, day for day the same figure (saved, else
-- the AI forecast, else the average of the last 4 same weekdays, else 0), with the AI read once per 400 days.
declare
  v_ai jsonb := '{}';
  v_c date;
  v_sum numeric;
begin
  if p_loc is null or p_from is null or p_to is null or p_to < p_from then return 0; end if;
  v_c := p_from;
  while v_c <= p_to loop
    v_ai := v_ai || coalesce(public.forecast__ai(p_loc, v_c, least(v_c + 400, p_to)), '{}');
    v_c := v_c + 401;
  end loop;
  select coalesce(sum(coalesce(
           (select f.amount from wf_sales_forecast f where f.location_id = p_loc and f.forecast_date = d.day),
           (v_ai -> to_char(d.day, 'YYYY-MM-DD') ->> 'amount')::numeric,
           (select round(avg(x.net), 2) from (
               select sum(s.net) as net from sales_day_sums s
                where s.location_id = p_loc and s.business_day in (d.day - 7, d.day - 14, d.day - 21, d.day - 28)
                group by s.business_day) x),
           0)), 0)
    into v_sum
    from (select p_from + k as day from generate_series(0, p_to - p_from) k) d;
  return v_sum;
end
$fn$;

create or replace function public.stock_co__budget_of(p_site uuid, p_week date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_org uuid;
  v_ws integer;
  v_today date;
  v_start date;
  v_b stock_budgets;
  v_forecast numeric := 0;
  v_spent numeric := 0;
  v_budget numeric;
begin
  select l.org_id into v_org from locations l where l.id = p_site;
  select coalesce(s.week_start, 1) into v_ws from stock_co_settings s where s.org_id = v_org;
  v_ws := coalesce(v_ws, 1) % 7;
  v_today := coalesce(p_week, public.stock_co__today(p_site));
  v_start := v_today - ((extract(dow from v_today)::integer - v_ws + 7) % 7);
  select * into v_b from stock_budgets b where b.org_id = v_org and b.location_id = p_site;
  if v_b.id is null then
    select * into v_b from stock_budgets b where b.org_id = v_org and b.location_id is null;
  end if;
  v_forecast := public.stock_co__forecast_sum(p_site, v_start, v_start + 6);   -- 20270205a: the week in one read
  select coalesce(sum(coalesce(po.subtotal, 0) + coalesce(po.delivery_fee, 0)), 0) into v_spent
    from purchase_orders po
   where po.location_id = p_site and po.status in ('SENT', 'PARTIAL', 'RECEIVED')
     and public.stock_co__vday(p_site, coalesce(po.ordered_at, po.created_at)) between v_start and v_start + 6;
  v_budget := case when v_b.id is null then null when v_b.rule = 'fixed' then v_b.amount else round(v_forecast * v_b.pct / 100.0, 2) end;
  return jsonb_build_object('location_id', p_site, 'week_start', v_start, 'budget', v_budget, 'rule', v_b.rule, 'pct', v_b.pct,
                            'forecast', round(v_forecast, 2), 'spent', round(v_spent, 2),
                            'left', case when v_budget is null then null else round(v_budget - v_spent, 2) end,
                            'over', coalesce(v_budget is not null and v_spent > v_budget, false));
end
$fn$;

create or replace function public.stock_rp__budget(p_site uuid, p_from date, p_to date, p_forecast boolean)
returns table(budget numeric, spent numeric, forecast numeric, rule text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_org uuid;
  v_b   stock_budgets;
  v_f   numeric;
  v_s   numeric;
begin
  select l.org_id into v_org from locations l where l.id = p_site;
  select * into v_b from stock_budgets b where b.org_id = v_org and b.location_id = p_site;
  if v_b.id is null then
    select * into v_b from stock_budgets b where b.org_id = v_org and b.location_id is null;
  end if;
  select coalesce(sum(coalesce(po.subtotal, 0) + coalesce(po.delivery_fee, 0)), 0) into v_s
    from purchase_orders po
   where po.location_id = p_site and po.status in ('SENT', 'PARTIAL', 'RECEIVED')
     and coalesce(po.ordered_at, po.created_at) >= p_from::timestamp - interval '2 days'
     and coalesce(po.ordered_at, po.created_at) < p_to::timestamp + interval '3 days'
     and public.stock_co__vday(p_site, coalesce(po.ordered_at, po.created_at)) between p_from and p_to;
  if coalesce(p_forecast, false) or v_b.rule = 'pct_of_forecast' then
    v_f := public.stock_co__forecast_sum(p_site, p_from, p_to);   -- 20270205a: the range in one read
  end if;
  return query
  select case when v_b.id is null then null::numeric
              when v_b.rule = 'fixed' then round(v_b.amount * (p_to - p_from + 1) / 7.0, 2)
              else round(coalesce(v_f, 0) * v_b.pct / 100.0, 2) end,
         round(v_s, 2), round(v_f, 2), v_b.rule;
end
$fn$;

revoke all on function public.forecast__ai(uuid, date, date) from public, anon, authenticated;
grant execute on function public.forecast__ai(uuid, date, date) to service_role;
revoke all on function public.forecast__days(uuid, date, date) from public, anon, authenticated;
grant execute on function public.forecast__days(uuid, date, date) to service_role;
revoke all on function public.forecast_days(uuid, date, date) from public, anon;
grant execute on function public.forecast_days(uuid, date, date) to authenticated, service_role;
revoke all on function public.forecast_days_many(uuid[], date, date) from public, anon, authenticated;
grant execute on function public.forecast_days_many(uuid[], date, date) to service_role;
revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.stock_forecast_plan_core(uuid, date, integer) to service_role;
revoke all on function public.stock_co__forecast_sum(uuid, date, date) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

select to_regprocedure('public.forecast_days(uuid,date,date)') is not null
       and to_regprocedure('public.forecast_days_many(uuid[],date,date)') is not null
       and (select md5(p.prosrc) from pg_proc p where p.oid = 'public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure) = '5dc9cbbb554910aa0bb116ed1f666c4b'
       and (select md5(p.prosrc) from pg_proc p where p.oid = 'public.stock_co__forecast_amount(uuid,date)'::regprocedure) = 'd5e1447b7914921f3a3774c148b81fe3'
       and (select md5(p.prosrc) from pg_proc p where p.oid = 'public.stock_co__budget_of(uuid,date)'::regprocedure) = '0d0d50f2d96f700383e6b7dca0a1de85'
       and (select md5(p.prosrc) from pg_proc p where p.oid = 'public.stock_rp__budget(uuid,date,date,boolean)'::regprocedure) = 'f922660fee354e01efaea0299caab6cb'
       and not has_function_privilege('anon', 'public.forecast_days(uuid,date,date)', 'execute')
       and not has_function_privilege('authenticated', 'public.forecast_days_many(uuid[],date,date)', 'execute')
       and not has_function_privilege('authenticated', 'public.forecast__ai(uuid,date,date)', 'execute') as one_forecast_ready;
