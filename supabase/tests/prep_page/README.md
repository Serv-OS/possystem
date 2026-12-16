# Prep page SQL tests (20270130a, 5.12.308)

Run against a scratch PostgreSQL that already holds the live stock tables and function bodies
(the forecast modifiers rig: `FM_KEEP=1 node supabase/tests/forecast_modifiers/run.mjs --no-perf`, then
`createdb -T rig prep_t`). Never run these on a live database.

1. `psql -d prep_t -f stubs.sql` (test only: the sign in helpers, a forecast stub fed from `t_fc`)
2. `psql -d prep_t -1 -f ../../migrations/20270130a_OPS_stock_prep_page.sql` (twice: it is safe to run again)
3. Save the live core as `stock_prep_plan_core_was` (the 20270124a body, renamed) for case G1
4. `psql -d prep_t -1 -f cases.sql`: 18 cases, each prints `ok`, any miss raises `FAIL`
5. `psql -d prep_t -1 -f ../../migrations/20270130a_OPS_stock_prep_page_ROLLBACK.sql` (twice), then the file again

16 Dec 2026: all 18 cases ok; the file and the rollback each ran twice and ended true.
