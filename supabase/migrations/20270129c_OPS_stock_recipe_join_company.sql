-- 20270129c_OPS_stock_recipe_join_company.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. ADDS ONE function. Changes no other function,  #
-- #  no table and no row. Safe to run twice, safe during service. One paste  #
-- #  is one transaction. It does not need 20270129a or 20270129b.            #
-- #  Run it any time after 5.12.304 is live (release order in 20270129a).    #
-- ############################################################################
--
-- WHY (5.12.304, the owner's rule, 14 Dec 2026: no feature only for many sites): a one site company's
-- Recipes screen now has the company recipe tools (Options, Make sizes, Clone, Recipe card, Changes and
-- the Shelf life box). Each reads the recipe's company record. Every recipe saved, imported, cloned or
-- sized since the company stock records went live (20261021a) has one: stock_save_recipe and
-- stock_co__recipe_on_at write the company record first and make the site recipe from it
-- (stock_co__new_site_recipe). A recipe added to a site any other way gets one from the orphan trigger,
-- and the backfill gave one to every recipe of every company that held stock that day. Three cases are
-- left with none:
--   1. the orphan trigger never stops the save that fired it: when it cannot make the company record it
--      says a warning and the recipe stays without one;
--   2. a recipe made while its venue was in no company (the trigger had no company to put it in), at a
--      venue added to a company later;
--   3. a recipe made before 20261021a at a company that held no stock item and no supplier that day (the
--      backfill ran only for companies holding stock).
-- Such a recipe shows on the one site Recipes screen, but stock_save_recipe answers 'That record was not
-- found' for it (a site recipe's company record is found through its link row at the site), so it could
-- not be saved, and its tools said 'The recipe tools are not available'.
--
-- WHAT IT ADDS: public.stock_recipe_join_company(p_site_recipe uuid, p_section text). For a site recipe
-- with no company record it makes one with stock_co__orphan_row, the very function the orphan trigger
-- runs on every new site recipe: the record from the site recipe's own values, its link row at its site
-- with its POS product, its lines (and a company record for any line item that has none), company_ref
-- stamped, and a 'created' line in the change log. In a one site company the record is the company's; in
-- a multi site company it is a local record of its site, as the trigger makes it. A site recipe that
-- already has its company record is answered with it and nothing is written.
-- Who may: the same guard a save of that recipe at its site runs (stock_co__guard, need company): the
-- login reaches the site and may change recipes; in a multi site company it has Stock control all.
-- Answer: { ok: true, id: <company recipe id>, site_recipe_id, made: true | false }.
-- The screens call it only when the database said 'not found' for a saved recipe: the one site Recipes
-- screen when it reads a recipe's tools, and the recipe save (that screen and a made item's Recipe tab)
-- before it saves once more.
--
-- NOTHING ON LIVE CHANGES WHEN THIS RUNS: no row is written until a screen asks for a recipe that has no
-- company record. The check row counts, read only, the live recipes that have none.
--
-- HOW IT RUNS: paste the whole file into the SQL editor and run it once. The check row is the last thing
-- shown. Paste it back.
-- ROLLBACK: 20270129c_OPS_stock_recipe_join_company_ROLLBACK.sql drops the function. A company record it
-- made stays, exactly as one the orphan trigger made would. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.stock_co_recipes') is null or to_regclass('public.stock_co_recipe_sites') is null
     or to_regprocedure('public.stock_co__orphan_row(text,uuid,integer)') is null
     or to_regprocedure('public.stock_co__company_id(text,uuid)') is null
     or to_regprocedure('public.stock_co__guard(uuid,text,text,uuid[])') is null
     or to_regprocedure('public.stock_co__section(text,text[])') is null
     or to_regprocedure('public.stock_co__signed_in()') is null
     or not exists (select 1 from information_schema.columns c
                     where c.table_schema = 'public' and c.table_name = 'recipes' and c.column_name = 'company_ref') then
    raise exception 'The company stock records (20261021a) are not on this database. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- A function of this name must be this file's (a second run) or not there yet; anything else stops.
