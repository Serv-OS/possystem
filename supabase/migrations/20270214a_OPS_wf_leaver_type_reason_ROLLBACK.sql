-- Rollback of 20270214a: drops the two leaver columns (their words are lost) and regrants.
-- Deploy the 5.12.353 staff-portal and bamboohr functions first, or leave them: both work without the columns.
alter table public.wf_staff drop constraint if exists wf_staff_leaver_type_len;
alter table public.wf_staff drop constraint if exists wf_staff_leaver_reason_len;
alter table public.wf_staff drop column if exists leaver_type;
alter table public.wf_staff drop column if exists leaver_reason;
select public.wf_staff_regrant_api() as columns_granted;
notify pgrst, 'reload schema';
