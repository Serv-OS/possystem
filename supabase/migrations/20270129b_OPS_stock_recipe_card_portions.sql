-- 20270129b_OPS_stock_recipe_card_portions.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand, AFTER 20270129a (step 5 of the release order   #
-- #  in 20270129a: 5.12.304 live first). Changes ONE function. No            #
-- #  table. Safe to run twice, safe during service. One paste is one         #
-- #  transaction.                                                            #
-- ############################################################################
--
-- WHY (5.12.304, the owner's rule, 14 Dec 2026: a recipe's Yield is how many portions it makes): the
-- recipe card (the KDS pop out, the Manager app, the POS item info and the Recipe card tab) lists the
-- recipe's lines as written. For a dish that makes 4 portions those are the amounts for all 4 (the
-- Lasagne: 1 kg pasta sheets, 2 l Bolognese, 500 g mozzarella), but the card said '4 each' above them,
-- or '350 g' when the recipe has a portion weight. A cook could read that as the amounts for 1 plate.
--
-- WHAT CHANGES: stock_recipe_card only, and only two things in its answer:
--   portion_words  a dish of more than 1 portion says 'Makes 4 portions', and ', 350 g a portion' after
--                  it when the recipe has a portion weight. Every other recipe says exactly what it did
--                  ('1 plate', '350 g', '10 l').
--   portions       new: how many portions a dish makes (stock_recipe_portions, 20270129a); none for a
--                  batch or prep.
-- Every other word of the answer, who may read it, security definer and search path stay as they are.
-- The body starts from its live text (20261027a, md5 checked below) and changes only that.
--
-- NOTHING ON LIVE CHANGES WHEN THIS RUNS: every dish on live is 1 portion, so its words stay '1 plate'
-- (or its portion weight). The check row counts the dishes of more than 1 portion: 0 on live.
--
-- HOW IT RUNS
--   Run 20270129a_OPS_stock_recipe_yield.sql first: this file stops, changing nothing, if it has not
--   run. Paste the whole file into the SQL editor and run it once. If the card is not the text this
--   file was written against: 'A stock function changed since this file was written. Ask Claude for a
--   new file.' and nothing changes. The check row is the last thing shown. Paste it back.
-- ROLLBACK: 20270129b_OPS_stock_recipe_card_portions_ROLLBACK.sql (the 20261027a body word for word).
-- Run it BEFORE 20270129a's rollback, which stops while this card is live. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_recipe_portions(numeric,text)') is null then
    raise exception 'Run 20270129a_OPS_stock_recipe_yield.sql first. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The card as live (20261027a: md5 of the text between the dollar quotes, or of that text with its
-- spaces and line breaks made single spaces), or this file's own (a second run). Anything else stops.
do $body$
begin
  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.stock_recipe_card(uuid,text,uuid)')
                    and (md5(p.prosrc) in ('df42df994b73b280836b5ce2d2ea5682', 'a5aced21d231ff81261c240c7783a82f')
                         or md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = 'd57041da61d8999e923e87dc95cca6b4')) then
    raise exception 'A stock function changed since this file was written. Ask Claude for a new file. Changed: public.stock_recipe_card(uuid,text,uuid). Nothing was changed.';
  end if;
end
$body$;

-- ---------------------------------------------------------------------------------------------
-- stock_recipe_card: the 20261027a text with portion_words and portions changed (see WHAT CHANGES).
-- ---------------------------------------------------------------------------------------------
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

-- The grants as they are (create or replace keeps them; written out so a reader sees them): a signed
-- in login, and a bound POS, KDS or handheld device through its own session (the function checks it).
revoke all on function public.stock_recipe_card(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.stock_recipe_card(uuid, text, uuid) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

-- THE CHECK ROW. On live: body_ok t, reads_open t, dishes_not_1_portion 0 (no card's words change).
select (select count(*) from pg_proc p
         where p.oid = to_regprocedure('public.stock_recipe_card(uuid,text,uuid)')
           and p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
           and md5(p.prosrc) = 'a5aced21d231ff81261c240c7783a82f') = 1 as body_ok,
       has_function_privilege('anon', 'public.stock_recipe_card(uuid,text,uuid)', 'execute')
         and has_function_privilege('authenticated', 'public.stock_recipe_card(uuid,text,uuid)', 'execute') as reads_open,
       (select count(*) from stock_co_recipes r
         where r.archived_at is null and r.kind = 'dish' and public.stock_recipe_portions(r.yield_qty, r.yield_unit) <> 1)::integer
         as dishes_not_1_portion;
