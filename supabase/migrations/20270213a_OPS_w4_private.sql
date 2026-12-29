-- 20270213a (5.12.349): a Form W-4 file is private, like an I-9 or right to work file.
-- A W-4 carries the full Social Security number. Until now wf_is_identity_doc covered only
-- RTW, I9, passport, visa and id, so any manager with the site could open a W-4 (files are
-- stored as <type>-<stamp>.<ext>; the W-4 type is 'W4', regionPack.js). Now only a login that
-- may see payroll details (wf_can_see_payroll_details_at, 20261121a) opens it.
-- Safe to run twice. Changes no data. Rollback: 20270213a_OPS_w4_private_ROLLBACK.sql
do $$
begin
  if to_regclass('public.billing_state') is not null then
    raise exception 'This is the Platform database. Run 20270213a in Ops (tbetcegmszzotrwdtqhi). Nothing was changed.';
  end if;
  if to_regprocedure('public.wf_can_see_payroll_details_at(text)') is null then
    raise exception 'Run 20261121a first. Nothing was changed.';
  end if;
end $$;

create or replace function public.wf_is_identity_doc(p_name text)
returns boolean
language sql
immutable
as $fn$
  select coalesce(p_name, '') ~ '(^|/)(RTW|rtw|I9|i9|W4|w4|passport|visa|id)-[0-9]+\.[A-Za-z0-9]+$'
$fn$;
revoke all on function public.wf_is_identity_doc(text) from public;
grant execute on function public.wf_is_identity_doc(text) to anon, authenticated, service_role;

-- Check: a W-4 and an I-9 are private, a food handler card is not. Expect t|t|f
select public.wf_is_identity_doc('loc/staff/W4-1786118689324.pdf'),
       public.wf_is_identity_doc('loc/staff/I9-1786118689325.jpg'),
       public.wf_is_identity_doc('loc/staff/foodHandler-1786118689326.pdf');
