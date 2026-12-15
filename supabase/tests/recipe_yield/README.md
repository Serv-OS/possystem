# recipe_yield: the proof of 20270129a (a recipe's Yield is how many portions it makes)

Local, throwaway PostgreSQL 17 only. Nothing here connects to Supabase or any real database.

## Run it

```
STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
# the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
zsh supabase/tests/recipe_yield/run.sh <dir> <port>
# RY_DB=<name> zsh supabase/tests/recipe_yield/run.sh <dir> <port>   runs on a copy named <name> (default ry_t)
node --test src/lib/stock/stockRecipeYieldMigration.test.js src/lib/stock/recipeYield.test.js
```

Exit code 0 only when every check holds. Last run (15 Dec 2026): `PASS: 76/76 checks`.

## What it does

`run.sh` copies the rig's `n_d3_after` database (Drop 3, the drainer and Drop 2 as live), runs the forecast
and prep plan files 20270120a to 20270124a, and checks the bodies the file starts from have the live md5
(stock_explode_lines 437f9728..., _stock_explode_made d949ae00..., stock_recipe_cost d2ad20da...).

`seed.sql` saves the worked example through the real company saves, as the test company's owner:

| Recipe | Yield | Lines |
| --- | --- | --- |
| RY Lasagne (POS item m-ry-lasagne) | 4 portions | Pasta sheets 1 kg, Bolognese 2 l, Mozzarella 500 g, Takeaway box 4 each (takeaway only) |
| RY Bolognese batch (made here) | 10 l | Beef mince 3 kg, Chopped tomatoes 5 kg |
| RY Lasagne one (POS item m-ry-lasagne1) | 1 | the same four lines |

Prices: pasta 4.00 a kg, mozzarella 12.00 a kg, box 0.25, beef 9.00 a kg, tomatoes 2.00 a kg, so the
Bolognese is 0.0037 a ml and the plate eaten in is (4.00 + 7.40 + 6.00) / 4 = 4.35.

`snapshot.sql` writes down, as text to the last digit, everything the rule can move: every POS link at
every site (1 and 3 sold, five order types), baskets with modifiers and a voided line, part refunds, the
daily cost rows, every stock_recipe_cost answer (eat in and to go), every stock_plate_costs row, the
forecast stock rows and the prep plan rows. It is taken before the file, after it, and after the rollback.

The checks, in order:

1. the rig's bodies are the live ones (md5)
2. the worked example is saved (site recipes and POS links)
3. the file as the SQL editor runs it: the check row, grants and security definer as live, a second paste
4. a sale: 250 g pasta, 0.5 l Bolognese, 125 g mozzarella eaten in; plus 1 box to go; 3 sold; made to
   order (0.05 of the batch: 150 g beef, 250 g tomatoes); a half portion link (0.5 of all of it); and a
   sale calls stock_recipe_portions 0 times (track_functions): the rule is written out in the sale,
   because a function with a search path is never inlined (about 2 microseconds a recipe line). The
   first version of the file called it 8 times for the same basket.
5. the plate: stock_recipe_cost 17.40 for the recipe, 4.35 a plate (4.60 to go); the browser's costing.js
   gives the same to the cent (with the screens' portions rule on, as once stock_recipe_portions answers);
   stock_plate_costs 4.35; the daily row 4.35 and GP 56.5% on 10.00 net
6. the forecast: 20 Lasagne a day need 5 kg pasta, 10 l Bolognese, 2.5 kg mozzarella (3 kg beef through
   the batch); the prep plan makes 1 batch of 10 l a day; neither function changed
7. Yield 1 is today: every other figure written down is the same text before and after the file
8. the rollback: its check row names the dish of more than 1 portion that now takes every line in full
   (`t|t|1|RY Lasagne (Location 2)`), the live md5 back, every figure as before the file (the Lasagne
   too), a second rollback, then the file again
9. a real sale through the drainer: the stock movements (250 g a Lasagne, 1 box to go) and the
   theoretical cost (4.35 a plate in stock_sale_takes and sales_day_sums.theo_cost; 17.40 for Yield 1)
