-- 20261227c_OPS_chat_read_times_ROLLBACK.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20261227c. Deletes the announcement read times kept
-- since; "Seen by" goes back to names only (the app keeps working without them).

drop trigger if exists chat_members_read_time on public.chat_members;
drop function if exists public._chat_read_time_log();
drop function if exists public.chat_seen_times(uuid, uuid, bigint);
drop table if exists public.chat_read_times;

-- CHECK. Expected: has_table false, has_trigger false, has_function false.
select
  to_regclass('public.chat_read_times') is not null as has_table,
  exists (select 1 from pg_trigger where tgname = 'chat_members_read_time' and not tgisinternal) as has_trigger,
  to_regprocedure('public.chat_seen_times(uuid, uuid, bigint)') is not null as has_function;
