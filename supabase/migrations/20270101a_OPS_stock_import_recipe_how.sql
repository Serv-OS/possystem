-- 20270101a_OPS_stock_import_recipe_how.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes four functions and no table. It then   #
-- #  costs again the items that have a price of 0 (one on 2 Dec: Tap Water). #
-- #  Safe to run twice, safe during service. Needs 20261230a (run 2 Dec).     #
-- ############################################################################
--
-- WHY (Mozz, 2 Dec 2026): a Prep recipe came in by import (PREP Dough Balls: 22.5 kg of flour makes
-- 144 balls) and costed correctly on its own page. The pizza that uses a dough ball said "No price
-- yet" for it. The made item sits at the site as Purchased until its recipe's How is set there
-- (Made here or Made to order), and the import could not set it: 81 made items would each need a
-- click on the recipe's Sites tab. The recipe's Details tab also showed an empty Made item box for
-- a recipe that has one, because the read never sent the item's name.
--
-- WHAT THIS FILE DOES
--   stock_co__import_check_row  a recipe row may carry "how" (batches, to_order, bought). Any other
--                               word, or a How on a dish, is a problem on the check screen.
--   stock_co__import_apply      after the recipe is on at a site, a row with a How sets it there
--                               through stock_co__set_how, the function the Sites tab uses, so the
--                               change log and the site's item follow exactly as they do by hand.
--                               A refusal (Made to order while the site still holds the item) is
--                               said in the import's notes and the rest of the row stands.
--                               A row with no How behaves exactly as before.
--                               A row linked to a POS item also fills the recipe's Menu product (the
--                               Multi site menu link on its Details tab) when it has none, from the
--                               Multi site menu product that POS item is at the site.
--   stock_recipe_detail         the recipe it returns also carries output_item_name.
--   stock_co__cost_step         a supplier price of 0 is a price: the item costs 0. It used to be left
--                               with no cost, so a recipe that used tap water could not be costed. Read
--                               on 2 Dec 2026: one such price exists, BEV Tap Water at Mozz Sandy.
-- Each function is read as it is on this database now, the piece is swapped, and it is made again
-- with every other line untouched. If a piece is not there exactly once, nothing changes.
-- UNDO: 20270101a_OPS_stock_import_recipe_how_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if position('stock_co__recipe_on_at(v_id, v_s, v_menu,' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) = 0 then
    raise exception 'Run 20261230a_OPS_stock_import_pos_item_link.sql first. Nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_check_old constant text := $q$    -- 5.12.198: a POS item on the row (its name, or its id at a site) must be a live product somewhere in the company
$q$;
  v_check_new constant text := $q$    -- 5.12.206: How (how a site gets the made item) belongs to a batch or prep recipe: batches, to_order or bought
    if nullif(btrim(coalesce(p_data ->> 'how', '')), '') is not null then
      if lower(btrim(p_data ->> 'how')) not in ('batches', 'to_order', 'bought') then
        return jsonb_build_object('action', 'problem', 'problem', 'How must be Made here, Made to order or Bought in.');
      end if;
      if coalesce(nullif(p_data ->> 'kind', ''), 'dish') not in ('batch', 'prep') then
        return jsonb_build_object('action', 'problem', 'problem', 'Only a Prep or Batch recipe has a How. Leave it empty for a dish.');
      end if;
    end if;
    -- 5.12.198: a POS item on the row (its name, or its id at a site) must be a live product somewhere in the company
$q$;
  v_loop_old constant text := $q$          v_on := public.stock_co__recipe_on_at(v_id, v_s, v_menu, 'Added by ' || v_by, v_by);
          if not coalesce((v_on ->> 'ok')::boolean, false) and jsonb_array_length(v_refused) < 50 then
            v_refused := v_refused || jsonb_build_array(jsonb_build_object('row_no', r.row_no, 'location_id', v_s, 'error', left(v_on ->> 'error', 300)));
          end if;
