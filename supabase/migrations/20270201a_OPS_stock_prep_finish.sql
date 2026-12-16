-- 20270201a_OPS_stock_prep_finish.sql
--
--   +--------------------------------------------------------------------+
--   |  OPS DB ONLY (tbetcegmszzotrwdtqhi).                               |
--   |  Peter runs this BEFORE the 5.12.316 release. Safe to run twice.   |
--   +--------------------------------------------------------------------+
--
-- WHY. The two parts of the Prep spec (15 Dec 2026) that 5.12.308 left out.
--
-- WHAT
--  1. stock_prep_past (new): what was made on a day already passed, by whom, what was planned and never
--     recorded, and an amount somebody set. Read only, up to 400 days back.
--  2. stock_prep_plan_core: each row gains why: for each day with a top up, the days it is for, the prep
--     par, and the dishes the forecast expects ("20 Lasagne"). No other field and no amount changes.
--  3. stock_forecast_plan_core: gains why, the dishes behind each made item. stock_forecast_plan, the
--     Forecast screen's own door, leaves it out, so that screen's answer does not change.
--
-- Safe with the app that is live now: it does not read why. Built from the live function text (md5 checked).
-- Rollback: 20270201a_OPS_stock_prep_finish_ROLLBACK.sql. ASCII only.

