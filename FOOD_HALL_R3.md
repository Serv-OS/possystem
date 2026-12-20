# Food hall part 3: gift cards across the hall (say it back, 19 Dec 2026, waits on Peter's yes)

Facts found: gift cards are company wide (Platform gift_cards.company_id); every redeem row has
location_id (where it was spent); gift_cards.issued_at_location_id = where it was sold. No transfers
between balance accounts exist anywhere today; the Balance Platform API (bcl/v2) is already used for sweeps.

Plan:
1. Hall gift money is kept in its own "gift account" (a second balance account for the hall, no daily
   payout), so it is never paid out to the hall before it is spent. A gift sold at the hall: split to it.
2. Hall basket takes a gift card: code, balance, part pay. Shared across counters in proportion; a
   counter that says no gets its gift part put back on the card (and its card part not charged).
3. Nightly: for each counter, gift spent there yesterday whose money sits elsewhere -> one Adyen
   internal transfer from where the money sits to the counter's account. Oldest money first.
4. Company Admin food hall card: "Gift money moved" list per night per counter (sent / failed / retry).
Worked example: basket 30.00 (pizza 12, tacos 9, bar 9), gift 10 + card 20.
  Gift shared 4 / 3 / 3. Card 8 / 6 / 6 less 1.5% fee -> 7.88 / 5.91 / 5.91 at capture.
  That night the gift account sends pizza 4.00, tacos 3.00, bar 3.00.
Adyen must first: (a) allow transfers between account holders (support request, capabilities
sendToBalanceAccount + receiveFromBalanceAccount); (b) give our API key the Transfers API role.
