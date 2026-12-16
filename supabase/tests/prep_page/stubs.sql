-- supabase/tests/prep_page/stubs.sql: what the forecast_modifiers schema leaves out. A throwaway database only.
alter table prep_schedule add column id uuid not null default gen_random_uuid(), add column unit text, add column name text;
alter table production_batches add column id uuid primary key default gen_random_uuid(), add column output_unit text not null default 'each',
  add column recipe_id uuid, add column output_name text, add column actual_qty numeric, add column theoretical_cost numeric, add column actual_cost numeric,
  add column output_unit_cost numeric, add column lot_code text, add column expiry_at timestamptz, add column produced_at timestamptz,
  add column produced_by uuid, add column notes text, add column updated_at timestamptz default now(), add column due_time time,
  add constraint production_batches_status_check check (status in ('PLANNED', 'DRAFT', 'COMPLETED', 'CANCELLED'));
create unique index production_batches_sched_day on production_batches (location_id, schedule_id, planned_for) where schedule_id is not null and status <> 'CANCELLED';
alter table stock_prep_rules add column org_id uuid, add column updated_at timestamptz, add column updated_by uuid, add column updated_by_name text, add primary key (location_id, recipe_id);
alter table stock_co_recipes add column org_id uuid;
alter table inventory_items add column current_cost numeric, add column updated_at timestamptz;
alter table item_packaging_formats add column name text;
create table stock_movements (id uuid primary key default gen_random_uuid(), location_id uuid not null, inventory_item_id uuid not null, qty_base numeric, unit_cost numeric,
  value_delta numeric, movement_type text, source_type text, source_id text, occurred_at timestamptz, posted_at timestamptz, created_by uuid, idempotency_key text,
  reversal_of uuid, notes text, area_id uuid);
create unique index stock_mv_idem_uniq on stock_movements (location_id, idempotency_key) where idempotency_key is not null;
create table storage_areas (id uuid primary key, location_id uuid, is_receiving boolean, archived_at timestamptz);
create table inventory_item_areas (inventory_item_id uuid, area_id uuid, is_primary boolean, location_id uuid);
create table inventory_item_area_stock (location_id uuid, inventory_item_id uuid, area_id uuid, on_hand numeric, updated_at timestamptz, primary key (inventory_item_id, area_id));
create table stock_counts (id uuid primary key, status text, approved_at timestamptz);
create table stock_count_lines (count_id uuid, location_id uuid, inventory_item_id uuid, counted_qty numeric, counted_at timestamptz, area_id uuid);
create table staff_members (id uuid primary key, location_id uuid, org_id uuid, name text, active boolean);
create table user_profiles (id uuid primary key, full_name text, email text);

-- who is asking: settings the tests set (t.uid, t.anon, t.role, t.sites)
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('t.role', true), ''), 'authenticated') $$;
create or replace function is_anon_session() returns boolean language sql stable as $$ select coalesce(nullif(current_setting('t.anon', true), '')::boolean, false) $$;
create or replace function accessible_location_uuids() returns setof uuid language sql stable as $$ select unnest(string_to_array(nullif(current_setting('t.sites', true), ''), ',')::uuid[]) $$;
create or replace function stock_reach_locations() returns setof text language sql stable as $$ select null::text where false $$;
create or replace function second_step_ok() returns boolean language sql stable as $$ select true $$;
create or replace function stock_venue_is_central(uuid) returns boolean language sql stable as $$ select false $$;
create or replace function stock_co__signed_in() returns void language sql as $$ select $$;
create or replace function stock_co__company_id(p_kind text, p_id uuid) returns uuid language sql as $$ select coalesce((select recipe_id from stock_co_recipe_sites where site_recipe_id = p_id limit 1), p_id) $$;
create or replace function stock_co__section(p text, a text[]) returns text language sql as $$ select coalesce(p, a[1]) $$;
create or replace function stock_co__guard(o uuid, s text, k text, l uuid[]) returns jsonb language sql as $$ select jsonb_build_object('uid', '10000000-0000-4000-8000-00000000000a', 'name', 'Sam Tester') $$;
create or replace function stock_prep_rule_save(p_loc uuid, p_recipe uuid, p_lead_days integer, p_prep_days integer[], p_section text default null) returns jsonb language sql as $$ select '{}'::jsonb $$;

