-- 20270127a_OPS_stock_forecast_modifiers.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds two tables, three functions, one hourly   #
-- #  job, and changes the forecast body. Nothing a sale runs changes.        #
-- #  Safe to run twice, safe during service.                                 #
-- #                                                                          #
-- #  ORDER: run this AFTER the release with the new Forecast screen is       #
-- #  live, and 5 minutes after it (open Back Office tabs take up to 5        #
-- #  minutes to update). The old screen would list add ons as if they        #
-- #  were items sold. The new screen is safe before this runs: it says       #
-- #  add ons are not counted yet.                                            #
-- ############################################################################
--
-- WHY: the stock forecast did not count add ons. Extra cheese is taken off stock when it sells (the
-- sale take off, stock_explode_lines rule R2), but the forecast planned only the items themselves,
-- from the sales day totals, which hold no add ons. So Stock needed by day, the prep plan, the Order
-- pad's Fill from forecast, par suggestions and run out notes never planned for them.
--   stock_forecast_addon_days       NEW table. Per site, business day, item and order type: how many
--       of the item were sold, how many of each add on went with it, and each set of add ons a line
--       carried (for the option rules, which can be added later and then apply to every past day).
--   stock_forecast_addon_built      NEW table. Which business days of a site are counted, and when.
--   stock_forecast_addons_rebuild   NEW. Counts a site's days again from its finished orders, with
--       the same orders and lines the sales day totals count (voided and demo checks out, voided
--       lines out, quantity above 0). It reads closed_checks and writes only the two new tables.
--   _stock_forecast_addons_catch_up NEW. One site: the days of the last 57 not counted yet, and the
--       last 2 ended days again (a void made the next day), then rows over 70 days old go.
--   stock_forecast_addons_run       NEW procedure on its own hourly job: every site with recipe
--       links, the one counted longest ago first, each site in its own transaction. Hourly, not in
--       the 03:40 UTC nightly run, because that is mid evening at a US site.
--   stock_forecast_plan_core        CHANGED (its newest body, 20270124a, with only this added):
--       each add on is counted at the rate it was really picked per item and order type, over the
--       same trading days the item mix uses, by weekday where the item sold that weekday (else over
--       all of them), times the item's own forecast. An item and order type with no count of its
--       own goes at the item's rate over every order type; the take still goes by the row's own
--       order type. Two faults of the item mix are mended on the way, as the trickle up needs
--       (for the same orders, the plan is what the sale takes):
--       - a new site's blend. The starting mix was added as dine in on top of the site's own rate
--         in full for every other order type: 35 Margheritas a day where its own sales and its
--         starting mix both said 20. Now an item is blended as one item over every order type,
--         as the screen says (N% from its own sales so far, the rest from its starting mix), then
--         spread over the order types it sells in here (that weekday, else every trading day,
--         else dine in). Its add ons then go at the rate of each order type, like its own sales.
--         A weekday the site has not traded yet goes by its own sales over every trading day, not
--         by 0: 3 days in, such a weekday planned 17.86 Margheritas where both said 20, and nothing
--         of an item the starting mix never had. Only a site with a starting mix still within its
--         first 4 weeks moves; a site with no starting mix is not changed.
--       - a check with no order type. The sales day totals keep it as 'unknown', and the forecast
--         planned it as 'unknown' (only recipe lines with no order type), where a sale takes it as
--         dine in (stock_norm_order_type of null). Now it is planned as dine in too.
--       Its stock goes through stock_explode_lines, the function a real sale uses: an add on that
--       is a menu item is a unit of its own; a line whose add ons meet an option rule of its item
--       keeps its whole set of add ons and goes through the take off as it is, in place of the
--       item's own take for its share, so replace and remove apply as they would at a sale. A
--       removed add on and an instruction count nothing. The add on stock is part of 'direct', so
--       the prep plan, the Order pad, par suggestions and run out notes get it with no change of
--       their own; 'add_ons' per stock item says how much of its need came from add ons, taken
--       straight or through a made item (Garlic in a garlic sauce made in batches), the add ons
--       are in 'menu' with add_on true, and basis.add_ons is true. A site with no add on sales, no
--       starting mix share and no check without an order type gets the same answer as before.
-- Nothing a sale runs, the sales day totals and their drain are not changed. stock_explode_lines is
-- not changed. The add on counts lag a finished day by up to an hour; the forecast never uses today.
-- ROLLBACK: 20270127a_OPS_stock_forecast_modifiers_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_forecast_plan_core(uuid,date,integer)') is null or to_regprocedure('public.stock_explode_lines(uuid,jsonb,text,text)') is null then
    raise exception 'Run 20270120a to 20270125a (the forecast plan, the prep plan and the run out notes) first. Nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regprocedure('cron.unschedule(bigint)') is null then
    raise exception 'pg_cron is not there (cron.schedule). Nothing was changed.';
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------------------------
-- The two tables. Closed: only the functions below read or write them.
-- ---------------------------------------------------------------------------------------------
create table if not exists public.stock_forecast_addon_days (
  location_id   uuid not null,
  business_day  date not null,
  menu_item_id  text not null,
  order_type    text not null,
  kind          text not null check (kind in ('p', 'u', 's')),
  key           text not null,
  sig           jsonb,
  qty           numeric not null,
  lines         integer not null,
  primary key (location_id, business_day, menu_item_id, order_type, kind, key)
);
comment on table public.stock_forecast_addon_days is
  'Add ons sold per site and business day (20270127a), for the stock forecast. Per item (menu_item_id, the line''s itemId else id) and order type (as the sales day totals store it): kind p (key '''') = how many of the item were sold; kind u (key = the add on''s menu item) = how many of that add on went with it (line qty x add on qty; a menu item, not an instruction, above 0); kind s (key = md5 of sig) = each set of add ons a line carried (sig: sorted [{k: itemId else id, i: itemId when it is one, q: quantity, x: instruction}], removed ones left out), for the option rules. Written only by stock_forecast_addons_rebuild.';
create table if not exists public.stock_forecast_addon_built (
  location_id   uuid not null,
  business_day  date not null,
  lines         integer not null default 0,
  built_at      timestamptz not null default now(),
  primary key (location_id, business_day)
);
comment on table public.stock_forecast_addon_built is
  'Which business days of a site stock_forecast_addon_days holds, and when they were counted (20270127a). Written only by stock_forecast_addons_rebuild.';
alter table public.stock_forecast_addon_days enable row level security;
alter table public.stock_forecast_addon_built enable row level security;
revoke all on table public.stock_forecast_addon_days from public, anon, authenticated, service_role;
revoke all on table public.stock_forecast_addon_built from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- stock_forecast_addons_rebuild: one site's business days p_from to p_to counted again from its
-- finished orders. The orders and lines of sales_day_sums_rebuild (the venue day by the venue
-- clock, voided and demo checks out, voided lines out, quantity above 0); each add on as the sale
-- take off reads it (stock_js_key, stock_js_truthy, stock_js_qty).
-- ---------------------------------------------------------------------------------------------
create or replace function public.stock_forecast_addons_rebuild(p_location uuid, p_from date, p_to date)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_tz     text;
  v_start  time;
  v_lt     text;
  v_lo     timestamptz;
  v_hi     timestamptz;
  v_rows   integer := 0;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') in ('authenticated', 'anon') then
    raise exception 'Add on counts are made by the hourly stock job only.' using errcode = '42501';
  end if;
  if p_location is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'stock_forecast_addons_rebuild: a site, and from and to dates with from first, at most 400 days.' using errcode = '22023';
  end if;
  if not exists (select 1 from locations l where l.id = p_location) then
    raise exception 'stock_forecast_addons_rebuild: that site was not found.' using errcode = '22023';
  end if;
  select k.timezone, k.day_start into v_tz, v_start from public.stock_co__clock_of(p_location) k;
  v_lo := public.stock_co__day_start_at(p_from, v_start, v_tz);
  v_hi := public.stock_co__day_start_at(p_to + 1, v_start, v_tz);
  v_lt := current_setting('lock_timeout');
  perform set_config('lock_timeout', '2s', true);
  perform pg_advisory_xact_lock(hashtext('stock_forecast_addons:' || p_location::text));
  perform set_config('lock_timeout', v_lt, true);

  delete from stock_forecast_addon_days where location_id = p_location and business_day between p_from and p_to;

  -- the venue days worked out once; the orders read by the site and close time index in one range
  with b as materialized (
    select g::date as day,
           public.stock_co__day_start_at(g::date, v_start, v_tz) as lo,
           public.stock_co__day_start_at(g::date + 1, v_start, v_tz) as hi
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g
  ),
  chk as (
    select b.day, coalesce(c.order_type, 'unknown') as ot, c.items
      from closed_checks c
      join b on c.closed_at >= b.lo and c.closed_at < b.hi
     where c.location_id = p_location::text and c.closed_at >= v_lo and c.closed_at < v_hi
       and not (c.voided is true or coalesce(c.status, '') in ('void', 'voided'))
       and not public._sales_is_demo(c.id)
       and jsonb_typeof(c.items) = 'array'
  ),
  ln as materialized (
    select k.day, k.ot,
           coalesce(public.stock_js_key(o.l -> 'itemId'), public.stock_js_key(o.l -> 'id')) as mid,
           public.stock_js_qty(o.l -> 'qty') as q,
           (select coalesce(jsonb_agg(z.e order by z.e ->> 'k', coalesce(z.e ->> 'i', ''), (z.e ->> 'q')::numeric, z.e ->> 'x'), '[]'::jsonb)
              from (select jsonb_build_object(
                             'k', coalesce(public.stock_js_key(md -> 'itemId'), public.stock_js_key(md -> 'id')),
                             'i', case when public.stock_js_truthy(md -> 'itemId') then public.stock_js_key(md -> 'itemId') end,
                             'q', public.stock_js_qty(md -> 'qty'),
                             'x', public.stock_js_truthy(md -> '_instruction')) as e
                      from jsonb_array_elements(case when jsonb_typeof(o.l -> 'mods') = 'array' then o.l -> 'mods' else '[]'::jsonb end) as md
                     where jsonb_typeof(md) = 'object'
                       and not public.stock_js_truthy(md -> 'removed')
                       and coalesce(public.stock_js_key(md -> 'itemId'), public.stock_js_key(md -> 'id')) is not null) z) as sig
      from chk k
     cross join lateral jsonb_array_elements(k.items) as o(l)
     where jsonb_typeof(o.l) = 'object' and not public.stock_js_truthy(o.l -> 'voided')
  ), sold as materialized (
    select l.day, l.ot, l.mid, l.q, l.sig from ln l where l.mid is not null and l.q > 0
  )
  insert into stock_forecast_addon_days (location_id, business_day, menu_item_id, order_type, kind, key, sig, qty, lines)
  -- p: the item's lines
  select p_location, s.day, s.mid, s.ot, 'p', '', null::jsonb, sum(s.q), count(*)::integer
    from sold s
   group by s.day, s.mid, s.ot
  union all
  -- u: each add on sold as a unit of its own (rule R2 of the take off, less the rule match)
  select p_location, s.day, s.mid, s.ot, 'u', e.v ->> 'i', null::jsonb, sum(s.q * (e.v ->> 'q')::numeric), count(*)::integer
    from sold s
   cross join lateral jsonb_array_elements(s.sig) as e(v)
   where e.v ->> 'i' is not null and not (e.v ->> 'x')::boolean and (e.v ->> 'q')::numeric > 0
   group by s.day, s.mid, s.ot, e.v ->> 'i'
  union all
  -- s: each set of add ons a line carried (lines with none are in p)
  select p_location, s.day, s.mid, s.ot, 's', md5(s.sig::text), s.sig, sum(s.q), count(*)::integer
    from sold s
   where s.sig <> '[]'::jsonb
   group by s.day, s.mid, s.ot, s.sig;
  get diagnostics v_rows = row_count;

  insert into stock_forecast_addon_built (location_id, business_day, lines, built_at)
  select p_location, g::date,
         coalesce((select sum(a.lines) from stock_forecast_addon_days a where a.location_id = p_location and a.business_day = g::date and a.kind = 'p'), 0),
         now()
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g
  on conflict (location_id, business_day) do update set lines = excluded.lines, built_at = excluded.built_at;
  return v_rows;
end
$function$;

-- ---------------------------------------------------------------------------------------------
-- _stock_forecast_addons_catch_up: one site. Every day of the last 57 ended days not counted yet,
-- and the last 2 ended days again, in one read; then rows over 70 days old go. Days counted.
-- ---------------------------------------------------------------------------------------------
create or replace function public._stock_forecast_addons_catch_up(p_location uuid)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_today date;
  v_from date;
begin
  v_today := public.stock_co__today(p_location);
  select min(g::date) into v_from
    from generate_series((v_today - 57)::timestamp, (v_today - 3)::timestamp, interval '1 day') as g
   where not exists (select 1 from stock_forecast_addon_built b where b.location_id = p_location and b.business_day = g::date);
  v_from := least(coalesce(v_from, v_today - 2), v_today - 2);
  perform public.stock_forecast_addons_rebuild(p_location, v_from, v_today - 1);
  delete from stock_forecast_addon_days where location_id = p_location and business_day < v_today - 70;
  delete from stock_forecast_addon_built where location_id = p_location and business_day < v_today - 70;
  return v_today - v_from;
end
$function$;

-- ---------------------------------------------------------------------------------------------
-- stock_forecast_addons_run: the hourly job. One run at a time (every transaction takes the run
-- lock first and returns at once without it). Every site with recipe links, the one counted
-- longest ago first, each in its own transaction; one site's fault never stops the others. Stops
-- starting sites after p_budget_s seconds; the next hour goes on. An invoker procedure (a definer
-- one cannot commit), so every name is schema qualified.
-- ---------------------------------------------------------------------------------------------
create or replace procedure public.stock_forecast_addons_run(p_budget_s integer default 120)
 language plpgsql
as $function$
declare
  v_t0    timestamptz := clock_timestamp();
  v_lock  bigint := hashtextextended('stock_forecast_addons_run', 0);
  v_locs  uuid[];
  v_loc   uuid;
begin
  if not pg_try_advisory_xact_lock(v_lock) then
    return;
  end if;
  select coalesce(array_agg(x.id order by x.last nulls first, x.id), '{}'::uuid[]) into v_locs
    from (select l.id, (select max(b.built_at) from public.stock_forecast_addon_built b where b.location_id = l.id) as last
            from public.locations l
           where exists (select 1 from public.menu_item_recipes r where r.location_id = l.id)) x;
  -- the rows of a site that is gone
  delete from public.stock_forecast_addon_days a
   where a.location_id in (select b.location_id from public.stock_forecast_addon_built b
                            where not exists (select 1 from public.locations l where l.id = b.location_id));
  delete from public.stock_forecast_addon_built b where not exists (select 1 from public.locations l where l.id = b.location_id);
  commit;
  foreach v_loc in array v_locs loop
    exit when clock_timestamp() - v_t0 > make_interval(secs => p_budget_s);
    if not pg_try_advisory_xact_lock(v_lock) then
      return;
    end if;
    begin
      perform public._stock_forecast_addons_catch_up(v_loc);
    exception when others then
      raise warning 'stock_forecast_addons_run: site % not counted this hour: %', v_loc, left(sqlstate || ' ' || sqlerrm, 400);
    end;
    commit;
  end loop;
end
$function$;

-- ---------------------------------------------------------------------------------------------
-- stock_forecast_plan_core: the 20270124a body with the add ons counted (marked 20270127a).
-- ---------------------------------------------------------------------------------------------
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
                   limit 500) t)
    into v_add, v_amenu;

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

  return jsonb_build_object(
    'location_id', p_loc, 'today', v_today, 'from', v_from, 'days', v_days,
    'basis', jsonb_build_object('own_days', coalesce(v_own, 0), 'window_days', v_win, 'seed', v_seed, 'own_weight', round(v_w, 3), 'add_ons', true, 'add_on_days', coalesce(v_adays, 0), 'quiet_day_floor', round(v_floor, 2)),
    'menu', v_menu, 'stock', v_stock, 'no_recipe', v_norec);
end
$function$;

revoke all on function public.stock_forecast_plan_core(uuid, date, integer) from public, anon, authenticated;
revoke all on function public.stock_forecast_addons_rebuild(uuid, date, date) from public, anon, authenticated;
revoke all on function public._stock_forecast_addons_catch_up(uuid) from public, anon, authenticated;
revoke all on procedure public.stock_forecast_addons_run(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The hourly job (the 0a pattern: any job of that exact name first goes, then it is made).
-- ---------------------------------------------------------------------------------------------
do $cron$
declare
  j record;
begin
  for j in select c.jobid from cron.job c where c.jobname = 'stock-forecast-addons' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('stock-forecast-addons', '17 * * * *', 'call public.stock_forecast_addons_run();');
end
$cron$;

-- ---------------------------------------------------------------------------------------------
-- The fill: every site with recipe links counted for its last 57 days now, for up to 90 seconds
-- (about a second a busy site). It reads finished orders and writes only the new tables. A site
-- not reached, or one that fails, is counted by the hourly job.
-- ---------------------------------------------------------------------------------------------
do $fill$
declare
  v_t0 timestamptz := clock_timestamp();
  v_loc uuid;
begin
  for v_loc in select l.id from locations l where exists (select 1 from menu_item_recipes r where r.location_id = l.id) order by l.id
  loop
    exit when clock_timestamp() - v_t0 > interval '90 seconds';
    begin
      perform public._stock_forecast_addons_catch_up(v_loc);
    exception when others then
      raise notice 'Add ons at site % are not counted yet (%). The hourly job tries again.', v_loc, sqlerrm;
    end;
  end loop;
end
$fill$;
analyze public.stock_forecast_addon_days;
analyze public.stock_forecast_addon_built;

notify pgrst, 'reload schema';

select (select count(distinct b.location_id) from stock_forecast_addon_built b) as sites_counted,
       (select count(*) from locations l where exists (select 1 from menu_item_recipes r where r.location_id = l.id)) as sites_with_recipes,
       (select count(*) from stock_forecast_addon_days where kind = 'p') as item_rows,
       (select count(*) from stock_forecast_addon_days where kind = 'u') as add_on_rows,
       exists (select 1 from cron.job c where c.jobname = 'stock-forecast-addons' and c.schedule = '17 * * * *') as job_ok,
       (select relrowsecurity from pg_class where oid = 'public.stock_forecast_addon_days'::regclass)
   and (select relrowsecurity from pg_class where oid = 'public.stock_forecast_addon_built'::regclass)
   and not has_table_privilege('authenticated', 'public.stock_forecast_addon_days', 'select')
   and not has_table_privilege('anon', 'public.stock_forecast_addon_days', 'select')
   and not has_function_privilege('authenticated', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute')
   and not has_function_privilege('authenticated', 'public.stock_forecast_addons_rebuild(uuid,date,date)', 'execute') as closed_ok,
       position('stock_forecast_addon_days' in pg_get_functiondef('public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure)) > 0 as core_counts_add_ons;
