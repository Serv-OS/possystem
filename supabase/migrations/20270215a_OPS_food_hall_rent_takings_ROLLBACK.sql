-- 20270215a_OPS_food_hall_rent_takings_ROLLBACK.sql  (Ops database)
-- Undoes 20270215a: the office site's takings go back to its own sales (none), the rent report
-- goes back to one % per kitchen, and the dated rates and the office site history are removed (food_hall_venues.rent_percent,
-- the % the admin card shows, is kept). Every app and edge function falls back by itself.
-- Safe to run twice.

begin;
drop trigger if exists food_hall_rent_rate_track on public.food_hall_venues;
drop trigger if exists food_hall_office_track on public.food_hall_company;
drop function if exists public.food_hall_rent_rates_admin(uuid);
drop function if exists public.food_hall_office_books(uuid);
drop function if exists public.food_hall_office_rent(uuid[], date, date);
drop function if exists public.food_hall_rent_days(uuid, date, date);
drop function if exists public._food_hall_rent_reader(uuid);
drop function if exists public._food_hall_can_open(uuid);
drop function if exists public._food_hall_rent_days(uuid, date, date);
drop function if exists public._food_hall_rent_rate_track();
drop function if exists public._food_hall_office_track();
drop function if exists public._food_hall_kitchen_today(uuid);
drop table if exists public.food_hall_rent_rates;
drop table if exists public.food_hall_office_periods;
commit;

notify pgrst, 'reload schema';

-- Check: should say true.
select 'rent takings removed' as check_name,
       to_regclass('public.food_hall_rent_rates') is null
       and to_regclass('public.food_hall_office_periods') is null
       and to_regprocedure('public.food_hall_office_rent(uuid[],date,date)') is null as ok;
