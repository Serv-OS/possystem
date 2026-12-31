-- 20270214a (5.12.354): why a leaver left. Two plain text fields on the staff record, filled when a
-- manager archives someone in Workforce: the type (Resignation, Termination ...) and the reason
-- (Relocation, Other Employment ...). The words are the company's own BambooHR lists when the
-- BambooHR link is connected, else ServOS's built in list. The BambooHR link sends them with the
-- leaver (matched to BambooHR's options by name). Reinstating the person clears them.
-- Written only by the staff-portal edge function (service role); readable like the other columns.
-- Safe to run twice. Changes no data. Rollback: 20270214a_OPS_wf_leaver_type_reason_ROLLBACK.sql
do $$
begin
  if to_regclass('public.billing_state') is not null then
    raise exception 'This is the Platform database. Run 20270214a in Ops (tbetcegmszzotrwdtqhi). Nothing was changed.';
  end if;
  if to_regclass('public.wf_staff') is null or to_regprocedure('public.wf_staff_regrant_api()') is null then
    raise exception 'wf_staff or wf_staff_regrant_api is missing (20261104a). Nothing was changed.';
  end if;
end $$;

alter table public.wf_staff add column if not exists leaver_type text;
alter table public.wf_staff add column if not exists leaver_reason text;

alter table public.wf_staff drop constraint if exists wf_staff_leaver_type_len;
alter table public.wf_staff add constraint wf_staff_leaver_type_len check (leaver_type is null or char_length(leaver_type) between 1 and 120);
alter table public.wf_staff drop constraint if exists wf_staff_leaver_reason_len;
alter table public.wf_staff add constraint wf_staff_leaver_reason_len check (leaver_reason is null or char_length(leaver_reason) between 1 and 120);

comment on column public.wf_staff.leaver_type is 'Why they left, the type (Resignation, Termination ...). Set when archived as a leaver, cleared on reinstate. 20270214a.';
comment on column public.wf_staff.leaver_reason is 'Why they left, the reason (Relocation ...). Set when archived as a leaver, cleared on reinstate. 20270214a.';

-- The column grants (wf_staff has column level grants): INSERT, UPDATE and SELECT for the new columns.
select public.wf_staff_regrant_api() as columns_granted;

-- The API sees the new columns at once (else archiving would save without them until the next reload).
notify pgrst, 'reload schema';

-- Check: expect 2 | t
select count(*) as new_columns,
       has_column_privilege('authenticated', 'public.wf_staff', 'leaver_type', 'SELECT') as readable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'wf_staff' and column_name in ('leaver_type', 'leaver_reason');