do $body$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'stock_recipe_join_company'
                and (p.oid is distinct from to_regprocedure('public.stock_recipe_join_company(uuid,text)')
                     or md5(p.prosrc) <> '2771273a83e582e5eb34662bb6fff964')) then
    raise exception 'A function named stock_recipe_join_company is already there and is not this file''s. Ask Claude for a new file. Nothing was changed.';
  end if;
end
$body$;

-- ---------------------------------------------------------------------------------------------
-- stock_recipe_join_company: the company record of one site recipe, made when it has none.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_recipe_join_company(p_site_recipe uuid, p_section text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_section text;
  v_loc uuid;
  v_ref uuid;
  v_org uuid;
  v_id uuid;
  v_made uuid;
begin
  perform public.stock_co__signed_in();
  v_section := public.stock_co__section(p_section, array['produce', 'inventory']);
  select r.location_id, r.company_ref into v_loc, v_ref from recipes r where r.id = p_site_recipe;
  if v_loc is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select l.org_id into v_org from locations l where l.id = v_loc;
  if v_org is null then
    raise exception 'This site is in no company yet, so its recipes cannot use the recipe tools. Ask ServOS to add the site to its company.'
      using errcode = '55000';
  end if;
  -- the guard a save of this recipe at its site runs (reach, the section, and Stock control all in a multi
  -- site company); it also opens the writer pass the company_ref stamp needs
  perform public.stock_co__guard(v_org, v_section, 'company', array[v_loc]);
  v_id := public.stock_co__company_id('recipe', p_site_recipe);
  if v_id is not null then
    return jsonb_build_object('ok', true, 'id', v_id, 'site_recipe_id', p_site_recipe, 'made', false);
  end if;
  -- a site recipe that names a company record with no link row at its site is never guessed at
  if v_ref is not null then
    raise exception 'This recipe could not be joined to its company. Ask ServOS to check it.'
      using errcode = '55000', detail = 'The site recipe names company record ' || v_ref::text || ', which has no link row at its site.';
  end if;
  begin
    v_made := public.stock_co__orphan_row('recipes', p_site_recipe, 0);
  exception
    when lock_not_available or deadlock_detected or query_canceled then
      raise;
    when others then
      raise exception 'This recipe could not be joined to its company. Ask ServOS to check it.'
        using errcode = '55000', detail = sqlerrm;
  end;
  v_id := public.stock_co__company_id('recipe', p_site_recipe);
  if v_made is null or v_id is distinct from v_made then
    raise exception 'This recipe could not be joined to its company. Ask ServOS to check it.' using errcode = '55000';
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'site_recipe_id', p_site_recipe, 'made', true);
end
$function$;

comment on function public.stock_recipe_join_company(uuid, text) is
  '5.12.304 (20270129c): the company record of one site recipe, made with stock_co__orphan_row when it has none. Guard: stock_co__guard need company at its site.';

-- Who may call it: a signed in Back Office login (the function checks the rest). Never anon.
revoke all on function public.stock_recipe_join_company(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.stock_recipe_join_company(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- THE CHECK ROW. Expect body_ok t, logins_may_call t, anon_may_not t. recipes_to_join: the live recipes
-- at a venue in a company that have no company record (each is joined when a screen opens or saves it).
-- recipes_in_no_company: live recipes at a venue in no company (they have no company to join).
select (select count(*) from pg_proc p
         where p.oid = to_regprocedure('public.stock_recipe_join_company(uuid,text)')
           and p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
           and md5(p.prosrc) = '2771273a83e582e5eb34662bb6fff964') = 1 as body_ok,
       has_function_privilege('authenticated', 'public.stock_recipe_join_company(uuid,text)', 'execute') as logins_may_call,
       not has_function_privilege('anon', 'public.stock_recipe_join_company(uuid,text)', 'execute') as anon_may_not,
       (select count(*) from recipes r join locations l on l.id = r.location_id
         where r.archived_at is null and l.org_id is not null
           and not exists (select 1 from stock_co_recipe_sites s where s.site_recipe_id = r.id))::integer as recipes_to_join,
       (select count(*) from recipes r join locations l on l.id = r.location_id
         where r.archived_at is null and l.org_id is null)::integer as recipes_in_no_company;
