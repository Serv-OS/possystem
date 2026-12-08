-- 20270112b_PLATFORM_gift_promos.sql (5.12.229)
-- RUN ON THE PLATFORM PROJECT (yhzjgyrkyjabvhblqxzu), not Ops.
--
-- Promo codes on online gift cards, and gift card terms and conditions.
--   gift_brand_config.promos     the promo code list (Back Office only; the public page never gets it)
--   gift_brand_config.terms      the venue's gift card terms
--   gift_card_purchases.promo_code, charge_minor   the code used and what the customer paid
--   gift_cards.terms, promo_code the terms the card was sold under, fixed at sale
-- Adds columns only. Nothing is changed or removed. Safe to run more than once.

alter table public.gift_brand_config   add column if not exists promos jsonb not null default '[]'::jsonb;
alter table public.gift_brand_config   add column if not exists terms text;
alter table public.gift_card_purchases add column if not exists promo_code text;
alter table public.gift_card_purchases add column if not exists charge_minor integer;
alter table public.gift_cards          add column if not exists terms text;
alter table public.gift_cards          add column if not exists promo_code text;

-- Check: 6 rows back means it worked.
select table_name, column_name
  from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'gift_brand_config'   and column_name in ('promos', 'terms'))
     or (table_name = 'gift_card_purchases' and column_name in ('promo_code', 'charge_minor'))
     or (table_name = 'gift_cards'          and column_name in ('terms', 'promo_code')))
 order by 1, 2;
