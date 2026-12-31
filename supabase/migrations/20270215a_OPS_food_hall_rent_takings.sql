-- 20270215a_OPS_food_hall_rent_takings.sql  (Ops database)   5.12.355
--
-- FOOD HALL: THE OFFICE SITE'S TAKINGS ARE THE RENT (31 Dec 2026).
-- Owner request, 31 Dec 2026: "we can have a location that is the food hall that isnt essentially a
-- location but also it earns its money from the rent %, this location will have staff associated
-- with it for labour but the % of the rent is the takings not whats processed through the sales
-- channels", and "everywhere, and into Xero and QuickBooks as rent income".
--
-- So the hall's office site (food_hall_company.hall_location_id) takes, each business day, the rent
-- of every kitchen: the kitchen's net sales that day x its rent % on that day. Kitchens' own sales
-- are not changed. Worked example (one day): Pizza 1,000.00, Tacos 800.00, Bar 1,200.00, all at 15%
-- = 150.00 + 120.00 + 180.00 = 450.00 of takings at the office site.
--
--   1. food_hall_rent_rates   the rent % of each kitchen FROM A DATE, so changing a % never reprices
--                             a day already gone. Seeded from food_hall_venues.rent_percent. Kept
--                             by a trigger on food_hall_venues: the admin card and its save are
--                             unchanged (the first % of a kitchen counts from the day it joined the
--                             hall; a change from today; a kitchen taken out pays none from today).
--   2. _food_hall_rent_days   per kitchen per business day: net sales in pence (the Daily trading net
--                             the rent report has always used, from report_day_sums), the % that
--                             day, and the rent in pence (rounded once a day, never below 0).
--                             Internal: no grants.
--   3. food_hall_rent_days    the same, for a signed in person who can open the office site (or a
--                             report site, or ServOS) or the service role. A kitchen this login
--                             cannot open shows its rent but not its net sales.
--   4. food_hall_office_rent  for any list of sites: { "<office site id>": { days: { day: { rent_pence,
--                             net_pence, kitchens } }, rent_pence, currency } }. Sites that are not an
--                             enabled hall's office site are left out, after ONE cheap look at
--                             food_hall_company, so a company without a food hall costs nothing.
--   5. food_hall_rent_rates_admin  the admin card's "from <date>" (ServOS only).
--
-- Every reader in the apps and edge functions falls back to today's figures while this file has not
-- run (the functions are missing). Safe to run twice. Undo: 20270215a_OPS_food_hall_rent_takings_ROLLBACK.sql.

do $guard$
begin
  if to_regclass('public.food_hall_venues') is null or to_regclass('public.food_hall_company') is null then
    raise exception 'This is not the Ops database (no food hall tables). Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'food_hall_venues' and column_name = 'rent_percent') then
    raise exception 'Run 20261230b_OPS_food_hall_rent_basic.sql first. Nothing was changed.';
  end if;
  if to_regprocedure('public.report_day_sums(text[],date,date,jsonb)') is null or to_regclass('public.venue_clock') is null then
    raise exception 'report_day_sums or venue_clock is missing: this is not the Ops database. Nothing was changed.';
  end if;
end
$guard$;

begin;

-- 1. Dated rent rates ---------------------------------------------------------------------------
create table if not exists public.food_hall_rent_rates (
  org_id        uuid not null references public.organisations(id) on delete cascade,
  location_id   uuid not null references public.locations(id) on delete cascade,
  valid_from    date not null,
  rent_percent  numeric(5,2),
  set_by        uuid,
  set_at        timestamptz not null default now(),
  primary key (location_id, valid_from),
  constraint food_hall_rent_rates_range check (rent_percent is null or (rent_percent >= 0 and rent_percent <= 100))
);
create index if not exists food_hall_rent_rates_org on public.food_hall_rent_rates (org_id, location_id, valid_from);
comment on table public.food_hall_rent_rates is 'Food hall (31 Dec 2026): each kitchen''s rent % from a business day on (null = no rent from that day). Written by the food_hall_venues trigger only.';

alter table public.food_hall_rent_rates enable row level security;
revoke all on table public.food_hall_rent_rates from public, anon, authenticated;
grant select on table public.food_hall_rent_rates to authenticated;
grant all on table public.food_hall_rent_rates to service_role;
drop policy if exists food_hall_rent_rates_read on public.food_hall_rent_rates;
create policy food_hall_rent_rates_read on public.food_hall_rent_rates as permissive for select to authenticated
  using ((select public.is_super_admin()));

