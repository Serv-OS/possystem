-- 20270106a_OPS_wf_exit_surveys.sql  (possystem 5.12.220, HR feedback 5 Dec 2026)
--
-- Exit surveys: a leaver is sent a link (email, text, app push); their answers go to the owner and
-- show in Back Office, Workforce, Staff, Leavers. One row per survey sent.
--
-- Only the workforce-exit edge function (service role) reads or writes this table. Browsers never
-- touch it: RLS on with no policies, and no grants to anon or authenticated. The link token is
-- stored as a SHA-256 hash, never the token itself.
--
-- Safe to run twice. Adds one table; changes nothing else.

create table if not exists public.wf_exit_surveys (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid,
  location_id   uuid not null references public.locations(id) on delete cascade,
  staff_id      uuid not null references public.wf_staff(id) on delete cascade,
  token_hash    text not null unique,
  sent_at       timestamptz not null default now(),
  sent_via      text[] not null default '{}',
  sent_by       text,
  expires_at    timestamptz not null,
  completed_at  timestamptz,
  answers       jsonb,
  created_at    timestamptz not null default now()
);

-- One survey a person can still answer at a time (sending again refreshes that row's link).
create unique index if not exists wf_exit_surveys_one_open
  on public.wf_exit_surveys (staff_id) where completed_at is null;
create index if not exists wf_exit_surveys_location on public.wf_exit_surveys (location_id, sent_at desc);

alter table public.wf_exit_surveys enable row level security;
revoke all on public.wf_exit_surveys from anon, authenticated;

-- Check: the table is there, RLS is on, and browsers have no rights.
select c.relname, c.relrowsecurity as rls_on,
       has_table_privilege('authenticated', 'public.wf_exit_surveys', 'select') as browser_can_read
from pg_class c where c.relname = 'wf_exit_surveys';
