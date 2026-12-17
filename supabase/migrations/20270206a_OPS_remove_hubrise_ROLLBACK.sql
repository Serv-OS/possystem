-- 20270206a_OPS_remove_hubrise_ROLLBACK.sql   OPS database. Undoes 20270206a_OPS_remove_hubrise.sql.
-- Safe to run twice. ASCII only.
--
-- READ THIS FIRST: the HubRise DATA IS NOT RESTORED. 20270206a dropped the HubRise tables with every
-- row in them. This file puts the STRUCTURE back, EMPTY:
--   - hubrise_connections, hubrise_oauth_pending, hubrise_events, hubrise_order_links: every column,
--     key, check and index the hubrise migrations made (20260620, 20260621b, 20260728, 20260808a,
--     20261020a). RLS on, no policies, service role only. No connection, token, event or order link
--     comes back: every site must connect to HubRise again from the Back Office.
--   - hubrise_menu_fingerprint(text), the 20261025a text. Service role only.
--   - order_status_feed: the body 20270205b writes (with the HubRise join), md5 checked first.
--   - pg_cron job hubrise-reconcile-2min (select public.call_edge_fn('hubrise-reconcile')).
-- Orders and sales HubRise brought in were never removed (order_queue, closed_checks), so there is
-- nothing to put back there.
--
-- ORDER: redeploy the six hubrise-* functions and the HUBRISE_* secrets from the commit before the
-- removal FIRST (the job calls hubrise-reconcile every 2 minutes), then run this file, then put the
-- HubRise code back in the app. To undo UrbanPiper as well, run this file BEFORE
-- 20270205b_OPS_urbanpiper_ROLLBACK.sql (that file only accepts the 20270205b order screen body).
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This file is for the OPS database (tbetcegmszzotrwdtqhi). This is not it. Nothing was changed.';
  end if;
  if to_regclass('public.order_queue') is null or to_regclass('public.order_status_displays') is null
     or to_regclass('public.urbanpiper_order_links') is null then
    raise exception 'order_queue, order_status_displays or urbanpiper_order_links is missing: not the OPS DB this file was written for. Nothing was changed.';
  end if;
end
$guard$;

-- order_status_feed must be the body 20270206a writes, or the 20270205b body (run twice).
do $bodies$
declare v_now text;
begin
  select md5(p.prosrc) into v_now from pg_proc p where p.oid = to_regprocedure('public.order_status_feed(uuid)');
  if v_now is null then
    raise exception 'order_status_feed(uuid) is missing. Nothing was changed.';
  end if;
  if v_now <> 'ff0745c8a66adea489c40117560bad5a' and v_now <> '631a2eb6e89dcbb7d5053d014a7183ff' then
    raise exception 'order_status_feed is not the body 20270206a wrote (md5 %). Nothing was changed.', v_now;
  end if;
end
$bodies$;

set local lock_timeout = '3s';

-- 1. The tables, EMPTY ------------------------------------------------------------------------------
create table if not exists public.hubrise_connections (
  location_id              text primary key,            -- ops location id
  company_id               uuid,
  access_token             text not null,               -- SECRET (service role only)
  scope                    text,
  hubrise_account_id       text,
  account_name             text,
  hubrise_location_id      text,
  hubrise_location_name    text,
  hubrise_catalog_id       text,
  hubrise_catalog_name     text,
  hubrise_customer_list_id text,
  currency                 text not null default 'GBP',
  status                   text not null default 'connected',
  active_callback_id       text,
  passive_callback_id      text,
  callbacks_registered_at  timestamptz,
  catalog_pushed_at        timestamptz,
  catalog_push_error       text,
  inventory_synced_at      timestamptz,
  inventory_sync_error     text,
  last_event_at            timestamptz,
  last_reconcile_at        timestamptz,
  last_error               text,
  auto_accept              boolean not null default false,
  default_prep_minutes     integer not null default 20,
  connected_by             uuid,
  connected_at             timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  menu_ids                 text[] not null default '{}'::text[],
  auto_print_receipt       boolean not null default true,
  catalog_image_ids        jsonb not null default '{}'::jsonb,
  inventory_dirty          boolean not null default false,
  inventory_pushed_at      timestamptz,
  inventory_ids            jsonb,
  menu_fingerprint         text,
  menu_fingerprint_at      timestamptz,
  catalog_fingerprint      text,
  catalog_payload_key      text,
  catalog_auto_tried_at    timestamptz,
  auto_catalog             boolean not null default true,
  constraint hubrise_connections_status_check check (status in ('connected','error','disconnected'))
);
comment on column public.hubrise_connections.inventory_dirty is
  'An 86 change did not reach HubRise. hubrise-reconcile re-pushes and clears it. False = in sync, nothing to send.';

create table if not exists public.hubrise_oauth_pending (
  state       text primary key,
  location_id text not null,
  company_id  uuid,
  created_at  timestamptz not null default now()
);

create table if not exists public.hubrise_events (
  event_id      text primary key,
  location_id   text,
  resource_type text,
  event_type    text,
  order_id      text,
  status        text not null default 'received',
  error         text,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  constraint hubrise_events_status_check check (status in ('received','processed','error','skipped'))
);
create index if not exists hubrise_events_loc_idx on public.hubrise_events (location_id, received_at desc);

