-- 20261202c_OPS_id_check_scan_columns.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Peter runs this in the SQL editor. Safe to run twice.
--
-- WHY (Peter, 2 Dec 2026): the POS can check ID on every alcohol sale by scanning the barcode on
-- the back of a driver's licence or state ID (5.12.197). The Challenge ID report keeps what the
-- scan read: how it was checked, the age, the ID expiry, the issuing state and the result.
-- Nothing else about the person is added (still first name, last initial, last 4 of the ID number).
-- Until this runs the POS still saves each check, without these five.
--
-- UNDO: 20261202c_OPS_id_check_scan_columns_ROLLBACK.sql

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This must be run on the OPS DB (tbetcegmszzotrwdtqhi). Nothing was changed.';
  end if;
  if to_regclass('public.challenge_21_checks') is null then
    raise exception 'The Challenge ID table is missing. Nothing was changed.';
  end if;
end
$guard$;

alter table public.challenge_21_checks add column if not exists method     text;     -- scanned | typed | none
alter table public.challenge_21_checks add column if not exists age_years  integer;
alter table public.challenge_21_checks add column if not exists id_expiry  date;
alter table public.challenge_21_checks add column if not exists id_state   text;
alter table public.challenge_21_checks add column if not exists result     text;     -- passed | under_age | expired | unreadable

-- CHECK (expected: new_columns 5)
select count(*) as new_columns from information_schema.columns
 where table_schema = 'public' and table_name = 'challenge_21_checks'
   and column_name in ('method', 'age_years', 'id_expiry', 'id_state', 'result');
