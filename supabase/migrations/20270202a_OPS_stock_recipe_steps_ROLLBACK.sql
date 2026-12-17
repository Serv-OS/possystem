-- 20270202a_OPS_stock_recipe_steps_ROLLBACK.sql
--
--   OPS DB ONLY. Puts the six functions back word for word and takes the steps away. The words of every
--   step stay in the method; headings stay as lines; which photo belongs to which step is lost, so take a
--   copy of stock_co_recipes.steps first if any photo matters. The photo files themselves are kept.
--   Roll the app back to 5.12.316 first. Safe to run twice. ASCII only.

do $guard$
declare v text;
begin
  perform set_config('lock_timeout', '10s', true);   -- a busy table: this stops and changes nothing, run it again
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_recipe_card(uuid,text,uuid)');
  if v is null or v not in ('a5aced21d231ff81261c240c7783a82f', '425cc200eef4622d67ce536ccf187802') then
    raise exception 'stock_recipe_card is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_recipe_detail(uuid)');
  if v is null or v not in ('1d13b5fbe84cb62764e878a65e6ea40b', 'c163780975c23fe398d782af83f35c98') then
    raise exception 'stock_recipe_detail is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_set_recipe_restricted(uuid,boolean,uuid,integer)');
  if v is null or v not in ('845070495162aeafd4cf89e749b3fd0a', '02646891e70d00d4314825e679e4416b') then
    raise exception 'stock_set_recipe_restricted is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__make_size(uuid,text,numeric,jsonb)');
  if v is null or v not in ('ea1d555a03b8faac96d503a7738e0fbc', '7bedc1f35ee54990bd60c8f06875b1b4') then
    raise exception 'stock_co__make_size is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__mirror_recipe(uuid,boolean)');
  if v is null or v not in ('40dee5ee915af625ceb9e8bb7ac765f5', '1e4cdb67e29552f9df93017165f03341') then
    raise exception 'stock_co__mirror_recipe is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__link(uuid,uuid,uuid)');
  if v is null or v not in ('bc393cb8168ebf9a189cd82751f5a29c', 'e1e9845224d3e22d9b4609a77373d48a') then
    raise exception 'stock_co__link is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
end
$guard$;

CREATE OR REPLACE FUNCTION public.stock_recipe_card(p_loc uuid, p_menu_item_id text DEFAULT NULL::text, p_recipe uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_id uuid;
  v_r stock_co_recipes;
  v_fx menu_item_stock_facts;
  f record;
  v_menu text := nullif(btrim(coalesce(p_menu_item_id, '')), '');
begin
  if p_loc is null then
    raise exception 'Sign in to see recipe cards.' using errcode = '42501';
  end if;
  if v_uid is null or public.is_anon_session() then
    if v_uid is null or not (
         exists (select 1 from devices d where d.device_uid = v_uid and d.location_id = p_loc and d.type in ('pos', 'kds', 'handheld'))
         or exists (select 1 from ops_devices o where o.device_uid = v_uid and o.location_id = p_loc and o.active and o.claimed_at is not null)) then
      raise exception 'Sign in to see recipe cards.' using errcode = '42501';
    end if;
  else
    select l.org_id into v_org from locations l where l.id = p_loc;
    perform public.stock_co__read_scope(v_org, array[p_loc]);
  end if;
  if p_recipe is not null then
    v_id := public.stock_co__company_id('recipe', p_recipe);
  elsif v_menu is not null then
    select t.company_ref into v_id from menu_item_recipes m join recipes t on t.id = m.recipe_id and t.archived_at is null
     where m.location_id = p_loc and m.menu_item_id = v_menu;
  end if;
  select * into v_r from stock_co_recipes r
   where r.id = v_id and r.org_id = (select l.org_id from locations l where l.id = p_loc)
     and exists (select 1 from stock_co_recipe_sites s where s.recipe_id = r.id and s.location_id = p_loc and s.on_here);
  if v_r.id is null then
    return jsonb_build_object('recipe_id', null, 'name', null, 'build', '[]'::jsonb, 'method', '[]'::jsonb);
  end if;
  if v_menu is null then
    select s.site_menu_item_id into v_menu from stock_co_recipe_sites s where s.recipe_id = v_r.id and s.location_id = p_loc;
  end if;
  select * into v_fx from menu_item_stock_facts x where x.location_id = p_loc::text and x.menu_item_id = v_menu;
  select * into f from public.stock_co__facts_of_recipe(v_r.id, p_loc, '{}'::uuid[]);
  return jsonb_build_object(
    'recipe_id', v_r.id, 'name', v_r.name, 'kind', v_r.kind, 'restricted', v_r.restricted,
    'photo', case when v_r.restricted then null else v_r.photo end,
    -- 20270129b: a dish that makes more than 1 portion lists the whole recipe, so its words say so
    'portion_words', case when v_r.kind = 'dish' and public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit) <> 1
                            then 'Makes ' || trim_scale(round(public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit), 3))::text || ' portions'
                                 || case when v_r.portion_weight_g is not null then ', ' || trim_scale(round(v_r.portion_weight_g, 1))::text || ' g a portion' else '' end
                          when v_r.portion_weight_g is not null then trim_scale(round(v_r.portion_weight_g, 1))::text || ' g'
                          when v_r.kind = 'dish' and coalesce(v_r.yield_qty, 1) = 1 and coalesce(v_r.yield_unit, 'each') = 'each' then '1 plate'
                          else trim_scale(round(coalesce(v_r.yield_qty, 1), 3))::text || ' ' || coalesce(nullif(v_r.yield_unit, ''), 'each') end,
    'portions', case when v_r.kind = 'dish' then public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit) end,
    'build', coalesce((select jsonb_agg(jsonb_build_object('qty', trim_scale(l.qty),
                                                           'unit', case when l.unit = '@' then (select pk.name from stock_co_packs pk where pk.id = l.pack_id) else l.unit end,
                                                           'name', i.name) order by l.sort_order, l.id)
                         from stock_co_recipe_lines l left join stock_co_items i on i.id = l.component_item_id
                        where l.recipe_id = v_r.id), '[]'::jsonb),
    'method', case when v_r.restricted then
                     -- DROP 3 20261027a: a kitchen only recipe's method comes from the secrets, at its kitchen only
                     coalesce((select jsonb_agg(btrim(regexp_replace(x, '^\s*[0-9]+[.)]\s*', '')) order by o)
                                 from stock_co_recipe_secrets sx
                                 cross join lateral regexp_split_to_table(sx.method, '\n\s*\n|\n(?=\s*[0-9]+[.)]\s)') with ordinality t(x, o)
                                where sx.recipe_id = v_r.id and sx.kitchen_location_id = p_loc
                                  and nullif(btrim(coalesce(sx.method, '')), '') is not null and btrim(x) <> ''), '[]'::jsonb)
                   when nullif(btrim(coalesce(v_r.method, '')), '') is null then '[]'::jsonb
                   else coalesce((select jsonb_agg(btrim(regexp_replace(x, '^\s*[0-9]+[.)]\s*', '')) order by o)
                                    from regexp_split_to_table(v_r.method, '\n\s*\n|\n(?=\s*[0-9]+[.)]\s)') with ordinality t(x, o)
                                   where btrim(x) <> ''), '[]'::jsonb) end,
    'allergens', to_jsonb(coalesce(v_fx.allergens, f.allergens, '{}'::text[])),
    'may_contain', to_jsonb(coalesce(v_fx.may_contain, f.may_contain, '{}'::text[])),
    'kcal', coalesce(v_fx.kcal, f.kcal),
    'use_by_days', v_r.shelf_life_days,
    'ingredients_text', coalesce(v_fx.ingredients_text, f.ingredients_text),
    'signed_off', coalesce(v_fx.checked_at is not null and not v_fx.needs_check, false));
