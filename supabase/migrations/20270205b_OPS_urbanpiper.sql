-- 20270205b_OPS_urbanpiper.sql   OPS database. Safe to run twice. ASCII only. Runs AFTER 20270205a.
-- Stage 3 of the UrbanPiper work: the tables the urbanpiper-* edge functions keep, the order screens
-- reading "completed on the platform" for an UrbanPiper order, a menu fingerprint for the automatic
-- menu push, and the 2 minute reconcile job.
--
--  1. urbanpiper_connections   one row per site (PK location_id): the UrbanPiper business (biz_id),
--                              the site's own API user and key when it has one (SECRET, never returned
--                              to a browser; empty = the partner key in the function secrets), the
--                              store ref and settings, the state of each platform (store_action), the
--                              menu push state with its errors and warnings, the stock state, the
--                              site's policy (which platforms accept on their own tablet, which ServOS
--                              accepts by itself, default prep time, auto print, menus, alcohol
--                              categories), a pause, the webhooks,
--                              the menu fingerprints and the times things last happened.
--  2. urbanpiper_events        every webhook UrbanPiper sends, raw, once (dedupe_key is unique), with
--                              processed_at, attempts, the last error, and failed_final (an order
--                              that could not be taken after UrbanPiper's last try: the watchdog pages). The webhook answers at once
--                              and processes after; the reconcile run picks up anything not processed.
--  3. urbanpiper_order_links   order_queue ref <-> UrbanPiper order: store, business, platform, how it
--                              is delivered, the platform's own order id, the state UrbanPiper last
--                              told us, whether the platform accepted it already, what we last pushed
--                              and any push error (the reconcile run retries it, 5 tries at most;
--                              push_error_final once it gives up).
--  4. urbanpiper_requests      UrbanPiper answers menu, store, stock and store toggle calls later, by
--                              callback, with the reference it gave: one row per call, its kind,
--                              status and errors. A queued row (no reference yet) is the next step of
--                              a menu push (the store call waits for the master call's callback).
--     All four: RLS on, NO policies, no grants to anon or authenticated (service role only), exactly
--     like the hubrise tables. The Back Office reads them through urbanpiper-connect.
--  5. urbanpiper_menu_fingerprint(text)  hubrise_menu_fingerprint's live text with its own connection
--     row (menus, alcohol categories, platforms) in place of the HubRise one. Service role only.
--  6. order_status_feed: the body 20270205a writes, with ONE change: an UrbanPiper order whose platform
--     says Completed (the rider has it) counts as collected, the way a HubRise order's completed link
--     always has. The md5 of the 20270205a body is checked first: run 20270205a before this file.
--  7. pg_cron job urbanpiper-reconcile-2min: select public.call_edge_fn('urbanpiper-reconcile'), the
--     same bridge and vault key as hubrise-reconcile-2min (20260805b).
--
-- ORDER: deploy the seven urbanpiper-* functions first (urbanpiper-webhook with --no-verify-jwt), then
-- run this file. Nothing reaches UrbanPiper until a site is connected in the Back Office.
-- Undo: 20270205b_OPS_urbanpiper_ROLLBACK.sql.
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction, so any
-- error means nothing changed.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This file is for the OPS database (tbetcegmszzotrwdtqhi). This is not it. Nothing was changed.';
  end if;
  if to_regclass('public.order_queue') is null or to_regclass('public.hubrise_order_links') is null
     or to_regclass('public.order_status_displays') is null then
    raise exception 'order_queue, hubrise_order_links or order_status_displays is missing: not the OPS DB this file was written for. Nothing was changed.';
  end if;
  if to_regprocedure('public.call_edge_fn(text, jsonb)') is null then
    raise exception 'public.call_edge_fn(text, jsonb) is missing. Apply 20260805b_edge_cron_bridge.sql first. Nothing was changed.';
  end if;
end
$guard$;

-- order_status_feed must be the body 20270205a writes, or the body this file writes (run twice).
do $bodies$
declare v_now text;
begin
  select md5(p.prosrc) into v_now from pg_proc p where p.oid = to_regprocedure('public.order_status_feed(uuid)');
  if v_now is null then
    raise exception 'order_status_feed(uuid) is missing. Nothing was changed.';
  end if;
  if v_now = '53828aa476b087664bc6d9158600d8f2' then
    raise exception 'order_status_feed is still the body from before 20270205a. Run 20270205a_OPS_delivery_app_source.sql first. Nothing was changed.';
  end if;
  if v_now <> '5c1e443b70884f555045a73d5a2d752e' and v_now <> '631a2eb6e89dcbb7d5053d014a7183ff' then
    raise exception 'order_status_feed is not the body this file was written against (md5 %). Nothing was changed.', v_now;
  end if;
end
$bodies$;

set local lock_timeout = '3s';

-- 1. Connections ---------------------------------------------------------------------------------
create table if not exists public.urbanpiper_connections (
  location_id            text primary key,                 -- Ops location id
  company_id             uuid,
  biz_id                 text not null,                    -- UrbanPiper business id (X-UPR-Biz-Id)
  api_username           text,                             -- this site's own API user, null = the partner key
  api_key                text,                             -- SECRET, service role only, never returned
  store_ref              text not null,                    -- ref_id of the store at UrbanPiper (default: location_id)
  up_store_id            text,                             -- UrbanPiper's own id for the store
  status                 text not null default 'connected' check (status in ('connected', 'error', 'disconnected')),
  store                  jsonb not null default '{}'::jsonb, -- the store settings last saved (name, address, timings, platforms...)
  store_state            text not null default 'none' check (store_state in ('none', 'sending', 'done', 'failed')),
  store_error            text,
  store_pushed_at        timestamptz,
  platforms              jsonb not null default '{}'::jsonb, -- per platform state from store_action: { code: { state, ok, reason, editable, at } }
  menu_state             text not null default 'none' check (menu_state in ('none', 'sending', 'waiting', 'done', 'failed')),
  menu_step              text check (menu_step is null or menu_step in ('master', 'store', 'publish')),
  menu_request_id        text,                             -- the reference the push waits on
  menu_step_at           timestamptz,
  menu_last_push_at      timestamptz,
  menu_done_at           timestamptz,
  menu_error             text,                             -- a plain sentence when the push as a whole failed
  menu_errors            jsonb not null default '[]'::jsonb, -- [{ entity, ref, name, message }] from the callbacks
  menu_warnings          jsonb not null default '[]'::jsonb, -- [{ code, ref, name, message }] from our own checks
  menu_counts            jsonb not null default '{}'::jsonb,
  menu_publish           jsonb not null default '{}'::jsonb, -- per platform publish result
  menu_refs              jsonb,                            -- item and option refs last sent (stock follows them)
  menu_fingerprint       text,
  menu_fingerprint_at    timestamptz,
  menu_pushed_fingerprint text,
  menu_pending_fingerprint text,
  master_payload_key     text,
  store_payload_key      text,
  menu_auto_tried_at     timestamptz,
  auto_menu              boolean not null default true,
  last_menu_call_at      timestamptz,                      -- 1 menu call per 5 seconds per business
  stock_out_ids          jsonb,                            -- refs sold out at UrbanPiper as last sent (null = not yet)
  stock_pushed_at        timestamptz,
  stock_errors           jsonb not null default '[]'::jsonb,
  stock_dirty            boolean not null default false,
  platform_accepts       jsonb not null default '{}'::jsonb, -- { code: true } = accepted on the platform's own tablet
  auto_accept            jsonb not null default '{}'::jsonb, -- { code: true } = ServOS accepts that platform's orders by itself
  default_prep_minutes   integer not null default 15 check (default_prep_minutes between 1 and 180), -- urbanpiper-map.ts UP_PREP_MINUTES
  auto_print_receipt     boolean not null default true,
  menu_ids               text[] not null default '{}',
  alcohol_category_ids   text[],                           -- null = not set (a warning on every item)
  paused                 jsonb,                            -- { until, platforms, at } while ordering is paused
  webhooks               jsonb not null default '{}'::jsonb, -- { ok, registered_at, ids, missing, error }
  last_event_at          timestamptz,
  last_order_at          timestamptz,
  last_reconcile_at      timestamptz,
  replay_at              timestamptz,                      -- the last Webhook Order Retry call (2 an hour)
  last_error             text,
  connected_by           uuid,
  connected_at           timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists urbanpiper_connections_biz_store_idx on public.urbanpiper_connections (biz_id, store_ref);
comment on table public.urbanpiper_connections is 'UrbanPiper (delivery apps) per site. api_key is a secret: service role only, read through urbanpiper-connect. 20270205b.';

-- 2. Events --------------------------------------------------------------------------------------
create table if not exists public.urbanpiper_events (
  id            bigserial primary key,
  dedupe_key    text not null,
  event_type    text,
  biz_id        text,
  location_id   text,
  ref           text,
  payload       jsonb,
  status        text not null default 'received' check (status in ('received', 'processed', 'error', 'skipped')),
  attempts      integer not null default 0,
  error         text,
  failed_final  boolean not null default false,            -- an order UrbanPiper will not send again: the watchdog pages
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  constraint urbanpiper_events_dedupe unique (dedupe_key)
);
create index if not exists urbanpiper_events_waiting_idx on public.urbanpiper_events (received_at) where processed_at is null;
create index if not exists urbanpiper_events_loc_idx on public.urbanpiper_events (location_id, received_at desc);

-- 3. Order links ---------------------------------------------------------------------------------
create table if not exists public.urbanpiper_order_links (
  ref                text primary key,                     -- order_queue.ref, UP-<UrbanPiper order id>
  location_id        text not null,
  up_order_id        text not null,
  up_store_id        text,
  store_ref          text,
  biz_id             text,
  channel            text,                                 -- platform code (deliveroo, ubereats, ...)
  channel_name       text,                                 -- the name staff see (Deliveroo, Uber Eats, ...)
  service_type       text,                                 -- delivery | collection | eat_in
  delivery_type      text,                                 -- partner | self | pickup
  platform_order_id  text,
  up_state           text,                                 -- the state UrbanPiper last told us
  last_state_at      timestamptz,
  platform_accepted  boolean not null default false,
  prep_adjustable    boolean not null default false,
  modified_from      text,                                 -- the ref this order replaced (an edited order)
  pushed_status      text,                                 -- the last status we sent
  push_action        text,                                 -- our action whose push failed (the reconcile run retries it)
  push_error         text,
  push_attempts      integer not null default 0,
  push_error_final   boolean not null default false,       -- given up (5 tries, or a refusal): shown on the POS
  pushed_at          timestamptz,
  rider              jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index if not exists urbanpiper_order_links_up_id_idx on public.urbanpiper_order_links (up_order_id);
create index if not exists urbanpiper_order_links_loc_idx on public.urbanpiper_order_links (location_id);
create index if not exists urbanpiper_order_links_push_error_idx on public.urbanpiper_order_links (location_id) where push_error is not null;

-- 4. Requests (async callbacks) ------------------------------------------------------------------
create table if not exists public.urbanpiper_requests (
  id            uuid primary key default gen_random_uuid(),
  reference_id  text,
  location_id   text,
  biz_id        text,
  kind          text not null check (kind in ('menu_master', 'menu_store', 'menu_publish', 'store', 'stock', 'store_toggle', 'webhook_retry')),
  status        text not null default 'waiting' check (status in ('queued', 'waiting', 'done', 'failed', 'timed_out')),
  payload       jsonb,
  payload_key   text,
  result        jsonb,
  errors        jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  done_at       timestamptz,
  updated_at    timestamptz not null default now(),
  constraint urbanpiper_requests_reference unique (reference_id)
);
-- Columns added in review round 2 (17 Dec), also on a database that ran an earlier copy of this file.
alter table public.urbanpiper_connections add column if not exists auto_accept jsonb not null default '{}'::jsonb;
alter table public.urbanpiper_events add column if not exists failed_final boolean not null default false;
alter table public.urbanpiper_order_links add column if not exists push_attempts integer not null default 0;
alter table public.urbanpiper_order_links add column if not exists push_error_final boolean not null default false;
-- Round 3: prep minutes are 1 to 180 everywhere (urbanpiper-map.ts UP_PREP_MINUTES); an earlier copy allowed 0 to 240.
alter table public.urbanpiper_connections drop constraint if exists urbanpiper_connections_default_prep_minutes_check;
alter table public.urbanpiper_connections add constraint urbanpiper_connections_default_prep_minutes_check
  check (default_prep_minutes between 1 and 180) not valid;
create index if not exists urbanpiper_events_failed_idx on public.urbanpiper_events (received_at desc) where failed_final;

create index if not exists urbanpiper_requests_loc_idx on public.urbanpiper_requests (location_id, created_at desc);
create index if not exists urbanpiper_requests_open_idx on public.urbanpiper_requests (status) where status in ('queued', 'waiting');

-- Service role only: RLS on, no policies, nothing granted to the API roles.
alter table public.urbanpiper_connections enable row level security;
alter table public.urbanpiper_events enable row level security;
alter table public.urbanpiper_order_links enable row level security;
alter table public.urbanpiper_requests enable row level security;
do $grants$
begin
  execute 'revoke all on table public.urbanpiper_connections, public.urbanpiper_events, public.urbanpiper_order_links, public.urbanpiper_requests from public';
  execute 'revoke all on table public.urbanpiper_connections, public.urbanpiper_events, public.urbanpiper_order_links, public.urbanpiper_requests from anon, authenticated';
  execute 'revoke all on sequence public.urbanpiper_events_id_seq from anon, authenticated';
  execute 'grant all on table public.urbanpiper_connections, public.urbanpiper_events, public.urbanpiper_order_links, public.urbanpiper_requests to service_role';
  execute 'grant usage, select on sequence public.urbanpiper_events_id_seq to service_role';
exception when undefined_object then null;
end
$grants$;

-- 5. Menu fingerprint ----------------------------------------------------------------------------
create or replace function public.urbanpiper_menu_fingerprint(p_location_id text)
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
    (select coalesce(array_to_string(u.menu_ids, ','), '') || ':' || coalesce(array_to_string(u.alcohol_category_ids, ','), '-')
            || ':' || coalesce((u.store -> 'platforms')::text, '')
       from public.urbanpiper_connections u where u.location_id = p_location_id),
    (select coalesce(string_agg(md5(t::text), ',' order by t.menu_item_id), '') from public.menu_item_stock_facts t where t.location_id = p_location_id)
  ));
$function$;
revoke all on function public.urbanpiper_menu_fingerprint(text) from public;
do $fp$
begin
  execute 'revoke all on function public.urbanpiper_menu_fingerprint(text) from anon, authenticated';
  execute 'grant execute on function public.urbanpiper_menu_fingerprint(text) to service_role';
exception when undefined_object then null;
end
$fp$;

-- 6. Order screens: completed on the platform counts as collected --------------------------------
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

-- 7. The reconcile job, every 2 minutes, through the vault held bridge (20260805b) ---------------
do $cron$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise warning 'pg_cron is not installed on this database. urbanpiper-reconcile-2min was NOT scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'urbanpiper-reconcile-2min') then
    perform cron.unschedule('urbanpiper-reconcile-2min');
  end if;
  perform cron.schedule('urbanpiper-reconcile-2min', '*/2 * * * *', $q$select public.call_edge_fn('urbanpiper-reconcile')$q$);
end
$cron$;

notify pgrst, 'reload schema';

-- Verify after applying (the job, one tick later):
--   select jobname, schedule, active from cron.job where jobname = 'urbanpiper-reconcile-2min';
--   select id, status_code, left(content, 300) from net._http_response order by id desc limit 3;
-- A healthy idle tick answers {"ok":true,"locations":0,...}. To pause it without deleting it:
--   select cron.alter_job((select jobid from cron.job where jobname = 'urbanpiper-reconcile-2min'), active := false);

-- VISIBLE CHECK (the SQL editor shows this last result): true when every part is in place.
select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
          and c.relname in ('urbanpiper_connections', 'urbanpiper_events', 'urbanpiper_order_links', 'urbanpiper_requests')) = 4
       and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename like 'urbanpiper\_%')
       and to_regprocedure('public.urbanpiper_menu_fingerprint(text)') is not null
       and (select count(*) from information_schema.columns c where c.table_schema = 'public'
              and ((c.table_name = 'urbanpiper_connections' and c.column_name = 'auto_accept')
                or (c.table_name = 'urbanpiper_events' and c.column_name = 'failed_final')
                or (c.table_name = 'urbanpiper_order_links' and c.column_name in ('push_attempts', 'push_error_final')))) = 4
       and (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.order_status_feed(uuid)')) = '631a2eb6e89dcbb7d5053d014a7183ff'
       and (not exists (select 1 from pg_extension where extname = 'pg_cron')
            or (xpath('/row/n/text()', query_to_xml('select count(*) as n from cron.job where jobname = ''urbanpiper-reconcile-2min''', false, true, '')))[1]::text = '1')
       as urbanpiper_ready;
