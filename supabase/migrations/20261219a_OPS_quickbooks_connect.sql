-- 20261219a_OPS_quickbooks_connect.sql  (5.12.131, QuickBooks slice 1: connect and setup)
--
-- QuickBooks Online, the first slice: connect a site to a QuickBooks company, pick its
-- Location, and choose (or make) the accounts its money goes to. Nothing is posted yet.
--
--   qbo_connections  one row per QuickBooks company (realm id) and environment (sandbox or
--                    production). ONE token set per company, shared by every site that posts
--                    to it, refreshed under a compare and set (the Xero lesson: two refreshes
--                    with one refresh token, the second is refused). Tokens are stored
--                    ENCRYPTED (AES-GCM, key in the edge function secret QBO_TOKEN_KEY), as
--                    Intuit's security requirements ask.
--   qbo_site_links   one row per site: which company, which QuickBooks Location, and the
--                    site's choices (ids, never names). Kept when a site disconnects, so
--                    connecting the same company again brings its setup back.
--   qbo_sync_log     what was sent and what happened (connect, disconnect, accounts made,
--                    and from slice 2 each day), with Intuit's intuit_tid for support.
--
-- Service role only: RLS on and NO policies, so the browser never reads a token. Back Office
-- reads and writes through the qbo-connect and qbo-config edge functions.
--
-- Safe to run twice. No begin or commit (the SQL editor). ASCII only.

create table if not exists public.qbo_connections (
  id                       uuid primary key default gen_random_uuid(),
  org_id                   uuid,
  realm_id                 text not null,
  environment              text not null default 'production' check (environment in ('sandbox', 'production')),
  company_name             text,
  legal_name               text,
  country                  text,
  home_currency            text,
  access_token_enc         text not null,
  refresh_token_enc        text not null,
  access_expires_at        timestamptz not null,
  refresh_expires_at       timestamptz,
  refresh_hard_expires_at  timestamptz,
  scopes                   text,
  connected_by             uuid,
  last_error               text,
  last_error_at            timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (realm_id, environment)
);
alter table public.qbo_connections enable row level security;

create table if not exists public.qbo_site_links (
  location_id        uuid primary key,
  connection_id      uuid references public.qbo_connections(id) on delete set null,
  realm_id           text,
  environment        text check (environment is null or environment in ('sandbox', 'production')),
  qbo_location_id    text,
  qbo_location_name  text,
  mapping            jsonb not null default '{}'::jsonb,
  detail             jsonb not null default '{}'::jsonb,
  auto_daily         boolean not null default false,
  start_date         date,
  linked_by          uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
alter table public.qbo_site_links enable row level security;
create index if not exists qbo_site_links_connection_idx on public.qbo_site_links (connection_id);

create table if not exists public.qbo_sync_log (
  id           uuid primary key default gen_random_uuid(),
  location_id  uuid not null,
  realm_id     text,
  kind         text not null,
  ref_date     date,
  ref_id       text,
  qbo_id       text,
  status       text not null default 'ok',
  intuit_tid   text,
  detail       jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.qbo_sync_log enable row level security;
create unique index if not exists qbo_sync_log_daily_uniq
  on public.qbo_sync_log (location_id, kind, ref_date) where ref_date is not null;
create unique index if not exists qbo_sync_log_ref_uniq
  on public.qbo_sync_log (location_id, kind, ref_id) where ref_id is not null;
create index if not exists qbo_sync_log_loc_created_idx on public.qbo_sync_log (location_id, created_at desc);

revoke all on public.qbo_connections from anon, authenticated;
revoke all on public.qbo_site_links from anon, authenticated;
revoke all on public.qbo_sync_log from anon, authenticated;

-- Check: three rows, rls_on true for each.
select c.relname as table_name, c.relrowsecurity as rls_on
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('qbo_connections', 'qbo_site_links', 'qbo_sync_log')
order by 1;
