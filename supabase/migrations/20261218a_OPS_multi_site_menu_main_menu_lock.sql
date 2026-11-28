-- ============================================================================
-- 20261218a  OPS  MULTI SITE MENU: THE MAIN MENU IS SET ON PURPOSE AND CANNOT BE DELETED AT A SITE
-- App version 5.12.130.   Run on OPS.   Safe to run twice.   Roll back: the _ROLLBACK file beside it.
-- Needs 20261214a (msm_menus.extra_menus) to have run. It stops if it has not.
--
-- WHY (Peter, 28 Nov 2026): "we need a way to set this group menu to avoid things like what
-- happened yesterday when I deleted the main menu". On 27 Nov the menu that the Multi site menu
-- writes into at Mozz Sandy was deleted in Sandy's own Back Office. Nothing stopped it. Publish
-- then refused Sandy until support pointed the Multi site menu at a new menu by hand, and that new
-- menu was also picked up as an "other" menu, so a second "POS" menu was made at four more sites.
--
-- WHAT THIS FILE ADDS (three functions, one trigger; no table changes, no data changes):
--   1. msm__managed_menu_ids(location)   the site's menus the Multi site menu uses: its MAIN one
--      (msm_menu_sites.venue_menu_id) and its OTHER ones (extra_menus: the site's own menu a
--      person matched, or the one publish made). Inside use only.
--   2. msm_managed_places(location)      the same list for a site's Back Office to read, so its
--      Delete button can be locked. Same access rule as msm_managed_items.
--   3. msm_set_site_menu(menu, location, venue_menu)   an editor of the Multi site menu sets which
--      of a site's menus is its main one. This is the "way to set it": Menu details, Sites.
--   4. A trigger on public.menus: a signed in person (not ServOS support, not publish) cannot
--      delete a menu the Multi site menu uses. The words say where to remove it instead.
--      If the check itself ever fails, the delete goes ahead as it does today: a guard must never
--      be the reason a venue cannot work.
-- ============================================================================

begin;

do $pre$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'msm_menus' and column_name = 'extra_menus') then
    raise exception '20261218a needs 20261214a (several menus) first: msm_menus.extra_menus is missing. Nothing was changed.';
  end if;
end
$pre$;

-- 1. The site menus the Multi site menu uses at one site.
create or replace function public.msm__managed_menu_ids(p_location text)
returns table (venue_menu_id text, role text, menu_name text)
language sql
stable
security definer
set search_path = ''
as $fn$
  with live as (
    select m.id, m.name, m.extra_menus, ms.venue_menu_id
      from public.msm_menu_sites ms
      join public.msm_menus m on m.id = ms.menu_id and m.status = 'live'
      join public.msm_company c on c.org_id = m.org_id and c.enabled
     where ms.location_id = p_location
  )
  select l.venue_menu_id, 'main'::text, l.name
    from live l
   where l.venue_menu_id is not null
  union
  select x.id, 'other'::text, e.value ->> 'name'
    from live l
   cross join lateral jsonb_array_elements(case when jsonb_typeof(l.extra_menus) = 'array' then l.extra_menus else '[]'::jsonb end) e
    join public.menus x
      on x.location_id = p_location
     and coalesce(e.value ->> 'archived', 'false') <> 'true'
     and coalesce(jsonb_typeof(e.value -> 'sites' -> p_location), '') <> 'boolean'
     and x.id in (
           e.value -> 'sites' ->> p_location,
           'menu-msm-' || left(replace(lower(e.value ->> 'id'), '-', ''), 12) || '_' || right(p_location, 8),
           'menu-msm-' || replace(lower(e.value ->> 'id'), '-', '') || '_' || right(p_location, 8));
$fn$;

revoke all on function public.msm__managed_menu_ids(text) from public, anon, authenticated;

-- 2. For a site's Back Office: which of its menus the Multi site menu uses.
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

revoke all on function public.msm_managed_places(text) from public, anon;
grant execute on function public.msm_managed_places(text) to authenticated, service_role;

