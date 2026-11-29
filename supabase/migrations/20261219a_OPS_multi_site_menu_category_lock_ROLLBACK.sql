-- ============================================================================
-- ROLLBACK of 20261219a  OPS  MULTI SITE MENU: CATEGORY LOCK
-- Takes the trigger and the category list away and puts msm_managed_places back as 20261218a
-- made it (menus only). No table or data was changed by 20261219a. Safe to run twice.
-- ============================================================================

begin;

drop trigger if exists msm_guard_site_category_delete on public.menu_categories;
drop function if exists public.msm_guard_site_category_delete();

create or replace function public.msm_managed_places(p_location text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select case
    when p_location in (select public.accessible_location_ids()) or public.is_super_admin() then
      jsonb_build_object('menus', coalesce((
        select jsonb_agg(jsonb_build_object('id', t.venue_menu_id, 'role', t.role, 'name', t.menu_name) order by t.role, t.venue_menu_id)
          from public.msm__managed_menu_ids(p_location) t), '[]'::jsonb))
    else jsonb_build_object('menus', '[]'::jsonb)
  end;
$fn$;

drop function if exists public.msm__managed_category_ids(text);

select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('msm__managed_category_ids', 'msm_guard_site_category_delete')) as functions_left,
       (select count(*) from pg_trigger t where t.tgname = 'msm_guard_site_category_delete' and not t.tgisinternal) as triggers_left;

commit;