create table if not exists public.hubrise_order_links (
  ref                   text primary key,
  location_id           text not null,
  hubrise_order_id      text not null,
  hubrise_location_id   text,
  channel               text,
  service_type          text,
  hr_status             text,
  pushed_status         text,
  push_error            text,
  pushed_at             timestamptz,
  last_event_created_at timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create unique index if not exists hubrise_order_links_hrid_idx on public.hubrise_order_links (hubrise_order_id);
create index if not exists hubrise_order_links_loc_idx on public.hubrise_order_links (location_id);

-- RLS on, no policies, service role only (as the hubrise migrations had them).
alter table public.hubrise_connections   enable row level security;
alter table public.hubrise_oauth_pending enable row level security;
alter table public.hubrise_events        enable row level security;
alter table public.hubrise_order_links   enable row level security;
do $grants$
begin
  execute 'revoke all on table public.hubrise_connections, public.hubrise_oauth_pending, public.hubrise_events, public.hubrise_order_links from public';
  execute 'revoke all on table public.hubrise_connections, public.hubrise_oauth_pending, public.hubrise_events, public.hubrise_order_links from anon, authenticated';
  execute 'grant select, insert, update, delete on table public.hubrise_connections, public.hubrise_oauth_pending, public.hubrise_events, public.hubrise_order_links to service_role';
exception when undefined_object then null;
end
$grants$;

-- 2. The menu fingerprint (20261025a text) ----------------------------------------------------------
create or replace function public.hubrise_menu_fingerprint(p_location_id text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  select md5(concat_ws('|',
    (select coalesce(string_agg(md5(t::text), ',' order by t.id), '') from public.menu_items t where t.location_id = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.id), '') from public.menu_categories t where t.location_id = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.id), '') from public.modifier_groups t where t.location_id = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.id::text), '') from public.tax_rates t where t.location_id::text = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.id), '') from public.menus t where t.location_id = p_location_id),
    (select coalesce(string_agg(l.menu_id || ':' || l.category_id, ',' order by l.menu_id, l.category_id), '')
       from public.menu_category_links l join public.menus m on m.id = l.menu_id where m.location_id = p_location_id),
    (select coalesce(md5((c.snapshot -> 'instructionGroupDefs')::text), '')
       from public.config_pushes c where c.location_id = p_location_id order by c.created_at desc limit 1),
    (select coalesce(array_to_string(h.menu_ids, ','), '') || ':' || coalesce(h.currency, '')
       from public.hubrise_connections h where h.location_id = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.menu_item_id), '') from public.menu_item_stock_facts t where t.location_id = p_location_id)
  ));
$function$;
revoke all on function public.hubrise_menu_fingerprint(text) from public;
do $fp$
begin
  execute 'revoke all on function public.hubrise_menu_fingerprint(text) from anon, authenticated';
  execute 'grant execute on function public.hubrise_menu_fingerprint(text) to service_role';
exception when undefined_object then null;
end
$fp$;

-- 3. Order screens: the 20270205b body (reads hubrise_order_links again) ----------------------------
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
             -- HubRise: its link says completed. UrbanPiper: the platform's own Completed (the rider
             -- has the order) counts as collected the same way.
             coalesce(h.hr_status, case when u.up_state = 'Completed' then 'completed' end) as hr_status,
             coalesce(h.updated_at, case when u.up_state = 'Completed' then coalesce(u.last_state_at, u.updated_at) end) as hr_updated_at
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
        left join public.urbanpiper_order_links u
          on x.source = 'delivery_app' and u.ref = x.ref and u.location_id = v_loc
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

-- 4. The HubRise reconcile job, every 2 minutes, through the vault held bridge (20260805b) ---------
do $cron$
begin
  if to_regclass('cron.job') is null then
    raise warning 'pg_cron is not installed on this database. hubrise-reconcile-2min was NOT scheduled.';
    return;
  end if;
  if to_regprocedure('public.call_edge_fn(text, jsonb)') is null then
    raise warning 'public.call_edge_fn(text, jsonb) is missing. hubrise-reconcile-2min was NOT scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'hubrise-reconcile-2min') then
    perform cron.unschedule('hubrise-reconcile-2min');
  end if;
  perform cron.schedule('hubrise-reconcile-2min', '*/2 * * * *', $q$select public.call_edge_fn('hubrise-reconcile')$q$);
end
$cron$;

notify pgrst, 'reload schema';

-- VISIBLE CHECK: true when the HubRise structure is back (EMPTY) and the order screens read the
-- 20270205b body. The data that was dropped is NOT back.
select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
          and c.relname in ('hubrise_connections', 'hubrise_oauth_pending', 'hubrise_events', 'hubrise_order_links')) = 4
       and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename like 'hubrise\_%')
       and to_regprocedure('public.hubrise_menu_fingerprint(text)') is not null
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.order_status_feed(uuid)')) = '631a2eb6e89dcbb7d5053d014a7183ff'
       and (to_regclass('cron.job') is null or to_regprocedure('public.call_edge_fn(text, jsonb)') is null
            or (xpath('/row/n/text()', query_to_xml('select count(*) as n from cron.job where jobname = ''hubrise-reconcile-2min''', false, true, '')))[1]::text = '1')
       as hubrise_rolled_back;