-- A kitchen's business day today, on its own clock (venue_clock, else the site's zone at midnight).
create or replace function public._food_hall_kitchen_today(p_location uuid)
returns date language sql stable security definer set search_path = '' as $fn$
  select ((now() at time zone coalesce(nullif(vc.timezone, ''), nullif(l.timezone, ''), 'UTC'))
          - coalesce(vc.day_start, time '00:00'))::date
    from public.locations l
    left join public.venue_clock vc on vc.location_id = l.id
   where l.id = p_location;
$fn$;
revoke all on function public._food_hall_kitchen_today(uuid) from public, anon, authenticated;

-- Seed: every kitchen with a rent % and no dated rate yet gets one from the day it joined the hall
-- (the day before, so a hall in a zone behind UTC loses no day). A later run adds nothing.
insert into public.food_hall_rent_rates (org_id, location_id, valid_from, rent_percent, set_at)
select v.org_id, v.location_id,
       (least(v.added_at, coalesce(c.enabled_at, v.added_at)) - interval '1 day')::date,
       v.rent_percent, now()
  from public.food_hall_venues v
  left join public.food_hall_company c on c.org_id = v.org_id
 where v.rent_percent is not null
   and not exists (select 1 from public.food_hall_rent_rates r where r.location_id = v.location_id)
on conflict (location_id, valid_from) do nothing;

-- The trigger that keeps the rates. The FIRST rate a kitchen ever gets counts from the day it joined
-- the hall; every later change counts from the kitchen's business day today, so no day already
-- gone is repriced. Two changes on one day: the last one stands.
create or replace function public._food_hall_rent_rate_track()
returns trigger language plpgsql security definer set search_path = '' as $fn$
declare
  v_loc   uuid;
  v_org   uuid;
  v_pct   numeric;
  v_from  date;
  v_last  numeric;
  v_any   boolean;
begin
  if tg_op = 'DELETE' then
    v_loc := old.location_id; v_org := old.org_id; v_pct := null;
  else
    v_loc := new.location_id; v_org := new.org_id; v_pct := new.rent_percent;
    if tg_op = 'UPDATE' and old.rent_percent is not distinct from new.rent_percent and old.org_id = new.org_id then
      return new;
    end if;
  end if;

  select exists (select 1 from public.food_hall_rent_rates r where r.location_id = v_loc) into v_any;
  if not v_any then
    if v_pct is null then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_from := (least(coalesce(new.added_at, now()), now()) - interval '1 day')::date;
  else
    select r.rent_percent into v_last
      from public.food_hall_rent_rates r
     where r.location_id = v_loc
     order by r.valid_from desc limit 1;
    if v_last is not distinct from v_pct then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_from := coalesce(public._food_hall_kitchen_today(v_loc), (now() at time zone 'UTC')::date);
  end if;

  insert into public.food_hall_rent_rates as r (org_id, location_id, valid_from, rent_percent, set_by, set_at)
  values (v_org, v_loc, v_from, v_pct, auth.uid(), now())
  on conflict (location_id, valid_from) do update
     set rent_percent = excluded.rent_percent, org_id = excluded.org_id, set_by = excluded.set_by, set_at = now();
  return case when tg_op = 'DELETE' then old else new end;
end
$fn$;
revoke all on function public._food_hall_rent_rate_track() from public, anon, authenticated;

drop trigger if exists food_hall_rent_rate_track on public.food_hall_venues;
create trigger food_hall_rent_rate_track
  after insert or update or delete on public.food_hall_venues
  for each row execute function public._food_hall_rent_rate_track();

