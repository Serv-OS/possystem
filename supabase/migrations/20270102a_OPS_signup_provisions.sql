-- 20270102a_OPS_signup_provisions.sql (ADDITIVE, safe to run twice)
--
-- Website self serve sign up, stage 2 (3 Dec 2026). The CRM asks ServOS
-- (edge function signup-provision) to create a customer's account once they
-- have paid. One row per CRM sign up, so the same sign up sent twice (a retry,
-- a timeout) never makes two companies, two owners or two of a site: the
-- function picks up where it stopped.
--
-- Only the service role reads or writes it. No policies: RLS on, nothing open.

create table if not exists public.signup_provisions (
  request_id     text primary key,
  org_id         uuid references public.organisations(id) on delete set null,
  owner_user_id  uuid,
  existing_org   boolean not null default false,
  sites          jsonb not null default '{}'::jsonb,   -- site key -> { location_id, venue_code, platform_location_id }
  status         text not null default 'started' check (status in ('started', 'done', 'failed')),
  error          text,
  password_email_sent boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table public.signup_provisions enable row level security;
revoke all on public.signup_provisions from anon, authenticated;

-- Check: the table is there, with RLS on.
select relname, relrowsecurity from pg_class where relname = 'signup_provisions';
