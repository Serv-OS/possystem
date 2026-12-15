-- ROLLBACK of 20270128a_OPS_stock_import_notes_total.sql: stock_co__import_apply back to before, word
-- for word (the six pieces swapped back). OPS DB ONLY.
-- A finished import keeps its counts.refused_total: the screen reads it as before, and an old screen
-- never reads it. An import still queued or running loses it, because from here on its steps would no
-- longer add to it and the total would be short: that job's screen says "there may be more" instead.
-- Run this BEFORE the undo of 20270101a or 20261230a, if those are undone too. Safe to run twice.
-- ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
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
  if position('v_noted integer := 0;' in v_def) > 0 then
    n1 := (length(v_def) - length(replace(v_def, v_decl_new, ''))) / length(v_decl_new);
    n2 := (length(v_def) - length(replace(v_def, v_pos_new, ''))) / length(v_pos_new);
    n3 := (length(v_def) - length(replace(v_def, v_on_new, ''))) / length(v_on_new);
    n4 := (length(v_def) - length(replace(v_def, v_how_new, ''))) / length(v_how_new);
    n5 := (length(v_def) - length(replace(v_def, v_row_new, ''))) / length(v_row_new);
    n6 := (length(v_def) - length(replace(v_def, v_end_new, ''))) / length(v_end_new);
    if n1 <> 1 or n2 <> 1 or n3 <> 1 or n4 <> 1 or n5 <> 1 or n6 <> 1 then
      raise exception 'stock_co__import_apply holds the pieces % % % % % % times, 1 each was expected. Nothing was changed.', n1, n2, n3, n4, n5, n6;
    end if;
    execute replace(replace(replace(replace(replace(replace(v_def,
              v_end_new, v_end_old), v_row_new, v_row_old), v_how_new, v_how_old), v_on_new, v_on_old), v_pos_new, v_pos_old), v_decl_new, v_decl_old);
  end if;
  -- an import still on its way would get a short total from here on: it loses the key instead
  update stock_co_import_jobs j
     set counts = j.counts - 'refused_total', row_version = j.row_version + 1, updated_at = now()
   where j.status in ('queued', 'running') and j.counts ? 'refused_total';
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: apply_counts_notes false, apply_keeps_fifty true, still_owner_only true
select
  position('refused_total' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_counts_notes,
  position('jsonb_array_length(v_refused) < 50' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_keeps_fifty,
  not has_function_privilege('authenticated', 'public.stock_co__import_apply(uuid,integer)', 'execute') as still_owner_only;