$q$;
  v_loop_new constant text := $q$          v_on := public.stock_co__recipe_on_at(v_id, v_s, v_menu, 'Added by ' || v_by, v_by);
          if not coalesce((v_on ->> 'ok')::boolean, false) and jsonb_array_length(v_refused) < 50 then
            v_refused := v_refused || jsonb_build_array(jsonb_build_object('row_no', r.row_no, 'location_id', v_s, 'error', left(v_on ->> 'error', 300)));
          end if;
          -- 5.12.206: the row's How at this site (Made here, Made to order, Bought in), through the function the
          -- recipe's Sites tab uses. Refused (Made to order while the site still holds the item): said, the rest goes on.
          if coalesce((v_on ->> 'ok')::boolean, false) and nullif(btrim(coalesce(d ->> 'how', '')), '') is not null
             and coalesce(nullif(d ->> 'kind', ''), 'dish') in ('batch', 'prep') then
            begin
              perform public.stock_co__set_how(v_id, v_s, lower(btrim(d ->> 'how')), v_j.org_id);
            exception when others then
              if jsonb_array_length(v_refused) < 50 then
                v_refused := v_refused || jsonb_build_array(jsonb_build_object('row_no', r.row_no, 'location_id', v_s, 'error', left(sqlerrm, 300)));
              end if;
            end;
          end if;
          -- 5.12.206: the recipe's Menu product (the Multi site menu link on its Details tab), when it has none: the
          -- Multi site menu product that POS item is at this site, unless another live recipe already holds that product
          if v_menu is not null and coalesce((v_on ->> 'ok')::boolean, false) then
            perform set_config('servos.stock_co_write', txid_current()::text, true);
            update stock_co_recipes c
               set msm_product_id = x.product_id, row_version = c.row_version + 1, updated_at = now()
              from (select ps.product_id
                      from msm_product_sites ps
                      join msm_products mp on mp.id = ps.product_id
                      join msm_menus mm on mm.id = mp.menu_id
                     where ps.location_id = v_s::text and ps.venue_item_id = v_menu and mm.org_id = v_j.org_id
                       and not coalesce(mp.archived, false)
                     order by ps.product_id limit 1) x
             where c.id = v_id and c.msm_product_id is null
               and not exists (select 1 from stock_co_recipes o
                                where o.org_id = v_j.org_id and o.archived_at is null and o.id <> c.id and o.msm_product_id = x.product_id);
            if found then
              perform public.stock_co__log(v_j.org_id, null, 'recipe', v_id, 'msm_product_id', 'null'::jsonb,
                                           (select to_jsonb(c.msm_product_id) from stock_co_recipes c where c.id = v_id), 'import');
            end if;
          end if;
$q$;
  v_det_old constant text := $q$    'recipe', to_jsonb(v_r), 'row_version', v_r.row_version,$q$;
  v_det_new constant text := $q$    'recipe', to_jsonb(v_r) || jsonb_build_object('output_item_name', (select i.name from stock_co_items i where i.id = v_r.output_item_id)), 'row_version', v_r.row_version,$q$;
  v_cost_old constant text := $q$               and q.qb > 0 and n.net > 0 and round(n.net / q.qb, 8) > 0
$q$;
  v_cost_new constant text := $q$               -- 5.12.206: a price of 0 is a price (tap water): the item costs 0, where it used to cost nothing at all
               and q.qb > 0 and n.net >= 0
$q$;
  v_def text;
  n1 integer;
  r record;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure);
  if position('How must be Made here, Made to order or Bought in.' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_check_old, ''))) / length(v_check_old);
    if n1 <> 1 then raise exception 'stock_co__import_check_row holds the POS item comment % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_check_old, v_check_new);
  end if;

  v_def := pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure);
  if position('public.stock_co__set_how(v_id, v_s,' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_loop_old, ''))) / length(v_loop_old);
    if n1 <> 1 then raise exception 'stock_co__import_apply holds the recipe on at piece % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_loop_old, v_loop_new);
  end if;

  v_def := pg_get_functiondef('public.stock_recipe_detail(uuid)'::regprocedure);
  if position('''output_item_name''' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_det_old, ''))) / length(v_det_old);
    if n1 <> 1 then raise exception 'stock_recipe_detail holds the recipe piece % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_det_old, v_det_new);
  end if;

  v_def := pg_get_functiondef('public.stock_co__cost_step(uuid,uuid[],bigint,boolean)'::regprocedure);
  if position('and q.qb > 0 and n.net >= 0' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_cost_old, ''))) / length(v_cost_old);
    if n1 <> 1 then raise exception 'stock_co__cost_step holds the price piece % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_cost_old, v_cost_new);
  end if;

  -- the items that have a live price of 0 and no cost yet are costed again, through the same function a price
  -- save uses (it writes the cost, the cost history and the change log). An item with a cost is left alone.
  for r in
    select sp.location_id, array_agg(distinct sp.inventory_item_id) as items
      from supplier_products sp
      join inventory_items i on i.id = sp.inventory_item_id and i.location_id = sp.location_id
     where sp.pack_price = 0 and sp.archived_at is null and i.archived_at is null and i.current_cost is null
     group by sp.location_id
  loop
    perform public.stock_co__cost_step(r.location_id, r.items, null, true);
  end loop;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: check_knows_how true, apply_sets_how true, detail_names_made_item true, zero_price_costs true, free_items_with_no_cost 0
select
  position('How must be Made here, Made to order or Bought in.' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as check_knows_how,
  position('public.stock_co__set_how(v_id, v_s,' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_sets_how,
  position('''output_item_name''' in pg_get_functiondef('public.stock_recipe_detail(uuid)'::regprocedure)) > 0 as detail_names_made_item,
  position('and q.qb > 0 and n.net >= 0' in pg_get_functiondef('public.stock_co__cost_step(uuid,uuid[],bigint,boolean)'::regprocedure)) > 0 as zero_price_costs,
  (select count(*) from supplier_products sp join inventory_items i on i.id = sp.inventory_item_id
    where sp.pack_price = 0 and sp.archived_at is null and i.archived_at is null and i.current_cost is null) as free_items_with_no_cost;
