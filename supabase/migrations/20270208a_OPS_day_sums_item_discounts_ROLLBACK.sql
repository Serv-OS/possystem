-- 20270208a_OPS_day_sums_item_discounts_ROLLBACK.sql: day totals without item discounts again
-- (puts back the live text of report_day_sums and sales_day_sums_check, then drops the helper).
-- Safe to run twice.

begin;

do $$
declare
  v_def text;
  d_new constant text := '  -- 20270208a: item discounts (on the lines) of every check that day, as report_day_sums adds them' || chr(10)
                      || '  select coalesce(sum(public._rds_item_disc(c.items)), 0) into v_i_disc' || chr(10)
                      || '    from closed_checks c' || chr(10)
                      || '   where c.location_id = p_location::text and c.closed_at >= v_lo and c.closed_at < v_hi' || chr(10)
                      || '     and not public._sales_is_demo(c.id);' || chr(10) || chr(10);
begin
  v_def := pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure);
  if position('_rds_item_disc(q.items)' in v_def) > 0 then
    execute replace(replace(v_def,
      'select c.closed_at, c.discounts, c.items, c.refunds,', 'select c.closed_at, c.discounts, c.refunds,'),
      ' end + public._rds_item_disc(q.items) as disc,', ' end as disc,');
    raise notice 'report_day_sums put back';
  end if;

  v_def := pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure);
  if position('v_i_disc' in v_def) > 0 then
    execute replace(replace(replace(v_def,
      chr(10) || '  v_i_disc   numeric;', ''),
      d_new, ''),
      'v_d1 := round(round(v_s_disc + v_v_disc + v_i_disc, 6), 2);', 'v_d1 := round(v_s_disc + v_v_disc, 2);');
    raise notice 'sales_day_sums_check put back';
  end if;
end $$;

-- Never drop the helper while anything still calls it (an edited text the swaps missed).
do $$
begin
  if position('_rds_item_disc' in pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure)) > 0
     or position('_rds_item_disc' in pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure)) > 0 then
    raise exception 'a day total function still calls _rds_item_disc: nothing changed';
  end if;
end $$;

drop function if exists public._rds_item_disc(jsonb);

commit;

select 'item discounts gone from the day totals' as check_name,
       position('_rds_item_disc' in pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure)) = 0
   and position('v_i_disc' in pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure)) = 0 as ok;
