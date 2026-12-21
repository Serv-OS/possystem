-- 5.12.337: a kiosk can turn allergens off (Back Office, Kiosk settings, "Show allergens").
-- On by default, so every kiosk keeps showing allergens until a venue switches it off.
-- Off hides the allergen button, chips, "may contain" lines and the allergen check box on that
-- kiosk; a UK kiosk shows "Ask a member of staff about allergens" instead. POS, online and QR
-- are not touched.
alter table public.device_profiles
  add column if not exists kiosk_show_allergens boolean not null default true;

-- Check: one row, column_added true, rows_off 0.
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'device_profiles'
             and column_name = 'kiosk_show_allergens') as column_added,
  (select count(*) from public.device_profiles where kiosk_show_allergens = false) as rows_off;
