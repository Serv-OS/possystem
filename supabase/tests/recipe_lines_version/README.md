# recipe_lines_version: the proof of 20270129d (a line change moves the site recipe's version)

Local, throwaway PostgreSQL 17 only. Nothing here connects to Supabase or any real database.

## Run it

```
STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
# the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
zsh supabase/tests/recipe_lines_version/run.sh <dir> <port>
node --test src/lib/stock/stockRecipeLinesVersionMigration.test.js
```

Exit code 0 only when every check holds. Last run (15 Dec 2026): `PASS: 47/47 checks`.

## Why

The one site Recipes screen saves a recipe with the version of the site recipe it read (recipeSaveArgs
sends `site_recipe_id` and `p_version`), and stock_save_recipe refuses an older version in words
('saved this first ... Reload to see the change, then save again.'). Swap an ingredient changes only the
lines, and stock_co__sync_recipes moved the site version only when a recipe column changed. So a recipe
left open on a second device or tab before a swap passed the check on Save and put the old ingredient
back. 20270129d moves the site version when the lines change too.

## What it does

`run.sh` copies the rig's `n_d3_after` database, runs 20270120a to 20270124a and 20270129a, b and c, and
checks the two bodies the file leans on have the live md5 (spaces folded, the rule 20261024a and 20261025a
used). Then, as the test company's owner through the real saves, with a dish of Cheddar 100 g:

1. the rig's bodies are the live ones
2. before the file: a Swap leaves the site version as it is, and device A's older Save puts Cheddar back
   (the gap); a Save on device B is refused (the control)
3. the file as the SQL editor runs it: the check row, security definer and search path, a second paste
4. after the file: a Swap moves the site version by 1, device A's older Save is refused in words and the
   swap stays; a Save of lines, of a column, or of both adds exactly 1 and answers the version it wrote,
   so the same screen saves again; a new recipe answers its site row's version
5. the company page's Save (company id and version) works and moves the site version; the check mode
   writes nothing; a write with nothing to change moves no version
6. the rollback: the 20261021a body back (md5) and the gap back, a second rollback, then the file again
