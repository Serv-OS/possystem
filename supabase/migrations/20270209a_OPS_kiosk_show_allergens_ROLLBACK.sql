-- Rollback for 20270209a: every kiosk shows allergens again.
alter table public.device_profiles drop column if exists kiosk_show_allergens;
