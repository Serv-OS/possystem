-- ROLLBACK of 20270125a_OPS_stock_par_suggest.sql: the one function goes. OPS DB ONLY. Nothing else
-- read it. The Par by day sheet's Suggest button then says it needs the database update. No par
-- that was saved is touched. Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

drop function if exists public.stock_par_suggest(uuid, uuid);

notify pgrst, 'reload schema';
