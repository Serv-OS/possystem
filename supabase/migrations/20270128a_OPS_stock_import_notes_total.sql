-- 20270128a_OPS_stock_import_notes_total.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes one function, no table, no column, no  #
-- #  row. Safe to run twice, safe during service. Needs 20270101a.          #
-- ############################################################################
--
-- WHY: after a stock import the queue row keeps the first 50 notes only (stock_co__d1_step cuts the
-- list at 50), and nothing kept how many there really were. The screen could only say "Showing the
-- first 50 notes. There may be more." A kitchen fixing a file of 2,000 rows could not tell if 50 rows
-- were wrong or 900.
--
-- WHAT THIS FILE DOES
--   stock_co__import_apply   the function that writes each row of an import (one step of up to 300
--                            rows a call). It now counts EVERY note of the step, past the 50 it keeps:
--                            a row that did not go in, and each note about one site (no POS product
--                            of that name there, the recipe not switched on there, a How refused
--                            there). At the end of each step the count is added to the import job:
--                            stock_co_import_jobs.counts -> 'refused_total'. The first step starts the
--                            count, so a job that began before this file ran has no count at all and
--                            the screen keeps saying "there may be more" (never a number that is short).
--   The list of notes, the 50 kept, the words of each note and everything else the function does are
--   exactly as before. stock_import_check already returns the job's counts, so the screen reads the
--   total with the rows it already reads: no new read, no new grant.
-- The function is read as it is on this database now, the six pieces are swapped, and it is made
-- again with every other line untouched (the way 20261230a and 20270101a changed it). If a piece is
-- not there exactly once, nothing changes. Its owner, SECURITY DEFINER, search_path and grants are
-- kept (CREATE OR REPLACE keeps them; it stays owner only).
-- UNDO: 20270128a_OPS_stock_import_notes_total_ROLLBACK.sql. Run that undo BEFORE the undo of
-- 20270101a or 20261230a, if those are ever undone too. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if position('public.stock_co__set_how(v_id, v_s,' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) = 0 then
    raise exception 'Run 20270101a_OPS_stock_import_recipe_how.sql first. Nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_decl_old constant text := $q$  v_refused jsonb := '[]'::jsonb;
$q$;
  v_decl_new constant text := $q$  v_refused jsonb := '[]'::jsonb;
  v_noted integer := 0;
$q$;
  v_pos_old constant text := $q$              if v_mn <> 1 then
                v_menu := null;
$q$;
  v_pos_new constant text := $q$              if v_mn <> 1 then
                v_menu := null;
                v_noted := v_noted + 1;
$q$;
  v_on_old constant text := $q$          if not coalesce((v_on ->> 'ok')::boolean, false) and jsonb_array_length(v_refused) < 50 then
$q$;
  v_on_new constant text := $q$          if not coalesce((v_on ->> 'ok')::boolean, false) then
            v_noted := v_noted + 1;
          end if;
          if not coalesce((v_on ->> 'ok')::boolean, false) and jsonb_array_length(v_refused) < 50 then
$q$;
  v_how_old constant text := $q$            exception when others then
              if jsonb_array_length(v_refused) < 50 then
$q$;
  v_how_new constant text := $q$            exception when others then
              v_noted := v_noted + 1;
              if jsonb_array_length(v_refused) < 50 then
$q$;
  v_row_old constant text := $q$        update stock_co_import_rows x set done = true, problem = left(sqlerrm, 300) where x.job_id = p_job and x.row_no = r.row_no;
$q$;
  v_row_new constant text := $q$        update stock_co_import_rows x set done = true, problem = left(sqlerrm, 300) where x.job_id = p_job and x.row_no = r.row_no;
        v_noted := v_noted + 1;
$q$;
  v_end_old constant text := $q$  perform set_config('servos.stock_co_source', '', true);
  return jsonb_build_object('last_row', v_last, 'rows', v_rows, 'refused', v_refused,
$q$;
  v_end_new constant text := $q$  perform set_config('servos.stock_co_source', '', true);
  -- 20270128a: every note of this step, past the 50 the queue row keeps, is added to the import job
  -- (counts.refused_total), so the screen can say "Showing the first 50 of 73 notes". The first step
  -- starts the count; a job that began before 20270128a has none and is left without one.
  if coalesce(p_after, 0) = 0 or v_j.counts ? 'refused_total' then
    update stock_co_import_jobs j
       set counts = coalesce(j.counts, '{}'::jsonb)
                    || jsonb_build_object('refused_total', coalesce((j.counts ->> 'refused_total')::integer, 0) + v_noted),
           row_version = j.row_version + 1, updated_at = now()
     where j.id = p_job;
  end if;
  return jsonb_build_object('last_row', v_last, 'rows', v_rows, 'refused', v_refused,
$q$;
  v_def text;
  n1 integer; n2 integer; n3 integer; n4 integer; n5 integer; n6 integer;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure);
  if position('v_noted integer := 0;' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_decl_old, ''))) / length(v_decl_old);
    n2 := (length(v_def) - length(replace(v_def, v_pos_old, ''))) / length(v_pos_old);
    n3 := (length(v_def) - length(replace(v_def, v_on_old, ''))) / length(v_on_old);
    n4 := (length(v_def) - length(replace(v_def, v_how_old, ''))) / length(v_how_old);
    n5 := (length(v_def) - length(replace(v_def, v_row_old, ''))) / length(v_row_old);
    n6 := (length(v_def) - length(replace(v_def, v_end_old, ''))) / length(v_end_old);
    if n1 <> 1 or n2 <> 1 or n3 <> 1 or n4 <> 1 or n5 <> 1 or n6 <> 1 then
      raise exception 'stock_co__import_apply holds the pieces % % % % % % times, 1 each was expected. Nothing was changed.', n1, n2, n3, n4, n5, n6;
    end if;
    execute replace(replace(replace(replace(replace(replace(v_def,
              v_decl_old, v_decl_new), v_pos_old, v_pos_new), v_on_old, v_on_new), v_how_old, v_how_new), v_row_old, v_row_new), v_end_old, v_end_new);
  end if;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: apply_counts_notes true, apply_keeps_fifty true, still_owner_only true
select
  position('refused_total' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_counts_notes,
  position('jsonb_array_length(v_refused) < 50' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_keeps_fifty,
  not has_function_privilege('authenticated', 'public.stock_co__import_apply(uuid,integer)', 'execute') as still_owner_only;
