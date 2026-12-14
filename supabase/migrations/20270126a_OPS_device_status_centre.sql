-- 20270126a_OPS_device_status_centre.sql
-- Run on: OPS (POSUP - next Gen POS). Peter runs it. Safe to run twice.
--
-- WHY (14 Dec 2026, Provo): a kitchen screen paired BEFORE it was linked to its production
-- center kept showing every station, so one order showed as four tickets on it and a bump there
-- closed the other screens' tickets. A screen is told its center at pairing; afterwards
--   1. the live update never arrives (public.devices is not in the realtime feed), and
--   2. the read on start is refused wherever the pairing code is kept (devices_read asks for
--      pairing_code IS NULL; a demo venue's code is never used up).
-- device_status() is the answer every device already asks for. It now also says the device's
-- center. One key is added to the answer; nothing else changes. Same owner, same grants.
--
-- The body below is the LIVE function text read on 14 Dec 2026, plus 'centre_id'.

create or replace function public.device_status()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(
    (select jsonb_build_object('bound', true, 'device_id', d.id, 'location_id', d.location_id, 'status', d.status,
                               'name', d.name, 'has_secret', d.device_secret_hash is not null,
                               'centre_id', d.centre_id)
       from public.devices d
      where d.device_uid = auth.uid() and d.bound_via is not null and d.status in ('active', 'online')
      order by d.bound_at desc nulls last
      limit 1),
    jsonb_build_object('bound', false));
$function$;

-- You should see one row: t
select pg_get_functiondef('public.device_status()'::regprocedure) like '%''centre_id'', d.centre_id%' as device_status_says_the_center;
