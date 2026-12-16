-- 20270130a_OPS_stock_prep_page.sql
--
--   +--------------------------------------------------------------------+
--   |  OPS DB ONLY (tbetcegmszzotrwdtqhi).                               |
--   |  Peter runs this BEFORE the 5.12.308 release. Safe to run twice.   |
--   |  Safe with the app that is live now (5.12.307): see SAFE below.    |
--   +--------------------------------------------------------------------+
--
-- WHY. Produce > Prep (5.12.308): one page that plans each day's prep and records it. Peter, 16 Dec 2026:
-- the forecast always wins over the prep par; top ups are whole batches.
--
-- WHAT
--  1. stock_prep_rules: use_forecast (on by default) and par_by_day (7 numbers, Sunday first).
--     production_batches: produced_by_name, who made it, as the kitchen reads it.
--  2. stock_prep_plan_core: need = the forecast, else that weekday's par (picked on the whole day, then
--     today is cut to the part still to come). A schedule amount is read in its own unit ('1 batch' is one
--     recipe yield; it was added as 1). TODAY IS WHAT IS LEFT TO MAKE: the DONE batches of the day are the
--     only record of what was made. A typed amount less made; else the schedule less made, plus a top up
--     worked out from what is on hand now. A made batch is on hand, so it is never counted as arriving too.
--     Each row says what was made today and by whom (made), and names a waiting cook whose unit cannot be
--     read (unreadable): that one is left out of the amounts, never guessed.
--  3. stock_batch_make: completes a planned batch, or makes a new one, in ONE transaction: the batch is
--     claimed first (a row lock and its status), then the ingredients go, the made item comes, and the batch
--     is done with who. The second of two people is told who recorded it and nothing moves.
--  4. stock_prep_settings_save (the item's Settings) and stock_prep_today (the stock business day).
--
-- SAFE with 5.12.307, the app live now: every field the old answer had is still there with the same type
-- (supabase/tests/prep_page/live_app.mjs runs 5.12.307's own prep list and alert code on the new answer);
-- nothing is dropped or renamed; the new column is nullable and 5.12.307 never writes it; its own way of
-- completing a batch (the stock moves, then the status) is counted the same and shares the same move keys,
-- so a batch done there and here moves stock once. stock_prep_runouts is not changed: it reads this answer.
--
-- Guard: refuses any database but Ops, and refuses unless stock_prep_plan_core is the 20270124a body or this
-- file's own. Rollback: 20270130a_OPS_stock_prep_page_ROLLBACK.sql. ASCII only.

do $guard$
declare v_h text;
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_prep_plan_core(uuid,integer,date)') is null or to_regclass('public.stock_prep_rules') is null
     or to_regprocedure('public.stock_prep_rule_save(uuid,uuid,integer,integer[],text)') is null
     or to_regprocedure('public.post_stock_movement(uuid,uuid,numeric,text,numeric,text,text,text,timestamptz,uuid,text,uuid)') is null
     or to_regprocedure('public.stock_caller_reaches(uuid)') is null or to_regprocedure('public.second_step_ok()') is null then
    raise exception 'Run 20270122a to 20270124a (the prep plan) first. Nothing was changed.';
  end if;
  select md5(p.prosrc) into v_h from pg_proc p where p.oid = 'public.stock_prep_plan_core(uuid,integer,date)'::regprocedure;
  if v_h <> '11336784bedb6d8771786be86b4e7d45'
     and position('stock_prep__made' in pg_get_functiondef('public.stock_prep_plan_core(uuid,integer,date)'::regprocedure)) = 0 then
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

alter table public.production_batches add column if not exists produced_by_name text;
comment on column public.production_batches.produced_by_name is 'Who made it, as the kitchen reads it (5.12.308): the operator on the phone, else the Back Office login. produced_by is their id.';

-- An amount in the made item's base unit, or null when its unit cannot be read. The same rules as completing
-- a batch in the app (productionRules.resolveBatchOutput): batch is one recipe yield, a pack name is its
-- size, each or portions only for an item counted in each, else a unit of the same kind. No unit is 'each'.
create or replace function public.stock_prep__base(p_qty numeric, p_unit text, p_item uuid, p_batch numeric)
returns numeric
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  f text := coalesce(nullif(lower(btrim(coalesce(p_unit, ''))), ''), 'each');
  t text;
  v numeric;
begin
  if p_qty is null then return null; end if;
  if f in ('batch', 'batches') then return case when p_batch > 0 then p_qty * p_batch end; end if;
  select pf.qty_in_base into v from item_packaging_formats pf
   where pf.inventory_item_id = p_item and lower(btrim(pf.name)) = f and pf.archived_at is null and pf.qty_in_base > 0 limit 1;
  if v is not null then return p_qty * v; end if;
  select coalesce(nullif(lower(btrim(i.base_unit)), ''), 'each') into t from inventory_items i where i.id = p_item;
  if t is null then return null; end if;
  if f = t then return p_qty; end if;
  if f in ('ea', 'each', 'portion', 'portions', 'tray', 'trays', 'unit', 'units', 'piece', 'pieces', 'pcs') then
    return case when t in ('each', 'ea') then p_qty end;
  end if;
  select p_qty * a.to_canonical / b.to_canonical into v
    from stock_units a join stock_units b on b.dimension = a.dimension where a.code = f and b.code = t;
  return v;
end
$function$;

-- What was made of each item on one business day, from the DONE batches alone. A batch planned for a day
-- belongs to that day; one made with no plan belongs to the business day it was made. The amount is what
-- the batch put on the shelf (its own stock move), so made and on hand always agree.
create or replace function public.stock_prep__made(p_loc uuid, p_day date)
returns table(item uuid, qty numeric, batches jsonb)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select b.output_item_id, sum(q.base),
         jsonb_agg(jsonb_build_object('id', b.id, 'qty', q.base, 'by_name', b.produced_by_name, 'at', b.produced_at) order by b.produced_at, b.id)
    from production_batches b
   cross join lateral (select coalesce(
             (select sum(s.qty_base) from stock_movements s
               where s.location_id = b.location_id and s.source_id = b.id::text
                 and s.movement_type = 'PRODUCTION_OUTPUT' and s.inventory_item_id = b.output_item_id),
             public.stock_prep__base(b.actual_qty, b.output_unit, b.output_item_id, null), 0) as base) q
   where b.location_id = p_loc and b.status = 'COMPLETED' and b.output_item_id is not null
     and (b.planned_for = p_day
          or (b.planned_for is null and b.produced_at >= p_day::timestamptz - interval '1 day' and b.produced_at < p_day::timestamptz + interval '3 days'
              and (select v.business_day from public.stock_co__venue_day(p_loc, b.produced_at) v) = p_day))
   group by b.output_item_id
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

-- The stock business day of a site now, for the Prep page and the Manager app (a paired phone included).
create or replace function public.stock_prep_today(p_loc uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.stock_caller_reaches(p_loc) or not public.second_step_ok() then
    raise exception 'This login or device does not reach that site.' using errcode = '42501';
  end if;
  return jsonb_build_object('business_day', public.stock_co__today(p_loc));
end
$function$;

-- Make a batch, once, in one transaction. p_new null: complete the PLANNED batch p_batch. Else make a new
-- batch with the id p_batch (the caller's own, so a lost answer sent again makes nothing twice).
--   p_made    { qty, unit, total_cost, unit_cost }: how much, in the batch's own unit, and what it cost
--   p_moves   [{ item, qty, cost }]: the ingredients used (qty below 0) and the made item (qty above 0), base units
--   p_staff   the operator signed in on the phone (staff of this site or its company), else the login is the maker
--   p_seen    what the caller's list said was made today (base units): if someone has made more since, nothing
--             moves and the answer says who. Null: not asked (the Batches screen).
-- Answers { ok: true, batch } or { ok: false, already | changed: true, by, at, qty, unit }.
create or replace function public.stock_batch_make(p_loc uuid, p_batch uuid, p_new jsonb, p_made jsonb, p_moves jsonb,
                                                   p_staff uuid default null, p_seen numeric default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  b production_batches;
  v_item uuid;
  v_by uuid;
  v_name text;
  v_qty numeric := (p_made ->> 'qty')::numeric;
  v_day date;
  v_now numeric;
  v_last jsonb;
  v_mv record;
  v_out integer;
begin
  if p_loc is null or p_batch is null or not public.stock_caller_reaches(p_loc) or not public.second_step_ok() then
    raise exception 'This login or device cannot record a batch at that site.' using errcode = '42501';
  end if;
  if v_qty is null or not (v_qty > 0 and v_qty < 1000000000) then
    raise exception 'Enter how much was made (more than zero).' using errcode = '22023';
  end if;
  if jsonb_typeof(p_moves) is distinct from 'array' or jsonb_array_length(p_moves) > 500 then
    raise exception 'The batch has no stock lines.' using errcode = '22023';
  end if;
  -- exactly one line goes up: the made item
  select count(*), min(x ->> 'item')::uuid into v_out, v_item from jsonb_array_elements(p_moves) x where (x ->> 'qty')::numeric > 0;
  if v_out <> 1 or exists (select 1 from jsonb_array_elements(p_moves) x where x ->> 'item' is null or (x ->> 'qty')::numeric is null) then
    raise exception 'The batch needs its made item and its ingredients.' using errcode = '22023';
  end if;

  -- one made item at one site at a time, then THE CLAIM: the row is locked and must still be waiting
  perform pg_advisory_xact_lock(hashtextextended('stock_batch_make:' || p_loc::text || ':' || v_item::text, 0));
  select * into b from production_batches x where x.id = p_batch for update;
  if b.id is not null and b.location_id <> p_loc then
    raise exception 'Batch not found.' using errcode = '42501';
  end if;
  if b.id is null and p_new is null then
    raise exception 'Batch not found.' using errcode = 'P0002';
  end if;
  if b.status = 'COMPLETED' then
    return jsonb_build_object('ok', false, 'already', true, 'by', b.produced_by_name, 'at', b.produced_at, 'qty', b.actual_qty, 'unit', b.output_unit);
  end if;
  if b.id is not null and (b.status <> 'PLANNED' or p_new is not null) then
    raise exception 'This batch is not waiting to be made.' using errcode = '55000';
  end if;
  if p_seen is not null then
    v_day := public.stock_co__today(p_loc);
    select d.qty, d.batches -> -1 into v_now, v_last from public.stock_prep__made(p_loc, v_day) d where d.item = v_item;
    if abs(coalesce(v_now, 0) - p_seen) > 0.001 then
      return jsonb_build_object('ok', false, 'changed', true, 'by', v_last ->> 'by_name', 'at', v_last ->> 'at', 'qty', v_last -> 'qty',
                                'unit', (select i.base_unit from inventory_items i where i.id = v_item));
    end if;
  end if;

  -- who: the operator on the phone when they are staff here, else the Back Office login
  select s.id, s.name into v_by, v_name from staff_members s 
   where s.id = p_staff and coalesce(s.active, true)
     and (s.location_id = p_loc or s.org_id = (select l.org_id from locations l where l.id = p_loc));
  if v_by is null and auth.uid() is not null and not public.is_anon_session() then
    select p.id, coalesce(nullif(btrim(p.full_name), ''), p.email) into v_by, v_name from user_profiles p where p.id = auth.uid();
  end if;

  if b.id is null then
    insert into production_batches (id, location_id, recipe_id, output_item_id, output_name, planned_qty, output_unit, status, lot_code, expiry_at, notes)
    values (p_batch, p_loc, (p_new ->> 'recipe_id')::uuid, v_item, p_new ->> 'output_name', (p_new ->> 'planned_qty')::numeric,
            coalesce(nullif(btrim(p_made ->> 'unit'), ''), 'each'), 'DRAFT', nullif(p_new ->> 'lot_code', ''), (p_new ->> 'expiry_at')::timestamptz, nullif(p_new ->> 'notes', ''));
  end if;
  -- the stock, through the one door every stock change uses, in item order (the order the sales path locks in)
  for v_mv in select (x ->> 'item')::uuid as item, (x ->> 'qty')::numeric as qty, (x ->> 'cost')::numeric as cost
                from jsonb_array_elements(p_moves) x where (x ->> 'qty')::numeric <> 0 order by (x ->> 'item')::uuid, (x ->> 'qty')::numeric loop
    perform public.post_stock_movement(p_loc, v_mv.item, v_mv.qty, case when v_mv.qty > 0 then 'PRODUCTION_OUTPUT' else 'PRODUCTION_CONSUME' end,
      v_mv.cost, 'production_batch', p_batch::text,
      case when v_mv.qty > 0 then 'batch:' || p_batch || ':output' else 'batch:' || p_batch || ':consume:' || v_mv.item end);
  end loop;
  update production_batches x
     set status = 'COMPLETED', actual_qty = v_qty, output_item_id = v_item,
         actual_cost = (p_made ->> 'total_cost')::numeric, theoretical_cost = (p_made ->> 'total_cost')::numeric,
         output_unit_cost = (p_made ->> 'unit_cost')::numeric,
         produced_at = now(), produced_by = v_by, produced_by_name = v_name, updated_at = now()
   where x.id = p_batch returning * into b;
  return jsonb_build_object('ok', true, 'batch', to_jsonb(b));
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

revoke all on function public.stock_prep__base(numeric, text, uuid, numeric) from public, anon, authenticated, service_role;
revoke all on function public.stock_prep__made(uuid, date) from public, anon, authenticated, service_role;
revoke all on function public.stock_prep_today(uuid) from public, anon;
grant execute on function public.stock_prep_today(uuid) to authenticated, service_role;
revoke all on function public.stock_batch_make(uuid, uuid, jsonb, jsonb, jsonb, uuid, numeric) from public, anon;
grant execute on function public.stock_batch_make(uuid, uuid, jsonb, jsonb, jsonb, uuid, numeric) to authenticated;
revoke all on function public.stock_prep_plan_core(uuid, integer, date) from public, anon, authenticated;
grant execute on function public.stock_prep_plan_core(uuid, integer, date) to service_role;
revoke all on function public.stock_prep_settings_save(uuid, uuid, integer, integer[], boolean, numeric[], text) from public, anon;
grant execute on function public.stock_prep_settings_save(uuid, uuid, integer, integer[], boolean, numeric[], text) to authenticated;

notify pgrst, 'reload schema';

select position('need_from' in pg_get_functiondef('public.stock_prep_plan_core(uuid,integer,date)'::regprocedure)) > 0
       and to_regprocedure('public.stock_prep_settings_save(uuid,uuid,integer,integer[],boolean,numeric[],text)') is not null
       and to_regprocedure('public.stock_batch_make(uuid,uuid,jsonb,jsonb,jsonb,uuid,numeric)') is not null
       and to_regprocedure('public.stock_prep_today(uuid)') is not null as prep_page_ready;
