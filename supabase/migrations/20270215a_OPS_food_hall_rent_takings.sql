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
--                             unchanged. EVERY rate counts from the kitchen's business day TODAY
--                             (the first one too: setting a % never reprices a day already gone);
--                             a kitchen taken out pays none from today.
--   1b. food_hall_office_periods  which site was the hall's office site, from and to which day
--                             (review 31 Dec). Kept by a trigger on food_hall_company: moving the
--                             office site or switching the hall off or on counts from today, so each
--                             day's rent stays with the office in force that day and switching the
--                             hall off stops future rent only.
--   2. _food_hall_rent_days   per kitchen per business day: net sales in pence (the Daily trading net
--                             the rent report has always used, from report_day_sums), the % that
--                             day, and the rent in pence (rounded once a day, never below 0).
--                             Internal: no grants.
--   3. food_hall_rent_days    the same, for a signed in person who can open an office site of the hall
--                             (or a report site, or ServOS) or the service role. A kitchen this login
--                             cannot open shows NOTHING of its own: no checks, net, % or rent.
--   4. food_hall_office_rent  for any list of sites: { "<office site id>": { days: { day: { rent_pence,
--                             kitchens } }, rent_pence, currency } }: the rent total only, and only to
--                             a login that can open that office site (or ServOS, or the service role).
--                             Sites that never were an office site are left out after ONE cheap look
--                             at food_hall_office_periods, so a company without a food hall costs nothing.
--   5. food_hall_rent_rates_admin  the admin card's "from <date>" (ServOS only).
--   6. food_hall_office_books  does the office site share its Xero organisation or QuickBooks
--                             company with any kitchen? Then the rent is never posted there.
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
  if to_regclass('public.xero_connections') is null or to_regclass('public.qbo_site_links') is null then
    raise exception 'xero_connections or qbo_site_links is missing: this is not the Ops database. Nothing was changed.';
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

-- Seed: every kitchen with a rent % and no dated rate yet gets one from its business day TODAY (the
-- day this file runs: no day already gone is priced by it). A later run adds nothing.
insert into public.food_hall_rent_rates (org_id, location_id, valid_from, rent_percent, set_at)
select v.org_id, v.location_id,
       coalesce(public._food_hall_kitchen_today(v.location_id), (now() at time zone 'UTC')::date),
       v.rent_percent, now()
  from public.food_hall_venues v
 where v.rent_percent is not null
   and not exists (select 1 from public.food_hall_rent_rates r where r.location_id = v.location_id)
on conflict (location_id, valid_from) do nothing;

-- The trigger that keeps the rates. EVERY rate, the first one too, counts from the kitchen's
-- business day today, so no day already gone is repriced. Two changes on one day: the last stands.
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
    -- Second review (31 Dec): the kitchen's site or the company itself is being deleted (the
    -- venue row goes with it by cascade). Its rates go too; never write one for a row that is gone.
    if not exists (select 1 from public.locations l where l.id = v_loc)
       or not exists (select 1 from public.organisations o where o.id = v_org) then
      return old;
    end if;
  else
    v_loc := new.location_id; v_org := new.org_id; v_pct := new.rent_percent;
    if tg_op = 'UPDATE' and old.rent_percent is not distinct from new.rent_percent and old.org_id = new.org_id then
      return new;
    end if;
  end if;

  select exists (select 1 from public.food_hall_rent_rates r where r.location_id = v_loc) into v_any;
  if not v_any and v_pct is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if v_any then
    select r.rent_percent into v_last
      from public.food_hall_rent_rates r
     where r.location_id = v_loc
     order by r.valid_from desc limit 1;
    if v_last is not distinct from v_pct then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
  end if;
  v_from := coalesce(public._food_hall_kitchen_today(v_loc), (now() at time zone 'UTC')::date);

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

-- 1b. Which site was the office site, day by day -----------------------------------------------
-- A period [valid_from, valid_to] of business days (valid_to null: still the office). One open
-- period per company at most. Written by the food_hall_company trigger only.
create table if not exists public.food_hall_office_periods (
  org_id              uuid not null references public.organisations(id) on delete cascade,
  office_location_id  uuid not null references public.locations(id) on delete cascade,
  valid_from          date not null,
  valid_to            date,
  set_by              uuid,
  set_at              timestamptz not null default now(),
  primary key (org_id, valid_from),
  constraint food_hall_office_periods_order check (valid_to is null or valid_to >= valid_from)
);
create index if not exists food_hall_office_periods_office on public.food_hall_office_periods (office_location_id, valid_from);
comment on table public.food_hall_office_periods is 'Food hall (31 Dec 2026): which site was the hall''s office site (its takings are the rent) from and to which business day. Written by the food_hall_company trigger only.';
alter table public.food_hall_office_periods enable row level security;
revoke all on table public.food_hall_office_periods from public, anon, authenticated;
grant select on table public.food_hall_office_periods to authenticated;
grant all on table public.food_hall_office_periods to service_role;
drop policy if exists food_hall_office_periods_read on public.food_hall_office_periods;
create policy food_hall_office_periods_read on public.food_hall_office_periods as permissive for select to authenticated
  using ((select public.is_super_admin())
         or (not (select public.is_anon_session()) and office_location_id::text in (select public.user_accessible_locations())));

