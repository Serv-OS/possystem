-- 20270130a_OPS_stock_prep_page.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand, AFTER the 5.12.308 release is live. Adds two   #
-- #  columns and one function, and changes how the prep plan reads a day.   #
-- #  Safe to run twice, safe during service.                                 #
-- ############################################################################
--
-- WHY (the Prep page, spec of 15 Dec 2026, Peter's picks of 16 Dec 2026):
--   prep par by day   stock_prep_rules.par_by_day: how much of a made item a site needs on each
--                     weekday (7 numbers, Sunday first, in the item's base unit; none = no par).
--   use the forecast  stock_prep_rules.use_forecast (true by default, as today). Off: the item is
--                     planned from its prep par and its fixed schedule only.
--   the forecast wins a day's need is the forecast when the item uses it and the forecast needs some;
--                     else the par for that weekday; else none. Top ups stay in whole batches.
--   the fixed schedule is counted in the item's base unit ('1 batch' = one recipe yield; it was added
--                     as it stood, so 1 batch of 10 l counted as 1 l), a schedule row with no days
--                     picked counts every day (as the Batches screen plans it), and today's scheduled
--                     cook whose batch is already made is not counted again (it is on hand).
--   the answer adds, per item: use_forecast, par, forecast, need_from (forecast / par / none by
--                     day), scheduled and planned by day; and 'items' (every item made here in
--                     batches) for + Add a line. Nothing it answered before changes its meaning.
--   stock_prep_settings_save saves days made ahead, prep days, use the forecast and the par in one go
--                     (the same check as stock_prep_rule_save, which stays as it is).
-- The JS of 5.12.308 works before this file: without it the Prep page hides the par and forecast
-- boxes and saves through stock_prep_rule_save. ROLLBACK: 20270130a_OPS_stock_prep_page_ROLLBACK.sql.
-- ASCII only.

do $guard$
declare v_h text;
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_prep_plan_core(uuid,integer,date)') is null or to_regclass('public.stock_prep_rules') is null
     or to_regprocedure('public.stock_prep_rule_save(uuid,uuid,integer,integer[],text)') is null then
    raise exception 'Run 20270122a to 20270124a (the prep plan) first. Nothing was changed.';
  end if;
  select md5(p.prosrc) into v_h from pg_proc p where p.oid = 'public.stock_prep_plan_core(uuid,integer,date)'::regprocedure;
  if v_h <> '11336784bedb6d8771786be86b4e7d45'
     and position('need_from' in pg_get_functiondef('public.stock_prep_plan_core(uuid,integer,date)'::regprocedure)) = 0 then
    raise exception 'stock_prep_plan_core is not the version this file was written from (20270124a). Nothing was changed: tell Claude.';
  end if;
end
$guard$;

alter table public.stock_prep_rules add column if not exists use_forecast boolean not null default true;
alter table public.stock_prep_rules add column if not exists par_by_day numeric[];
do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'stock_prep_rules_par_by_day_check' and conrelid = 'public.stock_prep_rules'::regclass) then
    alter table public.stock_prep_rules add constraint stock_prep_rules_par_by_day_check
      check (par_by_day is null or (cardinality(par_by_day) = 7 and 0 <= all(array_replace(par_by_day, null, 0))));
  end if;
