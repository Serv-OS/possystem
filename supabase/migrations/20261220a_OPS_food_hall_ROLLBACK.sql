-- Undo 20261220a_OPS_food_hall.sql. Removes the food hall switch, venues and functions.
-- Orders already placed stay as normal venue orders.
drop function if exists public.place_food_hall_order(uuid, text, jsonb, uuid[]);
drop function if exists public.food_hall_public(uuid);
drop function if exists public.food_hall_admin_set(uuid, boolean, uuid, uuid[]);
drop function if exists public.food_hall_admin_status(uuid);
drop function if exists public.food_hall__require_servos();
drop table if exists public.food_hall_venues;
drop table if exists public.food_hall_company;
