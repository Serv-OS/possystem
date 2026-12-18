-- 20270205a_OPS_delivery_app_source.sql   OPS database. Safe to run twice. ASCII only.
-- Stage 1 of the UrbanPiper work: "this is a delivery app order" becomes a neutral idea.
-- From now on a delivery app order (Deliveroo, Uber Eats, Just Eat, DoorDash, Grubhub) may carry
-- source 'delivery_app' (customer.provider names the pipe, customer.channel the platform). The old
-- source 'hubrise' keeps working exactly as before, for history and while both pipes run.
--  1. closed_checks_source_check also allows 'delivery_app' (still NOT VALID, as live). The list is
--     read from the live constraint, so nothing else in it changes.
--  2. Four functions treat 'delivery_app' exactly like 'hubrise'. Each body is the LIVE text of
--     17 Dec 2026 with one line changed (the md5 of the live text is checked first):
--       _osd_channel_key   order screens: a delivery_app order goes in the Deliveroo / Uber Eats /
--                          Just Eat / DoorDash / Grubhub / other app column by customer.channel.
--                          DoorDash and Grubhub are new keys (round 2, 17 Dec 2026): before, they
--                          went in the other app column.
--       _osd_number        order screens: the platform's own order code
--       order_status_feed  order screens: an order not yet accepted is hidden unless the screen shows
--                          unaccepted platform orders. "Completed on the platform" still reads
--                          hubrise_order_links for HubRise orders only; a delivery_app order counts
--                          as collected from its own queue status (staff press Collected, or the pipe
--                          writes it), the same as every other order.
--       report_day_sums    Back Office reports: by_source buckets a delivery_app sale by platform
--                          name, like a HubRise sale (reports/OrderSources.jsx srcKey)
--     Owner and grants are kept (create or replace).
--  3. Order screens: a saved section that takes "other delivery apps" (other_app) also takes the new
--     doordash and grubhub keys, so a DoorDash or Grubhub order stays on the screen it was on before.
--     Only sections missing a key are touched; run twice changes nothing more.
-- Undo: 20270205a_OPS_delivery_app_source_ROLLBACK.sql.

do $guard$
begin
  if to_regclass('public.closed_checks') is null or to_regclass('public.order_queue') is null
     or to_regclass('public.order_status_displays') is null or to_regclass('public.hubrise_order_links') is null then
    raise exception 'This file must be run against the OPS DB.';
  end if;
end
$guard$;

-- Each function must be exactly the text this file was written against (the live text of 17 Dec 2026), or already the
-- text it writes (run twice). Anything else means someone changed it since: stop, nothing changed.
do $bodies$
declare
  r record;
  v_now text;
begin
  for r in select * from (values
    ('public._osd_channel_key(text,text)', 'fe1019a5b8306e95461f972c046294be', '412a97b50f54c442c32bed83b44dfd29'),
    ('public._osd_number(text,text,jsonb,text)', '56230dca04cd1a441345275d10f7d8ae', '71eda54784df93dd8e8bb15ee191e84e'),
    ('public.order_status_feed(uuid)', '53828aa476b087664bc6d9158600d8f2', '5c1e443b70884f555045a73d5a2d752e'),
    ('public.report_day_sums(text[],date,date,jsonb)', 'e748e00084eb4ce417df96db86855457', '56fb11ae3a5da21d072276edb1f85755')
  ) as t(sig, from_md5, to_md5) loop
    select md5(p.prosrc) into v_now from pg_proc p where p.oid = to_regprocedure(r.sig);
    if v_now is null then
      raise exception '% is missing, nothing changed', r.sig;
    end if;
    if v_now <> r.from_md5 and v_now <> r.to_md5 then
      raise exception '% is not the body this file was written against (md5 %), nothing changed', r.sig, v_now;
    end if;
  end loop;
end
$bodies$;

set local lock_timeout = '3s';
do $src$
declare
  v_def  text;
  v_list text[];
begin
  select pg_get_constraintdef(c.oid) into v_def from pg_constraint c
   where c.conrelid = 'public.closed_checks'::regclass and c.conname = 'closed_checks_source_check';
  if v_def is null then
    raise exception 'closed_checks_source_check not found, nothing changed';
  end if;
  if v_def like '%''delivery_app''%' then
    raise notice 'closed_checks already allows delivery_app, left as it is';
    return;
  end if;
  if v_def not like 'CHECK ((source = ANY (ARRAY[%' then
    raise exception 'closed_checks_source_check is not a plain list of sources, nothing changed: %', v_def;
  end if;
  select array_agg(t.m[1] order by t.n) into v_list
    from regexp_matches(v_def, '''([^'']*)''', 'g') with ordinality as t(m, n);
  if v_list is null or array_length(v_list, 1) < 1 or not ('hubrise' = any (v_list)) then
    raise exception 'could not read the sources in closed_checks_source_check, nothing changed: %', v_def;
  end if;
  v_list := v_list || 'delivery_app'::text;
  execute 'alter table public.closed_checks drop constraint closed_checks_source_check';
  execute 'alter table public.closed_checks add constraint closed_checks_source_check check (source = any (array['
       || (select string_agg(quote_literal(x), ', ' order by n) from unnest(v_list) with ordinality as u(x, n))
       || '])) not valid';
