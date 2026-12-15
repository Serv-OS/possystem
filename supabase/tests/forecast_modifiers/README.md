# forecast_modifiers: the rig proof of 20270127a (the stock forecast counts add ons)

Local, throwaway PostgreSQL 17 only (`/opt/homebrew/bin`: initdb, pg_ctl, psql). Nothing here connects
to Supabase or any other server. The cluster lives in a temp folder and is removed at the end.

```
node supabase/tests/forecast_modifiers/run.mjs             # the proof, then two busy sites at 800 checks a day
node supabase/tests/forecast_modifiers/run.mjs --quick     # the busy sites at 200 checks a day
node supabase/tests/forecast_modifiers/run.mjs --no-perf   # the proof only (about 10 seconds)
FM_KEEP=1 node supabase/tests/forecast_modifiers/run.mjs   # keep the cluster; prints how to reach it
node --test src/lib/stock/stockForecastModifiersMigration.test.js   # the CI text test of the two files
```

Exit code 0 only when every case holds.

Run order on live: the release with the new Forecast screen first, then 20270127a 5 minutes later. The old
screen lists add ons as if they were items sold; the new one is safe on the old SQL (it says add ons are not
counted yet). The box at the top of the migration says the same.

## How it is built

1. `schema.sql`: the Ops tables the forecast, the sale take off and the add on count read, with the
   columns they read; the three API roles with Supabase's default grants (so the migration has to take
   them away); a pg_cron stand in (`cron.job`, `cron.schedule`, `cron.unschedule`).
2. The LIVE function bodies, cut word for word at run time from the newest migration that defines each
   one: the JSON helpers and order type rules (20261018c), the venue clock (20261021a, 20261024a), the
   take off `stock_explode_lines`, `_stock_explode_made`, `stock_qty_to_base`, `stock_explode`
   (20261023a), `_sales_is_demo` (20261029a), and the forecast and prep plan bodies (20270124a). The
   20270124a forecast and prep plan are kept a second time as `*_was`: the answer before.
3. `fixtures.sql`: made up sites, recipes, option rules and finished orders (see its head): L1 the worked
   example and the option rules, L2 the exact replay, L3 no add ons, L8 a young site, L9 checks with no
   order type.
4. 20270127a run twice, each in one transaction as the SQL editor runs it (its fill counts the sites).
5. `rig_test.sql`: the cases. `rollback_test.sql` after the rollback (run twice). 20270127a again.
6. `perf.sql`: two busy sites of 57 days: 'every' (nearly every item, order type and add on every day,
   the worst case for the count) and 'typical' (a third of lines with one add on).

## What it proves

- A: the fill counts 57 days a site; voided checks, demo checks and voided lines are out; a removed add
  on is out; an instruction is never a unit.
- B: the worked example. Margherita sold 100 times on Fridays over the window, 30 with Extra mozzarella
  (2 oz Shred mozzarella): the next Friday shows 100 Margheritas, 30 Extra mozzarella (an add on), and
  460 oz of Shred mozzarella, 60 oz more than before; Monday (no add ons picked on Mondays) shows none.
- C: option rules. Vegan cheese replaces the mozzarella (and takes nothing of its own), No cheese removes
  it, remove wins on a line with both; the Wednesday equals what the sale took, item by item.
- D: 150 mixed orders over five order types (dine in, takeaway, drive thru, delivery, 'Eat In'), add ons
  of qty 1 and 2, made to order and batch items: every stock item equals the sum of the sale's own take
  off over the same orders, to 4 places; the prep plan's need for a batch item includes the add ons.
  From add ons covers what add ons take through a made item: Garlic, which goes into the garlic sauce
  made in batches, shows 79.2 oz of its 88 oz from add ons (it was blank). At L1 and L2 every stock item
  on every day: its need less its From add ons part is the need before 20270127a, to 4 places; at L8 and
  L9 (whose item mix 20270127a also mends) it is the need with no add ons counted.
- E: a site with no add on sales (L3: no starting mix, every check with an order type), and L1 and L2
  before their add ons are counted: the same answer as before, word for word.
- F: a weekday with no count of its own falls back to every counted day.
- H: a young site with a starting mix and only takeaway sales of its own (L8, own weight 0.25). An item
  with a starting mix row is blended as one item over every order type, as the screen says (25% from its
  own sales so far, the rest from its starting mix), then spread over the order types it sells in here
  (that weekday, else every trading day, else dine in), and its add ons go at each order type's rate, as
  its own sales do. 20 takeaway Margheritas a day of its own and a starting mix of 100 per 1,000 of net
  (20 a day at 200): 20 a day (the item mix before 20270127a said 35: its own 20 in full plus 0.75 of the
  starting mix as dine in), 10 Extra mozzarella, 92 oz of Shred mozzarella, 4 dips with 4 takeaway lids.
  Every stock item, every day, equals the sale's take of a day of its orders. With a starting mix of 150:
  27.5 a day (0.25 x 20 + 0.75 x 30), every stock item 1.375 times the sale's take of a day of its orders.
  4 plain dine in Margheritas yesterday: 24 on that weekday (20 takeaway, 4 dine in), Extra mozzarella 10
  every day; 1 dine in with Extra mozzarella: 21 and 11. On that weekday every stock item equals the sale's
  take of yesterday's orders, each under its own order type. A weekday with no Margherita of its own: 15
  from the starting mix, spread as it sold over every trading day (14.5 takeaway, 0.5 dine in), every stock
  item 0.125 times the sale's take of all its orders. An item the starting mix never had (Cola) goes at the
  site's own figure from its first sale, as before. 3 days in, with 200 saved every day, the 4 weekdays it
  has not traded yet read its own sales over every trading day (its own share there is not known yet, not
  0): 20 Margheritas and 10 Extra mozzarella every day (before: 17.86 there), every stock item, every day,
  the sale's take of a day of its orders. With 4 Margheritas a day sold as 20 Cola instead: 20 Cola every
  day (before: 0 on those 4 weekdays), 19.57 Margheritas every day, every day planned the same.
- N: checks with no order type (L9). The sales day totals keep them as 'unknown'; a sale takes them with
  no order type, as dine in, and so does the forecast now (before, it planned them as 'unknown', with only
  the recipe lines that have no order type). Last Tuesday: 30 with none, 10 with a blank one, 10 dine in,
  10 takeaway, with a Salad and a Side salad add on whose plate only dine in takes and a Garlic dip add on
  whose lid only takeaway takes. Every stock item the next Tuesday equals what the sale took, order by
  order; 66 plates, as the sale took (the forecast before said 20); the items by day are as before; with no
  add ons counted, every stock item equals the sale's take of the same orders without their add ons, and
  only the Plate moved from before.
- G: tables and functions closed to the browser; the hourly job counts late orders, new sites and skips a
  broken one without stopping.
- R: the rollback gives back the 20270124a body word for word and removes everything new.
