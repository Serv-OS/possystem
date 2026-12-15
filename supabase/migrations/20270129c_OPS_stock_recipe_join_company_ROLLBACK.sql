-- ROLLBACK of 20270129c_OPS_stock_recipe_join_company.sql: drops public.stock_recipe_join_company, the one
-- function that file added. Nothing else changes. A company record it made stays, exactly as one the
-- orphan trigger made would (its recipe keeps working on every screen, as any other recipe does). After
-- this the screens answer as before the file: a saved recipe with no company record says its tools need a
-- database update, and its save says 'That record was not found'. OPS DB ONLY. No table. Safe to run
-- twice. One paste is one transaction. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The function must be 20270129c's or gone already (a second run); anything else stops here.
do $body$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'stock_recipe_join_company'
                and (p.oid is distinct from to_regprocedure('public.stock_recipe_join_company(uuid,text)')
                     or md5(p.prosrc) <> '2771273a83e582e5eb34662bb6fff964')) then
    raise exception 'stock_recipe_join_company changed since 20270129c. Ask Claude for a new rollback. Nothing was changed.';
  end if;
end
$body$;

drop function if exists public.stock_recipe_join_company(uuid, text);

notify pgrst, 'reload schema';

-- THE CHECK ROW: function_gone t.
select to_regprocedure('public.stock_recipe_join_company(uuid,text)') is null as function_gone;
