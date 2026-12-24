-- ROLLBACK for 20270212a_OPS_close_ordering_early.sql (Ops database).
-- Removes Close ordering early: every site opens again at once, and the record of who closed what goes.
begin;
drop function if exists public.set_ordering_closed(uuid, text[], boolean, text, text);
drop function if exists public.ordering_closed_state(uuid);
drop table if exists public.ordering_pin_tries;
drop table if exists public.ordering_closed_log;
drop table if exists public.ordering_closed;
commit;
