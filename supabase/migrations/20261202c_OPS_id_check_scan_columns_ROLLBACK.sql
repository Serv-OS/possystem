-- Undo 20261202c: drops the five ID scan columns (their values are lost). OPS DB only.
alter table public.challenge_21_checks drop column if exists method;
alter table public.challenge_21_checks drop column if exists age_years;
alter table public.challenge_21_checks drop column if exists id_expiry;
alter table public.challenge_21_checks drop column if exists id_state;
alter table public.challenge_21_checks drop column if exists result;
