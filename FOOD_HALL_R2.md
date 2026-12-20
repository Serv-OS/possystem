# Food hall release 2: split the one payment to each venue (design, 19 Dec 2026)

Adyen docs (checked 19 Dec): request splits override the store's split profile; capture splits override
authorisation splits; refunds take their own splits. Sources: docs.adyen.com/platforms/automatic-split-configuration,
docs.adyen.com/platforms/online-payments/split-transactions/split-payments-at-authorization, .../split-payments-at-capture.

Why at capture: each venue's fee is its rate card, tiered by card type (debit/credit/business, `buildTieredProfile`,
`splitLogicFor` in `_shared/adyenLink.ts`), and the card type is only known after authorisation.

Flow:
1. Hall card payment = authorise only (`capture_method: 'manual'`, as QR tabs already do in adyen-checkout make_payment).
2. place_food_hall_order places every venue order (release 1, unchanged).
3. Server captures with splits: per venue {type BalanceAccount, account = venue balance_account_id, amount = share - fee},
   {type Commission, amount = venue fee from its rate card for this card type}; Adyen's own fee: PaymentFee to the
   liable account (ServOS absorbs, as `splitLogicFor` does today).
4. If the orders are refused: CANCEL the authorisation, so the customer is never charged (replaces the "stuck" screen).
5. adyen-capture-sweep catches any hall authorisation not captured or cancelled.
6. Refund of one venue's items: refund with a split from that venue's balance account.
7. Receipt: one block per venue with its name and VAT number.
Open with Adyen: chargeback on a split payment (which account), the hall name on card statements.
