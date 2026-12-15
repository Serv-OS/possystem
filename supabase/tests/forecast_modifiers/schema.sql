-- supabase/tests/forecast_modifiers/schema.sql: the Ops tables the forecast, the sale take off and the
-- add on count read, with only the columns they read (types as live). A throwaway local database only.
set check_function_bodies = off;
create extension if not exists pgcrypto;

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end
$roles$;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase gives every new public table to the three API roles; the migration must take that away
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.user_locations (user_id uuid, location_id uuid);
create table public.locations (id uuid primary key, org_id uuid not null, name text, timezone text);
create table public.venue_clock (location_id uuid primary key, timezone text, day_start time);
create table public.menu_items (id text not null, location_id text not null, name text, primary key (id, location_id));
create table public.inventory_items (
  id uuid primary key, location_id uuid not null, name text not null, base_unit text not null, category text,
  on_hand numeric, archived_at timestamptz, company_ref uuid);
create table public.stock_units (code text primary key, dimension text not null, to_canonical numeric not null);
create table public.inventory_item_conversions (
  inventory_item_id uuid, from_qty numeric, from_unit text, to_qty numeric, to_unit text, archived_at timestamptz);
create table public.item_packaging_formats (id uuid primary key, inventory_item_id uuid, qty_in_base numeric, archived_at timestamptz);
create table public.recipes (
  id uuid primary key, location_id uuid not null, name text, archived_at timestamptz, company_ref uuid,
  output_item_id uuid, recipe_type text, yield_qty numeric, yield_unit text, updated_at timestamptz not null default now());
create table public.recipe_lines (
  id uuid primary key default gen_random_uuid(), recipe_id uuid not null, location_id uuid not null,
  component_item_id uuid not null, qty numeric not null, unit text not null, usable_pct numeric, order_types jsonb,
  sort_order integer not null default 0);
create index recipe_lines_loc_recipe_idx on public.recipe_lines (location_id, recipe_id);
create table public.menu_item_recipes (
  id uuid primary key default gen_random_uuid(), location_id uuid not null, menu_item_id text not null,
  recipe_id uuid not null, portion numeric(10,4) not null default 1, unique (location_id, menu_item_id));
create table public.stock_co_item_sites (item_id uuid, site_item_id uuid, location_id uuid, supply_mode text);
create index stock_co_item_sites_loc on public.stock_co_item_sites (location_id, site_item_id);
create table public.stock_co_packs (id uuid primary key default gen_random_uuid(), item_id uuid, name text, qty_in_base numeric,
  is_count_default boolean not null default false, archived_at timestamptz);
create table public.stock_co_option_rules (
  id uuid primary key default gen_random_uuid(), recipe_id uuid not null, kind text not null check (kind in ('replace', 'remove')),
  option_company_item_id uuid, replaces_item_id uuid, removes_item_id uuid, archived_at timestamptz);
create table public.stock_co_option_rule_sites (rule_id uuid not null, location_id uuid not null, site_modifier_id text, primary key (rule_id, location_id));
create table public.wf_sales_forecast (location_id uuid, org_id uuid, forecast_date date, amount numeric, primary key (location_id, forecast_date));
create table public.stock_forecast_seed (location_id uuid, menu_item_id text, per_1000 numeric);
create table public.sales_day_sums (
  location_id uuid not null, business_day date not null, menu_item_id text not null, order_type text not null,
  qty numeric not null default 0, net numeric not null default 0, primary key (location_id, business_day, menu_item_id, order_type));
create table public.closed_checks (
  id text primary key, location_id text not null, closed_at timestamptz not null, items jsonb, order_type text,
  voided boolean, status text, source text);
create index idx_closed_checks_location on public.closed_checks (location_id, closed_at desc);

-- the prep plan's own tables (20270122a), for the proof that the prep plan gets the add ons
create table public.stock_co_recipes (id uuid primary key, name text, kind text, output_item_id uuid, yield_qty numeric, yield_unit text,
  shelf_life_days integer, archived_at timestamptz);
create table public.stock_co_recipe_sites (recipe_id uuid, site_recipe_id uuid, location_id uuid, on_here boolean not null default true);
create table public.stock_prep_rules (location_id uuid, recipe_id uuid, lead_days integer, prep_days integer[]);
create table public.prep_schedule (location_id uuid, active boolean, output_item_id uuid, qty numeric, days_of_week integer[]);
create table public.production_batches (location_id uuid, output_item_id uuid, status text, schedule_id uuid, planned_for date,
  created_at timestamptz default now(), planned_qty numeric);
create table public.stock_prep_plan_changes (location_id uuid, recipe_id uuid, make_day date, qty numeric, set_by_name text, set_at timestamptz);
create table public.stock_prep_ticks (id uuid default gen_random_uuid(), location_id uuid, business_day date, recipe_id uuid, qty numeric,
  done_by_name text, done_at timestamptz);

-- pg_cron stand in: the job table and the two calls the migrations use
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command) returning jobid;
$$;
create function cron.unschedule(p_id bigint) returns boolean language sql as $$
  delete from cron.job where jobid = p_id returning true;
$$;

-- the rig's own helpers
create schema rig;
create function rig.res(p_name text, p_ok boolean, p_detail text default '') returns text language sql as $$
  select 'RES|' || p_name || '|' || case when p_ok then 't' else 'f' end || '|' || coalesce(p_detail, '');
$$;
-- what the sales day totals hold for a site's checks (the columns the forecast reads): qty per day, item
-- and order type of the non voided lines of non voided, non demo checks; net = price x qty
create function rig.sales_days(p_loc uuid) returns void language sql as $$
  delete from public.sales_day_sums where location_id = p_loc;
  insert into public.sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net)
  select p_loc, (c.closed_at at time zone 'Europe/London' - interval '6 hours')::date,
         coalesce(public.stock_js_key(l -> 'itemId'), public.stock_js_key(l -> 'id'), 'unknown'), coalesce(c.order_type, 'unknown'),
         sum(public.stock_js_qty(l -> 'qty')), sum(public.stock_js_num(l -> 'price') * public.stock_js_qty(l -> 'qty'))
    from public.closed_checks c cross join lateral jsonb_array_elements(c.items) l
   where c.location_id = p_loc::text and not coalesce(c.voided, false) and left(c.id, 5) <> 'demo-'
     and not public.stock_js_truthy(l -> 'voided')
   group by 1, 2, 3, 4;
$$;
-- what the sale takes for a site's checks on one business day: the drainer's own call per check
create function rig.sale_takes(p_loc uuid, p_day date) returns table (item uuid, q numeric) language sql as $$
  select x.inventory_item_id, sum(x.qty_base)
    from public.closed_checks c
   cross join lateral public.stock_explode(p_loc, c.items, c.order_type, 'qty') x
   where c.location_id = p_loc::text and not coalesce(c.voided, false) and left(c.id, 5) <> 'demo-'
     and (c.closed_at at time zone 'Europe/London' - interval '6 hours')::date = p_day
   group by 1;
$$;
-- the most recent given weekday strictly before today, and the next one on or after today
create function rig.last_dow(p_today date, p_dow integer) returns date language sql as $$
  select p_today - (((extract(dow from p_today)::integer - p_dow + 6) % 7) + 1);
$$;
create function rig.next_dow(p_today date, p_dow integer) returns date language sql as $$
  select p_today + ((p_dow - extract(dow from p_today)::integer + 7) % 7);
$$;