end
$c$;
comment on column public.stock_prep_rules.use_forecast is 'Plan this made item from the sales forecast (true) or only from its prep par and fixed schedule (false).';
comment on column public.stock_prep_rules.par_by_day is 'How much of the made item the site needs each weekday, Sunday first, in its base unit; null for none. Used on a day the forecast needs none.';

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

    -- already decided for a day: the site's fixed prep schedule and batches planned by hand, in the
    -- item's base unit (20270130a: '1 batch' is one recipe yield, a unit or pack is turned into the base
    -- unit; it was added as it stood, so 1 batch of 10 l counted as 1 l). Today's scheduled cook whose
    -- batch is already made is on hand now, so it is not counted a second time.
    select array_agg(
             coalesce((select sum(case when lower(btrim(coalesce(p.unit, ''))) in ('batch', 'batches') and m.batch > 0 then p.qty * m.batch
                                       else coalesce(public.stock_qty_to_base(p.qty, p.unit, m.item), p.qty) end)
                         from prep_schedule p
                        where p.location_id = p_loc and p.active and p.output_item_id = m.item and p.qty > 0
                          and (p.days_of_week is null or cardinality(p.days_of_week) = 0 or extract(dow from v_from + g.k)::integer = any(p.days_of_week))
                          and not (v_from + g.k = v_today and exists (select 1 from production_batches d
                                    where d.location_id = p_loc and d.schedule_id = p.id and d.planned_for = v_today and d.status = 'COMPLETED'))), 0)
             order by g.k)
      into v_sched from generate_series(0, v_h - 1) g(k);
    select array_agg(
             coalesce((select sum(case when lower(btrim(coalesce(b.output_unit, ''))) in ('batch', 'batches') and m.batch > 0 then b.planned_qty * m.batch
                                       else coalesce(public.stock_qty_to_base(b.planned_qty, b.output_unit, m.item), b.planned_qty) end)
                         from production_batches b
                        where b.location_id = p_loc and b.output_item_id = m.item and b.status = 'PLANNED' and b.schedule_id is null
                          and coalesce(b.planned_for, b.created_at::date) = v_from + g.k), 0)
             order by g.k)
      into v_plan from generate_series(0, v_h - 1) g(k);
    select array_agg(round(v_sched[g.k + 1] + v_plan[g.k + 1], 4) order by g.k) into v_fixed from generate_series(0, v_h - 1) g(k);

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
      'use_forecast', m.use_fc, 'par', to_jsonb(m.par), 'forecast', to_jsonb(v_fc[1:v_n]), 'need_from', to_jsonb(v_from_w[1:v_n]),
      'scheduled', to_jsonb(v_sched[1:v_n]), 'planned', to_jsonb(v_plan[1:v_n]),
      'need', to_jsonb(v_need[1:v_n]), 'make', to_jsonb(v_make[1:v_n]), 'suggested', to_jsonb(v_sugg[1:v_n]),
      'short', to_jsonb(v_short[1:v_n]),
      'changed', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v_chg) e where e.key::integer < v_n),
      'runs_out_k', v_ro, 'runs_out', case when v_ro is not null then v_from + v_ro end,
      'first_ready_k', v_first,
      'late', v_ro is not null and (v_first is null or v_ro < v_first),
      'done_qty', v_tk.qty, 'ticks', v_tk.ticks);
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

create or replace function public.stock_prep_settings_save(p_loc uuid, p_recipe uuid, p_lead_days integer, p_prep_days integer[],
                                                          p_use_forecast boolean, p_par numeric[], p_section text default null)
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
  v_par numeric[];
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
  if p_par is not null and cardinality(p_par) <> 7 then
    raise exception 'A prep par needs one amount for each day of the week.' using errcode = '22023';
  end if;
  if p_par is not null and exists (select 1 from unnest(p_par) x where x < 0 or x > 1000000) then
    raise exception 'A prep par must be 0 or more.' using errcode = '22023';
  end if;
  select array_agg(distinct d order by d) into v_days from unnest(p_prep_days) d;
  if cardinality(v_days) = 7 then v_days := null; end if;   -- every day = any day
  v_par := case when p_par is null or not exists (select 1 from unnest(p_par) x where x > 0) then null else p_par end;
  insert into stock_prep_rules (location_id, recipe_id, org_id, lead_days, prep_days, use_forecast, par_by_day, updated_at, updated_by, updated_by_name)
  values (p_loc, v_id, v_org, coalesce(p_lead_days, 0), v_days, coalesce(p_use_forecast, true), v_par, now(), (v_g ->> 'uid')::uuid, v_g ->> 'name')
  on conflict (location_id, recipe_id) do update
     set lead_days = excluded.lead_days, prep_days = excluded.prep_days, use_forecast = excluded.use_forecast,
         par_by_day = excluded.par_by_day, updated_at = now(), updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name;
  return jsonb_build_object('ok', true, 'recipe_id', v_id, 'lead_days', coalesce(p_lead_days, 0), 'prep_days', to_jsonb(v_days),
                            'use_forecast', coalesce(p_use_forecast, true), 'par', to_jsonb(v_par));
end
$function$;

revoke all on function public.stock_prep_plan_core(uuid, integer, date) from public, anon, authenticated;
grant execute on function public.stock_prep_plan_core(uuid, integer, date) to service_role;
revoke all on function public.stock_prep_settings_save(uuid, uuid, integer, integer[], boolean, numeric[], text) from public, anon;
grant execute on function public.stock_prep_settings_save(uuid, uuid, integer, integer[], boolean, numeric[], text) to authenticated;

notify pgrst, 'reload schema';

select position('need_from' in pg_get_functiondef('public.stock_prep_plan_core(uuid,integer,date)'::regprocedure)) > 0
       and to_regprocedure('public.stock_prep_settings_save(uuid,uuid,integer,integer[],boolean,numeric[],text)') is not null as prep_page_ready;
