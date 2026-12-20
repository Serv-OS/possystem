-- 5.12.330 FOOD HALL screens (Peter approved the mockup, 19 Dec 2026).
-- The hall's ways to order (to the table, collect at the counter), whether closed kitchens show,
-- and each kitchen's short description and food type for its tile. Set in the admin portal
-- (ServOS only, like the rest of the food hall); read by the customer page.
-- Safe to run twice.

alter table public.food_hall_company add column if not exists table_service   boolean not null default true;
alter table public.food_hall_company add column if not exists counter_collect boolean not null default true;
alter table public.food_hall_company add column if not exists show_closed     boolean not null default true;
alter table public.food_hall_venues  add column if not exists tagline text;
alter table public.food_hall_venues  add column if not exists cuisine text;

alter table public.food_hall_company drop constraint if exists food_hall_company_one_way;
alter table public.food_hall_company add constraint food_hall_company_one_way check (table_service or counter_collect);
alter table public.food_hall_venues drop constraint if exists food_hall_venues_text_len;
alter table public.food_hall_venues add constraint food_hall_venues_text_len check (char_length(coalesce(tagline, '')) <= 120 and char_length(coalesce(cuisine, '')) <= 30);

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

-- The customer page. Only an enabled hall answers; anything else is {hall:false}.
create or replace function public.food_hall_public(p_location_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select coalesce(
    (select jsonb_build_object(
              'hall', true,
              'hall_location_id', c.hall_location_id,
              'table_service', c.table_service,
              'counter_collect', c.counter_collect,
              'show_closed', c.show_closed,
              'venues', coalesce((select jsonb_agg(jsonb_build_object('location_id', v.location_id, 'name', l.name,
                                                                      'tagline', v.tagline, 'cuisine', v.cuisine) order by v.sort)
                                    from public.food_hall_venues v join public.locations l on l.id = v.location_id
                                   where v.org_id = c.org_id), '[]'::jsonb))
       from public.food_hall_company c
      where c.enabled and c.hall_location_id = p_location_id),
    jsonb_build_object('hall', false));
$fn$;
grant execute on function public.food_hall_public(uuid) to anon, authenticated;

-- Check after running: every row should say true.
select 'ways to order' as what, exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_company' and column_name = 'table_service') as ok
union all select 'kitchen words', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'food_hall_venues' and column_name = 'tagline')
union all select 'settings function', to_regprocedure('public.food_hall_admin_settings(uuid,boolean,boolean,boolean,jsonb)') is not null;
