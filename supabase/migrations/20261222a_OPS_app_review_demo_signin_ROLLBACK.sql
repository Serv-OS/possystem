-- 20261222a_OPS_app_review_demo_signin_ROLLBACK.sql
--
-- Takes the standing code column away again. After this every sign in goes through Twilio,
-- including the app review one.
--
-- NOTE. To stop the demo sign in WITHOUT dropping the column, which is almost always what you
-- want, just clear the value. It works immediately and needs no deploy:
--   update public.customers set demo_otp_code = null where demo_otp_code is not null;

alter table public.customers drop constraint if exists customers_demo_otp_code_shape;
alter table public.customers drop column if exists demo_otp_code;