-- the forecast, set by the test: need by item and day offset
create table t_fc (item uuid, k int, qty numeric);
create or replace function stock_forecast_plan_core(p_loc uuid, p_from date default null, p_days integer default 7) returns jsonb language sql stable as $$
  select jsonb_build_object('days', (select jsonb_agg(jsonb_build_object('k', g, 'day', p_from + g, 'dow', extract(dow from p_from + g)::int, 'amount', 1000)) from generate_series(0, p_days - 1) g),
    'basis', '{}'::jsonb,
    'stock', coalesce((select jsonb_agg(jsonb_build_object('inventory_item_id', item, 'direct', d)) from (select item, jsonb_object_agg(k::text, qty) d from t_fc group by item) x), '[]'::jsonb)) $$;
insert into stock_units (code, dimension, to_canonical) values ('l', 'vol', 1), ('ml', 'vol', 0.001), ('kg', 'mass', 1), ('g', 'mass', 0.001), ('each', 'count', 1) on conflict do nothing;

-- made up: org O, site L, Bolognese (batch 10 l, keeps 3 days), Mince (its ingredient, kg)
\set L '''a0000000-0000-4000-8000-000000000001'''
insert into locations (id, org_id, name, timezone) values (:L, 'a0000000-0000-4000-8000-0000000000aa', 'Prep test site', 'Europe/London');
insert into inventory_items (id, location_id, name, base_unit, on_hand, current_cost) values
  ('a0000000-0000-4000-8000-000000000011', :L, 'Test Bolognese', 'l', 3, 2), ('a0000000-0000-4000-8000-000000000012', :L, 'Test Mince', 'kg', 100, 5);
insert into stock_co_recipes (id, name, kind, output_item_id, yield_qty, yield_unit, shelf_life_days, org_id) values ('a0000000-0000-4000-8000-000000000021', 'Test Bolognese', 'batch', 'a0000000-0000-4000-8000-000000000031', 10, 'l', 3, 'a0000000-0000-4000-8000-0000000000aa');
insert into stock_co_recipe_sites (recipe_id, site_recipe_id, location_id, on_here) values ('a0000000-0000-4000-8000-000000000021', 'a0000000-0000-4000-8000-000000000022', :L, true);
insert into stock_co_item_sites (item_id, site_item_id, location_id, supply_mode) values ('a0000000-0000-4000-8000-000000000031', 'a0000000-0000-4000-8000-000000000011', :L, 'batches');
insert into staff_members values ('a0000000-0000-4000-8000-000000000051', :L, 'a0000000-0000-4000-8000-0000000000aa', 'Sam Tester', true), ('a0000000-0000-4000-8000-000000000052', :L, 'a0000000-0000-4000-8000-0000000000aa', 'Alex Tester', true),
  ('a0000000-0000-4000-8000-000000000053', 'b0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000aa', 'Other Company', true);
insert into user_profiles values ('a0000000-0000-4000-8000-000000000061', 'Jo Office', 'jo@example.test');