-- Seed: a hall switched on with an office site, and no period yet, gets one from the office's
-- business day today (the day this file runs). A later run adds nothing.
insert into public.food_hall_office_periods (org_id, office_location_id, valid_from)
select c.org_id, c.hall_location_id, coalesce(public._food_hall_kitchen_today(c.hall_location_id), (now() at time zone 'UTC')::date)
  from public.food_hall_company c
 where c.enabled and c.hall_location_id is not null
   and not exists (select 1 from public.food_hall_office_periods p where p.org_id = c.org_id)
on conflict (org_id, valid_from) do nothing;

-- The trigger: the office in force is the hall's office site while the hall is switched on, else
-- none. A change counts from the office's business day today: the open period closes yesterday
-- (or, opened today, is taken back) and a new one opens today.
create or replace function public._food_hall_office_track()
returns trigger language plpgsql security definer set search_path = '' as $fn$
declare
  v_org    uuid;
  v_old    uuid;
  v_new    uuid;
  v_today  date;
begin
  v_org := case when tg_op = 'DELETE' then old.org_id else new.org_id end;
  if tg_op = 'DELETE' and not exists (select 1 from public.organisations o where o.id = v_org) then
    return old;   -- the company itself is being deleted: its history goes with it
  end if;
  v_old := case when tg_op = 'INSERT' then null when old.enabled then old.hall_location_id end;
  v_new := case when tg_op = 'DELETE' then null when new.enabled then new.hall_location_id end;
  if v_old is not distinct from v_new
     and (v_new is null or exists (select 1 from public.food_hall_office_periods p where p.org_id = v_org and p.valid_to is null and p.office_location_id = v_new)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_today := coalesce(public._food_hall_kitchen_today(coalesce(v_new, v_old)), (now() at time zone 'UTC')::date);
  delete from public.food_hall_office_periods p where p.org_id = v_org and p.valid_to is null and p.valid_from >= v_today;
  update public.food_hall_office_periods p set valid_to = v_today - 1 where p.org_id = v_org and p.valid_to is null;
  if v_new is not null then
    insert into public.food_hall_office_periods (org_id, office_location_id, valid_from, set_by)
    values (v_org, v_new, v_today, auth.uid())
    on conflict (org_id, valid_from) do update set office_location_id = excluded.office_location_id, valid_to = null, set_by = excluded.set_by, set_at = now();
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$fn$;
revoke all on function public._food_hall_office_track() from public, anon, authenticated;

drop trigger if exists food_hall_office_track on public.food_hall_company;
create trigger food_hall_office_track
  after insert or update or delete on public.food_hall_company
  for each row execute function public._food_hall_office_track();

-- 2. The rent per kitchen per business day (internal) -------------------------------------------
-- Net sales are the Daily trading net the rent report has always used (src/lib/foodHall/hallRent.js
-- dayNetPence): report_day_sums net_sales + refunds_items (refunds back off the sale's day), less
-- the tax on those sales where prices INCLUDE it (every currency but USD and CAD), less the refunds
-- MADE that day without their tip, service or tax. Each figure is taken to pence first, as there.
-- Rent: the day's net x the % that day, rounded to the penny ONCE A DAY, never below 0.
-- The office in force that day (food_hall_office_periods) takes the rent; a day with none (the hall
-- switched off) pays none.
drop function if exists public._food_hall_rent_days(uuid, date, date);
create or replace function public._food_hall_rent_days(p_org uuid, p_from date, p_to date)
returns table (location_id uuid, business_day date, currency text, checks bigint, net_pence bigint, rent_percent numeric, rent_pence bigint, office_location_id uuid)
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
           case when rr.pct is null or op.office is null then 0::bigint else greatest(0, round(s.net * rr.pct / 100))::bigint end,
           op.office
      from s
      left join lateral (select r.rent_percent as pct
                           from public.food_hall_rent_rates r
                          where r.location_id = s.loc and r.valid_from <= s.bday
                          order by r.valid_from desc limit 1) rr on true
      left join lateral (select p.office_location_id as office
                           from public.food_hall_office_periods p
                          where p.org_id = p_org and p.valid_from <= s.bday and (p.valid_to is null or p.valid_to >= s.bday)
                          limit 1) op on true
     where s.loc is distinct from op.office
     order by s.loc, s.bday;
  end loop;
end
$fn$;
revoke all on function public._food_hall_rent_days(uuid, date, date) from public, anon, authenticated, service_role;

-- Who may open a site: the service role (edge functions), the SQL editor, ServOS, or a signed in
-- person whose sites include it.
create or replace function public._food_hall_can_open(p_location uuid)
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
  if p_location is null or auth.uid() is null or public.is_anon_session() then
    return false;
  end if;
  return public.is_super_admin()
      or exists (select 1 from public.user_accessible_locations() a(id) where a.id = p_location::text);
end
$fn$;
revoke all on function public._food_hall_can_open(uuid) from public, anon, authenticated;

-- Who may read the hall's rent report: anyone who can open an office site the hall has had, or a
-- site ticked to show the rent report (while the hall is on).
create or replace function public._food_hall_rent_reader(p_org uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $fn$
begin
  return exists (select 1 from public.food_hall_office_periods p where p.org_id = p_org and public._food_hall_can_open(p.office_location_id))
      or exists (select 1 from public.food_hall_company c
                  where c.org_id = p_org and c.enabled
                    and (public._food_hall_can_open(c.hall_location_id)
                         or exists (select 1 from unnest(c.rent_report_sites) x where public._food_hall_can_open(x))));
end
$fn$;
revoke all on function public._food_hall_rent_reader(uuid) from public, anon, authenticated;

-- 3. The rent per kitchen per day, for the rent report ------------------------------------------
-- Fence (review 31 Dec): a kitchen this login cannot open shows nothing of its own (no checks, net,
-- % or rent); the office site's takings are read from food_hall_office_rent.
drop function if exists public.food_hall_rent_days(uuid, date, date);
create or replace function public.food_hall_rent_days(p_org uuid, p_from date, p_to date)
returns table (location_id uuid, business_day date, currency text, checks bigint, net_pence bigint, rent_percent numeric, rent_pence bigint, readable boolean)
language plpgsql stable security definer set search_path = '' as $fn$
#variable_conflict use_column
begin
  if p_org is null or not exists (select 1 from public.food_hall_office_periods p where p.org_id = p_org) then
    return;
  end if;
  if not public._food_hall_rent_reader(p_org) then
    raise exception 'This login cannot read this food hall''s rent.' using errcode = '42501';
  end if;
  return query
  select d.location_id, d.business_day, d.currency,
         case when ok.readable then d.checks end,
         case when ok.readable then d.net_pence end,
         case when ok.readable then d.rent_percent end,
         case when ok.readable then d.rent_pence end,
         ok.readable
    from public._food_hall_rent_days(p_org, p_from, p_to) d
   cross join lateral (select public._food_hall_can_open(d.location_id) as readable) ok;
end
$fn$;
revoke all on function public.food_hall_rent_days(uuid, date, date) from public, anon;
grant execute on function public.food_hall_rent_days(uuid, date, date) to authenticated, service_role;

-- 4. The office site's takings, for any list of sites --------------------------------------------
-- The rent TOTAL per business day (no kitchen's sales), each day to the office in force that day,
-- and only to a login that can open that office site. kitchens: those paying rent that day.
create or replace function public.food_hall_office_rent(p_locations uuid[], p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare
  c      record;
  v_out  jsonb := '{}'::jsonb;
  v_one  jsonb;
begin
  -- The cheap look: a list with no site that ever was an office site answers {}.
  if p_locations is null or p_from is null or p_to is null or p_to < p_from
     or not exists (select 1 from public.food_hall_office_periods h where h.office_location_id = any (p_locations)) then
    return v_out;
  end if;
  -- Second review (31 Dec): a site that is or was an office site is ALWAYS in the answer (rent 0 and
  -- no days outside its office history), so "not in the answer" is a definite "not an office".
  --   since           the first business day it was the office site
  --   kitchens_today  the earliest business day still open at any kitchen of the hall: a day
  --                   before it is closed everywhere, so its rent is final (null: no kitchens)
  for c in select h.org_id, h.office_location_id as office, min(h.valid_from) as since,
                  greatest(p_from, min(h.valid_from)) as d_from,
                  least(p_to, max(coalesce(h.valid_to, p_to))) as d_to,
                  bool_or(h.valid_from <= p_to and (h.valid_to is null or h.valid_to >= p_from)) as overlaps
             from public.food_hall_office_periods h
            where h.office_location_id = any (p_locations)
            group by h.org_id, h.office_location_id loop
    if not public._food_hall_can_open(c.office) then
      continue;   -- never a figure for a site this login cannot open
    end if;
    select jsonb_build_object(
             'org_id', c.org_id,
             'currency', (select upper(l.currency) from public.locations l where l.id = c.office),
             'since', c.since,
             'kitchens_today', (select min(public._food_hall_kitchen_today(k.location_id))
                                  from (select distinct r.location_id from public.food_hall_rent_rates r
                                         where r.org_id = c.org_id and r.location_id <> c.office) k),
             'rent_pence', coalesce(sum(t.rent), 0),
             'days', coalesce(jsonb_object_agg(t.bday::text, jsonb_build_object('rent_pence', t.rent, 'kitchens', t.n))
                                filter (where t.bday is not null), '{}'::jsonb))
      into v_one
      from (select d.business_day as bday, sum(d.rent_pence)::bigint as rent, count(*) filter (where d.rent_pence > 0)::integer as n
              from public._food_hall_rent_days(c.org_id, c.d_from, c.d_to) d
             where c.overlaps and d.office_location_id = c.office
             group by d.business_day) t;
    v_out := v_out || jsonb_build_object(c.office::text, v_one);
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

-- 6. Does the office site share its books with a kitchen? (review 31 Dec) ------------------------
-- The rent is posted to Xero or QuickBooks only when the office site has its OWN books: its Xero
-- organisation (xero_connections.tenant_id) or QuickBooks company (qbo_site_links.realm_id) is not
-- the one of any kitchen the hall has had. Shared books: the rent is inside one company, never posted.
-- Answers { office, xero_shared, qbo_shared } to the service role, ServOS, or a login that can open
-- the office site; {} for anything else.
create or replace function public.food_hall_office_books(p_office uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare
  v_org    uuid;
  v_tenant text;
  v_realm  text;
begin
  if p_office is null or not public._food_hall_can_open(p_office) then
    return '{}'::jsonb;
  end if;
  select p.org_id into v_org from public.food_hall_office_periods p where p.office_location_id = p_office order by p.valid_from desc limit 1;
  if v_org is null then
    return '{}'::jsonb;
  end if;
  select nullif(x.tenant_id::text, '') into v_tenant from public.xero_connections x where x.location_id = p_office limit 1;
  select nullif(q.realm_id::text, '') into v_realm from public.qbo_site_links q where q.location_id = p_office limit 1;
  return jsonb_build_object(
    'office', true,
    'xero_shared', v_tenant is not null and exists (
      select 1 from public.xero_connections x
       where x.tenant_id::text = v_tenant and x.location_id <> p_office
         and x.location_id in (select r.location_id from public.food_hall_rent_rates r where r.org_id = v_org
                               union select v.location_id from public.food_hall_venues v where v.org_id = v_org)),
    'qbo_shared', v_realm is not null and exists (
      select 1 from public.qbo_site_links q
       where q.realm_id::text = v_realm and q.location_id <> p_office
         and q.location_id in (select r.location_id from public.food_hall_rent_rates r where r.org_id = v_org
                               union select v.location_id from public.food_hall_venues v where v.org_id = v_org)));
end
$fn$;
revoke all on function public.food_hall_office_books(uuid) from public, anon;
grant execute on function public.food_hall_office_books(uuid) to authenticated, service_role;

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
select 'office site history kept', to_regclass('public.food_hall_office_periods') is not null
       and exists (select 1 from pg_trigger where tgname = 'food_hall_office_track' and not tgisinternal)
union all
select 'every hall switched on has its office site in force',
       not exists (select 1 from public.food_hall_company c where c.enabled and c.hall_location_id is not null
                    and not exists (select 1 from public.food_hall_office_periods p where p.org_id = c.org_id and p.valid_to is null and p.office_location_id = c.hall_location_id))
union all
select 'rent per kitchen per day', to_regprocedure('public.food_hall_rent_days(uuid,date,date)') is not null
union all
select 'office site takings', to_regprocedure('public.food_hall_office_rent(uuid[],date,date)') is not null
union all
select 'a site that is not a hall office answers nothing',
       public.food_hall_office_rent(array['00000000-0000-0000-0000-000000000000'::uuid], current_date - 1, current_date) = '{}'::jsonb
union all
select 'admin card dates', to_regprocedure('public.food_hall_rent_rates_admin(uuid)') is not null
union all
select 'shared books check', to_regprocedure('public.food_hall_office_books(uuid)') is not null
       and public.food_hall_office_books('00000000-0000-0000-0000-000000000000'::uuid) = '{}'::jsonb;
