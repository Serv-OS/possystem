-- 20261226a_OPS_menu_category_order.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds one column, changes no row. Safe to run    #
-- #  twice, safe during service.                                              #
-- ############################################################################
--
-- WHY (Peter, 30 Nov 2026): "the position on the catering menu is moving the items on the POS menu
-- they need to be independent of each other". A category's place was one number for the whole site
-- (menu_categories.sort_order). Each menu now keeps its own order of its top categories: a list of
-- category ids on the menu row. Null (every menu today) = the old order, so nothing moves until a
-- menu is reordered in Back Office (app 5.12.167).
-- UNDO: alter table public.menus drop column if exists category_order;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

alter table public.menus add column if not exists category_order text[];

comment on column public.menus.category_order is
  'This menu''s own order of its top categories (category ids). Null = order by menu_categories.sort_order. App 5.12.167.';

-- Check row. Expected: has_column true, menus_with_order 0
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'menus' and column_name = 'category_order') as has_column,
  (select count(*) from public.menus where category_order is not null) as menus_with_order;