-- test helpers
create or replace function t_loc() returns uuid language sql immutable as $$ select 'a0000000-0000-4000-8000-000000000001'::uuid $$;
create or replace function t_bol() returns uuid language sql immutable as $$ select 'a0000000-0000-4000-8000-000000000011'::uuid $$;
create or replace function t_day(k int default 0) returns date language sql as $$ select stock_co__today(t_loc()) + k $$;
create or replace function t_plan() returns jsonb language sql as $$ select r from jsonb_array_elements(stock_prep_plan_core(t_loc(), 7, null) -> 'rows') r limit 1 $$;
create or replace function t_was() returns jsonb language sql as $$ select r from jsonb_array_elements(stock_prep_plan_core_was(t_loc(), 7, null) -> 'rows') r limit 1 $$;
create or replace function t_n(f text, k int) returns numeric language sql as $$ select (t_plan() -> f ->> k)::numeric $$;
create or replace function t_hand(p_item uuid default t_bol()) returns numeric language sql as $$ select on_hand from inventory_items where id = p_item $$;
create or replace function t_ok(c boolean, what text) returns void language plpgsql as $$ begin raise notice '%', case when c is true then 'ok   ' || what else 'FAIL ' || what || ' | plan ' || coalesce(t_plan()::text, 'no row') end; end $$;
create or replace function t_dow(k int) returns int language sql as $$ select extract(dow from t_day(k))::int $$;
create or replace function t_par(k int, q numeric) returns numeric[] language sql as $$ select array_agg(case when g = t_dow(k) then q else 0 end order by g) from generate_series(0, 6) g $$;
create or replace function t_reset(p_hand numeric default 0) returns void language sql as $$
  delete from t_fc; delete from prep_schedule; delete from production_batches; delete from stock_prep_rules; delete from stock_prep_plan_changes;
  delete from stock_prep_ticks; delete from stock_movements; delete from sales_day_sums; delete from item_packaging_formats;
  update inventory_items set on_hand = case when id = t_bol() then p_hand else 100 end; $$;
create or replace function t_sched(q numeric, u text, days int[], p_name text default 'Bolognese cook') returns uuid language sql as $$
  insert into prep_schedule (location_id, active, output_item_id, qty, unit, days_of_week, name) values (t_loc(), true, t_bol(), q, u, days, p_name) returning id $$;
-- today's planned batch of a schedule row, as ensureTodaysPlannedBatches writes it
create or replace function t_planned(p_sched uuid) returns uuid language sql as $$
  insert into production_batches (location_id, schedule_id, planned_for, output_item_id, output_name, planned_qty, output_unit, status)
  select location_id, id, t_day(), output_item_id, name, qty, coalesce(unit, 'each'), 'PLANNED' from prep_schedule where id = p_sched returning id $$;
-- make a batch through the new function: q in unit u, base = litres on the shelf, 1 kg of mince a litre
create or replace function t_make(p_batch uuid, q numeric, u text, base numeric, p_staff uuid default 'a0000000-0000-4000-8000-000000000051', p_seen numeric default null) returns jsonb language sql as $$
  select stock_batch_make(t_loc(), coalesce(p_batch, gen_random_uuid()), case when p_batch is null then '{"output_name":"Test Bolognese"}'::jsonb end,
    jsonb_build_object('qty', q, 'unit', u, 'total_cost', base * 5, 'unit_cost', 5),
    jsonb_build_array(jsonb_build_object('item', 'a0000000-0000-4000-8000-000000000012', 'qty', -base, 'cost', 5), jsonb_build_object('item', t_bol(), 'qty', base, 'cost', 5)), p_staff, p_seen) $$;
-- make a batch the way 5.12.307 does: its stock moves, then the status, no name
create or replace function t_make_307(p_batch uuid, q numeric, u text, base numeric) returns uuid language plpgsql as $$
declare v uuid := p_batch; begin
  if v is null then insert into production_batches (location_id, output_item_id, status, planned_qty, actual_qty, output_unit, produced_at) values (t_loc(), t_bol(), 'DRAFT', 10, q, u, now()) returning id into v; end if;
  perform post_stock_movement(t_loc(), 'a0000000-0000-4000-8000-000000000012', -base, 'PRODUCTION_CONSUME', 5, 'production_batch', v::text, 'batch:' || v || ':consume:a0000000-0000-4000-8000-000000000012');
  perform post_stock_movement(t_loc(), t_bol(), base, 'PRODUCTION_OUTPUT', 5, 'production_batch', v::text, 'batch:' || v || ':output');
  update production_batches set status = 'COMPLETED', actual_qty = q, output_item_id = t_bol(), produced_at = now() where id = v;
  return v; end $$;
