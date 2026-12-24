-- 20270212a_OPS_close_ordering_early.sql  (Ops database)   5.12.345
--
-- Close ordering early. A manager closes the kiosks, online orders or QR orders of their own site
-- from the POS for the rest of the trading day, with their manager PIN. It opens again by itself at
-- the start of the next trading day (the site's day start time, in the site's time zone), or a
-- manager opens it again by hand. Opening hours are not touched.
--
--   ordering_closed          one row per site and channel while it is closed (closed_until).
--   ordering_closed_log      every close and every reopen: who approved it and when. Never edited.
--   ordering_pin_tries       wrong manager PINs (5 in 15 minutes per login and site, then it waits).
--   set_ordering_closed      the POS door: site reach check, manager PIN check, close or reopen.
--   ordering_closed_state    what is closed now at a site. Read by the kiosk and the customer pages,
--                            so anyone may call it; it only says which channels are closed and until when.
--
-- Safe to run twice. ROLLBACK file: 20270212a_OPS_close_ordering_early_ROLLBACK.sql

begin;

create table if not exists public.ordering_closed (
  location_id      uuid        not null references public.locations(id) on delete cascade,
  channel          text        not null check (channel in ('kiosk', 'online', 'qr')),
  closed_until     timestamptz not null,
  closed_by_staff  uuid,
  closed_by_name   text,
  closed_at        timestamptz not null default now(),
  primary key (location_id, channel)
);
comment on table public.ordering_closed is
  'Close ordering early (20270212a): a channel of a site closed until closed_until. Written only by set_ordering_closed; read through ordering_closed_state.';
alter table public.ordering_closed enable row level security;
revoke all on table public.ordering_closed from public, anon, authenticated;

create table if not exists public.ordering_closed_log (
  id            bigserial   primary key,
  location_id   uuid        not null,
  channel       text        not null,
  action        text        not null check (action in ('close', 'reopen')),
  closed_until  timestamptz,
  staff_id      uuid,
  staff_name    text,
  at            timestamptz not null default now()
);
create index if not exists ordering_closed_log_site on public.ordering_closed_log (location_id, at desc);
comment on table public.ordering_closed_log is
  'Close ordering early (20270212a): every close and reopen, with the manager whose PIN approved it. Written only by set_ordering_closed.';
alter table public.ordering_closed_log enable row level security;
revoke all on table public.ordering_closed_log from public, anon, authenticated;

create table if not exists public.ordering_pin_tries (
  id           bigserial   primary key,
  location_id  uuid        not null,
  user_id      uuid,
  tried_at     timestamptz not null default now()
);
create index if not exists ordering_pin_tries_recent on public.ordering_pin_tries (location_id, user_id, tried_at desc);
comment on table public.ordering_pin_tries is
  'Close ordering early (20270212a): wrong manager PINs. Written only by set_ordering_closed, which also clears tries older than a day.';
alter table public.ordering_pin_tries enable row level security;
revoke all on table public.ordering_pin_tries from public, anon, authenticated;

-- The POS door. p_channels: any of kiosk, online, qr. p_close true closes them until the next
-- trading day starts; false opens them again. p_day_start is the site's day start ('06:00'), sent by
-- the POS from its own settings; anything that is not HH:MM means 06:00.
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
    select l.timezone into v_tz from locations l where l.id = p_location_id;
    if v_tz is null or not exists (select 1 from pg_timezone_names z where z.name = v_tz) then
      v_tz := 'Europe/London';
    end if;
    if v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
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
  'Close ordering early (20270212a): close or reopen kiosks, online or QR orders at a site with a manager PIN. Site reach by accessible_location_uuids(); 5 wrong PINs in 15 minutes and it waits.';
revoke all on function public.set_ordering_closed(uuid, text[], boolean, text, text) from public;
grant execute on function public.set_ordering_closed(uuid, text[], boolean, text, text) to anon, authenticated, service_role;

-- What is closed now at a site: { "kiosk": "<until>", "online": "<until>", "qr": "<until>" },
-- only the channels still closed. An empty object means everything is open.
create or replace function public.ordering_closed_state(p_location_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_object_agg(c.channel, c.closed_until), '{}'::jsonb)
    from ordering_closed c
   where c.location_id = p_location_id and c.closed_until > now();
$fn$;

comment on function public.ordering_closed_state(uuid) is
  'Close ordering early (20270212a): the channels of a site closed right now and until when. Open to anyone: kiosks and customer pages read it.';
revoke all on function public.ordering_closed_state(uuid) from public;
grant execute on function public.ordering_closed_state(uuid) to anon, authenticated, service_role;

commit;
