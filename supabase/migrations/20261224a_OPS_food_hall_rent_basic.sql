-- 20261224a_OPS_food_hall_rent_basic.sql (Ops database)
--
-- FOOD HALLS: BASIC RENT REPORT (20 Dec 2026).
-- Peter, 20 Dec 2026: the full vendor statement is parked until a food hall signs ("each food
-- hall will do this differently"); "have something to show them where you can report on a basic
-- percentage". So: one rent % per kitchen, set by ServOS staff on the admin portal Food hall card,
-- and a Back Office report (Reports > Food hall rent): each kitchen's net sales x its % = rent.
-- Report only: no money moves.
--
-- Built from the LIVE text of food_hall_admin_status and food_hall_admin_settings (20261223a,
-- read 20 Dec 2026). Safe to run twice. Undo: 20261224a_OPS_food_hall_rent_basic_ROLLBACK.sql.

-- 1. The rent % per kitchen (empty = not set).
alter table public.food_hall_venues add column if not exists rent_percent numeric(5,2);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'food_hall_venues_rent_percent_range') then
    alter table public.food_hall_venues add constraint food_hall_venues_rent_percent_range
      check (rent_percent is null or (rent_percent >= 0 and rent_percent <= 100));
  end if;
end $$;

-- 2. The admin card reads it.
create or replace function public.food_hall_admin_status(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  perform public.food_hall__require_servos();
  return jsonb_build_object(
    'enabled', coalesce((select c.enabled from public.food_hall_company c where c.org_id = p_org), false),
    'hall_location_id', (select c.hall_location_id from public.food_hall_company c where c.org_id = p_org),
    'enabled_at', (select c.enabled_at from public.food_hall_company c where c.org_id = p_org),
    'table_service', coalesce((select c.table_service from public.food_hall_company c where c.org_id = p_org), true),
    'counter_collect', coalesce((select c.counter_collect from public.food_hall_company c where c.org_id = p_org), true),
    'show_closed', coalesce((select c.show_closed from public.food_hall_company c where c.org_id = p_org), true),
    'venues', coalesce((select jsonb_agg(v.location_id order by v.sort, v.added_at) from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'venue_text', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'tagline', v.tagline, 'cuisine', v.cuisine, 'rent_percent', v.rent_percent) order by v.sort, v.added_at)
                              from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name)
                         from public.locations l where l.org_id = p_org), '[]'::jsonb));
end
$fn$;

-- 3. The admin card saves it. A kitchen row WITHOUT a rent_percent key keeps its rent as it is
--    (an older admin page never wipes it); '' or null clears it; anything else must be 0 to 100.
create or replace function public.food_hall_admin_settings(p_org uuid, p_table boolean, p_collect boolean, p_show_closed boolean, p_venue_text jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  e jsonb;
  v_rent text;
begin
  perform public.food_hall__require_servos();
  if p_org is null or not exists (select 1 from public.organisations o where o.id = p_org) then
    raise exception 'No such company.' using errcode = '22023';
  end if;
  if not (coalesce(p_table, false) or coalesce(p_collect, false)) then
    raise exception 'Keep at least one way to order switched on.' using errcode = '22023';
  end if;
  insert into public.food_hall_company as c (org_id, table_service, counter_collect, show_closed, updated_at)
  values (p_org, coalesce(p_table, false), coalesce(p_collect, false), coalesce(p_show_closed, true), now())
  on conflict (org_id) do update
     set table_service = excluded.table_service, counter_collect = excluded.counter_collect,
         show_closed = excluded.show_closed, updated_at = now();
  if jsonb_typeof(p_venue_text) = 'array' then
    for e in select value from jsonb_array_elements(p_venue_text) loop
      v_rent := btrim(coalesce(e ->> 'rent_percent', ''));
      if v_rent <> '' and (v_rent !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' or v_rent::numeric > 100) then
        raise exception 'Rent must be a percent from 0 to 100, at most 2 decimal places.' using errcode = '22023';
      end if;
      update public.food_hall_venues v
         set tagline = nullif(left(btrim(coalesce(e ->> 'tagline', '')), 120), ''),
             cuisine = nullif(left(btrim(coalesce(e ->> 'cuisine', '')), 30), ''),
             rent_percent = case when e ? 'rent_percent' then nullif(v_rent, '')::numeric else v.rent_percent end
       where v.org_id = p_org and v.location_id::text = (e ->> 'location_id');
    end loop;
  end if;
  return public.food_hall_admin_status(p_org);
end
$fn$;
revoke all on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) from public, anon;
grant execute on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) to authenticated;

-- 4. The Back Office report reads the rules of the halls the signed in person can see:
--    [{ org_id, hall_location_id, enabled, kitchens: [{ location_id, name, rent_percent }] }].
--    Signed out (or a public session): an empty list, never an error.
create or replace function public.food_hall_rent_rules()
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  if auth.uid() is null or public.is_anon_session() then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'org_id', c.org_id,
             'hall_location_id', c.hall_location_id,
             'enabled', c.enabled,
             'kitchens', coalesce((
               select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'name', l.name, 'rent_percent', v.rent_percent)
                                order by v.sort, v.added_at)
                 from public.food_hall_venues v
                 left join public.locations l on l.id = v.location_id
                where v.org_id = c.org_id), '[]'::jsonb))
           order by c.org_id)
      from public.food_hall_company c
     where c.org_id::text in (select public.user_accessible_orgs())
  ), '[]'::jsonb);
end
$fn$;
revoke all on function public.food_hall_rent_rules() from public, anon;
grant execute on function public.food_hall_rent_rules() to authenticated;

-- Checks: every row should say true.
select 'rent column' as check_name,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_venues' and column_name = 'rent_percent') as ok
union all
select 'admin card reads rent', (select prosrc like '%rent_percent%' from pg_proc where oid = 'public.food_hall_admin_status(uuid)'::regprocedure)
union all
select 'admin card saves rent', (select prosrc like '%rent_percent%' from pg_proc where oid = 'public.food_hall_admin_settings(uuid,boolean,boolean,boolean,jsonb)'::regprocedure)
union all
select 'report rules', to_regprocedure('public.food_hall_rent_rules()') is not null;
