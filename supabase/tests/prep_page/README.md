# Produce > Prep, the SQL proof (20270130a, 5.12.308)

`node supabase/tests/prep_page/run.mjs` builds a throwaway PostgreSQL 17, runs everything and removes it.
Nothing connects anywhere else. `PP_KEEP=1` keeps the cluster.

- the live bodies, cut from the migrations, their md5 checked against live (16 Dec 2026)
- the migration twice, then `cases.sql`: the rule, what is left today, one batch once, units, the run out alert
- two sessions completing one batch (and one top up) at the same moment
- 5.12.307, the app live before this release: its own prep list code on the old answer and the new one
- the rollback twice (back to the live body), the migration again, and both files refusing another database

16 Dec 2026: every case ok.
