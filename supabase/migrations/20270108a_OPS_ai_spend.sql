-- 20270108a_OPS_ai_spend.sql  (possystem 5.12.222, AI Wave 1, Peter 7 Dec 2026)
--
-- The AI spend meter. Every AI call books its worst cost BEFORE it is made (ai_reserve) and is
-- settled with its real cost after (ai_settle). A company over its monthly limit, all companies
-- together over the overall limit, or too many calls in a minute: the call is refused before it
-- costs anything. A company that adds its own Anthropic key pays its own bill: the ServOS limits do
-- not apply to it (the per minute limit still does).
--
--   ai_settings  one row per company: on or off, its monthly limit (null = the default), its own key
--                (encrypted by the ai-ledger edge function; only the last 4 characters readable).
--   ai_usage     one row per AI call: feature, model, tokens, worst cost, real cost.
--
-- Only edge functions (service role) read or write these. Browsers never touch them: RLS on with
-- no policies, no grants to anon or authenticated, and the functions are service role only.
--
-- Safe to run twice. Adds two tables and three functions; changes nothing else.

create table if not exists public.ai_settings (
  org_id            uuid primary key references public.organisations(id) on delete cascade,
  enabled           boolean not null default true,
  monthly_cap_usd   numeric(10,2) check (monthly_cap_usd is null or monthly_cap_usd >= 0),
  own_key_enc       text,
  own_key_last4     text,
  own_key_added_at  timestamptz,
  own_key_added_by  uuid,
  updated_at        timestamptz not null default now(),
  updated_by        uuid
);

create table if not exists public.ai_usage (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null,
  location_id         uuid,
  user_id             uuid,
  feature             text not null,
  model               text,
  key_mode            text not null check (key_mode in ('servos', 'own')),
  status              text not null default 'pending' check (status in ('pending', 'settled', 'failed')),
  worst_usd           numeric(12,6) not null,
  cost_usd            numeric(12,6),
  input_tokens        integer,
  output_tokens       integer,
  cache_read_tokens   integer,
  cache_write_tokens  integer,
  web_uses            integer,
  created_at          timestamptz not null default now(),
  settled_at          timestamptz
);

create index if not exists ai_usage_org_time on public.ai_usage (org_id, created_at desc);
create index if not exists ai_usage_time_servos on public.ai_usage (created_at) where key_mode = 'servos';

alter table public.ai_settings enable row level security;
alter table public.ai_usage enable row level security;
revoke all on public.ai_settings from anon, authenticated;
revoke all on public.ai_usage from anon, authenticated;

-- What a row counts towards a limit: its real cost once settled, else its worst cost (a call whose
-- result never came back counts high, so the meter can only over count).
create or replace function public.ai_usage_counted(u public.ai_usage)
returns numeric language sql immutable as $$
  select case when u.status = 'pending' then u.worst_usd else coalesce(u.cost_usd, 0) end
$$;

-- Book a call. Returns { ok, id, key_mode, own_key_enc, reason, company_spent, company_cap }.
create or replace function public.ai_reserve(
  p_location uuid, p_user uuid, p_feature text, p_model text, p_worst numeric,
  p_default_cap numeric, p_global_cap numeric, p_rate integer, p_org uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_set public.ai_settings;
  v_mode text;
  v_cap numeric;
  v_spent numeric;
  v_global numeric;
  v_calls integer;
  v_month timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_id uuid;
begin
  -- the company comes from the venue; a company wide job (team chat) names the company instead
  if p_location is not null then
    select org_id into v_org from public.locations where id = p_location;
  else
    select id into v_org from public.organisations where id = p_org;
  end if;
  if v_org is null then return jsonb_build_object('ok', false, 'reason', 'no_venue'); end if;

  -- one company at a time, and the ServOS key as a whole, so two calls cannot both slip under a limit
  perform pg_advisory_xact_lock(hashtext('ai_spend:' || v_org::text));

  select * into v_set from public.ai_settings where org_id = v_org;
  if found and v_set.enabled = false then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
  v_mode := case when found and coalesce(v_set.own_key_enc, '') <> '' then 'own' else 'servos' end;

  -- per feature, so a busy team chat never holds up the assistant
  select count(*) into v_calls from public.ai_usage
   where org_id = v_org and feature = left(coalesce(p_feature, 'other'), 40) and created_at > now() - interval '1 minute';
  -- team chat's safety check runs on every message (a fraction of a cent each), so a busy minute
  -- never leaves messages unchecked: it is not held to the per minute limit
  if coalesce(p_feature, '') <> 'team_chat' and v_calls >= greatest(coalesce(p_rate, 40), 1) then
    return jsonb_build_object('ok', false, 'reason', 'rate');
  end if;

  v_cap := coalesce(v_set.monthly_cap_usd, p_default_cap, 20);
  select coalesce(sum(public.ai_usage_counted(u)), 0) into v_spent
    from public.ai_usage u where u.org_id = v_org and u.key_mode = 'servos' and u.created_at >= v_month;

  if v_mode = 'servos' then
    if v_spent + p_worst > v_cap then
      return jsonb_build_object('ok', false, 'reason', 'company_limit', 'company_spent', v_spent, 'company_cap', v_cap);
    end if;
    perform pg_advisory_xact_lock(hashtext('ai_spend:servos'));
    select coalesce(sum(public.ai_usage_counted(u)), 0) into v_global
      from public.ai_usage u where u.key_mode = 'servos' and u.created_at >= v_month;
    if v_global + p_worst > coalesce(p_global_cap, 300) then
      return jsonb_build_object('ok', false, 'reason', 'global_limit');
    end if;
  end if;

  insert into public.ai_usage (org_id, location_id, user_id, feature, model, key_mode, worst_usd)
  values (v_org, p_location, p_user, left(coalesce(p_feature, 'other'), 40), left(p_model, 60), v_mode, greatest(coalesce(p_worst, 0), 0))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'key_mode', v_mode,
    'own_key_enc', case when v_mode = 'own' then v_set.own_key_enc else null end,
    'company_spent', v_spent, 'company_cap', v_cap);