end
$function$;

CREATE OR REPLACE FUNCTION public.stock_recipe_detail(p_recipe uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_r stock_co_recipes;
  v_scope uuid[];
  v_cost_site uuid;
  v_tot record;
  v_ans jsonb;
  v_sec stock_co_recipe_secrets;
  v_read boolean := true;
begin
  perform public.stock_co__signed_in();
  v_id := public.stock_co__company_id('recipe', p_recipe);
  select * into v_r from stock_co_recipes r where r.id = v_id;
  if v_r.id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_scope := public.stock_co__read_scope(v_r.org_id, null);
  select s.location_id into v_cost_site from stock_co_recipe_sites s
    join locations l on l.id = s.location_id
   where s.recipe_id = v_id and s.on_here and s.location_id = any(v_scope)
   order by l.name, l.id limit 1;
  if v_cost_site is not null then
    select * into v_tot from public.stock_co__recipe_total(v_id, v_cost_site, null);
  else
    -- DROP 3 20261027a: a recipe on at no site in the caller's reach (a kitchen only recipe read from
    -- another site) answers with no cost instead of stopping on an unassigned record
    select null::numeric as total, null::numeric as yield_base, null::numeric as per_yield, null::integer as missing into v_tot;
  end if;
  v_ans := jsonb_build_object(
    'recipe', to_jsonb(v_r) || jsonb_build_object('output_item_name', (select i.name from stock_co_items i where i.id = v_r.output_item_id)), 'row_version', v_r.row_version, 'local', v_r.local_location_id is not null,
    'editors', coalesce((select jsonb_agg(e.name order by e.name) from (
                           select distinct coalesce(p.full_name, p.email) as name from user_profiles p
                            where p.org_id = v_r.org_id and p.role = 'owner' limit 10) e), '[]'::jsonb),
    'cost_site', v_cost_site,
    'cost', case when v_cost_site is not null then jsonb_build_object('total', v_tot.total, 'yield_base', v_tot.yield_base,
                                                                      'per_yield', v_tot.per_yield, 'missing', v_tot.missing) end,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'component_item_id', l.component_item_id, 'name', i.name, 'base_unit', i.base_unit,
               'kind_at_site', (select ii.kind from stock_co_item_sites si join inventory_items ii on ii.id = si.site_item_id
                                 where si.item_id = l.component_item_id and si.location_id = v_cost_site),
               'qty', l.qty, 'unit', l.unit, 'pack_id', l.pack_id, 'pack_name', (select pk.name from stock_co_packs pk where pk.id = l.pack_id),
               'usable_pct', l.usable_pct, 'order_types', l.order_types, 'note', l.note, 'sort_order', l.sort_order,
               'packs', coalesce((select jsonb_agg(jsonb_build_object('id', pk.id, 'name', pk.name, 'qty_in_base', pk.qty_in_base)
                                                   order by pk.name, pk.id)
                                    from stock_co_packs pk where pk.item_id = l.component_item_id and pk.archived_at is null), '[]'::jsonb),
               'has_recipe', exists (select 1 from stock_co_recipes x join stock_co_recipe_sites xs on xs.recipe_id = x.id
                                      where x.output_item_id = l.component_item_id and x.archived_at is null
                                        and xs.location_id = v_cost_site and xs.on_here))
             order by l.sort_order, l.id)
        from stock_co_recipe_lines l left join stock_co_items i on i.id = l.component_item_id
       where l.recipe_id = v_id), '[]'::jsonb),
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
               'location_id', l.id, 'name', l.name, 'on', coalesce(s.on_here, false),
               'site_recipe_id', case when s.on_here then s.site_recipe_id end,
               'menu_item_id', case when s.on_here then s.site_menu_item_id end,
               'menu_item_name', case when s.on_here then (select mi.name from menu_items mi where mi.id = s.site_menu_item_id and mi.location_id = l.id::text) end,
               'sale_price', case when s.on_here then pr.gross end, 'sale_price_net', case when s.on_here then pr.net end,
               'cost', case when s.on_here then (cr.cj ->> 'cost')::numeric end, 'gp_pct', case when s.on_here then (cr.cj ->> 'gp_pct')::numeric end,
               'price_for_target', case when s.on_here and v_r.gp_target_pct is not null and v_r.gp_target_pct < 100 and (cr.cj ->> 'cost') is not null
                                        then round((cr.cj ->> 'cost')::numeric / (1 - v_r.gp_target_pct / 100.0)
                                                   * case when pr.gross is not null and pr.net is not null and pr.net <> 0 then pr.gross / pr.net else 1 end, 2) end,
               'sold_7d', case when s.on_here then sd.qty end, 'sales_7d_net', case when s.on_here then sd.net end,
               'how', case when s.on_here then coalesce(s.how, (select si.supply_mode from stock_co_item_sites si
                                                                 where si.item_id = v_r.output_item_id and si.location_id = l.id)) end,
               'holds', case when s.on_here and v_r.output_item_id is not null then
                               (select ii.on_hand from stock_co_item_sites si join inventory_items ii on ii.id = si.site_item_id
                                 where si.item_id = v_r.output_item_id and si.location_id = l.id) end,
               'why_on', case when s.on_here then s.why_on end, 'linked_at', case when s.on_here then s.linked_at end,
               'link_row_version', s.row_version,
               'needs_check', coalesce(fx.needs_check, false), 'checked_by_name', fx.checked_by_name, 'checked_at', fx.checked_at)
             order by l.name, l.id)
        from locations l
        left join stock_co_recipe_sites s on s.recipe_id = v_id and s.location_id = l.id
        left join lateral (select public.stock_co__cost_row_of(v_id, l.id) as cj) cr on true
        left join lateral (select * from public.stock_co__menu_price_net(l.id, s.site_menu_item_id) where s.site_menu_item_id is not null) pr on true
        left join lateral (select sum(d.qty) as qty, sum(d.net) as net from sales_day_sums d
                            where s.site_menu_item_id is not null and d.location_id = l.id and d.menu_item_id = s.site_menu_item_id
                              and d.business_day between public.stock_co__today(l.id) - 6 and public.stock_co__today(l.id)) sd on true
        left join menu_item_stock_facts fx on fx.location_id = l.id::text and fx.menu_item_id = s.site_menu_item_id
       where l.id = any(v_scope)), '[]'::jsonb),
    'option_rules', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', ru.id, 'kind', ru.kind, 'option_name', ru.option_name, 'option_msm_product_id', ru.option_msm_product_id,
               'option_company_item_id', ru.option_company_item_id,
               'option_item_name', (select i.name from stock_co_items i where i.id = ru.option_company_item_id),
               'replaces_item_id', ru.replaces_item_id, 'replaces_item_name', (select i.name from stock_co_items i where i.id = ru.replaces_item_id),
               'removes_item_id', ru.removes_item_id, 'removes_item_name', (select i.name from stock_co_items i where i.id = ru.removes_item_id),
               'archived_at', ru.archived_at, 'row_version', ru.row_version,
               'sites', coalesce((select jsonb_agg(jsonb_build_object('location_id', rs.location_id, 'site_modifier_id', rs.site_modifier_id,
                                                                      'resolved_by', rs.resolved_by) order by rs.location_id)
                                    from stock_co_option_rule_sites rs where rs.rule_id = ru.id and rs.location_id = any(v_scope)), '[]'::jsonb))
             order by ru.option_name, ru.id)
        from stock_co_option_rules ru where ru.recipe_id = v_id), '[]'::jsonb),
    'menu_product', (select jsonb_build_object('id', mp.id, 'name', mp.name, 'menu_name', mm.name)
                       from msm_products mp join msm_menus mm on mm.id = mp.menu_id
                      where mp.id = v_r.msm_product_id and mm.org_id = v_r.org_id));
  -- DROP 3 20261027a: kitchen only recipes. A caller who may not read it sees no method and no cost; a reader
  -- gets the method from the secrets table. The three keys are always there.
  select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = v_id;
  if coalesce(v_r.restricted, false) then
    v_read := public.stock_co__secret_ok(v_r.org_id, v_sec.kitchen_location_id);
    v_ans := v_ans || jsonb_build_object('recipe', (v_ans -> 'recipe') || jsonb_build_object('method', case when v_read then v_sec.method end),
                                         'method', case when v_read then v_sec.method end);
    if not v_read then
      v_ans := v_ans || jsonb_build_object('cost', null,
                 'sites', coalesce((select jsonb_agg(e || jsonb_build_object('cost', null, 'gp_pct', null, 'price_for_target', null) order by o)
                                      from jsonb_array_elements(v_ans -> 'sites') with ordinality x(e, o)), '[]'::jsonb));
    end if;
  end if;
  return v_ans || jsonb_build_object('restricted', coalesce(v_r.restricted, false), 'kitchen_location_id', v_sec.kitchen_location_id,
                                     'kitchen_name', (select l.name from locations l where l.id = v_sec.kitchen_location_id));