do $guard$
declare v_f text; v_p text; v_w text;
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  select md5(p.prosrc) into v_f from pg_proc p where p.oid = to_regprocedure('public.stock_forecast_plan_core(uuid,date,integer)');
  select md5(p.prosrc) into v_p from pg_proc p where p.oid = to_regprocedure('public.stock_prep_plan_core(uuid,integer,date)');
  select md5(p.prosrc) into v_w from pg_proc p where p.oid = to_regprocedure('public.stock_forecast_plan(uuid,date,integer)');
  if v_f is null or v_p is null or v_w is null or to_regprocedure('public.stock_prep__made(uuid,date)') is null then
    raise exception 'Run 20270130a (the Prep page) first. Nothing was changed.';
  end if;
  if v_f not in ('e0980369bacb7c9f5afa581bfac4a5a3', 'c8ec363281386fb1dd917a8ee93119e1') or v_p not in ('5478645a6150738547ebe6ade1ed519b', '59dc9fcbb0bbda18170796ca6328be58') or v_w not in ('513fe659d67cad64e994b16c0b4066ab', '349101cf1ac91d2ceabcc0ef2230787c') then
    raise exception 'The forecast or the prep plan is not the version this file was written from. Nothing was changed: tell Claude.';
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
  v_adays integer;
  v_add jsonb;
  v_amenu jsonb;
  v_addvia jsonb := '[]';
  v_why jsonb;
  v_adish jsonb := '[]';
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
  return public.stock_forecast_plan_core(p_loc, p_from, p_days) - 'why';   -- 20270201a: the prep plan's own, not this screen's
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
  v_fc numeric[];
  v_from_w text[];
  v_sched numeric[];
  v_plan numeric[];
  v_par numeric;
  v_md jsonb;
  v_made numeric;
  v_schl numeric;
  v_bad jsonb;
  v_items jsonb;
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
  v_why jsonb;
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

  -- what was made today, from the done batches (20270130a); nothing is made yet on a later day
  select coalesce(jsonb_object_agg(d.item::text, jsonb_build_object('qty', round(d.qty, 4), 'batches', d.batches)), '{}'::jsonb)
    into v_md from public.stock_prep__made(p_loc, v_today) d where v_from = v_today;

  for m in
    select r.id as recipe_id, s.site_recipe_id, si.site_item_id as item, r.name, ii.base_unit as unit,
           greatest(coalesce(ii.on_hand, 0), 0) as on_hand, r.yield_qty, r.yield_unit,
           nullif(r.shelf_life_days, 0) as keeps, coalesce(pr.lead_days, 0) as lead, pr.prep_days,
           coalesce(pr.use_forecast, true) as use_fc, pr.par_by_day as par,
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
      into v_fc from generate_series(0, v_h - 1) g(k);

    -- 20270130a (Peter, 16 Dec 2026: the forecast always wins): a day's need is the forecast when the
    -- item uses it and the forecast needs some that day; else the prep par set for that weekday; else
    -- none. The choice is made on the WHOLE day (review, 16 Dec: a forecast already half sold today must
    -- not fall back to the full par); then today's need, whichever it is, is cut to the part of the day
    -- still to come (v_share).
    v_need := array_fill(0::numeric, array[v_h]);
    v_from_w := array_fill(null::text, array[v_h]);
    for k in 0 .. v_h - 1 loop
      v_par := case when m.par is not null then m.par[extract(dow from v_from + k)::integer + 1] end;
      if m.use_fc and v_fc[k + 1] > 0 then
        v_need[k + 1] := v_fc[k + 1]; v_from_w[k + 1] := 'forecast';
      elsif v_par is not null and v_par > 0 then
        v_need[k + 1] := v_par; v_from_w[k + 1] := 'par';
      end if;
    end loop;
    v_need[1] := round(v_need[1] * v_share, 4);

    -- already decided for a day: the site's fixed prep schedule and batches planned by hand, each in its own
    -- unit turned into the base unit (20270130a: '1 batch' of 10 l counted as 1 l). A unit that cannot be
    -- read is left out here and named in unreadable.
    v_made := coalesce((v_md -> m.item::text ->> 'qty')::numeric, 0);
    select array_agg(
             coalesce((select sum(public.stock_prep__base(p.qty, p.unit, m.item, m.batch))
                         from prep_schedule p
                        where p.location_id = p_loc and p.active and p.output_item_id = m.item and p.qty > 0
                          and (p.days_of_week is null or cardinality(p.days_of_week) = 0 or extract(dow from v_from + g.k)::integer = any(p.days_of_week))), 0)
             order by g.k)
      into v_sched from generate_series(0, v_h - 1) g(k);
    -- a batch planned by hand for today still counts as planned once it is done: made is taken off below
    select array_agg(
             coalesce((select sum(public.stock_prep__base(b.planned_qty, b.output_unit, m.item, m.batch))
                         from production_batches b
                        where b.location_id = p_loc and b.output_item_id = m.item and b.schedule_id is null
                          and ((b.status = 'PLANNED' and coalesce(b.planned_for, b.created_at::date) = v_from + g.k)
                               or (b.status = 'COMPLETED' and b.planned_for = v_from + g.k and v_from + g.k = v_today))), 0)
             order by g.k)
      into v_plan from generate_series(0, v_h - 1) g(k);
    -- TODAY IS WHAT IS LEFT: less what was made today (it is on hand now), the schedule first, never below 0
    if v_made > 0 then
      v_schl := greatest(0, v_sched[1] - v_made);
      v_plan[1] := greatest(0, v_plan[1] - greatest(0, v_made - v_sched[1]));
      v_sched[1] := v_schl;
    end if;
    select array_agg(round(v_sched[g.k + 1] + v_plan[g.k + 1], 4) order by g.k) into v_fixed from generate_series(0, v_h - 1) g(k);
    -- today's cooks still waiting in a unit that cannot be read, by name
    v_bad := '[]'::jsonb;
    if v_from = v_today then
      select coalesce(jsonb_agg(jsonb_build_object('schedule_id', x.schedule_id, 'name', x.name, 'qty', x.qty, 'unit', x.unit) order by x.name, x.qty), '[]'::jsonb)
        into v_bad
        from (select p.id as schedule_id, p.name, coalesce(b.planned_qty, p.qty) as qty, coalesce(b.output_unit, p.unit) as unit
                from prep_schedule p
                left join production_batches b on b.location_id = p_loc and b.schedule_id = p.id and b.planned_for = v_today and b.status <> 'CANCELLED'
               where p.location_id = p_loc and p.active and p.output_item_id = m.item and p.qty > 0
                 and (p.days_of_week is null or cardinality(p.days_of_week) = 0 or extract(dow from v_today)::integer = any(p.days_of_week))
                 and coalesce(b.status, 'PLANNED') = 'PLANNED'
              union all
              select null, b.output_name, b.planned_qty, b.output_unit
                from production_batches b
               where b.location_id = p_loc and b.output_item_id = m.item and b.status = 'PLANNED' and b.schedule_id is null
                 and coalesce(b.planned_for, b.created_at::date) = v_today) x
       where x.qty > 0 and public.stock_prep__base(x.qty, x.unit, m.item, m.batch) is null;
    end if;

    select coalesce(jsonb_object_agg((c.make_day - v_from)::text, jsonb_build_object('qty', c.qty, 'by_name', c.set_by_name, 'at', c.set_at)), '{}'::jsonb)
      into v_chg
      from stock_prep_plan_changes c
     where c.location_id = p_loc and c.recipe_id = m.recipe_id and c.make_day >= v_from and c.make_day < v_from + v_h;

    v_any := v_chg <> '{}'::jsonb or exists (select 1 from unnest(v_need) x where x > 0) or exists (select 1 from unnest(v_fixed) x where x > 0) or v_made > 0 or v_bad <> '[]'::jsonb;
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
    v_why := '{}'::jsonb;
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
          -- 20270201a: why there is a top up: the forecast days and the par days this batch covers (first and last
          -- with a need), the prep par, and the dishes still to sell on the forecast days (today: the part of the
          -- day still to come). Two dishes of one name are one.
          if k < v_n then
            v_why := v_why || jsonb_build_object(k::text, (
              select jsonb_build_object('fc_from', min(j) filter (where v_from_w[j + 1] = 'forecast'), 'fc_to', max(j) filter (where v_from_w[j + 1] = 'forecast'),
                                        'par_from', min(j) filter (where v_from_w[j + 1] = 'par'), 'par_to', max(j) filter (where v_from_w[j + 1] = 'par'),
                                        'forecast', round(sum(v_need[j + 1]) filter (where v_from_w[j + 1] = 'forecast'), 4),
                                        'par', sum(m.par[extract(dow from v_from + j)::integer + 1]) filter (where v_from_w[j + 1] = 'par'))
                from generate_series(v_r, v_to) j where v_need[j + 1] > 0)
              || (select jsonb_build_object('dishes', coalesce(jsonb_agg(jsonb_build_object('name', z.name, 'n', z.n) order by z.rn) filter (where z.rn <= 3), '[]'::jsonb),
                                            'more', greatest(count(*) - 3, 0) + coalesce(max(z.rest), 0))
                    from (select x.name, sum(x.n) as n, row_number() over (order by sum(x.n * x.u) desc, x.name) as rn, max(x.rest) as rest
                            from (select e ->> 'name' as name, (e ->> 'u')::numeric as u,
                                         (select sum((e -> 'd' ->> j::text)::numeric * case when j = 0 then v_share else 1 end)
                                            from generate_series(v_r, v_to) j where v_from_w[j + 1] = 'forecast' and v_need[j + 1] > 0) as n,
                                         (select max((t.r -> 'rest' ->> j::text)::integer)
                                            from generate_series(v_r, v_to) j, (select q as r from jsonb_array_elements(coalesce(v_fp -> 'why' -> m.item::text, '[]'::jsonb)) q where q ? 'rest') t
                                           where v_from_w[j + 1] = 'forecast' and v_need[j + 1] > 0) as rest
                                    from jsonb_array_elements(coalesce(v_fp -> 'why' -> m.item::text, '[]'::jsonb)) e where e ? 'name') x
                           where x.n > 0 group by x.name) z));
          end if;
        end if;
      end if;
      v_sugg[k + 1] := v_sg;
      -- a person's amount is for the whole day: today it is less what was made already
      v_mk := case when v_chg ? k::text then greatest(0, (v_chg -> k::text ->> 'qty')::numeric - case when k = 0 then v_made else 0 end) else v_sg end;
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
      'use_forecast', m.use_fc, 'par', to_jsonb(m.par), 'forecast', to_jsonb(v_fc[1:v_n]), 'need_from', to_jsonb(v_from_w[1:v_n]),
      'scheduled', to_jsonb(v_sched[1:v_n]), 'planned', to_jsonb(v_plan[1:v_n]),
      'need', to_jsonb(v_need[1:v_n]), 'make', to_jsonb(v_make[1:v_n]), 'suggested', to_jsonb(v_sugg[1:v_n]),
      'short', to_jsonb(v_short[1:v_n]),
      'changed', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v_chg) e where e.key::integer < v_n),
      'runs_out_k', v_ro, 'runs_out', case when v_ro is not null then v_from + v_ro end,
      'first_ready_k', v_first,
      'late', v_ro is not null and (v_first is null or v_ro < v_first),
      'made', jsonb_build_object('qty', v_made, 'batches', coalesce(v_md -> m.item::text -> 'batches', '[]'::jsonb)), 'unreadable', v_bad,
      'done_qty', v_tk.qty, 'ticks', v_tk.ticks, 'why', v_why);
  end loop;

  -- 20270130a: every item this site makes in batches, for + Add a line (an item with nothing planned yet)
  select coalesce(jsonb_agg(jsonb_build_object('recipe_id', x.recipe_id, 'site_recipe_id', x.site_recipe_id, 'output_item_id', x.item,
                                               'name', x.name, 'unit', x.unit, 'batch', x.batch) order by lower(x.name), x.recipe_id), '[]'::jsonb)
    into v_items
    from (select r.id as recipe_id, s.site_recipe_id, si.site_item_id as item, r.name, ii.base_unit as unit,
                 case when r.yield_qty > 0 then public.stock_qty_to_base(r.yield_qty, r.yield_unit, si.site_item_id) end as batch
            from stock_co_recipe_sites s
            join stock_co_recipes r on r.id = s.recipe_id and r.archived_at is null and r.kind in ('batch', 'prep') and r.output_item_id is not null
            join stock_co_item_sites si on si.item_id = r.output_item_id and si.location_id = p_loc and si.supply_mode = 'batches'
            join inventory_items ii on ii.id = si.site_item_id
           where s.location_id = p_loc and s.on_here
           limit 1000) x;

  return jsonb_build_object(
    'business_day', v_today, 'items', v_items, 'from', v_from, 'ahead', v_from - v_today, 'today_share', round(v_share, 3),
    'days', (select coalesce(jsonb_agg(d order by (d ->> 'k')::integer), '[]'::jsonb) from jsonb_array_elements(v_fp -> 'days') d where (d ->> 'k')::integer < v_n),
    'basis', v_fp -> 'basis', 'rows', v_rows);
