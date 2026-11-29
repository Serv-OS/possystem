-- ============================================================================
-- 20261219a  OPS  MULTI SITE MENU: A SITE CANNOT DELETE A CATEGORY THE MULTI SITE MENU MANAGES
-- App version 5.12.132.   Run on OPS.   Safe to run twice.   Roll back: the _ROLLBACK file beside it.
-- Needs 20261218a (main menu lock) to have run. It stops if it has not.
--
-- WHY (Peter, 28 Nov 2026): a category deleted with the cross in a site's own Back Office came
-- back on the next publish and stayed in the lists, because the Multi site menu still had it. His
-- answer: "lock it". Categories are now removed in one place, the Multi site menu (Categories tab).
--
-- WHAT THIS FILE CHANGES (no table changes, no data changes):
--   1. msm_managed_places(location) also lists the site's categories the Multi site menu manages,
--      so the site's Back Office can lock their delete button. Same access rule as before.
--   2. A trigger on public.menu_categories: a signed in person (not ServOS support, not publish)
--      cannot delete one of them. If the check itself fails, the delete goes ahead as today.
-- ============================================================================

begin;

do $pre$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'msm__managed_menu_ids') then
    raise exception '20261219a needs 20261218a (main menu lock) first. Nothing was changed.';
  end if;
end
$pre$;

-- The site's categories the Multi site menu manages (not removed there).
create or replace function public.msm__managed_category_ids(p_location text)
returns table (venue_category_id text, label text)
language sql
stable
security definer
set search_path = ''
as $fn$
  select cs.venue_category_id, k.label
    from public.msm_category_sites cs
    join public.msm_categories k on k.id = cs.category_id and not k.archived
    join public.msm_menus m on m.id = k.menu_id and m.status = 'live'
    join public.msm_company c on c.org_id = m.org_id and c.enabled
   where cs.location_id = p_location;
$fn$;

revoke all on function public.msm__managed_category_ids(text) from public, anon, authenticated;

create or replace function public.msm_managed_places(p_location text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select case
    when p_location in (select public.accessible_location_ids()) or public.is_super_admin() then
      jsonb_build_object(
        'menus', coalesce((
          select jsonb_agg(jsonb_build_object('id', t.venue_menu_id, 'role', t.role, 'name', t.menu_name) order by t.role, t.venue_menu_id)
            from public.msm__managed_menu_ids(p_location) t), '[]'::jsonb),
        'categories', coalesce((
          select jsonb_agg(jsonb_build_object('id', t.venue_category_id, 'label', t.label) order by t.venue_category_id)
            from public.msm__managed_category_ids(p_location) t), '[]'::jsonb))
    else jsonb_build_object('menus', '[]'::jsonb, 'categories', '[]'::jsonb)
  end;
$fn$;

revoke all on function public.msm_managed_places(text) from public, anon;
grant execute on function public.msm_managed_places(text) to authenticated, service_role;

create or replace function public.msm_guard_site_category_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_hit boolean;
begin
  if coalesce(current_setting('servos.msm_write', true), '') = 'on' then return old; end if;
  if auth.uid() is null then return old; end if;
  if public.is_super_admin() then return old; end if;
  begin
    select exists (select 1 from public.msm__managed_category_ids(old.location_id) t where t.venue_category_id = old.id) into v_hit;
  exception when others then
    return old;       -- the check could not run: the delete goes ahead, as before this file
  end;
  if v_hit then
    raise exception 'The Multi site menu manages this category, so it cannot be deleted here. Remove it in the Multi site menu (Categories tab).' using errcode = '42501';
  end if;
  return old;
end
$fn$;

drop trigger if exists msm_guard_site_category_delete on public.menu_categories;
create trigger msm_guard_site_category_delete
  before delete on public.menu_categories
  for each row execute function public.msm_guard_site_category_delete();

-- The check row: 2 new functions plus the replaced one, 1 trigger.
select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('msm__managed_category_ids', 'msm_guard_site_category_delete', 'msm_managed_places')) as functions,
       (select count(*) from pg_trigger t where t.tgname = 'msm_guard_site_category_delete' and not t.tgisinternal) as triggers;

commit;
