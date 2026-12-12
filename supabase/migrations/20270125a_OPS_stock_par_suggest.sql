-- 20270125a_OPS_stock_par_suggest.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds ONE function. Changes nothing that        #
-- #  exists. No table, no data. Safe to run twice, safe during service.      #
-- ############################################################################
--
-- WHY (the stock forecast flow, steps 7 and 8): a par by day of the week could be typed but nobody
-- was told what it should be. This works one out for one item at one site, as a suggestion: the
-- person checks it, changes it and saves it through the screen as before. Nothing is saved here.
--   need on a weekday = what the sales forecast needs of the item on that weekday, through the
--                       recipes (stock_forecast_plan's need, what made items take included), the
--                       average of the next 14 days. The forecast's item mix is the site's own real
--                       sales, so the par follows what the site really sells.
--   delivery days     = the item's supplier at this site: the site's order rules, else the
--                       supplier's delivery days
--   par on a day      = the need of that day and of every day after it up to the next delivery,
--                       plus the delivery day itself as one safety day
-- A site that has not opened yet is worked out from its first forecast day.
-- ROLLBACK: 20270125a_OPS_stock_par_suggest_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_forecast_plan_core(uuid,date,integer)') is null then
    raise exception 'Run 20270124a_OPS_stock_prep_runouts.sql first. Nothing was changed.';
  end if;
end
$guard$;

create or replace function public.stock_par_suggest(p_loc uuid, p_item uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_org uuid;
  v_item uuid;
  v_today date;
  v_from date;
  v_plan jsonb;
  v_row jsonb;
  v_sup uuid;
  v_sup_name text;
  v_dows integer[];
  v_need numeric[] := array_fill(0::numeric, array[7]);   -- index dow + 1, 0 = Sunday
  v_par jsonb := '{}'::jsonb;
  v_sum numeric;
  v_j integer;
  v_any boolean;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  if v_org is null or p_item is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  perform public.stock_co__read_scope(v_org, array[p_loc]);
  -- the item at this site: its company id or its site id
  select ii.id into v_item
    from inventory_items ii
    left join stock_co_item_sites si on si.site_item_id = ii.id and si.location_id = p_loc
   where ii.location_id = p_loc and ii.archived_at is null and (ii.id = p_item or si.item_id = p_item)
   order by (ii.id = p_item) desc
   limit 1;
  if v_item is null then
    raise exception 'That item is not at this site.' using errcode = '55000';
  end if;

  v_today := public.stock_co__today(p_loc);
  -- a site that has not opened yet: from its first forecast day
  select least(greatest(min(f.forecast_date), v_today), v_today + 400) into v_from
    from wf_sales_forecast f where f.location_id = p_loc and f.forecast_date >= v_today and f.amount > 0;
  v_from := coalesce(v_from, v_today);

  v_plan := public.stock_forecast_plan_core(p_loc, v_from, 14);
  select s into v_row from jsonb_array_elements(v_plan -> 'stock') s where s ->> 'inventory_item_id' = v_item::text limit 1;
  -- the average need of each weekday over the 14 days (two of each)
  select array_agg(coalesce(z.q, 0) order by d.dow)
    into v_need
    from generate_series(0, 6) d(dow)
    left join (select extract(dow from v_from + g.k)::integer as dow,
                      avg(coalesce((v_row -> 'direct' ->> g.k::text)::numeric, 0) + coalesce((v_row -> 'via' ->> g.k::text)::numeric, 0)) as q
                 from generate_series(0, 13) g(k) group by 1) z on z.dow = d.dow;
  v_any := exists (select 1 from unnest(v_need) x where x > 0);

  -- the item's supplier here, and the days that supplier delivers to this site
  select coalesce(ii.default_supplier_id,
                  (select sp.supplier_id from supplier_products sp
                    where sp.location_id = p_loc and sp.inventory_item_id = ii.id and sp.archived_at is null
                    order by sp.is_preferred desc nulls last, sp.created_at, sp.id limit 1))
    into v_sup from inventory_items ii where ii.id = v_item;
  select s.name into v_sup_name from suppliers s where s.id = v_sup and s.location_id = p_loc;
  select array_agg(distinct r.delivery_dow::integer order by r.delivery_dow::integer) into v_dows
    from stock_order_rules r where r.location_id = p_loc and r.supplier_id = v_sup and r.delivery_dow between 0 and 6;
  if v_dows is null then
    select array_agg(distinct x.dow order by x.dow) into v_dows
      from suppliers s
      -- delivery_days is a list of day names (jsonb here; to_jsonb also reads a text array)
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(to_jsonb(s.delivery_days)) = 'array' then to_jsonb(s.delivery_days) else '[]'::jsonb end) t(day)
      cross join lateral (select case lower(left(t.day, 3)) when 'sun' then 0 when 'mon' then 1 when 'tue' then 2 when 'wed' then 3
                                                            when 'thu' then 4 when 'fri' then 5 when 'sat' then 6 end as dow) x
     where s.id = v_sup and s.location_id = p_loc and x.dow is not null;
  end if;

  if v_any and v_dows is not null then
    for d in 0 .. 6 loop
      v_sum := v_need[d + 1];
      v_j := (d + 1) % 7;
      for n in 1 .. 7 loop
        v_sum := v_sum + v_need[v_j + 1];           -- every day after it, and the delivery day itself
        exit when v_j = any(v_dows);
        v_j := (v_j + 1) % 7;
      end loop;
      v_par := v_par || jsonb_build_object(d::text, round(v_sum, 4));
    end loop;
  end if;

  return jsonb_build_object(
    'ok', true, 'inventory_item_id', v_item, 'from', v_from, 'today', v_today,
    'unit', (select ii.base_unit from inventory_items ii where ii.id = v_item),
    'supplier', v_sup_name, 'delivery_dows', to_jsonb(v_dows),
    'need_by_dow', (select jsonb_object_agg((i - 1)::text, round(x, 4)) from unnest(v_need) with ordinality u(x, i)),
    'par_by_dow', case when v_par = '{}'::jsonb then null else v_par end,
    'reason', case when not v_any then 'no_need' when v_sup is null then 'no_supplier' when v_dows is null then 'no_delivery_days' else null end,
    'basis', v_plan -> 'basis');
end
$function$;

revoke all on function public.stock_par_suggest(uuid, uuid) from public, anon;
grant execute on function public.stock_par_suggest(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';

select to_regprocedure('public.stock_par_suggest(uuid,uuid)') is not null as par_suggest_ok,
       not has_function_privilege('anon', 'public.stock_par_suggest(uuid,uuid)', 'execute') as closed_to_anon_ok;
