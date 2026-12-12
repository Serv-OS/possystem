-- 20270119a_OPS_stock_par_by_day_save.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes five functions and no table.           #
-- #  Safe to run twice, safe during service.                                 #
-- ############################################################################
--
-- WHY (Mozz - Sandy, 11 Dec 2026): a stock item has a par for each day of the week (and days of
-- cover) in the design and on the screen, and the columns are there (stock_co_item_sites
-- par_by_weekday, cover_days), but the save was refused ("The field par_by_weekday cannot be
-- changed here yet"), the item page never got the saved values back, and the two par reports
-- looked for the day under the keys mon..sun while the screen and the Order pad use 0..6.
--
-- WHAT THIS FILE DOES
--   stock_co__allowed       an item's site facts may carry par_by_weekday (days 0 Sunday to 6
--                           Saturday, each a number 0 or more) and cover_days (0 or more).
--   stock_save_item_site    writes both to the item's link at the site, in the change log like
--                           every other site fact. A key left out keeps its value. Null, or no
--                           days at all, clears it. Days of cover over 60 is refused.
--   stock_item_detail       each site row also carries par_by_weekday and cover_days.
--   stock_report_par        the par for today is read under the day number (0..6); a par saved
--   stock_rp__league_rows   under mon..sun is still read.
--
-- Each function is read as it is on the database, pieces of its text are swapped, and it is put
-- back. When a piece is not found exactly once nothing is changed and the file says which.
-- ROLLBACK: 20270119a_OPS_stock_par_by_day_save_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_co_item_sites' and column_name = 'par_by_weekday') then
    raise exception 'stock_co_item_sites has no par_by_weekday column. Nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_def text;
  v_new text;
  n integer;
  a text;
  b text;
begin
  -- stock_co__allowed
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  if position($q$"par_by_weekday":"object:par_by_weekday"$q$ in v_def) = 0 then
    v_new := v_def;
    a := $q$"paused_from":"date","paused_until":"date"}'::jsonb$q$;
    b := $q$"paused_from":"date","paused_until":"date","par_by_weekday":"object:par_by_weekday","cover_days":"nonneg"}'::jsonb$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_co__allowed: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$    when 'pack' then $q$;
    b := $q$    when 'par_by_weekday' then '{"0":"nonneg","1":"nonneg","2":"nonneg","3":"nonneg","4":"nonneg","5":"nonneg","6":"nonneg"}'::jsonb
    when 'pack' then $q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_co__allowed: piece 2 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_save_item_site
  v_def := pg_get_functiondef('public.stock_save_item_site(uuid,uuid,jsonb,integer,text)'::regprocedure);
  if position($q$'par_by_weekday', v_link.par_by_weekday$q$ in v_def) = 0 then
    v_new := v_def;
    a := $q$'paused', v_link.paused, 'paused_from', v_link.paused_from, 'paused_until', v_link.paused_until);$q$;
    b := $q$'paused', v_link.paused, 'paused_from', v_link.paused_from, 'paused_until', v_link.paused_until,
                                 'par_by_weekday', v_link.par_by_weekday, 'cover_days', v_link.cover_days);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$  -- counted here, stop ordering and the pause: the link, then the writer at this site when the site rows follow
$q$;
    b := $q$  -- 5.12.290: par by day of the week (keys 0 Sunday to 6 Saturday, base units) and days of cover: site facts on the link.
  -- A key left out keeps its value; null, or an empty set of days, clears it.
  if v_d ? 'cover_days' and (v_d ->> 'cover_days')::numeric > 60 then
    raise exception 'Days of cover is a number from 1 to 60, or empty.' using errcode = '22023';
  end if;
  -- counted here, stop ordering and the pause: the link, then the writer at this site when the site rows follow