end
$function$;

-- What was prepped on a day already passed, for the Prep page. Read only.
create or replace function public.stock_prep_past(p_loc uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_today date;
  v_rows jsonb;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  perform public.stock_co__read_scope(v_org, array[p_loc]);
  v_today := public.stock_co__today(p_loc);
  if p_day is null or p_day >= v_today or p_day < v_today - 400 then
    raise exception 'Pick a day before today.' using errcode = '22023';
  end if;
  with md as (
    -- each batch with the business day it was really recorded on: a planned batch can be completed late
    select d.item, d.qty, (select jsonb_agg(b || jsonb_build_object('day', (select v.business_day from public.stock_co__venue_day(p_loc, (b ->> 'at')::timestamptz) v)) order by b ->> 'at', b ->> 'id')
                             from jsonb_array_elements(d.batches) b) as batches
      from public.stock_prep__made(p_loc, p_day) d
  ), sc as (
    -- the fixed schedule of that weekday that nobody ever turned into a batch (the app was not opened that
    -- day). Only a line as it stood then: one added or changed since says nothing about that day.
    select s.output_item_id as item, s.name, s.qty, s.unit, public.stock_prep__base(s.qty, s.unit, s.output_item_id, bz.batch) as base
      from prep_schedule s
      join stock_co_item_sites si on si.site_item_id = s.output_item_id and si.location_id = p_loc and si.supply_mode = 'batches'
      left join lateral (
        select public.stock_qty_to_base(r.yield_qty, r.yield_unit, s.output_item_id) as batch
          from stock_co_recipes r join stock_co_recipe_sites rs on rs.recipe_id = r.id and rs.location_id = p_loc and rs.on_here
         where r.output_item_id = si.item_id and r.archived_at is null and r.kind in ('batch', 'prep') and r.yield_qty > 0
         order by r.id limit 1) bz on true
     where s.location_id = p_loc and s.active and s.qty > 0
       and (s.days_of_week is null or cardinality(s.days_of_week) = 0 or extract(dow from p_day)::integer = any(s.days_of_week))
       and greatest(coalesce(s.created_at, '-infinity'), coalesce(s.updated_at, '-infinity')) < (p_day + 1)::timestamptz
       and not exists (select 1 from production_batches b where b.location_id = p_loc and b.schedule_id = s.id and b.planned_for = p_day)
  ), sk as (
    select sc.item, jsonb_agg(jsonb_build_object('name', sc.name, 'qty', sc.qty, 'unit', sc.unit) order by sc.name, sc.qty) as w
      from sc left join md on md.item = sc.item
     group by sc.item, md.qty having coalesce(md.qty, 0) < sum(coalesce(sc.base, 0)) - 0.0001 or (md.qty is null and bool_or(sc.base is null))
  ), wt as (
    select b.output_item_id as item, jsonb_agg(jsonb_build_object('name', b.output_name, 'qty', b.planned_qty, 'unit', b.output_unit) order by b.created_at, b.id) as w
      from production_batches b
     where b.location_id = p_loc and b.status = 'PLANNED' and b.output_item_id is not null and b.planned_qty > 0
       and coalesce(b.planned_for, b.created_at::date) = p_day
     group by 1
  ), ch as (
    select distinct on (si.site_item_id) si.site_item_id as item, c.qty, c.set_by_name
      from stock_prep_plan_changes c
      join stock_co_recipes r on r.id = c.recipe_id
      join stock_co_item_sites si on si.item_id = r.output_item_id and si.location_id = p_loc
     where c.location_id = p_loc and c.make_day = p_day
     order by si.site_item_id, c.set_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'output_item_id', ii.id, 'name', ii.name, 'unit', ii.base_unit, 'batch', bt.batch,
           'made', jsonb_build_object('qty', coalesce(md.qty, 0), 'batches', coalesce(md.batches, '[]'::jsonb)),
           'not_made', coalesce(wt.w, '[]'::jsonb) || coalesce(sk.w, '[]'::jsonb),
           'changed', case when ch.item is not null then jsonb_build_object('qty', ch.qty, 'by_name', ch.set_by_name) end)
           order by lower(ii.name), ii.id), '[]'::jsonb)
    into v_rows
    from (select md.item from md union select wt.item from wt union select ch.item from ch union select sk.item from sk) i
    join inventory_items ii on ii.id = i.item and ii.location_id = p_loc
    left join md on md.item = i.item
    left join wt on wt.item = i.item
    left join ch on ch.item = i.item
    left join sk on sk.item = i.item
    left join lateral (
      select public.stock_qty_to_base(r.yield_qty, r.yield_unit, ii.id) as batch
        from stock_co_item_sites si
        join stock_co_recipes r on r.output_item_id = si.item_id and r.archived_at is null and r.kind in ('batch', 'prep') and r.yield_qty > 0
        join stock_co_recipe_sites s on s.recipe_id = r.id and s.location_id = p_loc and s.on_here
       where si.site_item_id = ii.id and si.location_id = p_loc
       order by r.id limit 1) bt on true;
  return jsonb_build_object('business_day', v_today, 'day', p_day, 'tz', (select c.timezone from public.stock_co__clock_of(p_loc) c), 'rows', v_rows);
end
$function$;

revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.stock_forecast_plan_core(uuid, date, integer) to service_role;
revoke all on function public.stock_prep_plan_core(uuid, integer, date) from public, anon, authenticated;
grant execute on function public.stock_prep_plan_core(uuid, integer, date) to service_role;
revoke all on function public.stock_forecast_plan(uuid, date, integer) from public, anon;
grant execute on function public.stock_forecast_plan(uuid, date, integer) to authenticated, service_role;
revoke all on function public.stock_prep_past(uuid, date) from public, anon;
grant execute on function public.stock_prep_past(uuid, date) to authenticated;

notify pgrst, 'reload schema';

select to_regprocedure('public.stock_prep_past(uuid,date)') is not null
       and position('20270201a' in pg_get_functiondef('public.stock_prep_plan_core(uuid,integer,date)'::regprocedure)) > 0
       and not has_function_privilege('anon', 'public.stock_prep_past(uuid,date)', 'execute')
       and not has_function_privilege('authenticated', 'public.stock_prep_plan_core(uuid,integer,date)', 'execute') as prep_finish_ready;
