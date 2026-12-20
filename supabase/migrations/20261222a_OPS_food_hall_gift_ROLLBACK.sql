-- 20261222a_OPS_food_hall_gift_ROLLBACK.sql  (Ops database)
-- Undo food halls part 3. Then run 20261221a_OPS_food_hall_split.sql again to put back the part 2
-- version of place_food_hall_order (card only).
drop function if exists public.food_hall_gift_status(uuid);
drop function if exists public.food_hall_gift_plan(uuid);
drop function if exists public.food_hall_gift_record_night(uuid, date, text, jsonb, text);
drop table if exists public.food_hall_gift_nights;
drop table if exists public.food_hall_gift_transfers;
drop table if exists public.food_hall_gift_sales;
drop index if exists public.food_hall_payments_gift_proof;
alter table public.food_hall_payments drop column if exists has_card, drop column if exists gift_proof_id,
  drop column if exists gift_key, drop column if exists gift_minor, drop column if exists placed_gift_minor,
  drop column if exists gift_return_minor, drop column if exists gift_returned;
alter table public.food_hall_company drop column if exists gift_balance_account_id;