$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 2 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$         stop_ordering_at = v_stop, paused = v_paused, paused_from = v_pf, paused_until = v_pu,$q$;
    b := $q$         stop_ordering_at = v_stop, paused = v_paused, paused_from = v_pf, paused_until = v_pu,
         par_by_weekday = case when not (v_d ? 'par_by_weekday') then s.par_by_weekday
                               when jsonb_typeof(v_d -> 'par_by_weekday') = 'object' then nullif(jsonb_strip_nulls(v_d -> 'par_by_weekday'), '{}'::jsonb)
                               else null end,
         cover_days = case when not (v_d ? 'cover_days') then s.cover_days else nullif((v_d ->> 'cover_days')::numeric, 0) end,$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 3 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$'paused', v_paused, 'paused_from', v_pf, 'paused_until', v_pu);$q$;
    b := $q$'paused', v_paused, 'paused_from', v_pf, 'paused_until', v_pu)
             || (select jsonb_build_object('par_by_weekday', s.par_by_weekday, 'cover_days', s.cover_days)
                   from stock_co_item_sites s where s.item_id = v_id and s.location_id = p_location);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 4 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$'queued', '[]'::jsonb);$q$;
    b := $q$'par_by_weekday', v_after -> 'par_by_weekday', 'cover_days', v_after -> 'cover_days',
                            'queued', '[]'::jsonb);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 5 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_item_detail
  v_def := pg_get_functiondef('public.stock_item_detail(uuid)'::regprocedure);
  if position($q$'par_by_weekday', s.par_by_weekday$q$ in v_def) = 0 then
    v_new := v_def;
    a := $q$'min_level', pl.min_level,$q$;
    b := $q$'min_level', pl.min_level, 'par_by_weekday', s.par_by_weekday, 'cover_days', s.cover_days,$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_item_detail: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_report_par
  v_def := pg_get_functiondef('public.stock_report_par(uuid,uuid[],date,date,jsonb,jsonb,integer)'::regprocedure);
  if position($q$extract(dow from public.stock_co__today(i.location_id))$q$ in v_def) = 0 then
    v_new := v_def;
    a := $q$cs.par_by_weekday ->> lower(to_char(public.stock_co__today(i.location_id), 'dy'))$q$;
    b := $q$coalesce(cs.par_by_weekday ->> extract(dow from public.stock_co__today(i.location_id))::integer::text, cs.par_by_weekday ->> lower(to_char(public.stock_co__today(i.location_id), 'dy')))$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_report_par: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_rp__league_rows
  v_def := pg_get_functiondef('public.stock_rp__league_rows(jsonb)'::regprocedure);
  if position($q$extract(dow from public.stock_co__today(f.loc))$q$ in v_def) = 0 then
    v_new := v_def;
    a := $q$cs.par_by_weekday ->> lower(to_char(public.stock_co__today(f.loc), 'dy'))$q$;
    b := $q$coalesce(cs.par_by_weekday ->> extract(dow from public.stock_co__today(f.loc))::integer::text, cs.par_by_weekday ->> lower(to_char(public.stock_co__today(f.loc), 'dy')))$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_rp__league_rows: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

end
$patch$;

notify pgrst, 'reload schema';

-- the check: all five functions carry the change
select (position('"par_by_weekday":"object:par_by_weekday"' in pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure)) > 0) as allowed_ok,
       (position('v_link.par_by_weekday' in pg_get_functiondef('public.stock_save_item_site(uuid,uuid,jsonb,integer,text)'::regprocedure)) > 0) as save_ok,
       (position('s.par_by_weekday, ''cover_days'', s.cover_days,' in pg_get_functiondef('public.stock_item_detail(uuid)'::regprocedure)) > 0) as detail_ok,
       (position('extract(dow from public.stock_co__today(i.location_id))' in pg_get_functiondef('public.stock_report_par(uuid,uuid[],date,date,jsonb,jsonb,integer)'::regprocedure)) > 0) as par_report_ok,
       (position('extract(dow from public.stock_co__today(f.loc))' in pg_get_functiondef('public.stock_rp__league_rows(jsonb)'::regprocedure)) > 0) as league_ok;
