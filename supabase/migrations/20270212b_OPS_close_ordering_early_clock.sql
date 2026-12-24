-- 20270212b_OPS_close_ordering_early_clock.sql  (Ops database)   5.12.345, after the review
--
-- Close ordering early, two fixes to set_ordering_closed (20270212a):
--   1. It opens again at the site's own day start from venue_clock (the database's copy of the
--      Back Office setting), not the time the POS sends. The POS time is kept only as a fallback.
--   2. One PIN check at a time per site, so PIN tries sent together cannot get past the 5 try limit.
-- Nothing else changes. Safe to run twice. Run AFTER 20270212a.
-- ROLLBACK: run the set_ordering_closed part of 20270212a again.

begin;

create or replace function public.set_ordering_closed(p_location_id uuid, p_channels text[], p_close boolean,
  p_pin text, p_day_start text default '06:00')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_pin        text := btrim(coalesce(p_pin, ''));
  v_channels   text[];
  v_tz         text;
  v_start      text := btrim(coalesce(p_day_start, ''));
  v_local_now  timestamp;
  v_next       timestamp;
  v_until      timestamptz;
  v_staff_id   uuid;
  v_staff_name text;
  v_ch         text;
  v_clock_start text;
begin
  if p_location_id is null or not (
       coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role'
       or p_location_id in (select public.accessible_location_uuids())) then
    raise exception 'This device cannot change ordering at that site.' using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct c order by c), '{}') into v_channels
    from unnest(coalesce(p_channels, '{}'::text[])) c
   where c in ('kiosk', 'online', 'qr');
  if cardinality(v_channels) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Pick kiosks, online orders or QR orders first.');
  end if;

  if v_pin = '' then
    return jsonb_build_object('ok', false, 'error', 'Type the manager PIN first.', 'pin', 'missing');
  end if;
  -- One PIN check at a time per site, so tries sent together cannot slip past the 5 try limit.
  perform pg_advisory_xact_lock(hashtext('ordering_pin:' || p_location_id::text));
  delete from ordering_pin_tries where tried_at < now() - interval '1 day';
  if (select count(*) from ordering_pin_tries t
       where t.location_id = p_location_id and t.user_id is not distinct from auth.uid()
         and t.tried_at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong PINs. Wait 15 minutes, then try again.', 'pin', 'locked');
  end if;
  select s.id, s.name into v_staff_id, v_staff_name
    from staff_members s
   where s.location_id = p_location_id and s.pin = v_pin and s.pin <> '' and coalesce(s.active, true)
     and (lower(coalesce(s.role, '')) in ('manager', 'owner')
          or (jsonb_typeof(s.permissions) = 'array' and s.permissions ? 'manager_approvals'))
   order by s.created_at, s.id
   limit 1;
  if v_staff_id is null then
    insert into ordering_pin_tries (location_id, user_id) values (p_location_id, auth.uid());
    return jsonb_build_object('ok', false, 'error', 'That PIN is not a manager at this site.', 'pin', 'wrong');
  end if;

  if coalesce(p_close, false) then
    -- The site's own clock (venue_clock, kept in step with Back Office) wins. The zone on the site
    -- row and the day start the POS sent are used only when the clock has none.
    select coalesce(nullif(vc.timezone, ''), l.timezone), to_char(vc.day_start, 'HH24:MI')
      into v_tz, v_clock_start
      from locations l left join venue_clock vc on vc.location_id = l.id
     where l.id = p_location_id;
    if v_tz is null or not exists (select 1 from pg_timezone_names z where z.name = v_tz) then
      v_tz := 'Europe/London';
    end if;
    if v_clock_start is not null then
      v_start := v_clock_start;
    elsif v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      v_start := '06:00';
    end if;
    -- The next time the clock on the site's wall reads the day start: later today, or tomorrow.
    v_local_now := now() at time zone v_tz;
    v_next := v_local_now::date + v_start::time;
    if v_next <= v_local_now then
      v_next := (v_local_now::date + 1) + v_start::time;
    end if;
    v_until := v_next at time zone v_tz;

    foreach v_ch in array v_channels loop
      insert into ordering_closed (location_id, channel, closed_until, closed_by_staff, closed_by_name, closed_at)
      values (p_location_id, v_ch, v_until, v_staff_id, v_staff_name, now())
      on conflict (location_id, channel) do update
        set closed_until = excluded.closed_until, closed_by_staff = excluded.closed_by_staff,
            closed_by_name = excluded.closed_by_name, closed_at = excluded.closed_at;
      insert into ordering_closed_log (location_id, channel, action, closed_until, staff_id, staff_name)
      values (p_location_id, v_ch, 'close', v_until, v_staff_id, v_staff_name);
    end loop;
  else
    foreach v_ch in array v_channels loop
      delete from ordering_closed where location_id = p_location_id and channel = v_ch;
      insert into ordering_closed_log (location_id, channel, action, closed_until, staff_id, staff_name)
      values (p_location_id, v_ch, 'reopen', null, v_staff_id, v_staff_name);
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'by', v_staff_name, 'closed_until', v_until,
                            'state', public.ordering_closed_state(p_location_id));
end
$fn$;

comment on function public.set_ordering_closed(uuid, text[], boolean, text, text) is
  'Close ordering early (20270212a, 20270212b): close or reopen kiosks, online or QR orders at a site with a manager PIN. Opens again at the site day start from venue_clock. Site reach by accessible_location_uuids(); 5 wrong PINs in 15 minutes and it waits.';
revoke all on function public.set_ordering_closed(uuid, text[], boolean, text, text) from public;
grant execute on function public.set_ordering_closed(uuid, text[], boolean, text, text) to anon, authenticated, service_role;

commit;
