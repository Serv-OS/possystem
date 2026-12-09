-- 20261222a_OPS_app_review_demo_signin.sql
--
-- WHY. The customer apps (Coffee Boy first, then every other venue's own app) sign in with a
-- mobile number and a six digit code sent by SMS. Apple's reviewer has no UK mobile, so they
-- cannot get in, and the app is refused for incomplete access. We have already lost weeks to
-- exactly this on the ServOS Owner app. Apple's own first suggestion is to give the demo
-- account a fixed code and put it in the review notes.
--
-- WHAT. ONE customer record carries a standing code. loyalty-otp then skips Twilio for that
-- number and accepts only that code. Nothing else changes.
--
-- WHAT IT DOES NOT OPEN.
--   * The column is NULL on every customer, and stays NULL unless somebody sets it by hand.
--   * It is per customer record, so it unlocks that one person's loyalty account and nothing
--     else: the same account anyone could reach by holding that phone.
--   * It never affects a real customer's sign in: with no code set, the Twilio path runs
--     exactly as before.
--   * Setting it is a privileged write (public.customers is already fenced), and it is visible:
--     the verification query below lists every record that has one.
--
-- TO SET IT UP for an app review (replace the number and the customer):
--   update public.customers
--      set demo_otp_code = '424242'
--    where id = '<the demo customer id>';
--
-- TO TAKE IT AWAY, immediately, no deploy:
--   update public.customers set demo_otp_code = null where demo_otp_code is not null;
--
-- VERIFY (read only, paste after applying). This should be the ONLY row, ever:
--   select id, name, phone, org_id, demo_otp_code
--     from public.customers where demo_otp_code is not null;

alter table public.customers add column if not exists demo_otp_code text;

comment on column public.customers.demo_otp_code is
  'App review only. When set, loyalty-otp does not text this number and accepts only this code '
  '(see supabase/functions/loyalty-otp). NULL everywhere in normal running. Clear it once the '
  'app is approved. Never set this on a real customer.';

-- A code that is not six digits would be a typo, and a typo here is a sign in that cannot work.
alter table public.customers drop constraint if exists customers_demo_otp_code_shape;
alter table public.customers add constraint customers_demo_otp_code_shape
  check (demo_otp_code is null or demo_otp_code ~ '^[0-9]{6}$');
