-- 20270105a_OPS_billing_pause.sql (OPS DB. Safe to run twice. Run AFTER 20270104a_OPS_billing_warning.sql.)
--
-- Billing lock, parts 2 and 3: PAUSE and UNLOCK (Peter, 4 Dec 2026).
--   Billing is per site. When a site's ServOS invoice is 14 or more days overdue, staff screens
--   show "ServOS is paused on this site" with Pay now and a QR code of the pay link. It is a
--   screen only: no order guard, nothing in the database refuses anything. Customer screens
--   (online ordering, kiosk, QR, customer display, menu boards) never ask and never change.
--   Paying (any way) makes the CRM send the sync at once, and the screens let go within a minute.
--
--   THE PAUSE IS OFF UNTIL SWITCHED ON. billing_lock_settings.pause_enabled starts false, so
--   after this file the warning strip shows exactly as before and nothing ever pauses. The line
--   that switches it on is at the bottom, commented out, for after the warning only test week.
--
--   FAIL OPEN, as part 1: exempt, free plan, no plan, demo, nothing overdue, or not heard from
--   the CRM in 3 days = null (no warning, no pause).
--
-- What it changes:
--   1. subscriptions.billing_pay_url: the CRM's public pay page for the site's oldest overdue
--      invoice (https on the CRM's own address only). Guarded like the other billing columns.
--   2. billing_lock_settings: one row, pause_enabled (the master switch). No login can read or
--      change it; only the function below reads it.
--   3. location_billing_notice(p_location_id): same access check and same fields as before, plus
--      paused (true only when the switch is on and 14 or more days overdue) and pay_url.

-- 1. The pay link
alter table public.subscriptions add column if not exists billing_pay_url text;

create or replace function public._subscriptions_billing_guard_tg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), 'service_role') = 'service_role' or public.is_super_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.billing_overdue_since := null;
    new.billing_overdue_amount := null;
    new.billing_currency := null;
    new.billing_exempt := false;
    new.billing_checked_at := null;
    new.billing_pay_url := null;
  else
    new.billing_overdue_since := old.billing_overdue_since;
    new.billing_overdue_amount := old.billing_overdue_amount;
    new.billing_currency := old.billing_currency;
    new.billing_exempt := old.billing_exempt;
    new.billing_checked_at := old.billing_checked_at;
    new.billing_pay_url := old.billing_pay_url;
  end if;
  return new;
end $$;
revoke all on function public._subscriptions_billing_guard_tg() from public, anon, authenticated;
drop trigger if exists subscriptions_billing_guard on public.subscriptions;
create trigger subscriptions_billing_guard before insert or update on public.subscriptions
  for each row execute function public._subscriptions_billing_guard_tg();

-- 2. The master switch (one row, id = 1). Off by default.
create table if not exists public.billing_lock_settings (
  id int primary key default 1 check (id = 1),
  pause_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.billing_lock_settings enable row level security;
revoke all on table public.billing_lock_settings from public, anon, authenticated;
insert into public.billing_lock_settings (id, pause_enabled) values (1, false) on conflict (id) do nothing;

-- 3. The notice for one site, now with paused and pay_url.
--    Days are counted on the site's own calendar (locations.timezone). The screens themselves
--    start the pause at the site's trading day start, never in the middle of service.
create or replace function public.location_billing_notice(p_location_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  s record; v_demo boolean; v_tz text; v_today date; v_days int; v_on boolean; v_url text;
begin
  if p_location_id is null then return null; end if;
  if auth.role() <> 'service_role' and not public.pos_can_access(p_location_id) then
    raise exception 'no access to this location' using errcode = '42501';
  end if;
  select coalesce(l.is_demo, false), nullif(btrim(l.timezone), '') into v_demo, v_tz
    from public.locations l where l.id = p_location_id;
  if v_demo is null or v_demo then return null; end if;
  select x.plan, x.billing_overdue_since, x.billing_overdue_amount, x.billing_currency,
         x.billing_exempt, x.billing_checked_at, x.billing_pay_url
    into s
    from public.subscriptions x where x.location_id = p_location_id
   order by x.updated_at desc nulls last limit 1;
  if not found then return null; end if;
  if s.plan is null or s.plan = 'free' then return null; end if;
  if coalesce(s.billing_exempt, false) then return null; end if;
  if s.billing_checked_at is null or s.billing_checked_at < now() - interval '3 days' then return null; end if;
  if s.billing_overdue_since is null then return null; end if;
  begin
    v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
  exception when others then
    v_today := (now() at time zone 'UTC')::date;
  end;
  v_days := v_today - s.billing_overdue_since;
  if v_days < 1 then return null; end if;
  -- The master switch: no row, or off, is never paused.
  select coalesce(b.pause_enabled, false) into v_on from public.billing_lock_settings b where b.id = 1;
  v_on := coalesce(v_on, false);
  -- Only a public https page on the CRM's own address is ever handed to a screen.
  v_url := case when s.billing_pay_url ~ '^https://(posupject\.vercel\.app|billing\.serv-os\.app|crm\.serv-os\.app)/[A-Za-z0-9/_\-\.\?=&%]*$'
                then s.billing_pay_url else null end;
  return jsonb_build_object(
    'overdue_since', s.billing_overdue_since,
    'days_overdue', v_days,
    'pause_in_days', greatest(0, 14 - v_days),
    'amount', s.billing_overdue_amount,
    'currency', s.billing_currency,
    'paused', v_on and v_days >= 14,
    'pay_url', v_url);
end $$;
revoke all on function public.location_billing_notice(uuid) from public, anon;
grant execute on function public.location_billing_notice(uuid) to authenticated, service_role;

-- Check: the switch (false until you turn it on) and every site the CRM says owes money
select pause_enabled, updated_at from public.billing_lock_settings;
select l.name, s.plan, s.billing_overdue_since, s.billing_overdue_amount, s.billing_currency,
       s.billing_exempt, s.billing_checked_at, s.billing_pay_url
from public.subscriptions s join public.locations l on l.id = s.location_id
where s.billing_checked_at is not null
order by s.billing_overdue_since nulls last, l.name;

-- TURN THE PAUSE ON (after the warning only test week). Not run by this file. Copy and run on its own:
-- update public.billing_lock_settings set pause_enabled = true, updated_at = now() where id = 1;
-- And to turn it off again:
-- update public.billing_lock_settings set pause_enabled = false, updated_at = now() where id = 1;