end $$;

-- Settle a booked call with what it really cost (p_ok false: the call failed and cost nothing).
create or replace function public.ai_settle(
  p_id uuid, p_ok boolean, p_cost numeric, p_input integer, p_output integer,
  p_cache_read integer, p_cache_write integer, p_web integer
) returns void
language sql security definer set search_path = public as $$
  update public.ai_usage set
    status = case when p_ok then 'settled' else 'failed' end,
    cost_usd = greatest(coalesce(p_cost, 0), 0),
    input_tokens = p_input, output_tokens = p_output,
    cache_read_tokens = p_cache_read, cache_write_tokens = p_cache_write, web_uses = p_web,
    settled_at = now()
  where id = p_id and status = 'pending';
$$;

-- This month for one company: totals, by feature, by site, by day. Aggregated in the database, so
-- a busy month is never cut short by the 1,000 row read limit.
create or replace function public.ai_month_summary(p_org uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with m as (
    select u.*, public.ai_usage_counted(u) as counted
    from public.ai_usage u
    where u.org_id = p_org and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
  )
  select jsonb_build_object(
    'servos_usd', coalesce((select sum(counted) from m where key_mode = 'servos'), 0),
    'own_usd', coalesce((select sum(counted) from m where key_mode = 'own'), 0),
    'calls', (select count(*) from m),
    'by_feature', coalesce((select jsonb_agg(jsonb_build_object('feature', feature, 'usd', usd, 'calls', n) order by usd desc)
       from (select feature, sum(counted) usd, count(*) n from m group by feature) f), '[]'::jsonb),
    'by_location', coalesce((select jsonb_agg(jsonb_build_object('location_id', location_id, 'usd', usd, 'calls', n) order by usd desc)
       from (select location_id, sum(counted) usd, count(*) n from m group by location_id) l), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'usd', usd) order by d)
       from (select (created_at at time zone 'utc')::date d, sum(counted) usd from m group by 1) x), '[]'::jsonb)
  )
$$;

-- Everyone on the ServOS key this month (the ai-ledger reports it to the ServOS team only).
create or replace function public.ai_servos_month_usd()
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(public.ai_usage_counted(u)), 0) from public.ai_usage u
  where u.key_mode = 'servos' and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
$$;

revoke all on function public.ai_usage_counted(public.ai_usage) from public, anon, authenticated;
revoke all on function public.ai_reserve(uuid, uuid, text, text, numeric, numeric, numeric, integer, uuid) from public, anon, authenticated;
revoke all on function public.ai_settle(uuid, boolean, numeric, integer, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.ai_month_summary(uuid) from public, anon, authenticated;
revoke all on function public.ai_servos_month_usd() from public, anon, authenticated;
grant execute on function public.ai_reserve(uuid, uuid, text, text, numeric, numeric, numeric, integer, uuid) to service_role;
grant execute on function public.ai_settle(uuid, boolean, numeric, integer, integer, integer, integer, integer) to service_role;
grant execute on function public.ai_month_summary(uuid) to service_role;
grant execute on function public.ai_servos_month_usd() to service_role;
grant execute on function public.ai_usage_counted(public.ai_usage) to service_role;

-- Check (expect: 2 tables, rls on, no policies, browsers cannot read)
select c.relname, c.relrowsecurity as rls_on,
  (select count(*) from pg_policies p where p.tablename = c.relname) as policies,
  has_table_privilege('authenticated', c.oid, 'select') as browser_can_read
from pg_class c where c.relname in ('ai_settings', 'ai_usage') order by 1;
