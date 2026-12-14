-- 20270126a_OPS_device_status_centre_ROLLBACK.sql
-- Run on: OPS. Puts device_status() back exactly as it was on 14 Dec 2026 (no center in the answer).
-- The app copes with either: a screen that gets no center in the answer behaves as before.

create or replace function public.device_status()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(
    (select jsonb_build_object('bound', true, 'device_id', d.id, 'location_id', d.location_id, 'status', d.status,
                               'name', d.name, 'has_secret', d.device_secret_hash is not null)
       from public.devices d
      where d.device_uid = auth.uid() and d.bound_via is not null and d.status in ('active', 'online')
      order by d.bound_at desc nulls last
      limit 1),
    jsonb_build_object('bound', false));
$function$;

-- You should see one row: t
select pg_get_functiondef('public.device_status()'::regprocedure) not like '%centre_id%' as device_status_is_as_before;
