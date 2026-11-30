-- 20261227c_OPS_chat_read_times.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds one table, one trigger and one read        #
-- #  function. Changes no existing row. Safe to run twice, safe in service.   #
-- ############################################################################
--
-- WHY (Mozz feedback, Peter 30 Nov 2026): on an announcement, managers want to see who has seen
-- it, WHEN, and who has not. Team chat keeps one read marker per person per chat
-- (chat_members.last_read_message_id), so "Seen by" knows who but not when.
--
-- WHAT:
--   1. chat_read_times: one row each time a person's read marker moves forward in an
--      Announcements chat (who, up to which message, when). Nothing else is stored.
--   2. A trigger on chat_members fills it. chat_read and chat_send are not changed.
--   3. A start row for everyone's marker today, with no time (read before times were kept), so an
--      older announcement shows the name without a wrong time.
--   4. chat_seen_times(member, chat, message): for the sender of that message, a chat admin or the
--      owner, the time each person first read up to it. The team-chat function calls it
--      (action seen.list, app 5.12.173). Before this file runs, the screens show names only.
--
-- READS: members of the chat may read the rows (same rule as chat_members). Nobody but the
-- database writes them.
--
-- UNDO: 20261227c_OPS_chat_read_times_ROLLBACK.sql

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.chat_members') is null then
    raise exception 'Team chat (20261103a) is not on this database. Nothing was changed.';
  end if;
end
$guard$;

-- 1. The table ------------------------------------------------------------------
create table if not exists public.chat_read_times (
  conversation_id uuid not null,
  member_id uuid not null,
  org_id uuid not null,
  message_id bigint not null,
  read_at timestamptz,
  primary key (conversation_id, member_id, message_id),
  foreign key (conversation_id, org_id) references public.chat_conversations (id, org_id) on delete cascade,
  foreign key (member_id, org_id) references public.chat_profiles (id, org_id) on delete cascade
);
create index if not exists chat_read_times_conv_msg on public.chat_read_times (conversation_id, message_id);
comment on table public.chat_read_times is
  'Announcements read times: a row each time a person''s read marker moves forward (who, up to which message, when). read_at null = read before times were kept. Filled by a trigger on chat_members (20261227c, app 5.12.173).';

alter table public.chat_read_times enable row level security;
alter table public.chat_read_times force row level security;
revoke all on public.chat_read_times from public, anon, authenticated;
grant all on public.chat_read_times to service_role;
grant select on public.chat_read_times to authenticated;
drop policy if exists chat_read_times_member_read on public.chat_read_times;
create policy chat_read_times_member_read on public.chat_read_times for select to authenticated
  using (conversation_id in (select public.chat_my_conversation_ids()));

-- 2. The trigger ----------------------------------------------------------------
create or replace function public._chat_read_time_log() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if new.last_read_message_id is not null
     and new.last_read_message_id > coalesce(old.last_read_message_id, 0)
     and exists (select 1 from public.chat_conversations c where c.id = new.conversation_id and c.kind = 'announce') then
    insert into public.chat_read_times (conversation_id, member_id, org_id, message_id, read_at)
    values (new.conversation_id, new.member_id, new.org_id, new.last_read_message_id, now())
    on conflict do nothing;
  end if;
  return new;
end
$f$;

drop trigger if exists chat_members_read_time on public.chat_members;
create trigger chat_members_read_time after update of last_read_message_id on public.chat_members
  for each row execute function public._chat_read_time_log();

-- 3. Start rows: what each person had read before today, with no time ---------
insert into public.chat_read_times (conversation_id, member_id, org_id, message_id, read_at)
select m.conversation_id, m.member_id, m.org_id, m.last_read_message_id, null
  from public.chat_members m join public.chat_conversations c on c.id = m.conversation_id and c.kind = 'announce'
 where m.last_read_message_id is not null
on conflict do nothing;

-- 4. The read -------------------------------------------------------------------
-- For each person whose marker has reached the message: the first row at or past it (markers only
-- move forward, so that is when they first read it). read_at null = before times were kept.
create or replace function public.chat_seen_times(p_member uuid, p_conversation uuid, p_message bigint) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  g record;
  v_sender uuid;
begin
  select * into g from public._chat_gate(p_member, p_conversation);
  if g.code is not null then return jsonb_build_object('ok', false, 'code', g.code); end if;
  select sender_member_id into v_sender from public.chat_messages where id = p_message and conversation_id = p_conversation;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if v_sender is distinct from p_member and (g.m).role <> 'admin' and g.pw_level <> 'owner' then
    return jsonb_build_object('ok', false, 'code', 'not_allowed');
  end if;
  return jsonb_build_object('ok', true, 'reads', coalesce((
    select jsonb_agg(jsonb_build_object('member_id', f.member_id, 'read_at', f.read_at))
      from (select distinct on (t.member_id) t.member_id, t.read_at
              from public.chat_read_times t
             where t.conversation_id = p_conversation and t.message_id >= p_message
             order by t.member_id, t.message_id
             limit 3000) f), '[]'::jsonb));
end
$f$;

revoke all on function public._chat_read_time_log() from public, anon, authenticated;
revoke all on function public.chat_seen_times(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.chat_seen_times(uuid, uuid, bigint) to service_role;

-- Check row. Expected: has_table true, has_trigger true, has_function true, start_rows = the number
-- of people with a read marker in an Announcements chat (any number, 0 is fine on a new company).
select
  to_regclass('public.chat_read_times') is not null as has_table,
  exists (select 1 from pg_trigger where tgname = 'chat_members_read_time' and not tgisinternal) as has_trigger,
  to_regprocedure('public.chat_seen_times(uuid, uuid, bigint)') is not null as has_function,
  (select count(*) from public.chat_read_times where read_at is null) as start_rows;
