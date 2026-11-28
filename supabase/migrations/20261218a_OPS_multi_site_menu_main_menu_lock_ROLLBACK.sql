-- ============================================================================
-- ROLLBACK of 20261218a  OPS  MULTI SITE MENU: MAIN MENU LOCK
-- Takes the trigger and the four functions away again. No table or data was changed by 20261218a,
-- so nothing else needs putting back. A site's main menu set with msm_set_site_menu stays as set.
-- Safe to run twice.
-- ============================================================================

begin;

drop trigger if exists msm_guard_site_menu_delete on public.menus;
drop function if exists public.msm_guard_site_menu_delete();
drop function if exists public.msm_set_site_menu(uuid, text, text);
drop function if exists public.msm_managed_places(text);
drop function if exists public.msm__managed_menu_ids(text);

select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('msm__managed_menu_ids', 'msm_managed_places', 'msm_set_site_menu', 'msm_guard_site_menu_delete')) as functions_left,
       (select count(*) from pg_trigger t where t.tgname = 'msm_guard_site_menu_delete' and not t.tgisinternal) as triggers_left;

commit;
