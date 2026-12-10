-- 20270117a_OPS_segment_offers.sql   (run on the OPS database)
--
-- Peter, 10 Dec 2026: "We need a way to add someone to a list and that then = a discount ... we
-- have people that always get 100% off" and "we have segments, rather than build groups use
-- segments".
--
-- Two additions, both safe to run more than once, neither changes a row that exists today:
--   1. segment_members: the people HAND PICKED into a segment. A segment's rules can now say
--      "is on this segment's hand picked list" (rule field hand_picked), next to the rules it
--      already has (visits, spend, tier ...). The edge functions turn that rule into the list of
--      customer ids before the resolver runs (_shared/segmentAudience.ts), so
--      marketing_resolve_segment itself is NOT changed.
--   2. offers.auto_segment_id: an offer that is given automatically to everyone in a segment.
--      No code is typed: the checkout asks promo-redeem (action 'auto') and gets the member's own
--      code back, so the whole existing promo path (validate, redeem, release, online order
--      checks, receipts, reports) carries it unchanged.
--
-- Only the service role (the edge functions) reads or writes segment_members. No policy is made,
-- so with row level security on, the browser keys can do nothing with it.

create table if not exists public.segment_members (
  segment_id  uuid not null references public.segments(id) on delete cascade,
  customer_id uuid not null,
  org_id      uuid not null,
  source      text not null default 'manual',   -- manual | code | import
  added_by    uuid,
  added_at    timestamptz not null default now(),
  primary key (segment_id, customer_id)
);
create index if not exists segment_members_org_customer_idx on public.segment_members (org_id, customer_id);

alter table public.segment_members enable row level security;
revoke all on table public.segment_members from public, anon, authenticated;
grant select, insert, update, delete on table public.segment_members to service_role;

alter table public.offers add column if not exists auto_segment_id uuid references public.segments(id) on delete set null;
create index if not exists offers_auto_segment_idx on public.offers (org_id, auto_segment_id) where auto_segment_id is not null;

-- Check (read only): both must say true.
select
  to_regclass('public.segment_members') is not null as segment_members_made,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'offers' and column_name = 'auto_segment_id') as offers_column_made;
