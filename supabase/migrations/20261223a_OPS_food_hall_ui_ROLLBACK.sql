-- Rollback for 20261223a_OPS_food_hall_ui.sql. The functions go back to their 20261220a text
-- (below), before the new columns go.
drop function if exists public.food_hall_admin_settings(uuid, boolean, boolean, boolean, jsonb);
create or replace function public.food_hall_admin_status(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  perform public.food_hall__require_servos();
  return jsonb_build_object(
    'enabled', coalesce((select c.enabled from public.food_hall_company c where c.org_id = p_org), false),
    'hall_location_id', (select c.hall_location_id from public.food_hall_company c where c.org_id = p_org),
    'enabled_at', (select c.enabled_at from public.food_hall_company c where c.org_id = p_org),
    'venues', coalesce((select jsonb_agg(v.location_id order by v.sort, v.added_at) from public.food_hall_venues v where v.org_id = p_org), '[]'::jsonb),
    'sites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name)
                         from public.locations l where l.org_id = p_org), '[]'::jsonb));
end
$fn$;

create or replace function public.food_hall_public(p_location_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select coalesce(
    (select jsonb_build_object(
              'hall', true,
              'hall_location_id', c.hall_location_id,
              'venues', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'name', l.name) order by v.sort)
                                    from public.food_hall_venues v join public.locations l on l.id = v.location_id
                                   where v.org_id = c.org_id), '[]'::jsonb))
       from public.food_hall_company c
      where c.enabled and c.hall_location_id = p_location_id),
    jsonb_build_object('hall', false));
$fn$;
grant execute on function public.food_hall_public(uuid) to anon, authenticated;

alter table public.food_hall_company drop constraint if exists food_hall_company_one_way;
alter table public.food_hall_venues drop constraint if exists food_hall_venues_text_len;
alter table public.food_hall_company drop column if exists table_service;
alter table public.food_hall_company drop column if exists counter_collect;
alter table public.food_hall_company drop column if exists show_closed;
alter table public.food_hall_venues drop column if exists tagline;
alter table public.food_hall_venues drop column if exists cuisine;
