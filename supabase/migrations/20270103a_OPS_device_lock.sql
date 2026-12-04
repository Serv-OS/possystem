-- 20270103a_OPS_device_lock.sql (OPS DB. Safe to run twice.)
--
-- Device lock, stage 4 of the website sign up (Peter, 3 Dec 2026).
--   Plans: Start (starter) 3 devices, Grow (growth) 5, Scale (scale) 20. No extra devices sold.
--   A device is a POS, handheld, kiosk or kitchen screen (devices table, paired), every paired
--   menu board, and each customer ordering channel that is switched on: online ordering, QR code
--   ordering, catering. Order ready screens and clock in devices are free.
--   "No warnings to anyone": nothing that is paired today is ever unpaired or flagged. The lock
--   only refuses a NEW pairing (or switching ON a channel) when the site is already full.
--   The old Free plan, a site with no plan, and demo venues are never locked.
--   Any error inside the check lets the pairing through (fail open): a POS must never be
--   stopped by a bug in billing.
--
-- What it changes:
--   1. locations.online_enabled / qr_enabled: an Ops copy of the Platform switches (location-admin
--      keeps them in step from now on; filled below from today's Platform values).
--   2. plan_device_allowance, location_device_usage (Back Office shows "X of Y"), _device_limit_full.
--   3. Patches the LIVE _device_claim_core (POS, handheld, kiosk, KDS pairing), and replaces
--      claim_menu_board_screen and set_menu_board_screen, with the check.
--   4. catering_site_settings: switching catering ON at a full site is refused.
--   5. subscriptions: only ServOS staff (service role / super admin) can change plan or extra_devices.

-- 1. Channel switches, Ops copy
alter table public.locations add column if not exists online_enabled boolean not null default false;
alter table public.locations add column if not exists qr_enabled boolean not null default false;

update public.locations l set online_enabled = v.online, qr_enabled = v.qr
from (values
  ('3f915972-7107-4f70-9b3d-de80ba9ab0c2'::uuid, true,  false),
  ('24786cbd-efe6-40d9-8424-46e242820abf'::uuid, true,  true),
  ('ab45c80b-416d-4631-93e2-05048e52e0fa'::uuid, true,  true),
  ('c5dd8483-f250-4868-9e46-709a74d78e2a'::uuid, true,  true),
  ('41821e2f-49ae-47de-9577-493e6ac39cc7'::uuid, true,  false),
  ('198aee65-164c-4e22-a6d1-a74f4bbd8876'::uuid, true,  false),
  ('5435c88e-6a58-4ebf-b2a0-b5ed5c9bdaa9'::uuid, true,  true),
  ('1e252e7c-c875-4971-b91d-1e945c26956b'::uuid, true,  true),
  ('ad5cb1c5-4410-4818-821f-9f8fed85f542'::uuid, true,  true),
  ('aa7835ea-9798-4d38-8e69-e0186ae523ea'::uuid, true,  false),
  ('c3ebfa7f-61b3-4fbc-a192-e7e3949f370e'::uuid, true,  true),
  ('1f5658ee-d794-4725-828a-98d5ace1aaa5'::uuid, true,  false),
  ('789e6d8b-0ed2-4e56-a7f3-6debd0c3e4ec'::uuid, true,  true),
  ('7218c716-eeb4-4f96-b284-f3500823595c'::uuid, true,  true)
) as v(id, online, qr)
where l.id = v.id;

-- 2. Allowance and usage
create or replace function public.plan_device_allowance(p_plan text)
returns integer language sql immutable set search_path = pg_catalog as $$
  select case p_plan when 'starter' then 3 when 'growth' then 5 when 'scale' then 20 else null end;
$$;

-- Everything that counts at one site. p_skip_uid: a tablet being paired again is not counted
-- twice (its old row is unpaired as it pairs). allowance null = not locked.
create or replace function public._location_device_usage(p_location uuid, p_skip_uid uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_plan text; v_extra int; v_demo boolean;
  v_devices int; v_boards int; v_channels int; v_allow int;
begin
  select s.plan, coalesce(s.extra_devices, 0) into v_plan, v_extra
    from public.subscriptions s where s.location_id = p_location
   order by s.updated_at desc nulls last limit 1;
  select coalesce(l.is_demo, false),
         (case when l.online_enabled then 1 else 0 end) + (case when l.qr_enabled then 1 else 0 end)
    into v_demo, v_channels
    from public.locations l where l.id = p_location;
  v_channels := coalesce(v_channels, 0)
    + (select count(*) from public.catering_site_settings c where c.location_id = p_location and c.enabled)::int;
  select count(*) into v_devices from public.devices d
   where d.location_id = p_location and d.type in ('pos', 'handheld', 'kiosk', 'kds')
     and d.status in ('active', 'online') and d.device_uid is not null and d.bound_via is not null
     and (p_skip_uid is null or d.device_uid <> p_skip_uid);
  select count(*) into v_boards from public.menu_board_screens m
   where m.location_id = p_location and m.status = 'paired' and m.order_display_id is null;
  v_allow := case when coalesce(v_demo, false) then null else public.plan_device_allowance(v_plan) + v_extra end;
  return jsonb_build_object('plan', v_plan, 'allowance', v_allow, 'used', v_devices + v_boards + v_channels,
    'devices', v_devices, 'menu_boards', v_boards, 'channels', v_channels);
end $$;

-- For Back Office: the venue's own figures only.
create or replace function public.location_device_usage(p_location uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if auth.role() <> 'service_role' and not public.pos_can_access(p_location) then
    raise exception 'no access to this location' using errcode = '42501';
  end if;
  return public._location_device_usage(p_location);
end $$;
revoke all on function public._location_device_usage(uuid, uuid) from public, anon, authenticated;
revoke all on function public.location_device_usage(uuid) from public, anon;
grant execute on function public.location_device_usage(uuid) to authenticated, service_role;

-- True when adding one more device would go over the plan. Never throws: any error = not full.
create or replace function public._device_limit_full(p_location uuid, p_skip_uid uuid default null)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare u jsonb;
begin
  if p_location is null then return false; end if;
  u := public._location_device_usage(p_location, p_skip_uid);
  if u->>'allowance' is null then return false; end if;
  return (u->>'used')::int + 1 > (u->>'allowance')::int;
exception when others then
  raise warning 'device limit check failed for %: %', p_location, sqlerrm;
  return false;
end $$;
revoke all on function public._device_limit_full(uuid, uuid) from public, anon, authenticated;

create or replace function public._device_limit_message(p_location uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare u jsonb;
begin
  u := public._location_device_usage(p_location);
  return format('This site has used all %s devices on its plan. Remove a device in Back Office, or ask us to move you to a bigger plan.', u->>'allowance');
exception when others then
  return 'This site has used all the devices on its plan. Remove a device in Back Office, or ask us to move you to a bigger plan.';
end $$;
revoke all on function public._device_limit_message(uuid) from public, anon, authenticated;

-- 3a. POS, handheld, kiosk, KDS: patch the live claim (step 4, a live code on a free device).
do $patch$
declare
  v_def text := pg_get_functiondef('public._device_claim_core(text,boolean)'::regprocedure);
  v_anchor text := E'  -- 4. A live code on a free device: pair.\n  if v_row.id is not null and v_row.device_uid is null\n     and v_row.pairing_expires_at is not null and v_row.pairing_expires_at > now() then\n';
  v_check text := E'    -- Device lock (20270103a): a full site takes no new POS, handheld, kiosk or kitchen screen.\n'
    || E'    if v_row.type in (''pos'', ''handheld'', ''kiosk'', ''kds'') and public._device_limit_full(v_row.location_id, v_uid) then\n'
    || E'      insert into public.device_claim_log (device_id, location_id, event, new_uid, detail)\n'
    || E'      values (v_row.id, v_row.location_id, ''refused_limit'', v_uid, ''plan device limit reached'');\n'
    || E'      perform set_config(''servos.fence_bypass'', ''off'', true);\n'
    || E'      return public._device_claim_refusal(''device_limit'', public._device_limit_message(v_row.location_id));\n'
    || E'    end if;\n';
begin
  if position('Device lock (20270103a)' in v_def) > 0 then
    raise notice 'claim already has the device lock';
  elsif position(v_anchor in v_def) = 0 then
    raise exception 'step 4 of _device_claim_core was not found: the live function has changed, stop and check';
  else
    execute replace(v_def, v_anchor, v_anchor || v_check);
    raise notice 'device lock added to _device_claim_core';
  end if;
end $patch$;

-- 3b. Menu boards (order ready screens stay free: they use claim/set_order_status_screen)
create or replace function public.claim_menu_board_screen(p_code text, p_board_id uuid)
 returns menu_board_screens language plpgsql security definer set search_path to 'public' as $function$
declare b record; s record;
begin
  select id, location_id, org_id into b from menu_boards where id = p_board_id;
  if b.id is null then raise exception 'board not found'; end if;
  if not _mb_user_has_location(b.location_id) then raise exception 'no access to this location'; end if;
  select * into s from menu_board_screens where lower(code) = lower(btrim(p_code)) limit 1;
  if s.id is null then raise exception 'pairing code not found'; end if;
  if s.location_id is not null and not _mb_user_has_location(s.location_id)
    then raise exception 'screen belongs to another location'; end if;
  if coalesce(s.last_seen_at, s.created_at) < now() - interval '30 minutes'
    then raise exception '%', 'pairing code expired ' || convert_from('\xe28094'::bytea, 'UTF8') || ' restart the screen to get a new code'; end if;
  -- Device lock (20270103a): a screen not already a menu board at this site is one more device.
  if not (s.status = 'paired' and s.order_display_id is null and s.location_id is not distinct from b.location_id)
     and public._device_limit_full(b.location_id) then
    raise exception '%', public._device_limit_message(b.location_id);
  end if;
  update menu_board_screens
     set board_id = b.id, order_display_id = null, location_id = b.location_id, org_id = b.org_id,
         status = 'paired', paired_at = now(), updated_at = now()
   where id = s.id;
  select * into s from menu_board_screens where id = s.id;
  return s;
end; $function$;

create or replace function public.set_menu_board_screen(p_screen_id uuid, p_board_id uuid)
 returns menu_board_screens language plpgsql security definer set search_path to 'public' as $function$
declare b record; s record;
begin
  select * into s from menu_board_screens where id = p_screen_id;
  if s.id is null then raise exception 'screen not found'; end if;
  if not _mb_user_has_location(s.location_id) then raise exception 'no access to this screen'; end if;
  if p_board_id is null then
    update menu_board_screens set board_id = null, order_display_id = null, status = 'unpaired', paired_at = null, updated_at = now()
     where id = s.id;
  else
    select id, location_id, org_id into b from menu_boards where id = p_board_id;
    if b.id is null then raise exception 'board not found'; end if;
    if b.location_id is distinct from s.location_id then raise exception 'board is at a different location'; end if;
    -- Device lock (20270103a): an idle screen, or an order screen turned menu board, is one more device.
    if not (s.status = 'paired' and s.order_display_id is null) and public._device_limit_full(b.location_id) then
      raise exception '%', public._device_limit_message(b.location_id);
    end if;
    update menu_board_screens set board_id = b.id, order_display_id = null, org_id = b.org_id, status = 'paired', paired_at = now(), updated_at = now()
     where id = s.id;
  end if;
  select * into s from menu_board_screens where id = s.id;
  return s;
end; $function$;

-- 4. Catering switched on at a full site
create or replace function public._catering_device_lock_tg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- The screen saves with an upsert, so an INSERT can be a save of a site whose catering is
  -- already on: only a real switch from off to on counts.
  if new.enabled
     and (case when tg_op = 'INSERT'
               then not exists (select 1 from public.catering_site_settings c where c.location_id = new.location_id and c.enabled)
               else not coalesce(old.enabled, false) end)
     and public._device_limit_full(new.location_id) then
    raise exception '%', 'Catering counts as one device on your plan. ' || public._device_limit_message(new.location_id)
      using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists catering_device_lock on public.catering_site_settings;
create trigger catering_device_lock before insert or update of enabled on public.catering_site_settings
  for each row execute function public._catering_device_lock_tg();

-- 5. Only ServOS staff change a site's plan or extra devices (a venue could otherwise raise its own limit).
create or replace function public._subscriptions_plan_guard_tg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), 'service_role') = 'service_role' or public.is_super_admin() then return new; end if;
  if new.plan is distinct from old.plan or coalesce(new.extra_devices, 0) is distinct from coalesce(old.extra_devices, 0) then
    raise exception 'Only ServOS can change a site''s plan. Contact us to change it.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists subscriptions_plan_guard on public.subscriptions;
create trigger subscriptions_plan_guard before update on public.subscriptions
  for each row execute function public._subscriptions_plan_guard_tg();

-- Check: every site with a plan, what it uses and what it is allowed (nothing is unpaired by this file)
select l.name, u->>'plan' plan, (u->>'used')::int used, (u->>'allowance')::int allowance,
       u->>'devices' devices, u->>'menu_boards' boards, u->>'channels' channels
from public.locations l
cross join lateral (select public._location_device_usage(l.id) u) x
where exists (select 1 from public.subscriptions s where s.location_id = l.id)
  and (u->>'used')::int > 0
order by used desc;
