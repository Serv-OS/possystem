-- 20270207a_OPS_discount_zero_amount.sql  (5.12.334, Ops project)
--
-- 21 Dec 2026, check R74801: a 50% check discount that took off nothing (the latte was already
-- free) is saved as { type: 'percent', value: 50, amount: 0 }. The day totals read a discount as
-- coalesce(nullif(amount, 0), nullif(value, 0), 0), so an amount of 0 fell through to the RATE
-- and 50% was added as 50.00 of discount. The Back Office screens had the same fault (fixed in
-- src/lib/discountLines.js); this is the database's copy of the rule.
--
-- THE RULE (the same as src/lib/discountLines.js discountMoney):
--   a saved amount counts, 0 included; with no amount a fixed discount's value is money and a
--   percent discount is a rate, never money (0).
--
-- HOW: each function is patched from its LIVE text (pg_get_functiondef), swapping only that one
-- expression. Expected swaps: report_day_sums 1, sales_day_sums_check 1, sales_day_sums_rebuild 2.
-- If a count differs nothing is changed (the whole file stops). Grants and owners are kept
-- (CREATE OR REPLACE). Then the stored item totals are rebuilt for the few days whose discounts
-- read differently under the new rule. Safe to run twice (a second run finds nothing to swap
-- and rebuilds the same days again).

begin;

do $$
declare
  v_old  constant text := $p$coalesce\(nullif\(public\._rds_num\(d -> 'amount'\), 0\),\s*nullif\(public\._rds_num\(d -> 'value'\), 0\), 0\)$p$;
  v_new  constant text := $r$(case when jsonb_typeof(d -> 'amount') = 'number' or (jsonb_typeof(d -> 'amount') = 'string' and btrim(d ->> 'amount') <> '') then greatest(0, public._rds_num(d -> 'amount')) when d ->> 'type' = 'percent' then 0 else greatest(0, public._rds_num(d -> 'value')) end)$r$;
  v_mark constant text := 'when d ->> ''type'' = ''percent'' then 0 else greatest(0, public._rds_num(d -> ''value''))';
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
    select count(*) into v_n from regexp_matches(v_def, v_old, 'g');
    if v_n = 0 and position(v_mark in v_def) > 0 then
      raise notice '% already has the new rule', f.sig;
      continue;
    end if;
    if v_n <> f.want then
      raise exception '% has % copies of the old rule, expected %: nothing changed', f.sig, v_n, f.want;
    end if;
    execute regexp_replace(v_def, v_old, v_new, 'g');
    raise notice '% patched (% swaps)', f.sig, v_n;
  end loop;
end $$;

-- Rebuild the stored item totals for each venue day that holds a discount the new rule reads
-- differently (an amount of 0 with a rate, or a percent with no amount). A day either side, so a
-- venue's own business day is always covered.
do $$
declare
  r record;
  v_done integer := 0;
begin
  for r in
    select c.location_id::uuid as loc, min((c.closed_at at time zone 'UTC')::date) - 1 as d_from,
           max((c.closed_at at time zone 'UTC')::date) + 1 as d_to
      from public.closed_checks c
     cross join lateral jsonb_array_elements(case when jsonb_typeof(c.discounts) = 'array' then c.discounts else '[]'::jsonb end) as d
     where c.location_id ~ '^[0-9a-f-]{36}$'
       and exists (select 1 from public.locations l where l.id::text = c.location_id)
       and public._rds_num(d -> 'value') <> 0
       and (
         (jsonb_typeof(d -> 'amount') = 'number' and public._rds_num(d -> 'amount') = 0)
         or (d ->> 'type' = 'percent' and jsonb_typeof(d -> 'amount') is distinct from 'number'
             and not (jsonb_typeof(d -> 'amount') = 'string' and btrim(d ->> 'amount') <> ''))
       )
     group by c.location_id, (c.closed_at at time zone 'UTC')::date
  loop
    perform public.sales_day_sums_rebuild(r.loc, r.d_from, r.d_to);
    v_done := v_done + 1;
  end loop;
  raise notice 'rebuilt % venue days', v_done;
end $$;

commit;

-- Checks (each should say true)
select 'report_day_sums has the new rule' as check_name,
       position('when d ->> ''type'' = ''percent'' then 0' in pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure)) > 0 as ok
union all
select 'sales_day_sums_check has the new rule',
       position('when d ->> ''type'' = ''percent'' then 0' in pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure)) > 0
union all
select 'sales_day_sums_rebuild has the new rule',
       position('when d ->> ''type'' = ''percent'' then 0' in pg_get_functiondef('public.sales_day_sums_rebuild(uuid,date,date)'::regprocedure)) > 0
union all
select 'no old rule left anywhere',
       not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.prokind = 'f'
                      and pg_get_functiondef(p.oid) ~ $p$nullif\(public\._rds_num\(d -> 'amount'\), 0\),\s*nullif\(public\._rds_num\(d -> 'value'\), 0\)$p$);