end
$function$;

create or replace function public.stock_set_recipe_restricted(p_recipe uuid, p_restricted boolean, p_kitchen uuid, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_r stock_co_recipes;
  v_g jsonb;
  v_s uuid;
  v_sec stock_co_recipe_secrets;
  v_off integer := 0;
begin
  select * into v_r from stock_co_recipes r where r.id = p_recipe for update;
  if v_r.id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = p_recipe;
  v_g := public.stock_co__guard(v_r.org_id, 'produce', 'company', array[coalesce(p_kitchen, v_sec.kitchen_location_id,
                                 (select s.location_id from stock_co_recipe_sites s where s.recipe_id = p_recipe order by s.location_id limit 1),
                                 v_r.local_location_id)]);
  perform public.stock_co__need_version('company', p_version);
  if p_version is distinct from v_r.row_version then
    return public.stock_co__conflict(v_r.org_id, array['recipe'], p_recipe, v_r.row_version, null, v_r.updated_at);
  end if;
  if coalesce(p_restricted, false) then
    if v_r.kind not in ('batch', 'prep') then
      raise exception 'Only batch and prep recipes can be kitchen only.' using errcode = '22023';
    end if;
    if p_kitchen is null or not exists (select 1 from stock_co_site_settings ss join locations l on l.id = ss.location_id
                                         where ss.location_id = p_kitchen and ss.site_kind = 'central_kitchen' and l.org_id = v_r.org_id) then
      raise exception 'Pick a central kitchen of this company.' using errcode = '22023';
    end if;
    insert into stock_co_recipe_secrets (recipe_id, org_id, kitchen_location_id, method, updated_by, updated_by_name)
    values (p_recipe, v_r.org_id, p_kitchen, coalesce(v_r.method, v_sec.method), (v_g ->> 'uid')::uuid, v_g ->> 'name')
    on conflict (recipe_id) do update
       set kitchen_location_id = excluded.kitchen_location_id, method = coalesce(excluded.method, stock_co_recipe_secrets.method),
           row_version = stock_co_recipe_secrets.row_version + 1, updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name,
           updated_at = now();
    update stock_co_recipes r set restricted = true, method = null, row_version = r.row_version + 1, updated_at = now(), updated_by = (v_g ->> 'uid')::uuid
     where r.id = p_recipe;
    for v_s in select s.location_id from stock_co_recipe_sites s where s.recipe_id = p_recipe and s.on_here and s.location_id <> p_kitchen order by 1 loop
      perform public.stock_co__recipe_off_at(p_recipe, v_s, v_g ->> 'name');
      v_off := v_off + 1;
    end loop;
    -- the ingredients and quantities stay only at the kitchen: every other site's copy of the lines goes
    -- (its archived site recipe row stays for history; turning the recipe on there again writes them back)
    delete from recipe_lines rl
     where rl.recipe_id in (select s.site_recipe_id from stock_co_recipe_sites s
                             where s.recipe_id = p_recipe and s.location_id <> p_kitchen and s.site_recipe_id is not null);
  else
    update stock_co_recipes r set restricted = false, method = coalesce(v_sec.method, r.method), row_version = r.row_version + 1, updated_at = now(),
           updated_by = (v_g ->> 'uid')::uuid
     where r.id = p_recipe;
    delete from stock_co_recipe_secrets s where s.recipe_id = p_recipe;
  end if;
  perform public.stock_co__log(v_r.org_id, p_kitchen, 'recipe', p_recipe, 'restricted', to_jsonb(v_r.restricted), to_jsonb(coalesce(p_restricted, false)), 'save');
  return jsonb_build_object('ok', true, 'restricted', coalesce(p_restricted, false), 'sites_off', v_off,
                            'row_version', (select r.row_version from stock_co_recipes r where r.id = p_recipe));
end
$fn$;

create or replace function public.stock_co__make_size(p_recipe uuid, p_size_name text, p_factor numeric, p_by jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_r stock_co_recipes;
  v_lines jsonb;
  v_sites uuid[];
  v_put jsonb;
  v_loc uuid;
  v_name text;
begin
  select * into v_r from stock_co_recipes r where r.id = p_recipe;
  v_name := v_r.name || ' (' || btrim(p_size_name) || ')';
  v_sites := public.stock_co__recipe_sites_of(p_recipe);
  select coalesce(jsonb_agg(jsonb_build_object('component_item_id', l.component_item_id, 'qty', l.qty * p_factor, 'unit', l.unit,
                                               'pack_id', l.pack_id, 'usable_pct', l.usable_pct, 'note', l.note,
                                               'order_types', l.order_types) order by l.sort_order, l.id), '[]'::jsonb)
    into v_lines from stock_co_recipe_lines l where l.recipe_id = p_recipe;
  v_put := public.stock_co__recipe_put(v_r.org_id, v_sites[1],
             jsonb_build_object('name', v_name, 'kind', v_r.kind, 'food_kind', v_r.food_kind, 'meal_food_pct', v_r.meal_food_pct,
                                'yield_qty', v_r.yield_qty, 'yield_unit', v_r.yield_unit, 'wastage_pct', v_r.wastage_pct,
                                'gp_target_pct', v_r.gp_target_pct, 'method', v_r.method, 'photo', v_r.photo,
                                'portion_weight_g', case when v_r.portion_weight_g is not null then v_r.portion_weight_g * p_factor end,
                                'cooking_yield_pct', v_r.cooking_yield_pct, 'shelf_life_days', v_r.shelf_life_days,
                                'output_item_id', null, 'local_location_id', v_r.local_location_id),
             public.stock_co__recipe_lines_clean(v_r.org_id, v_sites[1], v_lines), p_by, 'make_sizes');
  foreach v_loc in array v_sites loop
    perform public.stock_co__recipe_on_at((v_put ->> 'id')::uuid, v_loc, null, 'Added by ' || coalesce(p_by ->> 'name', 'head office'),
                                          p_by ->> 'name');
  end loop;
  return jsonb_build_object('id', v_put ->> 'id', 'name', v_name);
end
$fn$;

create or replace function public.stock_co__mirror_recipe(p_site_recipe uuid, p_lines boolean)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_loc    uuid;
  v_ref    uuid;
  v_org    uuid;
  v_site   uuid;
  v_co     uuid;
  v_copy   uuid;
  v_menu   text;
  v_old_menu text;
  v_want   jsonb;
  v_have   jsonb;
  v_x      uuid;
  v_n_old  integer := 0;
  v_n_new  integer := 0;
begin
  select r.location_id, r.company_ref into v_loc, v_ref from recipes r where r.id = p_site_recipe;
  if v_loc is null or v_ref is null then
    return 'skipped';
  end if;
  select s.recipe_id, s.org_id, s.location_id, s.site_menu_item_id
    into v_co, v_org, v_site, v_old_menu
    from stock_co_recipe_sites s
   where s.site_recipe_id = p_site_recipe;
  if v_co is null then
    return 'skipped';
  end if;
  -- one mirror of a company recipe at a time (two sessions editing one recipe never double its lines),
  -- then the link read again, as the other session may have moved it
  perform 1 from stock_co_recipes c where c.id = v_co for no key update;
  v_co := null;
  select s.recipe_id, s.org_id, s.location_id, s.site_menu_item_id
    into v_co, v_org, v_site, v_old_menu
    from stock_co_recipe_sites s
   where s.site_recipe_id = p_site_recipe;
  if v_co is null then
    return 'skipped';
  end if;

  -- the till link: the earliest link of this recipe at its site, or none
  select m.menu_item_id into v_menu
    from menu_item_recipes m
   where m.recipe_id = p_site_recipe and m.location_id = v_site
   order by m.created_at, m.id
   limit 1;
  if v_menu is distinct from v_old_menu then
    update stock_co_recipe_sites
       set site_menu_item_id = v_menu, row_version = row_version + 1, updated_at = now()
     where recipe_id = v_co and location_id = v_site;
    perform public.stock_co__log(v_org, v_site, 'menu_link', v_co, 'site_menu_item_id',
                                 to_jsonb(v_old_menu), to_jsonb(v_menu), 'mirror');
  end if;
  if not coalesce(p_lines, false) then
    return 'link';
  end if;

  -- every component item and pack used here gets its company record first
  for v_x in
    select distinct rl.component_item_id
      from recipe_lines rl
      join inventory_items i on i.id = rl.component_item_id
     where rl.recipe_id = p_site_recipe and rl.location_id = v_loc and i.company_ref is null
  loop
    perform public.stock_co__orphan_row('inventory_items', v_x, 1);
  end loop;
  for v_x in
    select distinct pf.id
      from recipe_lines rl
      join item_packaging_formats pf on pf.inventory_item_id = rl.component_item_id and pf.id::text = substr(rl.unit, 2)
     where rl.recipe_id = p_site_recipe and rl.location_id = v_loc and rl.unit like '@%' and pf.company_ref is null
  loop
    perform public.stock_co__orphan_row('item_packaging_formats', v_x, 1);
  end loop;

  -- what the company lines would be, and what they are; equal means nothing to do
  select coalesce(jsonb_agg(jsonb_build_object('c', s.c, 'q', s.q, 'u', s.u, 'p', s.p, 'up', s.up, 'ot', s.ot,
                                               'n', s.n, 'so', s.so)
                            order by s.so, s.c, s.q, s.u, s.p, s.up, s.n, s.ot::text), '[]'::jsonb)
    into v_want
    from (select i.company_ref as c, rl.qty as q,
                 case when pf.company_ref is not null then '@' else rl.unit end as u,
                 pf.company_ref as p, rl.usable_pct as up, rl.order_types as ot, rl.note as n, rl.sort_order as so
            from recipe_lines rl
            join inventory_items i on i.id = rl.component_item_id
            left join item_packaging_formats pf on rl.unit like '@%' and pf.inventory_item_id = rl.component_item_id
                                               and pf.id::text = substr(rl.unit, 2)
           where rl.recipe_id = p_site_recipe and rl.location_id = v_loc) s;
  select coalesce(jsonb_agg(jsonb_build_object('c', l.component_item_id, 'q', l.qty, 'u', l.unit, 'p', l.pack_id,
                                               'up', l.usable_pct, 'ot', l.order_types, 'n', l.note, 'so', l.sort_order)
                            order by l.sort_order, l.component_item_id, l.qty, l.unit, l.pack_id, l.usable_pct, l.note,
                                     l.order_types::text), '[]'::jsonb),
         count(*)
    into v_have, v_n_old
    from stock_co_recipe_lines l
   where l.recipe_id = v_co;
  if v_want = v_have then
    return 'same';
  end if;

  -- shared with another site: this site gets its own local copy, the other sites keep theirs
  if exists (select 1 from stock_co_recipe_sites o where o.recipe_id = v_co and o.location_id <> v_site) then
    insert into stock_co_recipes (org_id, local_location_id, kind, food_kind, meal_food_pct, name, yield_qty, yield_unit,
                                  output_item_id, portion_weight_g, cooking_yield_pct, wastage_pct, method, photo,
                                  gp_target_pct, shelf_life_days, restricted, msm_product_id, archived_at)
    select c.org_id, v_site, c.kind, c.food_kind, c.meal_food_pct, c.name, c.yield_qty, c.yield_unit,
           c.output_item_id, c.portion_weight_g, c.cooking_yield_pct, c.wastage_pct, c.method, c.photo,
           c.gp_target_pct, c.shelf_life_days, c.restricted, null, c.archived_at
      from stock_co_recipes c
     where c.id = v_co
    returning id into v_copy;
    update stock_co_recipe_sites
       set recipe_id = v_copy, row_version = row_version + 1, updated_at = now()
     where recipe_id = v_co and location_id = v_site;
    update recipes set company_ref = v_copy where id = p_site_recipe;
    perform public.stock_co__log(v_org, v_site, 'recipe', v_copy, 'local_copy',
                                 jsonb_build_object('recipe_id', v_co),
                                 jsonb_build_object('recipe_id', v_copy, 'site_recipe', p_site_recipe), 'mirror');
    v_co := v_copy;
    v_n_old := 0;
  end if;

  delete from stock_co_recipe_lines where recipe_id = v_co;
  insert into stock_co_recipe_lines (org_id, recipe_id, component_item_id, qty, unit, pack_id, usable_pct, order_types,
                                     note, sort_order, base_qty)
  select v_org, v_co, i.company_ref, rl.qty,
         case when pf.company_ref is not null then '@' else rl.unit end, pf.company_ref,
         rl.usable_pct, rl.order_types, rl.note, rl.sort_order,
         public.stock_qty_to_base(rl.qty, rl.unit, rl.component_item_id)
    from recipe_lines rl
    join inventory_items i on i.id = rl.component_item_id
    left join item_packaging_formats pf on rl.unit like '@%' and pf.inventory_item_id = rl.component_item_id
                                       and pf.id::text = substr(rl.unit, 2)
   where rl.recipe_id = p_site_recipe and rl.location_id = v_loc
   order by rl.sort_order, rl.id;
  get diagnostics v_n_new = row_count;
  update stock_co_recipes set row_version = row_version + 1, updated_at = now() where id = v_co;
  perform public.stock_co__log(v_org, v_site, 'recipe', v_co, 'lines',
                               jsonb_build_object('lines', v_n_old), jsonb_build_object('lines', v_n_new), 'mirror');
  return 'lines';
end
$fn$;

create or replace function public.stock_co__link(p_org uuid, p_keep_location uuid, p_link_location uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_keep_name text;
  v_link_name text;
  v_ik uuid[]; v_il uuid[];                         -- item pairs: kept company id, spare company id
  v_sk uuid[]; v_sl uuid[];                         -- supplier pairs
  v_pk uuid[]; v_pl uuid[]; v_price numeric[];      -- supplier item pairs, link site price when it differs
  v_lonely uuid[];                                  -- paired items with a supplier pack that found no pair
  v_rk uuid[]; v_rl uuid[]; v_rsame boolean[];      -- recipe pairs, identical or not
  v_merged integer := 0;
  v_differ integer := 0;
  v_link_only integer := 0;
  v_packs integer := 0;
  v_bridges integer := 0;
  v_loc record;
  v_plan jsonb;
begin
  select l.name into v_keep_name from locations l where l.id = p_keep_location and l.org_id = p_org;
  select l.name into v_link_name from locations l where l.id = p_link_location and l.org_id = p_org;
  if v_keep_name is null or v_link_name is null or p_keep_location = p_link_location then
    raise exception 'Linking stopped: both sites must be different sites of that company. Nothing was changed.' using errcode = '22023';
  end if;
  perform set_config('servos.stock_co_write', txid_current()::text, true);

  -- -- which rows pair (worked out on the rows as the backfill left them) ------
  with k as (
    select t.company_ref as cid, t.name, t.base_unit
      from inventory_items t
     where t.location_id = p_keep_location and t.archived_at is null and t.company_ref is not null
  ), l as (
    select t.company_ref as cid, t.name, t.base_unit, t.id as site_id
      from inventory_items t
     where t.location_id = p_link_location and t.archived_at is null and t.company_ref is not null
  ), m as (
    select k.cid as keep_cid, l.cid as link_cid, l.site_id,
           count(*) over (partition by k.cid) as choices, count(*) over (partition by l.cid) as venue_choices
      from k join l on l.name = k.name and l.base_unit = k.base_unit
  )
  select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}')
    into v_ik, v_il
    from m
    join stock_co_items kc on kc.id = m.keep_cid and kc.org_id = p_org
    join stock_co_items lc on lc.id = m.link_cid and lc.org_id = p_org
   where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
     and kc.local_location_id is null and lc.local_location_id is null
     and (kc.name, kc.base_unit, kc.category, kc.accounting_group, kc.type, kc.allergens, kc.sku, kc.barcode, kc.shelf_life_days,
          kc.returns_to_shelf, kc.purchase_vat_rate, kc.notes, kc.archived_at)
         is not distinct from
         (lc.name, lc.base_unit, lc.category, lc.accounting_group, lc.type, lc.allergens, lc.sku, lc.barcode, lc.shelf_life_days,
          lc.returns_to_shelf, lc.purchase_vat_rate, lc.notes, lc.archived_at)
     and not exists (select 1 from stock_co_item_sites s where s.item_id = m.keep_cid and s.location_id <> p_keep_location)
     and not exists (select 1 from stock_co_item_sites s where s.item_id = m.link_cid and s.location_id <> p_link_location)
     and not exists (select 1 from item_packaging_formats f where f.inventory_item_id = m.site_id)
     and not exists (select 1 from inventory_item_conversions c where c.inventory_item_id = m.site_id)
     and not exists (select 1 from stock_co_packs p where p.item_id = m.link_cid)
     and not exists (select 1 from stock_co_bridges b where b.item_id = m.link_cid);

  with k as (
    select t.company_ref as cid, t.name from suppliers t
     where t.location_id = p_keep_location and t.archived_at is null and t.company_ref is not null
  ), l as (
    select t.company_ref as cid, t.name from suppliers t
     where t.location_id = p_link_location and t.archived_at is null and t.company_ref is not null
  ), m as (
    select k.cid as keep_cid, l.cid as link_cid,
           count(*) over (partition by k.cid) as choices, count(*) over (partition by l.cid) as venue_choices
      from k join l on l.name = k.name
  )
  select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}')
    into v_sk, v_sl
    from m
    join stock_co_suppliers kc on kc.id = m.keep_cid and kc.org_id = p_org
    join stock_co_suppliers lc on lc.id = m.link_cid and lc.org_id = p_org
   where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
     and kc.local_location_id is null and lc.local_location_id is null
     and (kc.name, kc.contact_name, kc.phone, kc.email, kc.payment_terms_days, kc.min_order_value, kc.notes, kc.archived_at)
         is not distinct from
         (lc.name, lc.contact_name, lc.phone, lc.email, lc.payment_terms_days, lc.min_order_value, lc.notes, lc.archived_at)
     and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = m.keep_cid and s.location_id <> p_keep_location)
     and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = m.link_cid and s.location_id <> p_link_location);

  -- A company supplier pack is on at every site that has both its item and its supplier, so a live
  -- supplier pack of a paired item from a paired supplier that finds no pair on the other side would
  -- be planned as a new row there. Such an item stays two company items (its supplier stays shared),
  -- and the supplier packs are paired again without it. Two rounds at most: taking an item out never
  -- leaves another item's supplier pack without its pair.
  loop
    with ip as (
      select * from unnest(v_ik, v_il) as x(keep_cid, link_cid)
    ), sp as (
      select * from unnest(v_sk, v_sl) as x(keep_cid, link_cid)
    ), m as (
      select kc.id as keep_cid, lc.id as link_cid, kc.pack_price as keep_price, lc.pack_price as link_price,
             count(*) over (partition by kc.id) as choices, count(*) over (partition by lc.id) as venue_choices
        from stock_co_supplier_items lc
        join ip on ip.link_cid = lc.item_id
        join sp on sp.link_cid = lc.supplier_id
        join stock_co_supplier_items kc on kc.item_id = ip.keep_cid and kc.supplier_id = sp.keep_cid and kc.org_id = p_org
                                       and kc.pack_qty = lc.pack_qty and kc.inner_qty = lc.inner_qty and kc.inner_unit = lc.inner_unit
                                       and kc.sku is not distinct from lc.sku
       where lc.org_id = p_org and lc.archived_at is null and kc.archived_at is null
    )
    select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}'),
           coalesce(array_agg(case when m.link_price is distinct from m.keep_price then m.link_price end order by m.keep_cid), '{}')
      into v_pk, v_pl, v_price
      from m
      join stock_co_supplier_items kc on kc.id = m.keep_cid
      join stock_co_supplier_items lc on lc.id = m.link_cid
     where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
       and (kc.pack_description, kc.price_includes_tax, kc.purchase_vat_rate, kc.currency)
           is not distinct from (lc.pack_description, lc.price_includes_tax, lc.purchase_vat_rate, lc.currency)
       and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = m.keep_cid and s.location_id <> p_keep_location)
       and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = m.link_cid and s.location_id <> p_link_location);

    select coalesce(array_agg(p.keep_cid), '{}') into v_lonely
      from unnest(v_ik, v_il) as p(keep_cid, link_cid)
     where exists (select 1 from stock_co_supplier_items si
                    where si.org_id = p_org and si.archived_at is null
                      and ((si.item_id = p.keep_cid and si.supplier_id = any (v_sk))
                           or (si.item_id = p.link_cid and si.supplier_id = any (v_sl)))
                      and not (si.id = any (v_pk) or si.id = any (v_pl)));
    exit when cardinality(v_lonely) = 0;
    select coalesce(array_agg(p.keep_cid order by p.keep_cid), '{}'), coalesce(array_agg(p.link_cid order by p.keep_cid), '{}')
      into v_ik, v_il
      from unnest(v_ik, v_il) as p(keep_cid, link_cid)
     where not (p.keep_cid = any (v_lonely));
  end loop;

  -- -- items: the link site rows join the kept company items ---------------------
  update stock_co_item_sites s
     set item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where s.item_id = p.link_cid and s.location_id = p_link_location;
  update inventory_items t
     set company_ref = p.keep_cid
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_supplier_items c
     set item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.item_id = p.link_cid;
  update stock_co_recipes c
     set output_item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.output_item_id = p.link_cid;
  update stock_co_recipe_lines c
     set component_item_id = p.keep_cid
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.component_item_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'item', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
    join inventory_items t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_il) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'item' and g.entity_id = p.link_cid;
  delete from stock_co_items c using unnest(v_il) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_item_sites s where s.item_id = c.id);

  -- -- suppliers -------------------------------------------------------------
  update stock_co_supplier_sites s
     set supplier_id = p.keep_cid, updated_at = now()
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where s.supplier_id = p.link_cid and s.location_id = p_link_location;
  update suppliers t
     set company_ref = p.keep_cid
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_supplier_items c
     set supplier_id = p.keep_cid, updated_at = now()
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where c.supplier_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'supplier', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
    join suppliers t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_sl) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'supplier' and g.entity_id = p.link_cid;
  delete from stock_co_suppliers c using unnest(v_sl) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = c.id);

  -- -- supplier items: a differing link site price becomes its price here ------
  update stock_co_supplier_item_sites s
     set supplier_item_id = p.keep_cid, price_here = p.price_here, updated_at = now()
    from unnest(v_pk, v_pl, v_price) as p(keep_cid, link_cid, price_here)
   where s.supplier_item_id = p.link_cid and s.location_id = p_link_location;
  update supplier_products t
     set company_ref = p.keep_cid
    from unnest(v_pk, v_pl) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_items c
     set main_supplier_item_id = p.keep_cid, updated_at = now()
    from unnest(v_pk, v_pl) as p(keep_cid, link_cid)
   where c.main_supplier_item_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'supplier_item', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid),
         jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id, 'price_here', p.price_here),
         null, 'Company setup', 'link'
    from unnest(v_pk, v_pl, v_price) as p(keep_cid, link_cid, price_here)
    join supplier_products t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_pl) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'supplier_item' and g.entity_id = p.link_cid;
  delete from stock_co_supplier_items c using unnest(v_pl) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = c.id);

  -- -- recipes (paired after the items, so output items and line components compare directly) ---
  with lr as (
    select r.id as site_id, c.id as cid, c.kind, c.name, c.output_item_id
      from recipes r
      join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
     where r.location_id = p_link_location and r.archived_at is null and c.local_location_id is null
       and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_link_location)
  ), kr as (
    select r.id as site_id, c.id as cid, c.kind, c.name, c.output_item_id
      from recipes r
      join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
     where r.location_id = p_keep_location and r.archived_at is null and c.local_location_id is null
       and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_keep_location)
  ), lprod as (
    select distinct lr.cid, ps.product_id
      from lr
      join menu_item_recipes mr on mr.recipe_id = lr.site_id and mr.location_id = p_link_location
      join msm_product_sites ps on ps.location_id = p_link_location::text and ps.venue_item_id = mr.menu_item_id
     where lr.kind = 'dish'
  ), kprod as (
    select distinct kr.cid, ps.product_id
      from kr
      join menu_item_recipes mr on mr.recipe_id = kr.site_id and mr.location_id = p_keep_location
      join msm_product_sites ps on ps.location_id = p_keep_location::text and ps.venue_item_id = mr.menu_item_id
     where kr.kind = 'dish'
  ), by_product as (
    select distinct kp.cid as keep_cid, lp.cid as link_cid
      from lprod lp join kprod kp on kp.product_id = lp.product_id
  ), lmaster as (
    select distinct lr.cid, coalesce(mi.master_id, mi.id) as mkey
      from lr
      join menu_item_recipes mr on mr.recipe_id = lr.site_id and mr.location_id = p_link_location
      join menu_items mi on mi.id = mr.menu_item_id and mi.location_id = p_link_location::text
     where lr.kind = 'dish' and not exists (select 1 from by_product b where b.link_cid = lr.cid)
  ), kmaster as (
    select distinct kr.cid, coalesce(mi.master_id, mi.id) as mkey
      from kr
      join menu_item_recipes mr on mr.recipe_id = kr.site_id and mr.location_id = p_keep_location
      join menu_items mi on mi.id = mr.menu_item_id and mi.location_id = p_keep_location::text
     where kr.kind = 'dish'
  ), by_master as (
    select distinct km.cid as keep_cid, lm.cid as link_cid
      from lmaster lm join kmaster km on km.mkey = lm.mkey
  ), by_name as (
    select kr.cid as keep_cid, lr.cid as link_cid
      from lr join kr on kr.kind = lr.kind and kr.name = lr.name and kr.output_item_id = lr.output_item_id
     where lr.kind in ('batch', 'prep')
  ), cand as (
    select b.keep_cid, b.link_cid from by_product b
    union select b.keep_cid, b.link_cid from by_master b
    union select b.keep_cid, b.link_cid from by_name b
  ), counted as (
    select c.keep_cid, c.link_cid,
           count(*) over (partition by c.keep_cid) as choices, count(*) over (partition by c.link_cid) as venue_choices
      from cand c
  ), pairs as (
    select c.keep_cid, c.link_cid,
           ((kc.kind, kc.food_kind, kc.meal_food_pct, kc.name, kc.yield_qty, kc.yield_unit, kc.output_item_id, kc.portion_weight_g,
             kc.cooking_yield_pct, kc.wastage_pct, kc.method, kc.photo, kc.gp_target_pct, kc.shelf_life_days, kc.restricted, kc.archived_at)
            is not distinct from
            (lc.kind, lc.food_kind, lc.meal_food_pct, lc.name, lc.yield_qty, lc.yield_unit, lc.output_item_id, lc.portion_weight_g,
             lc.cooking_yield_pct, lc.wastage_pct, lc.method, lc.photo, lc.gp_target_pct, lc.shelf_life_days, lc.restricted, lc.archived_at))
           and coalesce((select jsonb_agg(q.e order by q.e)
                           from (select jsonb_build_array(x.component_item_id, x.component_recipe_id, x.qty, x.unit, x.pack_id,
                                                          x.usable_pct, x.order_types, x.note, x.sort_order) as e
                                   from stock_co_recipe_lines x where x.recipe_id = kc.id) q), '[]'::jsonb)
             = coalesce((select jsonb_agg(q.e order by q.e)
                           from (select jsonb_build_array(x.component_item_id, x.component_recipe_id, x.qty, x.unit, x.pack_id,
                                                          x.usable_pct, x.order_types, x.note, x.sort_order) as e
                                   from stock_co_recipe_lines x where x.recipe_id = lc.id) q), '[]'::jsonb) as same
      from counted c
      join stock_co_recipes kc on kc.id = c.keep_cid
      join stock_co_recipes lc on lc.id = c.link_cid
     where c.choices = 1 and c.venue_choices = 1 and c.keep_cid <> c.link_cid
  )
  select coalesce(array_agg(p.keep_cid order by p.link_cid), '{}'), coalesce(array_agg(p.link_cid order by p.link_cid), '{}'),
         coalesce(array_agg(p.same order by p.link_cid), '{}')
    into v_rk, v_rl, v_rsame
    from pairs p;

  select count(*) filter (where p.same), count(*) filter (where not p.same)
    into v_merged, v_differ
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same);
  -- link only: live link site recipes whose company recipe is at that site only and found no pair
  select count(*) - v_merged - v_differ into v_link_only
    from recipes r
    join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
   where r.location_id = p_link_location and r.archived_at is null and c.local_location_id is null
     and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_link_location);

  -- identical pairs merge: the link site recipe joins the kept company recipe (its till link stays
  -- in its own recipe site row); the spare company recipe and its lines go
  update stock_co_recipe_sites s
     set recipe_id = p.keep_cid, updated_at = now()
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
   where p.same and s.recipe_id = p.link_cid and s.location_id = p_link_location;
  update recipes t
     set company_ref = p.keep_cid
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
   where p.same and t.location_id = p_link_location and t.company_ref = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'recipe', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
    join recipes t on t.location_id = p_link_location and t.company_ref = p.keep_cid
   where p.same;
  delete from stock_change_log g using unnest(v_rl, v_rsame) as p(link_cid, same)
   where p.same and g.source = 'backfill' and g.entity = 'recipe' and g.entity_id = p.link_cid;
  delete from stock_co_recipes c using unnest(v_rl, v_rsame) as p(link_cid, same)
   where p.same and c.id = p.link_cid and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id);

  -- -- the two named fills at the link site ----------------------------------
  v_packs := public.stock_co__fill_packs(p_org, p_keep_location, p_link_location);
  v_bridges := public.stock_co__fill_bridges(p_org, p_keep_location, p_link_location);

  -- -- THE SELF CHECK again: no write planned at either site --------------------
  for v_loc in select l.id, l.name from locations l where l.id in (p_keep_location, p_link_location) order by l.name, l.id loop
    v_plan := public.stock_co__sync_site(v_loc.id, null, null, false, true);
    if coalesce((v_plan ->> 'writes')::integer, -1) <> 0 then
      raise exception 'Linking stopped and nothing was changed: at % the company list would still change % stock rows (first: %).',
        v_loc.name, coalesce(v_plan ->> 'writes', 'an unknown number of'), left(coalesce((v_plan -> 'detail')::text, ''), 400)
        using errcode = '55000';
    end if;
    v_plan := public.stock_co__sync_recipes(v_loc.id, null, false, true);
    if coalesce((v_plan ->> 'writes')::integer, -1) <> 0 then
      raise exception 'Linking stopped and nothing was changed: at % the company recipes would still change % recipe rows (first: %).',
        v_loc.name, coalesce(v_plan ->> 'writes', 'an unknown number of'), left(coalesce((v_plan -> 'detail')::text, ''), 400)
        using errcode = '55000';
    end if;
  end loop;

  return jsonb_build_object('items_shared', cardinality(v_ik), 'suppliers_shared', cardinality(v_sk),
                            'supplier_items_shared', cardinality(v_pk),
                            'recipe_pairs', jsonb_build_object('merged', v_merged, 'differ', v_differ, 'link_only', v_link_only),
                            'packs_filled', v_packs, 'bridges_filled', v_bridges);
end
$fn$;

drop trigger if exists stock_co_steps_sync on public.stock_co_recipes;
drop trigger if exists stock_co_steps_sync on public.stock_co_recipe_secrets;
drop function if exists public.stock_save_recipe_steps(uuid, jsonb, integer);
drop function if exists public.stock_recipe_media_path(uuid, text);
drop function if exists public.stock_co__steps_guard(uuid);
drop function if exists public.stock_co__steps_sync();
drop function if exists public.stock_co__steps_keep_media(jsonb, jsonb);
drop function if exists public.stock_co__steps_plain(jsonb);
drop function if exists public.stock_co__steps_text(jsonb);
drop function if exists public.stock_co__steps_clean(jsonb, uuid, boolean);
drop function if exists public.stock_co__steps_of_text(text);
alter table public.stock_co_recipes drop column if exists steps;
alter table public.stock_co_recipe_secrets drop column if exists steps;

notify pgrst, 'reload schema';

select md5(p.prosrc) = 'a5aced21d231ff81261c240c7783a82f' as recipe_steps_gone
  from pg_proc p where p.oid = 'public.stock_recipe_card(uuid,text,uuid)'::regprocedure;
