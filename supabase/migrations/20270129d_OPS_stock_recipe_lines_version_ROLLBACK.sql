-- ROLLBACK of 20270129d_OPS_stock_recipe_lines_version.sql: stock_co__sync_recipes goes back to its
-- 20261021a text word for word (md5 77d43d74e1791813cffdf82254f650ad, spaces folded, as live before 20270129d). A company write
-- that changes only the lines of a site recipe then leaves that site recipe's version as it is again.
-- OPS DB ONLY. No table, no row. Safe to run twice. One paste is one transaction. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The body must be 20270129d's or the one it replaced (a second run); anything else stops here.
do $bodies$
declare
  v_bad text;
begin
  select string_agg(e.sig, ', ' order by e.sig) into v_bad
    from (values
      ('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'b07d642cda3efa6ee702631839fcde28', '77d43d74e1791813cffdf82254f650ad')
    ) as e(sig, was, now)
    left join pg_proc p on p.oid = to_regprocedure(e.sig)
   where p.oid is null or md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) not in (e.was, e.now);
  if v_bad is not null then
    raise exception 'A stock function changed since 20270129d. Ask Claude for a new rollback. Changed: %. Nothing was changed.', v_bad;
  end if;
end
$bodies$;

-- stock_co__sync_recipes: the 20261021a text, word for word.
create or replace function public.stock_co__sync_recipes(p_location uuid, p_recipe_ids uuid[], p_write boolean,
                                                         p_detail boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_org uuid;
  v_site text;
  v_counts jsonb;
  v_detail jsonb;
  v_bad text;
  v_lines uuid[];
  v_recost uuid[];
  v_cost jsonb := jsonb_build_object('ok', true, 'items', '[]'::jsonb);
begin
  select l.org_id, l.name into v_org, v_site from locations l where l.id = p_location;
  if v_org is null then
    raise exception 'stock_co__sync_recipes: site % has no company', p_location using errcode = '22023';
  end if;
  if p_recipe_ids is not null and cardinality(p_recipe_ids) = 0 then
    return jsonb_build_object('location_id', p_location, 'writes', 0, 'recipes_new', 0, 'recipes_changed', 0,
                              'lines_changed', 0, 'links_changed', 0);
  end if;
  select jsonb_build_object(
    'location_id', p_location,
    'recipes_new', 0,
    'recipes_changed', count(*) filter (where p.changed),
    'lines_changed', count(*) filter (where p.lines_differ),
    'links_changed', count(*) filter (where p.link_missing) + coalesce(sum(p.links_to_drop), 0),
    'recipes_blocked', count(*) filter (where p.lines_blocked or (p.live and p.output_missing)))
    into v_counts
    from public.stock_co__plan_recipes(p_location, p_recipe_ids) p;
  v_counts := v_counts || jsonb_build_object('writes',
      (v_counts ->> 'recipes_new')::int + (v_counts ->> 'recipes_changed')::int
    + (v_counts ->> 'lines_changed')::int + (v_counts ->> 'links_changed')::int);

  if not p_write then
    if p_detail then
      select coalesce(jsonb_agg(d), '[]'::jsonb) into v_detail from (
        select 'recipe'::text as kind, p.vid as row_id, p.cid as company_id, p.name,
               jsonb_build_object('name', t.name, 'recipe_type', t.recipe_type, 'output_item_id', t.output_item_id,
                 'yield_qty', t.yield_qty, 'yield_unit', t.yield_unit, 'wastage_pct', t.wastage_pct,
                 'gp_target_pct', t.gp_target_pct, 'archived_at', t.archived_at, 'company_ref', t.company_ref,
                 'lines', (select count(*) from recipe_lines sl where sl.recipe_id = t.id and sl.location_id = p_location)) as site,
               jsonb_build_object('name', p.name, 'recipe_type', p.recipe_type, 'output_item_id', p.output_vid,
                 'yield_qty', p.yield_qty, 'yield_unit', p.yield_unit, 'wastage_pct', p.wastage_pct,
                 'gp_target_pct', p.gp_target_pct, 'archived_at', p.archived_at, 'company_ref', p.cid,
                 'lines', (select count(*) from public.stock_co__plan_lines(p_location, p.cid)),
                 'lines_differ', p.lines_differ, 'link_missing', p.link_missing, 'links_to_drop', p.links_to_drop,
                 'blocked', p.lines_blocked or (p.live and p.output_missing)) as company
          from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
          join recipes t on t.id = p.vid
         where p.changed or p.lines_differ or p.link_missing or p.links_to_drop > 0 or p.lines_blocked or (p.live and p.output_missing)
         order by p.name, p.cid
         limit 200) d;
      v_counts := v_counts || jsonb_build_object('detail', v_detail);
    end if;
    return v_counts;
  end if;

  -- WRITE ---------------------------------------------------------------------
  select string_agg(x.words, '; ') into v_bad
    from (select case when p.output_missing
                      then format('%s makes an item that is not set up there', p.name)
                      else format('%s uses an item or a pack that is not set up there', p.name) end as words
            from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
           where p.live and (p.output_missing or (p.lines_blocked and p.lines_differ))
           order by p.name limit 5) x;
  if v_bad is not null then
    raise exception 'Not written at %: %. Add the item at that site first.', v_site, v_bad using errcode = '55000';
  end if;

  perform set_config('servos.stock_co_write', txid_current()::text, true);
  perform 1 from recipes t
   where t.location_id = p_location
     and t.id in (select p.vid from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
                   where p.changed or p.lines_differ or p.link_missing or p.links_to_drop > 0)
   order by t.id
   for no key update;

  v_lines := array(select p.vid from public.stock_co__plan_recipes(p_location, p_recipe_ids) p where p.lines_differ);
  v_recost := array(select p.output_vid from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
                     where p.live and p.output_vid is not null and (p.changed or p.lines_differ));

  -- 1. recipe columns
  update recipes t
     set company_ref = p.cid, name = p.name, recipe_type = p.recipe_type, output_item_id = p.output_vid,
         yield_qty = p.yield_qty, yield_unit = p.yield_unit, wastage_pct = p.wastage_pct, gp_target_pct = p.gp_target_pct,
         method = p.method, photo = p.photo, archived_at = p.archived_at,
         row_version = t.row_version + 1, updated_at = now()
    from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
   where t.id = p.vid and t.location_id = p_location and p.changed;

  -- 2. lines: replaced as a whole where they differ
  if cardinality(v_lines) > 0 then
    delete from recipe_lines sl where sl.location_id = p_location and sl.recipe_id = any(v_lines);
    insert into recipe_lines (location_id, recipe_id, component_item_id, qty, unit, usable_pct, sort_order, note, order_types)
    select p_location, rs.site_recipe_id, c.component_item_id, c.qty, c.unit, c.usable_pct, c.sort_order, c.note, c.order_types
      from stock_co_recipe_sites rs
      cross join lateral public.stock_co__plan_lines(p_location, rs.recipe_id) c
     where rs.location_id = p_location and rs.site_recipe_id = any(v_lines)
     order by rs.site_recipe_id, c.sort_order;
  end if;

  -- 3. the till link: added where missing (the portion of an existing link is kept), and every link
  --    of an archived recipe removed
  insert into menu_item_recipes (location_id, menu_item_id, recipe_id, portion)
  select p_location, p.menu_item_id, p.vid, 1
    from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
   where p.link_missing
  on conflict (location_id, menu_item_id) do update set recipe_id = excluded.recipe_id;
  delete from menu_item_recipes m
   where m.location_id = p_location
     and m.recipe_id in (select p.vid from public.stock_co__plan_recipes(p_location, p_recipe_ids) p where p.links_to_drop > 0);

  -- 4. the made item of every recipe written here is re costed
  if cardinality(v_recost) > 0 then
    v_cost := public.stock_co__recost(p_location, v_recost, true);
  end if;
  return v_counts || jsonb_build_object('cost', v_cost);
end
$fn$;

revoke all on function public.stock_co__sync_recipes(uuid, uuid[], boolean, boolean) from public, anon, authenticated, service_role;

-- THE CHECK ROW: body_back t, owner_only t.
select (select count(*) from pg_proc p
         where p.oid = to_regprocedure('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')
           and p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
           and md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = '77d43d74e1791813cffdf82254f650ad') = 1 as body_back,
       not has_function_privilege('authenticated', 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'execute')
         and not has_function_privilege('anon', 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'execute') as owner_only;