-- 3. Set a site's main menu (Menu details, Sites). A setting, saved at once: nothing is written
--    at the site. The next publish puts the Multi site menu's categories on the menu picked.
create or replace function public.msm_set_site_menu(p_menu uuid, p_location text, p_venue_menu text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org uuid;
  v_old text;
  v_name text;
begin
  select m.org_id into v_org from public.msm_menus m where m.id = p_menu and m.status = 'live';
  if v_org is null then
    raise exception 'No such Multi site menu.' using errcode = '22023';
  end if;
  perform public.msm__require_editor(v_org);
  select s.venue_menu_id into v_old from public.msm_menu_sites s where s.menu_id = p_menu and s.location_id = p_location;
  if not found then
    raise exception 'That site is not in this Multi site menu.' using errcode = '22023';
  end if;
  select x.name into v_name from public.menus x where x.id = p_venue_menu and x.location_id = p_location and coalesce(x.is_active, true);
  if not found then
    raise exception 'That menu is not at that site, or it is switched off there. Nothing was changed.' using errcode = '22023';
  end if;
  if exists (select 1 from public.msm__managed_menu_ids(p_location) t where t.venue_menu_id = p_venue_menu and t.role = 'other') then
    raise exception 'That menu is already one of this Multi site menu''s other menus at that site. Take it off there first (Menu details, Menus). Nothing was changed.' using errcode = '22023';
  end if;
  if v_old is not distinct from p_venue_menu then
    return jsonb_build_object('ok', true, 'venue_menu_id', p_venue_menu, 'was', v_old, 'name', v_name, 'changed', false);
  end if;
  perform set_config('servos.msm_write', 'on', true);
  update public.msm_menu_sites set venue_menu_id = p_venue_menu where menu_id = p_menu and location_id = p_location;
  perform set_config('servos.msm_write', 'off', true);
  return jsonb_build_object('ok', true, 'venue_menu_id', p_venue_menu, 'was', v_old, 'name', v_name, 'changed', true);
end
$fn$;

revoke all on function public.msm_set_site_menu(uuid, text, text) from public, anon;
grant execute on function public.msm_set_site_menu(uuid, text, text) to authenticated;

-- 4. A site cannot delete a menu the Multi site menu uses.
create or replace function public.msm_guard_site_menu_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_role text;
begin
  -- Publish and the Multi site menu's own functions say so with this setting.
  if coalesce(current_setting('servos.msm_write', true), '') = 'on' then return old; end if;
  -- Only a signed in person is stopped: the server, a job, and a location being removed are not.
  if auth.uid() is null then return old; end if;
  if public.is_super_admin() then return old; end if;
  begin
    select t.role into v_role from public.msm__managed_menu_ids(old.location_id) t where t.venue_menu_id = old.id order by t.role limit 1;
  exception when others then
    return old;       -- the check could not run: the delete goes ahead, as before this file
  end;
  if v_role = 'main' then
    raise exception 'This is the menu the Multi site menu writes into at this site, so it cannot be deleted here. To use another menu, set it first in the Multi site menu (Menu details, Sites).' using errcode = '42501';
  elsif v_role = 'other' then
    raise exception 'The Multi site menu uses this menu at this site, so it cannot be deleted here. Take it off there first (Menu details, Menus).' using errcode = '42501';
  end if;
  return old;
end
$fn$;

drop trigger if exists msm_guard_site_menu_delete on public.menus;
create trigger msm_guard_site_menu_delete
  before delete on public.menus
  for each row execute function public.msm_guard_site_menu_delete();

-- The check row: 3 functions, 1 trigger, and how many site menus are protected now.
select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('msm__managed_menu_ids', 'msm_managed_places', 'msm_set_site_menu', 'msm_guard_site_menu_delete')) as functions,
       (select count(*) from pg_trigger t where t.tgname = 'msm_guard_site_menu_delete' and not t.tgisinternal) as triggers,
       (select count(*) from public.msm_menu_sites ms join public.msm_menus m on m.id = ms.menu_id and m.status = 'live'
         where ms.venue_menu_id is not null and not exists (select 1 from public.menus x where x.id = ms.venue_menu_id and x.location_id = ms.location_id)) as sites_with_main_menu_missing;

commit;
