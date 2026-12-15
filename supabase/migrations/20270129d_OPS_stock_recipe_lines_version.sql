-- 20270129d_OPS_stock_recipe_lines_version.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes ONE function. No table, no row.        #
-- #  Safe to run twice, safe during service. One paste is one transaction.   #
-- #  It does not need 20270129a, 20270129b or 20270129c.                     #
-- #  RUN IT BEFORE 5.12.304 GOES LIVE (step 1 of the release order below).   #
-- ############################################################################
--
-- WHY (5.12.304, review of the one site recipe tools): a one site company's Recipes screen now has Swap an
-- ingredient. A swap changes the lines of saved recipes. The screen saves a recipe with the version of the
-- site recipe it read (stock_save_recipe checks it: 'someone saved this first'), but a swap left that
-- version as it was: stock_co__sync_recipes moved the site recipe's version only when a recipe column
-- changed (name, yield and so on), never when only its lines changed. So a recipe left open on a second
-- device or tab before the swap passed the check on Save and quietly put the old ingredient back, and sales
-- then took stock off the ingredient the kitchen no longer uses. A Save from the company page, an item
-- merge or any other company write that changes only lines had the same gap.
--
-- Worked example: the Latte is open on the kitchen tablet (site version 7, Whole milk). The owner swaps
-- Whole milk for Oat milk on the office PC. Before this file the site version stays 7, the tablet's Save
-- sends 7, passes, and Whole milk is back. After this file the swap moves the site version to 8, the
-- tablet's Save sends 7 and is refused: 'Owner saved this first at 14:17. Reload to see the change, then
-- save again.' Oat milk stays.
--
-- WHAT CHANGES: stock_co__sync_recipes, one line. Step 1 (the recipe columns) now also runs for every site
-- recipe whose lines step 2 replaces. Its columns are already the company's (that is what 'not changed'
-- means), so it writes the same values; only row_version (plus 1) and updated_at move. One update, so a
-- write that changes both the columns and the lines still adds 1, as before. Nothing else changes: who may
-- run it (owner only), security definer, search path, the read mode (p_write false) and its counts.
-- stock_save_recipe already moves the site version itself only when the sync did not, so a Save still adds
-- exactly 1 and answers the new version, as today.
-- The body starts from its live text (20261021a; md5 of the text between the dollar quotes, spaces and new
-- lines folded to one space, 77d43d74e1791813cffdf82254f650ad, as 20261024a and 20261025a checked it on live).
--
-- NOTHING ON LIVE CHANGES WHEN THIS RUNS: no row is written. From then on a company write that changes
-- only the lines of a site recipe moves that site recipe's version, so a screen holding the recipe from
-- before is told someone saved first instead of writing old lines back.
--
-- RELEASE ORDER (5.12.304; the same in 20270129a, b, c and d):
--   1. Run 20270129d. It writes no row and changes nothing on live, and the one site Swap an ingredient
--      that 5.12.304 brings needs it: without it a Save from a second screen can undo a swap.
--   2. Merge and deploy 5.12.304.
--   3. Reload the Back Office and check it shows 5.12.304.
--   4. Run 20270129a. Not before step 3: the 5.12.303 screens show the whole recipe as the plate, and
--      their import saves 'Qty per portion' as the whole line, so a dish of 4 portions saved on them
--      after this file would take a quarter of its stock on each sale.
--   5. Run 20270129b (it reads the function 20270129a adds).
--   20270129c can run at any time after step 2 (until it runs, the one site screen says a recipe with no
--   company record needs a database update).
--
-- HOW IT RUNS
--   Before 5.12.304 is merged (step 1 above). Paste the whole file into the SQL editor and run it once. If the body is not the text this file was
--   written against: 'A stock function changed since this file was written. Ask Claude for a new file.'
--   and nothing changes. The check row is the last thing shown. Paste it back.
-- ROLLBACK: 20270129d_OPS_stock_recipe_lines_version_ROLLBACK.sql (the 20261021a body word for word).
-- ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.stock_co_recipes') is null or to_regclass('public.stock_co_recipe_sites') is null
     or to_regprocedure('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)') is null
     or to_regprocedure('public.stock_co__plan_recipes(uuid,uuid[])') is null then
    raise exception 'The company stock records (20261021a) are not on this database. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The body this file replaces must be the live one or this file's own (a second run); the plan it reads
-- (stock_co__plan_recipes, where lines_differ comes from) must be the live one. Anything else stops here.
-- md5 of the text between the dollar quotes with spaces and new lines folded to one space (the rule
-- 20261024a and 20261025a checked these bodies with).
do $bodies$
declare
  v_bad text;
begin
  select string_agg(e.sig, ', ' order by e.sig) into v_bad
    from (values
      ('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', '77d43d74e1791813cffdf82254f650ad', 'b07d642cda3efa6ee702631839fcde28'),
      ('public.stock_co__plan_recipes(uuid,uuid[])', 'c5d4dabdbc022eba3bc29f6fac2c3f35', 'c5d4dabdbc022eba3bc29f6fac2c3f35')
    ) as e(sig, was, now)
    left join pg_proc p on p.oid = to_regprocedure(e.sig)
   where p.oid is null or md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) not in (e.was, e.now);
  if v_bad is not null then
    raise exception 'A stock function changed since this file was written. Ask Claude for a new file. Changed: %. Nothing was changed.', v_bad;
  end if;
end
$bodies$;

-- ---------------------------------------------------------------------------------------------
-- stock_co__sync_recipes: the 20261021a body with step 1 also run where the lines differ.
-- ---------------------------------------------------------------------------------------------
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

  -- 1. recipe columns. 20270129d: also every site recipe whose lines are replaced below (its columns are
  --    already the company's, so only its version and updated_at move), so a Save that read the recipe
  --    before a line change (a Swap an ingredient, a company Save) is refused as 'saved first'
  update recipes t
     set company_ref = p.cid, name = p.name, recipe_type = p.recipe_type, output_item_id = p.output_vid,
         yield_qty = p.yield_qty, yield_unit = p.yield_unit, wastage_pct = p.wastage_pct, gp_target_pct = p.gp_target_pct,
         method = p.method, photo = p.photo, archived_at = p.archived_at,
         row_version = t.row_version + 1, updated_at = now()
    from public.stock_co__plan_recipes(p_location, p_recipe_ids) p
   where t.id = p.vid and t.location_id = p_location and (p.changed or p.lines_differ);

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

-- Who may run it, as it is (create or replace keeps it; written out so a reader sees it): owner only.
revoke all on function public.stock_co__sync_recipes(uuid, uuid[], boolean, boolean) from public, anon, authenticated, service_role;

-- THE CHECK ROW. Expect body_ok t, owner_only t.
select (select count(*) from pg_proc p
         where p.oid = to_regprocedure('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')
           and p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
           and md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = 'b07d642cda3efa6ee702631839fcde28') = 1 as body_ok,
       not has_function_privilege('authenticated', 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'execute')
         and not has_function_privilege('anon', 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'execute')
         and not has_function_privilege('service_role', 'public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)', 'execute') as owner_only;
