-- ROLLBACK of 20261230a_OPS_stock_import_pos_item_link.sql: the two functions back to before.
-- OPS DB ONLY. Links the import already made stay: they are ordinary recipe links, shown and changed
-- on the recipe's Sites tab. After this a "POS item" column is ignored again. Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_check_old constant text := $q$    select c.id into v_id from stock_co_recipes c
     where c.org_id = v_org and c.archived_at is null and lower(c.name) = lower(v_name)
     order by c.created_at, c.id limit 1;
    if v_id is null then
      return jsonb_build_object('action', 'new');
    end if;
    if exists ((select lower(btrim(coalesce(x ->> 'item', ''))),$q$;
  v_check_new constant text := $q$    -- 5.12.198: a POS item on the row (its name, or its id at a site) must be a live product somewhere in the company
    if nullif(btrim(coalesce(p_data ->> 'till_product', '')), '') is not null
       and not exists (select 1 from menu_items m join locations l on l.id::text = m.location_id
                        where l.org_id = v_org and not coalesce(m.archived, false)
                          and (m.id = btrim(p_data ->> 'till_product')
                               or lower(btrim(m.name)) = lower(btrim(p_data ->> 'till_product')))) then
      return jsonb_build_object('action', 'problem', 'problem',
        format('No POS product called %s at any site. Correct it, or leave the POS item empty.', left(btrim(p_data ->> 'till_product'), 80)));
    end if;
    select c.id into v_id from stock_co_recipes c
     where c.org_id = v_org and c.archived_at is null and lower(c.name) = lower(v_name)
     order by c.created_at, c.id limit 1;
    if v_id is null then
      return jsonb_build_object('action', 'new');
    end if;
    if exists ((select lower(btrim(coalesce(x ->> 'item', ''))),$q$;
  v_decl_old constant text := $q$  v_on jsonb;
begin$q$;
  v_decl_new constant text := $q$  v_on jsonb;
  v_menu text;
  v_mn integer;
begin$q$;
  v_loop_old constant text := $q$        foreach v_s in array v_sites loop
          v_on := public.stock_co__recipe_on_at(v_id, v_s, null, 'Added by ' || v_by, v_by);$q$;
  v_loop_new constant text := $q$        foreach v_s in array v_sites loop
          -- 5.12.198: the row's POS item at this site: by its id there, else by its name when exactly one live
          -- product has it. No match or more than one: the recipe is still on at the site, with no link, and it is said.
          v_menu := null;
          if nullif(btrim(coalesce(d ->> 'till_product', '')), '') is not null then
            select m.id into v_menu from menu_items m
             where m.location_id = v_s::text and m.id = btrim(d ->> 'till_product') and not coalesce(m.archived, false);
            if v_menu is null then
              select count(*)::integer, min(m.id) into v_mn, v_menu from menu_items m
               where m.location_id = v_s::text and not coalesce(m.archived, false)
                 and lower(btrim(m.name)) = lower(btrim(d ->> 'till_product'));
              if v_mn <> 1 then
                v_menu := null;
                if jsonb_array_length(v_refused) < 50 then
                  v_refused := v_refused || jsonb_build_array(jsonb_build_object('row_no', r.row_no, 'location_id', v_s, 'error',
                    left(case when v_mn = 0
                              then format('No POS product called %s at this site. The recipe is on there with no link.', btrim(d ->> 'till_product'))
                              else format('%s POS products are called %s at this site. The recipe is on there with no link: pick the product on the recipe''s Sites tab.',
                                          v_mn, btrim(d ->> 'till_product')) end, 300)));
                end if;
              end if;
            end if;
          end if;
          v_on := public.stock_co__recipe_on_at(v_id, v_s, v_menu, 'Added by ' || v_by, v_by);$q$;
  v_def text;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure);
  if position(v_check_new in v_def) > 0 then execute replace(v_def, v_check_new, v_check_old); end if;
  v_def := pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure);
  if position(v_loop_new in v_def) > 0 then execute replace(replace(v_def, v_loop_new, v_loop_old), v_decl_new, v_decl_old); end if;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: both false
select
  position('No POS product called %s at any site' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as check_knows_pos_item,
  position('stock_co__recipe_on_at(v_id, v_s, v_menu,' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_links_pos_item;
