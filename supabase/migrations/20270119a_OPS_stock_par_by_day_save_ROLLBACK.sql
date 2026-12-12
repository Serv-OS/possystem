-- ROLLBACK of 20270119a_OPS_stock_par_by_day_save.sql: the five functions back to before.
-- OPS DB ONLY. A par by day or days of cover already saved stays in its column (the Order pad
-- reads it as before); after this it cannot be changed from the item page again. Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

do $unpatch$
declare
  v_def text;
  v_new text;
  n integer;
  a text;
  b text;
begin
  -- stock_co__allowed
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  if position($q$"par_by_weekday":"object:par_by_weekday"$q$ in v_def) > 0 then
    v_new := v_def;
    a := $q$    when 'par_by_weekday' then '{"0":"nonneg","1":"nonneg","2":"nonneg","3":"nonneg","4":"nonneg","5":"nonneg","6":"nonneg"}'::jsonb
    when 'pack' then $q$;
    b := $q$    when 'pack' then $q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_co__allowed: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$"paused_from":"date","paused_until":"date","par_by_weekday":"object:par_by_weekday","cover_days":"nonneg"}'::jsonb$q$;
    b := $q$"paused_from":"date","paused_until":"date"}'::jsonb$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_co__allowed: piece 2 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_save_item_site
  v_def := pg_get_functiondef('public.stock_save_item_site(uuid,uuid,jsonb,integer,text)'::regprocedure);
  if position($q$'par_by_weekday', v_link.par_by_weekday$q$ in v_def) > 0 then
    v_new := v_def;
    a := $q$'par_by_weekday', v_after -> 'par_by_weekday', 'cover_days', v_after -> 'cover_days',
                            'queued', '[]'::jsonb);$q$;
    b := $q$'queued', '[]'::jsonb);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$'paused', v_paused, 'paused_from', v_pf, 'paused_until', v_pu)
             || (select jsonb_build_object('par_by_weekday', s.par_by_weekday, 'cover_days', s.cover_days)
                   from stock_co_item_sites s where s.item_id = v_id and s.location_id = p_location);$q$;
    b := $q$'paused', v_paused, 'paused_from', v_pf, 'paused_until', v_pu);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 2 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$         stop_ordering_at = v_stop, paused = v_paused, paused_from = v_pf, paused_until = v_pu,
         par_by_weekday = case when not (v_d ? 'par_by_weekday') then s.par_by_weekday
                               when jsonb_typeof(v_d -> 'par_by_weekday') = 'object' then nullif(jsonb_strip_nulls(v_d -> 'par_by_weekday'), '{}'::jsonb)
                               else null end,
         cover_days = case when not (v_d ? 'cover_days') then s.cover_days else nullif((v_d ->> 'cover_days')::numeric, 0) end,$q$;
    b := $q$         stop_ordering_at = v_stop, paused = v_paused, paused_from = v_pf, paused_until = v_pu,$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 3 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$  -- 5.12.290: par by day of the week (keys 0 Sunday to 6 Saturday, base units) and days of cover: site facts on the link.
  -- A key left out keeps its value; null, or an empty set of days, clears it.
  if v_d ? 'cover_days' and (v_d ->> 'cover_days')::numeric > 60 then
    raise exception 'Days of cover is a number from 1 to 60, or empty.' using errcode = '22023';
  end if;
  -- counted here, stop ordering and the pause: the link, then the writer at this site when the site rows follow
$q$;
    b := $q$  -- counted here, stop ordering and the pause: the link, then the writer at this site when the site rows follow
$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 4 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    a := $q$'paused', v_link.paused, 'paused_from', v_link.paused_from, 'paused_until', v_link.paused_until,
                                 'par_by_weekday', v_link.par_by_weekday, 'cover_days', v_link.cover_days);$q$;
    b := $q$'paused', v_link.paused, 'paused_from', v_link.paused_from, 'paused_until', v_link.paused_until);$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_save_item_site: piece 5 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_item_detail
  v_def := pg_get_functiondef('public.stock_item_detail(uuid)'::regprocedure);
  if position($q$'par_by_weekday', s.par_by_weekday$q$ in v_def) > 0 then
    v_new := v_def;
    a := $q$'min_level', pl.min_level, 'par_by_weekday', s.par_by_weekday, 'cover_days', s.cover_days,$q$;
    b := $q$'min_level', pl.min_level,$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_item_detail: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_report_par
  v_def := pg_get_functiondef('public.stock_report_par(uuid,uuid[],date,date,jsonb,jsonb,integer)'::regprocedure);
  if position($q$extract(dow from public.stock_co__today(i.location_id))$q$ in v_def) > 0 then
    v_new := v_def;
    a := $q$coalesce(cs.par_by_weekday ->> extract(dow from public.stock_co__today(i.location_id))::integer::text, cs.par_by_weekday ->> lower(to_char(public.stock_co__today(i.location_id), 'dy')))$q$;
    b := $q$cs.par_by_weekday ->> lower(to_char(public.stock_co__today(i.location_id), 'dy'))$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_report_par: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

  -- stock_rp__league_rows
  v_def := pg_get_functiondef('public.stock_rp__league_rows(jsonb)'::regprocedure);
  if position($q$extract(dow from public.stock_co__today(f.loc))$q$ in v_def) > 0 then
    v_new := v_def;
    a := $q$coalesce(cs.par_by_weekday ->> extract(dow from public.stock_co__today(f.loc))::integer::text, cs.par_by_weekday ->> lower(to_char(public.stock_co__today(f.loc), 'dy')))$q$;
    b := $q$cs.par_by_weekday ->> lower(to_char(public.stock_co__today(f.loc), 'dy'))$q$;
    n := (length(v_new) - length(replace(v_new, a, ''))) / length(a);
    if n <> 1 then raise exception 'stock_rp__league_rows: piece 1 was found % times, 1 was expected. Nothing was changed.', n; end if;
    v_new := replace(v_new, a, b);
    execute v_new;
  end if;

end
$unpatch$;

notify pgrst, 'reload schema';
