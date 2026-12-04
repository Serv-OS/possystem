-- 20270104a_OPS_billing_warning.sql (OPS DB. Safe to run twice.)
--
-- Billing lock, part 1: WARNING ONLY (Peter, 4 Dec 2026).
--   Billing is per site. A site is paused 14 days after an invoice goes overdue; this file only
--   lets staff screens WARN. Nothing is locked, nothing is blocked, no order is refused.
--   The CRM sends, once a day and whenever an invoice is paid or a monthly invoice saved, what
--   each site owes (payments-admin, crm_plan_sync). It is kept on the site's subscriptions row.
--   Staff screens (POS, KDS, Back Office, manager app) ask location_billing_notice; never a
--   customer screen.
--   FAIL OPEN: no plan, Free plan, demo site, free of charge (billing_exempt), nothing overdue,
--   or not refreshed by the CRM in 3 days = no warning.
--
-- What it changes:
--   1. subscriptions: billing_overdue_since, billing_overdue_amount, billing_currency,
--      billing_exempt, billing_checked_at.
--   2. Only ServOS (service role / super admin) can change those columns: a venue login cannot
--      clear its own warning (a guard trigger keeps the old values, it never raises, so no
--      existing save can fail because of it).
--   3. location_billing_notice(p_location_id): the warning for one site, or null.

-- 1. Columns
alter table public.subscriptions add column if not exists billing_overdue_since date;
alter table public.subscriptions add column if not exists billing_overdue_amount numeric(12,2);
alter table public.subscriptions add column if not exists billing_currency text;
alter table public.subscriptions add column if not exists billing_exempt boolean not null default false;
alter table public.subscriptions add column if not exists billing_checked_at timestamptz;

-- 2. Guard: venue logins keep whatever ServOS wrote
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
  else
    new.billing_overdue_since := old.billing_overdue_since;
    new.billing_overdue_amount := old.billing_overdue_amount;
    new.billing_currency := old.billing_currency;
    new.billing_exempt := old.billing_exempt;
    new.billing_checked_at := old.billing_checked_at;
  end if;
  return new;
end $$;
revoke all on function public._subscriptions_billing_guard_tg() from public, anon, authenticated;
drop trigger if exists subscriptions_billing_guard on public.subscriptions;
create trigger subscriptions_billing_guard before insert or update on public.subscriptions
  for each row execute function public._subscriptions_billing_guard_tg();

-- 3. The warning for one site. Same access check as location_device_usage (20270103a):
--    a signed in login with the site, or a paired POS, KDS, kiosk or ops device of the site.
--    Returns only { overdue_since, days_overdue, pause_in_days, amount, currency } or null.
--    Days are counted on the site's own calendar (locations.timezone).
create or replace function public.location_billing_notice(p_location_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  s record; v_demo boolean; v_tz text; v_today date; v_days int;
begin
  if p_location_id is null then return null; end if;
  if auth.role() <> 'service_role' and not public.pos_can_access(p_location_id) then
    raise exception 'no access to this location' using errcode = '42501';
  end if;
  select coalesce(l.is_demo, false), nullif(btrim(l.timezone), '') into v_demo, v_tz
    from public.locations l where l.id = p_location_id;
  if v_demo is null or v_demo then return null; end if;
  select x.plan, x.billing_overdue_since, x.billing_overdue_amount, x.billing_currency,
         x.billing_exempt, x.billing_checked_at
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
  return jsonb_build_object(
    'overdue_since', s.billing_overdue_since,
    'days_overdue', v_days,
    'pause_in_days', greatest(0, 14 - v_days),
    'amount', s.billing_overdue_amount,
    'currency', s.billing_currency);
end $$;
revoke all on function public.location_billing_notice(uuid) from public, anon;
grant execute on function public.location_billing_notice(uuid) to authenticated, service_role;

-- Check: every site the CRM has said owes money (empty until the CRM's next sync)
select l.name, s.plan, s.billing_overdue_since, s.billing_overdue_amount, s.billing_currency,
       s.billing_exempt, s.billing_checked_at
from public.subscriptions s join public.locations l on l.id = s.location_id
where s.billing_checked_at is not null
order by s.billing_overdue_since nulls last, l.name;
