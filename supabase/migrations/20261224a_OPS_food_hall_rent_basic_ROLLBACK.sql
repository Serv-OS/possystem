-- 20261224a_OPS_food_hall_rent_basic_ROLLBACK.sql (Ops database)
-- Undoes 20261224a: puts back the 20261223a admin functions, removes the report read and the
-- rent column (the rent % typed in is lost). Safe to run twice.

drop function if exists public.food_hall_rent_rules();
drop function if exists public.food_hall_rent_rules(uuid);
drop function if exists public.food_hall_admin_rent_sites(uuid, jsonb);
drop function if exists public.food_hall_office_sites(uuid[]);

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
    'venue_text', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'tagline', v.tagline, 'cuisine', v.cuisine) order by v.sort, v.added_at)
                              from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name)
                         from public.locations l where l.org_id = p_org), '[]'::jsonb));
end
$fn$;

-- The hall's ways to order and each kitchen's tile words. At least one way to order stays on.
-- p_venue_text: [{location_id, tagline, cuisine}] for kitchens already in the hall.
create or replace function public.food_hall_admin_settings(p_org uuid, p_table boolean, p_collect boolean, p_show_closed boolean, p_venue_text jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  e jsonb;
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
      update public.food_hall_venues v
         set tagline = nullif(left(btrim(coalesce(e ->> 'tagline', '')), 120), ''),
             cuisine = nullif(left(btrim(coalesce(e ->> 'cuisine', '')), 30), '')
       where v.org_id = p_org and v.location_id::text = (e ->> 'location_id');
    end loop;
  end if;
  return public.food_hall_admin_status(p_org);
end
$fn$;
revoke all on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) from public, anon;
grant execute on function public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb) to authenticated;

alter table public.food_hall_venues drop constraint if exists food_hall_venues_rent_percent_range;
alter table public.food_hall_venues drop column if exists rent_percent;
alter table public.food_hall_company drop column if exists rent_report_sites;
