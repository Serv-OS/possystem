-- 20270207a_OPS_discount_zero_amount_ROLLBACK.sql: puts the old discount rule back in the three
-- day total functions (swaps the new expression for the old one, from the LIVE text), then
-- rebuilds the same venue days. Safe to run twice.

begin;

do $$
declare
  v_new_re constant text := $p$\(case when jsonb_typeof\(d -> 'amount'\) = 'number' or \(jsonb_typeof\(d -> 'amount'\) = 'string' and btrim\(d ->> 'amount'\) <> ''\) then greatest\(0, public\._rds_num\(d -> 'amount'\)\) when d ->> 'type' = 'percent' then 0 else greatest\(0, public\._rds_num\(d -> 'value'\)\) end\)$p$;
  v_old    constant text := $r$coalesce(nullif(public._rds_num(d -> 'amount'), 0), nullif(public._rds_num(d -> 'value'), 0), 0)$r$;
  f      record;
  v_def  text;
  v_n    integer;
begin
  for f in select * from (values
      ('public.report_day_sums(text[],date,date,jsonb)', 1),
      ('public.sales_day_sums_check(uuid,date)', 1),
      ('public.sales_day_sums_rebuild(uuid,date,date)', 2)) as t(sig, want)
  loop
    v_def := pg_get_functiondef(f.sig::regprocedure);
    select count(*) into v_n from regexp_matches(v_def, v_new_re, 'g');
    if v_n = 0 then
      raise notice '% already has the old rule', f.sig;
      continue;
    end if;
    if v_n <> f.want then
      raise exception '% has % copies of the new rule, expected %: nothing changed', f.sig, v_n, f.want;
    end if;
    execute regexp_replace(v_def, v_new_re, v_old, 'g');
    raise notice '% put back (% swaps)', f.sig, v_n;
  end loop;
end $$;

do $$
declare r record;
begin
  for r in
    select c.location_id::uuid as loc, min((c.closed_at at time zone 'UTC')::date) - 1 as d_from,
           max((c.closed_at at time zone 'UTC')::date) + 1 as d_to
      from public.closed_checks c
     cross join lateral jsonb_array_elements(case when jsonb_typeof(c.discounts) = 'array' then c.discounts else '[]'::jsonb end) as d
     where c.location_id ~ '^[0-9a-f-]{36}$'
       and exists (select 1 from public.locations l where l.id::text = c.location_id)
       and public._rds_num(d -> 'value') <> 0
       and ((jsonb_typeof(d -> 'amount') = 'number' and public._rds_num(d -> 'amount') = 0)
            or (d ->> 'type' = 'percent' and jsonb_typeof(d -> 'amount') is distinct from 'number'
                and not (jsonb_typeof(d -> 'amount') = 'string' and btrim(d ->> 'amount') <> '')))
     group by c.location_id, (c.closed_at at time zone 'UTC')::date
  loop
    perform public.sales_day_sums_rebuild(r.loc, r.d_from, r.d_to);
  end loop;
end $$;

commit;

select 'old rule back' as check_name,
       position('nullif(public._rds_num(d -> ''value''), 0)' in pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure)) > 0 as ok;
