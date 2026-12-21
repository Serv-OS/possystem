-- 20270208a_OPS_day_sums_item_discounts.sql  (5.12.335, Ops project)
--
-- 21 Dec 2026 (Peter: "yes fix the long range one too"). The Business summary over a long date
-- range, Food hall rent and the AI agents read the database's day totals (report_day_sums). Those
-- took Net sales as the subtotal less the CHECK discounts. The subtotal is price x qty BEFORE item
-- discounts (checked on every live check that has one), and an item discount (Staff Drinks 100%
-- on one latte) lives on its line, so it was never taken off: about 430.00 a month of sales too
-- many across the Coffee Boy sites. The browser reports already take it off
-- (src/lib/discountLines.js, salesBreakdown.js); this makes the database agree.
--
-- THE RULE (the same as discountLines.js itemDiscountMoney, which uses the till's own maths):
--   each live line with an item discount: base = price x qty (qty 0 or missing = 1);
--   percent: base x value / 100; otherwise: the smaller of base and value; never below 0; not
--   rounded per line (the till works unrounded: 50% of 18.99 is 9.495), like a check discount's
--   stored amount. Voided lines, gift cards sold and noDiscount lines take none.
--
-- WHAT CHANGES (each patched from its LIVE text, pg_get_functiondef):
--   1. public._rds_item_disc(items): the rule above (new).
--   2. report_day_sums: reads c.items and adds the item discounts to each check's discounts, so
--      discounts and net_sales are after item discounts.
--   3. sales_day_sums_check (the nightly self check): adds the same item discounts to its own side,
--      so the two sides still agree.
-- Nothing is stored, so no rebuild is needed. If an anchor is not found exactly once nothing is
-- changed (the whole file stops). Safe to run twice.

begin;

create or replace function public._rds_item_disc(p_items jsonb)
 returns numeric
 language sql
 immutable parallel safe
as $function$
  select case
           when jsonb_typeof(p_items) is distinct from 'array'
             or not (p_items @? '$[*].discount ? (@.type() == "object")') then 0
           else coalesce((
             select sum(greatest(0, case when l -> 'discount' ->> 'type' = 'percent'
                                         then b.base * public._rds_num(l -> 'discount' -> 'value') / 100
                                         else least(b.base, public._rds_num(l -> 'discount' -> 'value')) end))
               from jsonb_array_elements(p_items) as l
              cross join lateral (select public._rds_num(l -> 'price')
                                         * coalesce(nullif(public._rds_num(l -> 'qty'), 0), 1) as base) as b
              where jsonb_typeof(l) = 'object'
                and jsonb_typeof(l -> 'discount') = 'object'
                -- a truthy voided flag, as JavaScript reads it (inline: report_day_sums runs as the
                -- signed in login, which may not call the stock helpers)
                and not (case jsonb_typeof(l -> 'voided')
                           when 'boolean' then (l ->> 'voided')::boolean
                           when 'number'  then (l ->> 'voided')::numeric <> 0
                           when 'string'  then (l ->> 'voided') <> ''
                           when 'object'  then true
                           when 'array'   then true
                           else false end)
                and coalesce(l ->> 'status', '') <> 'voided'
                and coalesce(l ->> 'kind', '') <> 'gift_card_sale'
                and (l -> 'noDiscount') is distinct from 'true'::jsonb), 0)
         end;
$function$;

revoke all on function public._rds_item_disc(jsonb) from public, anon;
grant execute on function public._rds_item_disc(jsonb) to authenticated, service_role;

-- The day totals run as the signed in login: prove that login can work out item discounts before
-- anything is kept (a refusal here stops the whole file).
do $$
begin
  execute 'set local role authenticated';
  perform public._rds_item_disc('[{"price":2,"qty":1,"voided":false,"discount":{"type":"percent","value":50}}]'::jsonb);
  execute 'reset role';
end $$;

do $$
declare
  v_def text;
  v_n   integer;
  -- report_day_sums
  a_old constant text := 'select c.closed_at, c.discounts, c.refunds,';
  a_new constant text := 'select c.closed_at, c.discounts, c.items, c.refunds,';
  b_old constant text := 'from jsonb_array_elements(q.discounts) as d) end as disc,';
  b_new constant text := 'from jsonb_array_elements(q.discounts) as d) end + public._rds_item_disc(q.items) as disc,';
  -- sales_day_sums_check
  c_old constant text := '  v_f1 numeric; v_f2 numeric;';
  c_new constant text := '  v_f1 numeric; v_f2 numeric;' || chr(10) || '  v_i_disc   numeric;';
  d_old constant text := '  v_g1 := round(v_s_gross + v_v_sub, 2);';
  d_new constant text := '  -- 20270208a: item discounts (on the lines) of every check that day, as report_day_sums adds them' || chr(10)
                      || '  select coalesce(sum(public._rds_item_disc(c.items)), 0) into v_i_disc' || chr(10)
                      || '    from closed_checks c' || chr(10)
                      || '   where c.location_id = p_location::text and c.closed_at >= v_lo and c.closed_at < v_hi' || chr(10)
                      || '     and not public._sales_is_demo(c.id);' || chr(10) || chr(10)
                      || '  v_g1 := round(v_s_gross + v_v_sub, 2);';
  e_old constant text := 'v_d1 := round(v_s_disc + v_v_disc, 2);';
  -- round to 6 places first: the stored side is a sum of shares (a hair under a half penny can
  -- otherwise round a penny below the report's exact figure)
  e_new constant text := 'v_d1 := round(round(v_s_disc + v_v_disc + v_i_disc, 6), 2);';
begin
  -- report_day_sums
  v_def := pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure);
  if position('_rds_item_disc(q.items)' in v_def) > 0 then
    raise notice 'report_day_sums already reads item discounts';
  else
    v_n := (length(v_def) - length(replace(v_def, a_old, ''))) / length(a_old);
    if v_n <> 1 then raise exception 'report_day_sums: % copies of the items anchor, expected 1: nothing changed', v_n; end if;
    v_n := (length(v_def) - length(replace(v_def, b_old, ''))) / length(b_old);
    if v_n <> 1 then raise exception 'report_day_sums: % copies of the discount anchor, expected 1: nothing changed', v_n; end if;
    execute replace(replace(v_def, a_old, a_new), b_old, b_new);
    raise notice 'report_day_sums patched';
  end if;

  -- sales_day_sums_check
  v_def := pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure);
  if position('v_i_disc' in v_def) > 0 then
    raise notice 'sales_day_sums_check already reads item discounts';
  else
    foreach v_n in array array[
        (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old),
        (length(v_def) - length(replace(v_def, d_old, ''))) / length(d_old),
        (length(v_def) - length(replace(v_def, e_old, ''))) / length(e_old)] loop
      if v_n <> 1 then raise exception 'sales_day_sums_check: an anchor found % times, expected 1: nothing changed', v_n; end if;
    end loop;
    execute replace(replace(replace(v_def, c_old, c_new), d_old, d_new), e_old, e_new);
    raise notice 'sales_day_sums_check patched';
  end if;
end $$;

commit;

-- Checks (each should say true)
select 'item discount rule: 50% of 2 x 3.00 = 3.00, 100% of 3.70 = 3.70, voided line none' as check_name,
       public._rds_item_disc('[{"price":3,"qty":2,"discount":{"type":"percent","value":50}},
                               {"price":3.7,"qty":1,"discount":{"type":"percent","value":100}},
                               {"price":9,"qty":1,"voided":true,"discount":{"type":"percent","value":50}}]'::jsonb) = 6.70 as ok
union all
select 'report_day_sums reads item discounts',
       position('_rds_item_disc(q.items)' in pg_get_functiondef('public.report_day_sums(text[],date,date,jsonb)'::regprocedure)) > 0
union all
select 'the nightly self check reads them too',
       position('v_i_disc' in pg_get_functiondef('public.sales_day_sums_check(uuid,date)'::regprocedure)) > 0;