end
$src$;

-- 3. A saved order screen section that takes other delivery apps also takes DoorDash and Grubhub.
do $screens$
declare
  n integer;
begin
  update public.order_status_displays d
     set sections = (
       select jsonb_agg(
                case when jsonb_typeof(e.sec) = 'object' and jsonb_typeof(e.sec -> 'channels') = 'array'
                          and (e.sec -> 'channels') ? 'other_app'
                     then jsonb_set(e.sec, '{channels}',
                            (e.sec -> 'channels')
                            || case when (e.sec -> 'channels') ? 'doordash' then '[]'::jsonb else '["doordash"]'::jsonb end
                            || case when (e.sec -> 'channels') ? 'grubhub' then '[]'::jsonb else '["grubhub"]'::jsonb end)
                     else e.sec end
                order by e.ord)
         from jsonb_array_elements(d.sections) with ordinality as e(sec, ord))
   where jsonb_typeof(d.sections) = 'array'
     and exists (select 1 from jsonb_array_elements(d.sections) as x(sec)
                  where jsonb_typeof(x.sec) = 'object' and jsonb_typeof(x.sec -> 'channels') = 'array'
                    and (x.sec -> 'channels') ? 'other_app'
                    and not ((x.sec -> 'channels') ?& array['doordash', 'grubhub']));
  get diagnostics n = row_count;
  raise notice 'order screens given the DoorDash and Grubhub keys: %', n;
end
$screens$;

