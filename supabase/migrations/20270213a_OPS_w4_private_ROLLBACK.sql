-- Rollback of 20270213a: W-4 files go back to being readable by any manager with the site (the 20261121a rule).
create or replace function public.wf_is_identity_doc(p_name text)
returns boolean
language sql
immutable
as $fn$
  select coalesce(p_name, '') ~ '(^|/)(RTW|rtw|I9|i9|passport|visa|id)-[0-9]+\.[A-Za-z0-9]+$'
$fn$;
revoke all on function public.wf_is_identity_doc(text) from public;
grant execute on function public.wf_is_identity_doc(text) to anon, authenticated, service_role;
