-- test only: the columns and helpers the rig leaves out
alter table prep_schedule add column if not exists id uuid default gen_random_uuid(), add column if not exists unit text;
alter table production_batches add column if not exists id uuid default gen_random_uuid(), add column if not exists output_unit text;
alter table stock_prep_rules add column if not exists org_id uuid, add column if not exists updated_at timestamptz, add column if not exists updated_by uuid, add column if not exists updated_by_name text;
alter table stock_co_recipes add column if not exists org_id uuid;
do $$ begin
  if to_regclass('stock_prep_rules_pk') is null then alter table stock_prep_rules add primary key (location_id, recipe_id); end if;
exception when others then null; end $$;
create or replace function stock_co__signed_in() returns void language sql as $$ select $$;
create or replace function stock_co__company_id(p_kind text, p_id uuid) returns uuid language sql as $$ select coalesce((select recipe_id from stock_co_recipe_sites where site_recipe_id = p_id limit 1), p_id) $$;
create or replace function stock_co__section(p text, a text[]) returns text language sql as $$ select coalesce(p, a[1]) $$;
create or replace function stock_co__guard(o uuid, s text, k text, l uuid[]) returns jsonb language sql as $$ select jsonb_build_object('uid', '10000000-0000-4000-8000-00000000000a', 'name', 'Sam Tester') $$;
create or replace function stock_prep_rule_save(p_loc uuid, p_recipe uuid, p_lead_days integer, p_prep_days integer[], p_section text default null) returns jsonb language sql as $$ select '{}'::jsonb $$;
-- the forecast, set by the test: need by item and day offset
create table if not exists t_fc (item uuid, k int, qty numeric);
create or replace function stock_forecast_plan_core(p_loc uuid, p_from date default null, p_days integer default 7) returns jsonb language sql stable as $$
  select jsonb_build_object('days', (select jsonb_agg(jsonb_build_object('k', g, 'day', p_from + g, 'dow', extract(dow from p_from + g)::int, 'amount', 1000)) from generate_series(0, p_days - 1) g),
    'basis', '{}'::jsonb,
    'stock', coalesce((select jsonb_agg(jsonb_build_object('inventory_item_id', item, 'direct', d)) from (select item, jsonb_object_agg(k::text, qty) d from t_fc group by item) x), '[]'::jsonb)) $$;
