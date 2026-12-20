-- 20261221a_OPS_food_hall_split_ROLLBACK.sql  (Ops database)
-- Undo food halls part 2. Then run 20261220a_OPS_food_hall.sql again to put back the
-- part 1 (all or nothing, card charged at once) version of place_food_hall_order.
drop function if exists public.food_hall_refund_claim(text, uuid, bigint);
drop function if exists public.food_hall_refund_unclaim(text, uuid, bigint);
drop table if exists public.food_hall_payments;
