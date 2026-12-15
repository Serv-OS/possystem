-- 20270128b_OPS_stock_import_agreed_terms.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes two functions, no table, no column, no #
-- #  row. Safe to run twice, safe during service. Needs 20270101a.          #
-- ############################################################################
--
-- WHY: a supplier with agreed prices (Accept price changes unticked) holds each pack to its price
-- until Agreed until, within Allowed difference %; an invoice above that raises a credit request
-- (stock_post_invoice). Both can be set on the pack sheet, on + Add item and with Set agreed terms,
-- but a company loading its agreed prices from a spreadsheet could not: the supplier price list import
-- had no columns for them.
--
-- WHAT THIS FILE DOES
--   stock_co__import_check_row  a supplier price row may carry agreed_until (a real date, YYYY-MM-DD:
--                               the screen turns the file's own way of writing a date into that) and
--                               allowed_diff_pct (a number from 0 to 100), with the pack sheet's rules:
--                               any other value, or either one for a supplier that accepts price
--                               changes, is a problem on the check screen, in words. A supplier new in
--                               the file is made with Accept price changes ticked, so its words say to
--                               import it first, untick the box, then import the terms. A row whose
--                               terms differ from the pack's is a Change.
--   stock_co__import_apply      the row's terms are written on the company pack (an empty cell leaves
--                               the pack's value as it is, as every other import column does), with the
--                               change log the pack sheet writes (source import). Each step adds how
--                               many of its rows carried terms to the import job (counts.agreed_terms;
--                               the first step always writes it), so the screen can tell a database
--                               that read them from one that did not have this file yet.
--   A row with neither column behaves exactly as before. Nothing else changes.
-- Each function is read as it is on this database now, the pieces are swapped, and it is made again
-- with every other line untouched (the way 20261230a and 20270101a changed them). If a piece is not
-- there exactly once, nothing changes. Owner, SECURITY DEFINER, search_path and grants are kept.
-- UNDO: 20270128b_OPS_stock_import_agreed_terms_ROLLBACK.sql. Run that undo BEFORE the undo of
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
  v_ck_old constant text := $q$        format('No supplier called %s. Add it to the file or the list first.', left(p_data ->> 'supplier', 80)));
    end if;
$q$;
  v_ck_new constant text := $q$        format('No supplier called %s. Add it to the file or the list first.', left(p_data ->> 'supplier', 80)));
    end if;
    -- 20270128b: Agreed until and Allowed difference % (the pack sheet's two boxes): a real date, a number
    -- from 0 to 100, and only for a supplier with agreed prices (Accept price changes unticked). A supplier
    -- new in this file is made with Accept price changes ticked, so it has none yet: its words say to
    -- import it first, then untick the box, then import the terms. An empty cell leaves the pack as it is.
    if nullif(btrim(coalesce(p_data ->> 'allowed_diff_pct', '')), '') is not null then
      if (case when btrim(p_data ->> 'allowed_diff_pct') !~ '^[0-9]+(\.[0-9]+)?$' then true
               else btrim(p_data ->> 'allowed_diff_pct')::numeric > 100 end) then
        return jsonb_build_object('action', 'problem', 'problem', 'Allowed difference must be a number from 0 to 100.');
      end if;
    end if;
    if nullif(btrim(coalesce(p_data ->> 'agreed_until', '')), '') is not null then
      if btrim(p_data ->> 'agreed_until') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        return jsonb_build_object('action', 'problem', 'problem', 'Agreed until must be a date, such as 2027-03-31.');
      end if;
      begin
        perform btrim(p_data ->> 'agreed_until')::date;
      exception when others then
        return jsonb_build_object('action', 'problem', 'problem', 'Agreed until is not a real date. Check the day and the month.');
      end;
    end if;
    if (nullif(btrim(coalesce(p_data ->> 'agreed_until', '')), '') is not null
        or nullif(btrim(coalesce(p_data ->> 'allowed_diff_pct', '')), '') is not null)
       and not coalesce((select not m.accepts_price_changes from stock_co_suppliers m where m.id = v_sup), false) then
      if v_sup is null then
        return jsonb_build_object('action', 'problem', 'problem',
          left(btrim(p_data ->> 'supplier'), 80) || ' is new in this file, so it has no agreed prices yet. Import the file with Agreed until and Allowed difference empty first. Then untick Accept price changes on the supplier and import the terms.');
      end if;
      return jsonb_build_object('action', 'problem', 'problem',
        left(btrim(p_data ->> 'supplier'), 80) || ' accepts price changes, so it has no agreed prices. Untick Accept price changes on the supplier first, or leave Agreed until and Allowed difference empty.');
    end if;
$q$;
  v_act_old constant text := $q$      case when (p_data ->> 'pack_price')::numeric is distinct from v_x.pack_price then 'change' else 'same' end);
$q$;
  v_act_new constant text := $q$      case when (p_data ->> 'pack_price')::numeric is distinct from v_x.pack_price then 'change'
           -- 20270128b: new agreed price terms on the pack are a change too
           when case when nullif(btrim(coalesce(p_data ->> 'agreed_until', '')), '') is null then false
                     else btrim(p_data ->> 'agreed_until')::date is distinct from v_x.agreed_until end then 'change'
           when case when nullif(btrim(coalesce(p_data ->> 'allowed_diff_pct', '')), '') is null then false
                     else btrim(p_data ->> 'allowed_diff_pct')::numeric is distinct from v_x.allowed_diff_pct end then 'change'
           else 'same' end);
