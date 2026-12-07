-- 20270112a_OPS_ai_impact.sql  (possystem 5.12.228, the AI impact page, Peter 7 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  OPTIONAL: the AI impact page works without it, only a little slower.     #
-- #  Safe to run twice. One transaction. Two indexes, no data changed.        #
-- #  print_jobs is small (about 13,000 rows on 7 Dec 2026): the index is      #
-- #  built in well under a second, any time, in service too.                  #
-- ############################################################################
--
-- WHY
--   The AI impact page (Back Office, AI Assistant, AI impact; the Owner app card) counts the tickets
--   that printed on a printer in the 4 hours after the Device doctor fixed its address: one read
--   of print_jobs by venue, printer and time per fix. print_jobs has only partial indexes (pending,
--   failed, claimed), so that read scans the venue's jobs. And it reads ai_usage by venue and time
--   (ai_usage has an index by company only).
--
-- WHAT THIS ADDS
--   1  print_jobs_loc_printer_time  (location_id, printer_id, created_at)
--   2  ai_usage_loc_time            (location_id, created_at)

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.print_jobs') is null or to_regclass('public.ai_usage') is null then
    raise exception 'print_jobs or ai_usage is not there (run 20270108a_OPS_ai_spend.sql first). Nothing was changed.';
  end if;
end
$guard$;

create index if not exists print_jobs_loc_printer_time on public.print_jobs (location_id, printer_id, created_at);
create index if not exists ai_usage_loc_time on public.ai_usage (location_id, created_at);

commit;

-- Check (expect 2 rows)
select indexname from pg_indexes where indexname in ('print_jobs_loc_printer_time', 'ai_usage_loc_time') order by 1;

-- UNDO (by hand, only if asked): drop index if exists public.print_jobs_loc_printer_time;
--                                drop index if exists public.ai_usage_loc_time;