CREATE OR REPLACE FUNCTION public._osd_channel_key(p_source text, p_channel text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when p_source in ('hubrise', 'delivery_app') then
      case
        when regexp_replace(lower(coalesce(p_channel, '')), '[^a-z]', '', 'g') like '%deliveroo%' then 'deliveroo'
        when regexp_replace(lower(coalesce(p_channel, '')), '[^a-z]', '', 'g') like '%ubereats%' then 'ubereats'
        when regexp_replace(lower(coalesce(p_channel, '')), '[^a-z]', '', 'g') like '%justeat%' then 'justeat'
        when regexp_replace(lower(coalesce(p_channel, '')), '[^a-z]', '', 'g') like '%doordash%' then 'doordash'
        when regexp_replace(lower(coalesce(p_channel, '')), '[^a-z]', '', 'g') like '%grubhub%' then 'grubhub'
        else 'other_app'
      end
    when p_source = 'ezcater' then 'ezcater'
    when p_source in ('kiosk', 'online', 'qr', 'catering') then p_source
    else 'till'
  end;
$function$
;
CREATE OR REPLACE FUNCTION public._osd_number(p_ref text, p_source text, p_cust jsonb, p_courier text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v text; m text[];
begin
  if p_source in ('hubrise', 'delivery_app') then
    v := nullif(btrim(coalesce(p_cust->>'collectionCode', '')), '');
    if v is null then return right(coalesce(p_ref, ''), 4); end if;
    if char_length(v) > 10 then return right(v, 6); end if;
    return v;
  elsif p_source = 'ezcater' then
    v := nullif(btrim(coalesce(p_cust->>'ezcater_order_number', '')), '');
    return coalesce(v, right(coalesce(p_ref, ''), 6));
  end if;
  -- Online, catering and QR refs are the lookup key for order tracking: last 3 only.
  if coalesce(p_ref, '') ~ '^(OL|CA|QR)-' then return right(p_ref, 3); end if;
  if p_courier is null then
    m := regexp_match(coalesce(p_ref, ''), '^R(\d+)$');
    if m is not null then return right(m[1], 2); end if;
  end if;
  return p_ref;
end $function$
;
CREATE OR REPLACE FUNCTION public.order_status_feed(p_screen_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  s record;
  d record;
  v_venue record;
  v_loc text;
  v_linger integer;
  v_max_age integer;
  v_unaccepted boolean;
  v_names boolean;
  v_rows jsonb;
  v_count integer;
begin
  if v_uid is null then
    return jsonb_build_object('paired', false, 'reason', 'no_session', 'server_now', v_now);
  end if;
  select ms.id, ms.location_id, ms.order_display_id, ms.status into s
    from public.menu_board_screens ms
   where ms.id = p_screen_id and ms.device_uid = v_uid;
  if s.id is null then
    return jsonb_build_object('paired', false, 'reason', 'no_screen', 'server_now', v_now);
  end if;
  if s.status is distinct from 'paired' or s.order_display_id is null or s.location_id is null then
    return jsonb_build_object('paired', false, 'reason', 'not_assigned', 'server_now', v_now);
  end if;
  select * into d from public.order_status_displays od
   where od.id = s.order_display_id and od.location_id = s.location_id;
  if d.id is null then
    return jsonb_build_object('paired', false, 'reason', 'not_assigned', 'server_now', v_now);
  end if;

  select l.name, l.timezone into v_venue from public.locations l where l.id = s.location_id;
  v_loc := s.location_id::text;
  v_linger := public._osd_int(d.settings->>'lingerMinutes', 2, 0, 30);
  v_max_age := public._osd_int(d.settings->>'maxAgeHours', 6, 1, 24);
  v_unaccepted := coalesce(d.settings->>'showUnacceptedPlatform', 'false') = 'true';
  -- Hides nothing now: each section's own "Name on screen" choice decides what shows. It comes
  -- back below as names_enabled, to keep the payload shape steady for a TV on older JS.
  v_names := coalesce(public.order_status_names_enabled(), false);

  if not d.is_active then
    v_rows := '[]'::jsonb; v_count := 0;
  else
    with sec as (
      select (e.ord - 1)::int as idx, e.val as sec
        from jsonb_array_elements(d.sections) with ordinality as e(val, ord)
       where e.ord <= 4 and jsonb_typeof(e.val) = 'object'
    ),
    src as (
      select q.ref, q.source, q.type, q.status, q.sent_at, q.created_at,
             jsonb_build_object('name', q.customer->>'name', 'channel', q.customer->>'channel',
                                'collectionCode', q.customer->>'collectionCode',
                                'ezcater_order_number', q.customer->>'ezcater_order_number') as cust,
             m.status_changed_at, m.first_seen_at, null::timestamptz as departed_at, false as departed
        from public.order_queue q
        left join public.order_status_marks m on m.location_id = q.location_id and m.ref = q.ref
       where q.location_id = v_loc
         and q.status in ('received','scheduled','prep','ready','collected')
      union all
      select m.ref, m.source, m.type, m.departed_from, null::timestamptz, null::timestamptz,
             coalesce(m.snapshot, '{}'::jsonb), m.status_changed_at, m.first_seen_at, m.departed_at, true
        from public.order_status_marks m
       where m.location_id = v_loc
         and v_linger > 0
         and m.departed_at is not null
         and m.departed_at > v_now - make_interval(mins => v_linger)
         and m.departed_from in ('ready','collected')
         and not exists (select 1 from public.order_queue q2 where q2.location_id = v_loc and q2.ref = m.ref)
    ),
    enriched as (
      select x.*,
             public._osd_channel_key(x.source, x.cust->>'channel') as ch,
             public._osd_type_key(x.type) as tk,
             c.dispatch_backend as courier_backend, c.status as courier_status,
             c.picked_at as courier_picked_at, c.updated_at as courier_updated_at,
             h.hr_status, h.updated_at as hr_updated_at
        from src x
        left join lateral (
          select cd.dispatch_backend, cd.status, cd.picked_at, cd.updated_at
            from public.courier_deliveries cd
           where cd.location_id = v_loc and cd.order_ref = x.ref
             and cd.status not in ('canceled','returned','failed')
           order by cd.created_at desc
           limit 1
        ) c on true
        left join public.hubrise_order_links h
          on x.source = 'hubrise' and h.ref = x.ref and h.location_id = v_loc
    ),
    placed as (
      select e.*, s1.idx as sec_idx, s1.sec as sec
        from enriched e
        left join lateral (
          select sec.idx, sec.sec from sec
           where e.ch is not null and e.tk is not null
             and coalesce(sec.sec->'channels', '[]'::jsonb) ? e.ch
             and coalesce(sec.sec->'orderTypes', '[]'::jsonb) ? e.tk
           order by sec.idx
           limit 1
        ) s1 on true
    ),
    judged as (
      select p.*,
        case
          -- A deleted row lingers from its EARLIEST collection signal, so an order a courier
          -- or the platform already finished never comes back when staff clear it later.
          when p.departed then least(
            p.departed_at,
            case when p.courier_backend is not null and (p.courier_picked_at is not null or p.courier_status in ('dropoff','delivered'))
                 then coalesce(p.courier_picked_at, p.courier_updated_at) end,
            case when p.hr_status = 'completed' then p.hr_updated_at end)
          when p.status = 'collected' then p.status_changed_at
          when p.courier_backend is not null and (p.courier_picked_at is not null or p.courier_status in ('dropoff','delivered'))
            then coalesce(p.courier_picked_at, p.courier_updated_at)
          when p.hr_status = 'completed' then p.hr_updated_at
          else null
        end as collected_at
      from placed p
    ),
    bucketed as (
      select j.*,
        case
          when j.collected_at is not null then 'collected'
          when j.departed or j.status = 'collected' then null
          when j.status in ('received','scheduled') then
            case when j.source in ('hubrise','delivery_app','ezcater') and not v_unaccepted then null else 'received' end
          when j.status = 'prep' then 'preparing'
          when j.status = 'ready' then 'ready'
          else null
        end as bucket
      from judged j
    ),
    visible as (
      select b.* from bucketed b
       where b.sec_idx is not null
         and b.bucket is not null
         and (
           (b.bucket = 'collected' and v_linger > 0 and b.collected_at > v_now - make_interval(mins => v_linger))
           or
           (b.bucket <> 'collected'
            -- A till pre order waits as scheduled with no fire time. It shows once the till fires it.
            and not (b.status = 'scheduled' and b.sent_at is null)
            and (b.sent_at is null
                 or b.sent_at <= v_now + case when b.source = 'ezcater' then interval '60 minutes' else interval '0 minutes' end)
            and coalesce(case when b.sent_at is not null then least(b.sent_at, v_now) end, b.created_at, v_now)
                >= v_now - make_interval(hours => v_max_age)
            and coalesce(b.sec->'statuses', '[]'::jsonb) ? b.bucket)
         )
    ),
    ranked as (
      select v.*,
             case v.bucket when 'ready' then 0 when 'preparing' then 1 when 'received' then 2 else 3 end as rnk,
             coalesce(v.status_changed_at, v.sent_at, v.created_at, v_now) as since_at,
             public._osd_number(v.ref, v.source, v.cust, v.courier_backend) as num_base,
             count(*) over () as total_rows
        from visible v
    ),
    limited as (
      select r.*,
             row_number() over (order by r.sec_idx, r.rnk, r.since_at, r.ref) as rn,
             -- Two rows in one section with the same 3 character online, catering or QR code
             -- would look identical, so those rows show 4 characters instead.
             case when r.ref ~ '^(OL|CA|QR)-' and count(*) over (partition by r.sec_idx, r.num_base) > 1
                  then right(r.ref, 4) else r.num_base end as num
        from ranked r
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', left(md5(v_loc || ':' || l.ref), 12),
             'section_id', l.sec->>'id',
             'section_index', l.sec_idx,
             'bucket', l.bucket,
             'number', l.num,
             -- The section's own "Name on screen" choice is the only control here: _osd_name
             -- returns null when that section is set to Order number only, so the row shows
             -- its number instead. Customer typed names (kiosk, online, QR, catering) still
             -- show only after a status change made in a separate request. That does NOT stop
             -- a determined writer while anyone can update order_queue, which is the risk
             -- named at the top of this file.
             'name', case
               when l.source in ('kiosk','online','qr','catering')
                and not coalesce(l.status_changed_at > l.first_seen_at, false) then null
               else public._osd_name(l.cust->>'name', l.sec->>'nameFormat')
             end,
             'channel', l.ch,
             'channel_name', case when l.ch = 'other_app' then left(nullif(btrim(l.cust->>'channel'), ''), 20) end,
             'courier', l.courier_backend,
             'order_type', l.tk,
             'since', l.since_at,
             'expires_at', case when l.bucket = 'collected' then l.collected_at + make_interval(mins => v_linger) end
           ) order by l.rn), '[]'::jsonb),
           coalesce(max(l.total_rows), 0)
      into v_rows, v_count
      from limited l
     where l.rn <= 200;
  end if;

  return jsonb_build_object(
    'paired', true, 'active', d.is_active, 'server_now', v_now, 'location_key', v_loc,
    'names_enabled', v_names,
    -- timezone here is the LEGACY ops column. The TV prefers the platform venue zone
    -- (fetchVenueTimezone) and uses this only as a last resort.
    'venue', jsonb_build_object('name', v_venue.name, 'timezone', v_venue.timezone),
    'display', jsonb_build_object('id', d.id, 'version', d.version, 'name', d.name,
       'orientation', d.orientation, 'rotate', d.rotate, 'sections', d.sections,
       'labels', d.labels, 'settings', d.settings, 'theme', d.theme),
    'rows', v_rows, 'truncated', v_count > 200);
end $function$
;
CREATE OR REPLACE FUNCTION public.report_day_sums(p_location_ids text[], p_from date, p_to date, p_clocks jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(location_id text, business_day date, currency text, timezone text, day_start text, stored_timezone text, checks bigint, voided_checks bigint, covers bigint, gross numeric, discounts numeric, voids numeric, refunds numeric, refunds_items numeric, refunds_tip numeric, refunds_service numeric, refunds_tax numeric, net_sales numeric, tax numeric, service numeric, tips numeric, delivery_fees numeric, total numeric, by_tender jsonb, by_method jsonb, by_order_type jsonb, by_source jsonb, refunds_made numeric, refunds_made_tip numeric, refunds_made_service numeric, refunds_made_tax numeric, refunds_made_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_ids    text[];
  v_tzs    text[] := '{}';
  v_mins   integer[] := '{}';
  v_id     text;
  v_tz     text;
  v_start  text;
  v_m      text[];
  v_i      integer;
  v_min    integer;
  v_iv     interval;
  v_n      integer;
  v_bounds timestamptz[];
  v_lo     timestamptz;
  v_hi     timestamptz;
  v_cur    text;
  v_stored text;
begin
  -- 20261005b. A paired till, kiosk or screen is an anonymous session: reports are for
  -- signed in Back Office users. (anon, the public key, has no right to run this at all.)
  if public.is_anon_session() then
    raise exception 'Reports need a Back Office sign in.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'report_day_sums: from and to must be dates, from first.' using errcode = '22023';
  end if;
  if p_to - p_from > 400 then
    raise exception 'report_day_sums: at most 400 days at a time.' using errcode = '22023';
  end if;
  select array_agg(x order by x) into v_ids
    from (select distinct u.x from unnest(coalesce(p_location_ids, '{}')) as u(x) where u.x is not null and u.x <> '') q;
  if v_ids is null then
    return;
  end if;
  if array_length(v_ids, 1) > 100 then
    raise exception 'report_day_sums: at most 100 sites at a time.' using errcode = '22023';
  end if;

  -- Every site needs its own clock. No day is ever cut on a guessed one. All are checked
  -- before anything is read, so a bad clock answers an error, never half a report.
  foreach v_id in array v_ids loop
    v_tz := p_clocks -> v_id ->> 'tz';
    v_start := p_clocks -> v_id ->> 'day_start';
    -- A real zone name ('Europe/London', or 'UTC'), and one this Postgres knows. Asked by
    -- using it: looking it up in pg_timezone_names reads the whole zone folder, 25 ms a time.
    if v_tz is null or not (v_tz ~ '^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$') then
      raise exception 'report_day_sums: no usable time zone for site %.', v_id using errcode = '22023';
    end if;
    if not (v_tz = any (v_tzs)) then
      begin
        perform timestamp '2026-01-01 12:00' at time zone v_tz;
      exception when others then
        raise exception 'report_day_sums: no usable time zone for site %.', v_id using errcode = '22023';
      end;
    end if;
    v_m := regexp_match(coalesce(v_start, ''), '^\s*([0-9]{1,2}):([0-9]{2})(:[0-9]{2})?\s*$');
    if v_m is null or v_m[1]::integer > 23 or v_m[2]::integer > 59 then
      raise exception 'report_day_sums: no usable business day start for site %.', v_id using errcode = '22023';
    end if;
    v_tzs := v_tzs || v_tz;
    v_mins := v_mins || (v_m[1]::integer * 60 + v_m[2]::integer);
  end loop;

  v_n := p_to - p_from + 1;

  -- One site at a time, each over ITS OWN window. One site is one short walk along the
  -- (location_id, closed_at) index, whatever the planner thinks of the rest of the table.
  for v_i in 1 .. array_length(v_ids, 1) loop
    v_id := v_ids[v_i];
    v_tz := v_tzs[v_i];
    v_min := v_mins[v_i];
    v_iv := make_interval(mins => v_min);

    -- Where each business day starts, as real instants, from the day before the range to two
    -- days after it: v_bounds[k] is the start of (p_from - 2 + k). Days are contiguous by
    -- construction: a day ends exactly where the next begins.
    select array_agg(public._rds_wall(p_from - 1 + g, v_min, v_tz) order by g) into v_bounds
      from generate_series(0, v_n + 2) as g;
    v_lo := v_bounds[2];
    v_hi := v_bounds[v_n + 2];

    v_cur := null; v_stored := null;
    select l.currency::text, l.timezone::text into v_cur, v_stored from public.locations l where l.id::text = v_id;

    return query
    with
    -- A. One line per check that CLOSED in the window, with everything the sums need.
    -- Built in three small steps ("offset 0" keeps Postgres from folding them together, so
    -- each value is worked out once per check, not once per place it is used).
    chk as (
      select w.d0 + case when w.closed_at < v_bounds[w.d0 - p_from + 2] then -1
                         when w.closed_at >= v_bounds[w.d0 - p_from + 3] then 1
                         else 0 end as bday,
             w.is_void, w.sub, w.tot, w.svc, w.tip, w.tax0, w.cov, w.disc,
             coalesce(w.rv[1], 0) as r_amt, coalesce(w.rv[2], 0) as r_tip,
             coalesce(w.rv[3], 0) as r_svc, coalesce(w.rv[4], 0) as r_tax,
             w.fee,
             -- reports/Payments.jsx bucket()
             case when w.m = 'cash' then 'cash'
                  when w.m = 'card' then 'card'
                  when w.m like '%apple%' then 'apple-pay'
                  when w.m like '%google%' then 'google-pay'
                  when w.m like '%split%' then 'split'
                  when w.m like '%stripe%' or w.m like '%terminal%'
                    or w.m like '%contactless%' or w.m like '%chip%' then 'card'
                  when w.m = '' then 'other'
                  else w.m end as mkey,
             w.okey, w.skey,
             -- The money by what paid, pence. A voided check's money is never counted.
             case when w.is_void then 0 when w.b1 is null then coalesce(w.tx[1], 0)
                  when w.b1 = 'card' then w.a1 + w.t1
                       -- A tip taken AFTER the close (US tip on the receipt) raises tip and total,
                       -- not the tenders: it goes on the card, only while the tenders fall short.
                       + case when w.tip_p - w.t1 > 0 and w.tot_p - (w.a1 + w.t1) > 0
                              then least(w.tip_p - w.t1, w.tot_p - (w.a1 + w.t1)) else 0 end
                  else 0 end as t_card,
             case when w.is_void then 0 when w.b1 is null then coalesce(w.tx[2], 0) when w.b1 = 'cash' then w.a1 + w.t1 else 0 end as t_cash,
             case when w.is_void then 0 when w.b1 is null then coalesce(w.tx[3], 0) when w.b1 = 'gift_card' then w.a1 + w.t1 else 0 end as t_gift,
             case when w.is_void then 0 when w.b1 is null then coalesce(w.tx[4], 0) when w.b1 = 'loyalty' then w.a1 + w.t1 else 0 end as t_loy,
             case when w.is_void then 0 when w.b1 is null then coalesce(w.tx[5], 0) when w.b1 = 'other' then w.a1 + w.t1 else 0 end as t_other
        from (
          select q.*,
                 -- Most checks have no discount and no refund: the lists are only opened when there is one.
                 case when q.discounts is null or q.discounts = '[]'::jsonb or jsonb_typeof(q.discounts) <> 'array' then 0
                      else (select coalesce(sum(coalesce(nullif(public._rds_num(d -> 'amount'), 0),
                                                         nullif(public._rds_num(d -> 'value'), 0), 0)), 0)
                              from jsonb_array_elements(q.discounts) as d) end as disc,
                 case when q.refunds is null or q.refunds = '[]'::jsonb or jsonb_typeof(q.refunds) <> 'array' then null
                      else (select array[sum(public._rds_num(r -> 'amount')), sum(public._rds_num(r -> 'tipAmount')),
                                         sum(public._rds_num(r -> 'serviceAmount')), sum(public._rds_num(r -> 'taxAmount'))]
                              from jsonb_array_elements(q.refunds) as r) end as rv,
                 -- The usual check has ONE tender: read straight off the row (b1, a1, t1).
                 case when q.one then
                        case q.t0 ->> 'method' when 'card' then 'card' when 'cash' then 'cash'
                                               when 'loyalty' then 'loyalty' when 'gift_card' then 'gift_card'
                                               else public._rds_tender_bucket(q.t0 ->> 'method') end end as b1,
                 case when q.one then greatest(0, round(public._rds_num(q.t0 -> 'amount') * 100)) end as a1,
                 case when q.one then greatest(0, round(public._rds_num(q.t0 -> 'tip') * 100)) end as t1,
                 case
                   when q.one or q.is_void then null
                   -- Several tenders: { card, cash, gift_card, loyalty, other }.
                   when q.tn > 1 and exists (select 1 from jsonb_array_elements(q.tenders) as e where jsonb_typeof(e) = 'object') then
                     (select array[coalesce(sum(z.a + z.t) filter (where z.b = 'card'), 0)
                                     + case when count(*) filter (where z.b = 'card') > 0
                                             and q.tip_p - sum(z.t) > 0 and q.tot_p - sum(z.a + z.t) > 0
                                            then least(q.tip_p - sum(z.t), q.tot_p - sum(z.a + z.t)) else 0 end,
                                   coalesce(sum(z.a + z.t) filter (where z.b = 'cash'), 0),
                                   coalesce(sum(z.a + z.t) filter (where z.b = 'gift_card'), 0),
                                   coalesce(sum(z.a + z.t) filter (where z.b = 'loyalty'), 0),
                                   coalesce(sum(z.a + z.t) filter (where z.b = 'other'), 0)]
                        from (select public._rds_tender_bucket(e ->> 'method') as b,
                                     greatest(0, round(public._rds_num(e -> 'amount') * 100)) as a,
                                     greatest(0, round(public._rds_num(e -> 'tip') * 100)) as t
                                from jsonb_array_elements(q.tenders) as e
                               where jsonb_typeof(e) = 'object') z)
                   -- Written before tenders (old rows, and the kiosk): the legacy rules.
                   else (select array[(j.j ->> 'card')::numeric, (j.j ->> 'cash')::numeric, (j.j ->> 'gift_card')::numeric,
                                      (j.j ->> 'loyalty')::numeric, (j.j ->> 'other')::numeric]
                           from (select public._rds_legacy_tenders(q.method, q.payment_method, q.source, q.raw_total, q.raw_tip,
                                                                   q.gift_card, q.loyalty, q.promo, q.payment_intents) as j) j)
                 end as tx
            from (
              select c.closed_at, c.discounts, c.refunds, c.tenders, c.method, c.payment_method, c.source,
                     c.total as raw_total, c.tip as raw_tip,
                     c.gift_card, c.loyalty, c.promo, c.payment_intents,
                     ((c.closed_at at time zone v_tz) - v_iv)::date as d0,
                     -- coalesce: status may be empty (the column allows it). "empty in (...)" is
                     -- neither yes nor no in SQL, and such a check would count as neither a sale
                     -- nor a void. The reports count it as a sale, so this must too.
                     (c.voided is true or coalesce(c.status, '') in ('void', 'voided')) as is_void,
                     lower(coalesce(c.method, '')) as m,
                     coalesce(c.subtotal, 0) as sub, coalesce(c.total, 0) as tot,
                     coalesce(c.service, 0) as svc, coalesce(c.tip, 0) as tip,
                     case when c.tax_amount is not null then c.tax_amount
                          else greatest(0, coalesce(c.total, 0) - coalesce(c.subtotal, 0) - coalesce(c.service, 0) - coalesce(c.tip, 0)) end as tax0,
                     case when coalesce(c.covers, 0) = 0 then 1 else c.covers end as cov,
                     case when c.customer is null then 0 else public._rds_num(c.customer -> 'delivery_fee') end as fee,
                     -- reports/OrderTypes.jsx
                     coalesce(nullif(c.order_type, ''), 'dine-in') as okey,
                     -- reports/OrderSources.jsx srcKey
                     case when c.source in ('hubrise', 'delivery_app') then coalesce(nullif(c.customer ->> 'channel', ''), 'Delivery channel')
                          when c.source in ('kiosk', 'online', 'qr', 'catering') then c.source
                          else 'pos' end as skey,
                     greatest(0, round(coalesce(c.tip, 0) * 100)) as tip_p,
                     round(coalesce(c.total, 0) * 100) as tot_p,
                     case when jsonb_typeof(c.tenders) = 'array' then jsonb_array_length(c.tenders) else 0 end as tn,
                     c.tenders -> 0 as t0,
                     (jsonb_typeof(c.tenders) = 'array' and jsonb_array_length(c.tenders) = 1
                        and jsonb_typeof(c.tenders -> 0) = 'object') is true as one
                from public.closed_checks c
               where c.location_id = v_id and c.closed_at >= v_lo and c.closed_at < v_hi
                 and not public._sales_is_demo(c.id)
              offset 0
            ) q
          offset 0
        ) w
    ),
    -- Add up once per day and per (method, order type, source) mix, then roll that small
    -- table up four ways: the day, and the day by each of the three.
    pre as (
      select k.bday, k.mkey, k.okey, k.skey,
             count(*) filter (where not k.is_void) as checks,
             count(*) filter (where k.is_void) as voided_checks,
             coalesce(sum(k.cov) filter (where not k.is_void), 0) as covers,
             sum(k.sub) as gross, sum(k.disc) as discounts,
             coalesce(sum(k.tot) filter (where k.is_void), 0) as voids,
             sum(k.r_amt) as refunds, sum(k.r_tip) as refunds_tip, sum(k.r_svc) as refunds_service, sum(k.r_tax) as refunds_tax,
             sum(k.tax0 - k.r_tax) as tax, sum(k.svc - k.r_svc) as service, sum(k.tip - k.r_tip) as tips,
             sum(k.fee) as delivery_fees, sum(k.tot) as total,
             coalesce(sum(k.tot) filter (where not k.is_void), 0) as live_total,
             coalesce(sum(k.tip) filter (where not k.is_void), 0) as live_tip,
             sum(k.t_card) as t_card, sum(k.t_cash) as t_cash, sum(k.t_gift) as t_gift,
             sum(k.t_loy) as t_loy, sum(k.t_other) as t_other
        from chk k
       group by k.bday, k.mkey, k.okey, k.skey
    ),
    agg as (
      select k.bday, k.mkey, k.okey, k.skey,
             grouping(k.mkey, k.okey, k.skey) as g,
             sum(k.checks)::bigint as checks, sum(k.voided_checks)::bigint as voided_checks, sum(k.covers)::bigint as covers,
             sum(k.gross) as gross, sum(k.discounts) as discounts, sum(k.voids) as voids,
             sum(k.refunds) as refunds, sum(k.refunds_tip) as refunds_tip,
             sum(k.refunds_service) as refunds_service, sum(k.refunds_tax) as refunds_tax,
             sum(k.tax) as tax, sum(k.service) as service, sum(k.tips) as tips,
             sum(k.delivery_fees) as delivery_fees, sum(k.total) as total,
             sum(k.live_total) as live_total, sum(k.live_tip) as live_tip,
             sum(k.t_card) as t_card, sum(k.t_cash) as t_cash, sum(k.t_gift) as t_gift,
             sum(k.t_loy) as t_loy, sum(k.t_other) as t_other
        from pre k
       group by grouping sets ((k.bday), (k.bday, k.mkey), (k.bday, k.okey), (k.bday, k.skey))
    ),
    dims as (
      select a.bday,
             coalesce(jsonb_object_agg(a.mkey, jsonb_build_object('checks', a.checks, 'revenue', a.live_total, 'tips', a.live_tip))
                        filter (where a.g = 3 and a.checks > 0), '{}'::jsonb) as by_method,
             coalesce(jsonb_object_agg(a.okey, jsonb_build_object('checks', a.checks, 'revenue', a.live_total))
                        filter (where a.g = 5 and a.checks > 0), '{}'::jsonb) as by_order_type,
             coalesce(jsonb_object_agg(a.skey, jsonb_build_object('checks', a.checks, 'revenue', a.live_total))
                        filter (where a.g = 6 and a.checks > 0), '{}'::jsonb) as by_source
        from agg a
       where a.g <> 7
       group by a.bday
    ),
    -- B. Refunds on the day they were MADE. Checks closed up to 400 days before the window
    -- (the accounting layer's lookback, 9600 hours) that carry a refund.
    rent as (
      select distinct on (c.id, coalesce(nullif(e.r ->> 'id', ''), (e.n - 1)::text))
             coalesce(public._rds_ms(e.r -> 'timestamp'), public._rds_ms(e.r -> 'at'), public._rds_ms(e.r -> 'created_at'),
                      (select public._rds_ms(x.l -> 'at')
                         from jsonb_array_elements(case when jsonb_typeof(e.r -> 'legs') = 'array' then e.r -> 'legs' else '[]'::jsonb end)
                              with ordinality as x(l, i)
                        where public._rds_ms(x.l -> 'at') is not null
                        order by x.i limit 1),
                      c.closed_at) as at_ts,
             e.r as entry, c.total, c.subtotal, c.tip, c.service, c.tax_amount
        from public.closed_checks c
       cross join lateral jsonb_array_elements(case when jsonb_typeof(c.refunds) = 'array' then c.refunds else '[]'::jsonb end)
                          with ordinality as e(r, n)
       where c.location_id = v_id and c.closed_at >= v_lo - interval '9600 hours' and c.closed_at < v_hi
         and c.refunds is not null and c.refunds <> '[]'::jsonb
         and not public._sales_is_demo(c.id)
         and not (c.voided is true or coalesce(c.status, '') in ('void', 'voided'))
         and jsonb_typeof(e.r) = 'object'
       order by c.id, coalesce(nullif(e.r ->> 'id', ''), (e.n - 1)::text), e.n
    ),
    made as (
      select y.d0 + case when y.at_ts < v_bounds[y.d0 - p_from + 2] then -1
                         when y.at_ts >= v_bounds[y.d0 - p_from + 3] then 1
                         else 0 end as bday,
             round(sum(p.amount) / 100.0, 2) as amount, round(sum(p.tip) / 100.0, 2) as tip,
             round(sum(p.service) / 100.0, 2) as service, round(sum(p.tax) / 100.0, 2) as tax, count(*) as n
        from (select r.*, ((r.at_ts at time zone v_tz) - v_iv)::date as d0
                from rent r where r.at_ts >= v_lo and r.at_ts < v_hi) y
       cross join lateral public._rds_refund(y.entry, y.total, y.subtotal, y.tip, y.service, y.tax_amount) as p
       where p.counted
       group by 1
    )
    select v_id,
           coalesce(a.bday, m.bday),
           v_cur, v_tz,
           lpad((v_min / 60)::text, 2, '0') || ':' || lpad((v_min % 60)::text, 2, '0'),
           v_stored,
           coalesce(a.checks, 0), coalesce(a.voided_checks, 0), coalesce(a.covers, 0),
           coalesce(a.gross, 0), coalesce(a.discounts, 0), coalesce(a.voids, 0),
           coalesce(a.refunds, 0),
           coalesce(a.refunds - a.refunds_tip - a.refunds_service, 0),
           coalesce(a.refunds_tip, 0), coalesce(a.refunds_service, 0), coalesce(a.refunds_tax, 0),
           coalesce(a.gross - a.discounts - a.voids - (a.refunds - a.refunds_tip - a.refunds_service), 0),
           coalesce(a.tax, 0), coalesce(a.service, 0), coalesce(a.tips, 0),
           coalesce(a.delivery_fees, 0), coalesce(a.total, 0),
           jsonb_build_object('card', round(coalesce(a.t_card, 0) / 100.0, 2), 'cash', round(coalesce(a.t_cash, 0) / 100.0, 2),
                              'gift_card', round(coalesce(a.t_gift, 0) / 100.0, 2), 'loyalty', round(coalesce(a.t_loy, 0) / 100.0, 2),
                              'other', round(coalesce(a.t_other, 0) / 100.0, 2)),
           coalesce(d.by_method, '{}'::jsonb), coalesce(d.by_order_type, '{}'::jsonb), coalesce(d.by_source, '{}'::jsonb),
           coalesce(m.amount, 0), coalesce(m.tip, 0), coalesce(m.service, 0), coalesce(m.tax, 0), coalesce(m.n, 0)
      from (select * from agg where g = 7) a
      full join made m on m.bday = a.bday
      left join dims d on d.bday = a.bday
     order by 2;
  end loop;
end
$function$
;

select (select bool_and(pg_get_constraintdef(c.oid) like '%''delivery_app''%' and pg_get_constraintdef(c.oid) like '%''hubrise''%') from pg_constraint c
          where c.conrelid = 'public.closed_checks'::regclass and c.conname = 'closed_checks_source_check')
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._osd_channel_key(text,text)')) = '412a97b50f54c442c32bed83b44dfd29'
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._osd_number(text,text,jsonb,text)')) = '71eda54784df93dd8e8bb15ee191e84e'
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.order_status_feed(uuid)')) = '5c1e443b70884f555045a73d5a2d752e'
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.report_day_sums(text[],date,date,jsonb)')) = '56fb11ae3a5da21d072276edb1f85755'
       as delivery_app_source_ready;