-- 2. The rent per kitchen per business day (internal) -------------------------------------------
-- Net sales are the Daily trading net the rent report has always used (src/lib/foodHall/hallRent.js
-- dayNetPence): report_day_sums net_sales + refunds_items (refunds back off the sale's day), less
-- the tax on those sales where prices INCLUDE it (every currency but USD and CAD), less the refunds
-- MADE that day without their tip, service or tax. Each figure is taken to pence first, as there.
-- Rent: the day's net x the % that day, rounded to the penny ONCE A DAY, never below 0.
create or replace function public._food_hall_rent_days(p_org uuid, p_from date, p_to date)
returns table (location_id uuid, business_day date, currency text, checks bigint, net_pence bigint, rent_percent numeric, rent_pence bigint)
language plpgsql stable security definer set search_path = '' as $fn$
#variable_conflict use_column
declare
  v_ids    text[];
  v_clocks jsonb;
  v_i      integer;
begin
  if p_org is null or p_from is null or p_to is null or p_to < p_from then
    return;
  end if;
  if p_to - p_from > 400 then
    raise exception 'Food hall rent: at most 400 days at a time.' using errcode = '22023';
  end if;
  -- The kitchens: every site of this company that has a dated rate.
  select array_agg(distinct r.location_id::text order by r.location_id::text) into v_ids
    from public.food_hall_rent_rates r
    join public.locations l on l.id = r.location_id and l.org_id = p_org
   where r.org_id = p_org;
  if v_ids is null then
    return;
  end if;
  select jsonb_object_agg(l.id::text, jsonb_build_object(
           'tz', coalesce(nullif(vc.timezone, ''), nullif(l.timezone, ''), 'UTC'),
           'day_start', coalesce(to_char(vc.day_start, 'HH24:MI'), '00:00')))
    into v_clocks
    from public.locations l
    left join public.venue_clock vc on vc.location_id = l.id
   where l.id::text = any (v_ids);

  for v_i in 0 .. (array_length(v_ids, 1) - 1) / 100 loop
    return query
    with s as (
      select d.location_id::uuid as loc, d.business_day as bday, upper(coalesce(d.currency, '')) as cur, d.checks,
             (round(coalesce(d.net_sales, 0) * 100) + round(coalesce(d.refunds_items, 0) * 100)
              - case when upper(coalesce(d.currency, '')) in ('USD', 'CAD') then 0
                     else round(coalesce(d.tax, 0) * 100) + round(coalesce(d.refunds_tax, 0) * 100) end
              - (round(coalesce(d.refunds_made, 0) * 100) - round(coalesce(d.refunds_made_tip, 0) * 100)
                 - round(coalesce(d.refunds_made_service, 0) * 100) - round(coalesce(d.refunds_made_tax, 0) * 100)))::bigint as net
        from public.report_day_sums(v_ids[v_i * 100 + 1 : v_i * 100 + 100], p_from, p_to, v_clocks) d
    )
    select s.loc, s.bday, nullif(s.cur, ''), s.checks, s.net, rr.pct,
           case when rr.pct is null then 0::bigint else greatest(0, round(s.net * rr.pct / 100))::bigint end
      from s
      left join lateral (select r.rent_percent as pct
                           from public.food_hall_rent_rates r
                          where r.location_id = s.loc and r.valid_from <= s.bday
                          order by r.valid_from desc limit 1) rr on true
     order by s.loc, s.bday;
  end loop;
end
$fn$;
revoke all on function public._food_hall_rent_days(uuid, date, date) from public, anon, authenticated;
grant execute on function public._food_hall_rent_days(uuid, date, date) to service_role;

-- Who may read a hall's rent: the service role (edge functions), ServOS, or a signed in person who
-- can open the office site or a site ticked to show the rent report.
create or replace function public._food_hall_rent_reader(p_org uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $fn$
declare
  v_claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if coalesce(v_claims ->> 'role', '') = 'service_role' then
    return true;
  end if;
  if v_claims is null and session_user in ('postgres', 'supabase_admin') then
    return true;   -- the SQL editor
  end if;
  if auth.uid() is null or public.is_anon_session() then
    return false;
  end if;
  if public.is_super_admin() then
    return true;
  end if;
  return exists (
    select 1 from public.food_hall_company c
     where c.org_id = p_org and c.enabled
       and exists (select 1 from public.user_accessible_locations() a(id)
                    where a.id = c.hall_location_id::text or a.id = any (select x::text from unnest(c.rent_report_sites) x)));
end
$fn$;
revoke all on function public._food_hall_rent_reader(uuid) from public, anon, authenticated;

-- 3. The rent per kitchen per day, for the rent report and the office site ----------------------
create or replace function public.food_hall_rent_days(p_org uuid, p_from date, p_to date)
returns table (location_id uuid, business_day date, currency text, checks bigint, net_pence bigint, rent_percent numeric, rent_pence bigint, readable boolean)
language plpgsql stable security definer set search_path = '' as $fn$
#variable_conflict use_column
declare
  v_all boolean;
begin
  if p_org is null or not exists (select 1 from public.food_hall_company c where c.org_id = p_org and c.enabled) then
    return;
  end if;
  if not public._food_hall_rent_reader(p_org) then
    raise exception 'This login cannot read this food hall''s rent.' using errcode = '42501';
  end if;
  v_all := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role'
           or nullif(current_setting('request.jwt.claims', true), '') is null
           or public.is_super_admin();
  return query
  select d.location_id, d.business_day, d.currency,
         case when ok.readable then d.checks end,
         case when ok.readable then d.net_pence end,
         d.rent_percent, d.rent_pence, ok.readable
    from public._food_hall_rent_days(p_org, p_from, p_to) d
   cross join lateral (select (v_all or d.location_id::text in (select a.id from public.user_accessible_locations() a(id))) as readable) ok;
end
$fn$;
revoke all on function public.food_hall_rent_days(uuid, date, date) from public, anon;
grant execute on function public.food_hall_rent_days(uuid, date, date) to authenticated, service_role;

-- 4. The office site's takings, for any list of sites --------------------------------------------
create or replace function public.food_hall_office_rent(p_locations uuid[], p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare
  c      record;
  v_out  jsonb := '{}'::jsonb;
  v_one  jsonb;
begin
  -- The cheap look: a list with no enabled hall's office site in it answers {} at once.
  if p_locations is null or p_from is null or p_to is null or p_to < p_from
     or not exists (select 1 from public.food_hall_company h where h.enabled and h.hall_location_id = any (p_locations)) then
    return v_out;
  end if;
  for c in select h.org_id, h.hall_location_id from public.food_hall_company h
            where h.enabled and h.hall_location_id = any (p_locations) loop
    if not public._food_hall_rent_reader(c.org_id) then
      continue;   -- never a figure for a site this login cannot open
    end if;
    select jsonb_build_object(
             'org_id', c.org_id,
             'currency', (select upper(l.currency) from public.locations l where l.id = c.hall_location_id),
             'rent_pence', coalesce(sum(t.rent), 0),
             'days', coalesce(jsonb_object_agg(t.bday::text, jsonb_build_object('rent_pence', t.rent, 'net_pence', t.net, 'kitchens', t.n))
                                filter (where t.bday is not null), '{}'::jsonb))
      into v_one
      from (select d.business_day as bday, sum(d.rent_pence)::bigint as rent, sum(d.net_pence)::bigint as net, count(*)::integer as n
              from public._food_hall_rent_days(c.org_id, p_from, p_to) d
             group by d.business_day) t;
    v_out := v_out || jsonb_build_object(c.hall_location_id::text, v_one);
  end loop;
  return v_out;
end
$fn$;
revoke all on function public.food_hall_office_rent(uuid[], date, date) from public, anon;
grant execute on function public.food_hall_office_rent(uuid[], date, date) to authenticated, service_role;

-- 5. The admin card's "from <date>" ---------------------------------------------------------------
create or replace function public.food_hall_rent_rates_admin(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
begin
  perform public.food_hall__require_servos();
  return coalesce((
    select jsonb_agg(jsonb_build_object('location_id', r.location_id, 'valid_from', r.valid_from, 'rent_percent', r.rent_percent)
                     order by r.location_id, r.valid_from)
      from public.food_hall_rent_rates r where r.org_id = p_org), '[]'::jsonb);
end
$fn$;
revoke all on function public.food_hall_rent_rates_admin(uuid) from public, anon;
grant execute on function public.food_hall_rent_rates_admin(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Checks: every row should say true.
select 'dated rates table' as check_name, to_regclass('public.food_hall_rent_rates') is not null as ok
union all
select 'every kitchen with a rent % has a dated rate',
       not exists (select 1 from public.food_hall_venues v where v.rent_percent is not null
                    and not exists (select 1 from public.food_hall_rent_rates r where r.location_id = v.location_id))
union all
select 'the trigger keeps them', exists (select 1 from pg_trigger where tgname = 'food_hall_rent_rate_track' and not tgisinternal)
union all
select 'rent per kitchen per day', to_regprocedure('public.food_hall_rent_days(uuid,date,date)') is not null
union all
select 'office site takings', to_regprocedure('public.food_hall_office_rent(uuid[],date,date)') is not null
union all
select 'a site that is not a hall office answers nothing',
       public.food_hall_office_rent(array['00000000-0000-0000-0000-000000000000'::uuid], current_date - 1, current_date) = '{}'::jsonb
union all
select 'admin card dates', to_regprocedure('public.food_hall_rent_rates_admin(uuid)') is not null;