$q$;
  v_decl_old constant text := $q$  v_si stock_co_supplier_items;
$q$;
  v_decl_new constant text := $q$  v_si stock_co_supplier_items;
  v_agreed integer := 0;
$q$;
  v_si_old constant text := $q$        elsif r.action = 'change' then
          perform public.stock_co__price_apply(v_j.org_id, jsonb_build_array(jsonb_build_object('supplier_item_id', v_id, 'item_id', v_item,
                    'location_id', null, 'after', round((d ->> 'pack_price')::numeric, 4))));
        end if;
$q$;
  v_si_new constant text := $q$        elsif r.action = 'change' then
          perform public.stock_co__price_apply(v_j.org_id, jsonb_build_array(jsonb_build_object('supplier_item_id', v_id, 'item_id', v_item,
                    'location_id', null, 'after', round((d ->> 'pack_price')::numeric, 4))));
        end if;
        -- 20270128b: Agreed until and Allowed difference % from the file, on the company pack (the check lets them
        -- through for a supplier with agreed prices only). An empty cell leaves the pack's value as it is.
        if nullif(btrim(coalesce(d ->> 'agreed_until', '')), '') is not null
           or nullif(btrim(coalesce(d ->> 'allowed_diff_pct', '')), '') is not null then
          select * into v_si from stock_co_supplier_items si where si.id = v_id for update;
          update stock_co_supplier_items si
             set agreed_until = coalesce(nullif(btrim(coalesce(d ->> 'agreed_until', '')), '')::date, si.agreed_until),
                 allowed_diff_pct = coalesce(nullif(btrim(coalesce(d ->> 'allowed_diff_pct', '')), '')::numeric, si.allowed_diff_pct),
                 row_version = si.row_version + 1, updated_at = now()
           where si.id = v_id
             and (si.agreed_until, si.allowed_diff_pct) is distinct from
                 (coalesce(nullif(btrim(coalesce(d ->> 'agreed_until', '')), '')::date, si.agreed_until),
                  coalesce(nullif(btrim(coalesce(d ->> 'allowed_diff_pct', '')), '')::numeric, si.allowed_diff_pct));
          if found then
            perform public.stock_co__log_diff(v_j.org_id, null, 'supplier_item', v_id,
                      jsonb_build_object('agreed_until', v_si.agreed_until, 'allowed_diff_pct', v_si.allowed_diff_pct),
                      (select jsonb_build_object('agreed_until', si.agreed_until, 'allowed_diff_pct', si.allowed_diff_pct)
                         from stock_co_supplier_items si where si.id = v_id), 'import');
          end if;
          v_agreed := v_agreed + 1;
        end if;
$q$;
  v_end_old constant text := $q$  -- the site writes of this step, once per site: ticks, then suppliers, then items
$q$;
  v_end_new constant text := $q$  -- 20270128b: how many supplier price rows of this step carried agreed price terms, on the import job
  -- (counts.agreed_terms). The first step always writes it, so the screen can tell the terms were read.
  if coalesce(p_after, 0) = 0 or v_agreed > 0 then
    update stock_co_import_jobs j
       set counts = coalesce(j.counts, '{}'::jsonb)
                    || jsonb_build_object('agreed_terms', coalesce((j.counts ->> 'agreed_terms')::integer, 0) + v_agreed),
           row_version = j.row_version + 1, updated_at = now()
     where j.id = p_job;
  end if;
  -- the site writes of this step, once per site: ticks, then suppliers, then items
$q$;
  v_def text;
  n1 integer; n2 integer; n3 integer;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure);
  if position('Allowed difference must be a number from 0 to 100.' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_ck_old, ''))) / length(v_ck_old);
    n2 := (length(v_def) - length(replace(v_def, v_act_old, ''))) / length(v_act_old);
    if n1 <> 1 or n2 <> 1 then
      raise exception 'stock_co__import_check_row holds the pieces % and % times, 1 and 1 were expected. Nothing was changed.', n1, n2;
    end if;
    execute replace(replace(v_def, v_ck_old, v_ck_new), v_act_old, v_act_new);
  end if;

  v_def := pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure);
  if position('v_agreed integer := 0;' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_decl_old, ''))) / length(v_decl_old);
    n2 := (length(v_def) - length(replace(v_def, v_si_old, ''))) / length(v_si_old);
    n3 := (length(v_def) - length(replace(v_def, v_end_old, ''))) / length(v_end_old);
    if n1 <> 1 or n2 <> 1 or n3 <> 1 then
      raise exception 'stock_co__import_apply holds the pieces % % % times, 1 each was expected. Nothing was changed.', n1, n2, n3;
    end if;
    execute replace(replace(replace(v_def, v_decl_old, v_decl_new), v_si_old, v_si_new), v_end_old, v_end_new);
  end if;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: check_knows_terms true, apply_writes_terms true, still_owner_only true
select
  position('Allowed difference must be a number from 0 to 100.' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as check_knows_terms,
  position('agreed_terms' in pg_get_functiondef('public.stock_co__import_apply(uuid,integer)'::regprocedure)) > 0 as apply_writes_terms,
  not has_function_privilege('authenticated', 'public.stock_co__import_apply(uuid,integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.stock_co__import_check_row(uuid,text,jsonb)', 'execute') as still_owner_only;
