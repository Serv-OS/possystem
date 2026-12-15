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
3. `fixtures.sql`: made up sites, recipes, option rules and finished orders (see its head).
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
  made in batches, shows 79.2 oz of its 88 oz from add ons (it was blank). At L1, L2 and L8, every stock
  item on every day: its need less its From add ons part is the need before 20270127a, to 4 places.
- E: a site with no add on sales, and any site before its add ons are counted: the same answer as before.
- F: a weekday with no count of its own falls back to every counted day.
- H: a young site with a starting mix and only takeaway sales of its own (L8). Each forecast row is two
  shares: its own sales share goes at its own order type's rate; its starting mix share (planned as dine
  in) always goes at the site's own rate over every order type. With no dine in sales: 35 Margheritas a
  day (20 takeaway, 15 dine in), 17.5 Extra mozzarella (not 10), 161 oz of Shred mozzarella. Its take
  still goes through dine in: 4 takeaway lids a day, not 7. Every stock item equals the sale's take of a
  day of its orders as takeaway plus 0.75 of the same orders as dine in. A few dine in lines of its own
  never set the starting mix share's rate: 4 plain ones leave Extra mozzarella at 17.5 a day (the fault
  gave 10, and 152 oz of Shred mozzarella), 1 with Extra mozzarella leaves it at 17.5 (the fault gave 25).
  On the weekday of those lines every stock item equals the sale's take of that day's orders: takeaway as
  takeaway, 0.25 of the dine in ones and 0.75 of all of them as dine in.
  The 35 Margheritas are the item mix from before 20270127a (20270120a), unchanged here: takeaway, which
  has no starting mix row, counts its own sales in full, and the dine in starting mix is added at 0.75. A
  true 25/75 blend would give 20. That is a fault of the item mix, not of add ons, left for a follow up
  because fixing it changes the numbers at sites with no add ons.
- G: tables and functions closed to the browser; the hourly job counts late orders, new sites and skips a
  broken one without stopping.
- R: the rollback gives back the 20270124a body word for word and removes everything new.
