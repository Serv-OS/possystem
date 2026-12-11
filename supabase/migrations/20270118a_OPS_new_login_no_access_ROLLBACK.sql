-- 20270118a_OPS_new_login_no_access_ROLLBACK.sql   (run on the OPS database)
--
-- Puts back what 20270118a_OPS_new_login_no_access.sql changed: the starting point for a new
-- login (role 'owner', Back Office on unless it is a device), the two column defaults, and the
-- label and switch on every login that carries the 'staff' label and holds nothing.
--
-- It does NOT put the 'owner' label back on the logins step 4 labelled 'manager' (3 ServOS test
-- logins at Provo on 11 Dec): they have no company and only manager links, so 'manager' is right
-- under either starting point.
--
-- v5.12.286 and its edge functions work with either starting point, so this file can be run
-- without changing the app. Safe to run more than once.

begin;
set local lock_timeout = '3s';

do $guard$
begin
  if to_regclass('public.billing_state') is not null then
    raise exception 'This is the Platform database. Run this file on OPS. Nothing was changed.';
  end if;
  if to_regclass('public.user_profiles') is null or to_regclass('public.user_locations') is null
     or to_regclass('public.wf_staff') is null then
    raise exception 'This is not the OPS database. Nothing was changed.';
  end if;
end
$guard$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  begin
    insert into public.user_profiles (id, email, full_name, role, bo_access)
    values (new.id, new.email,
            coalesce(new.raw_user_meta_data->>'full_name', new.email),
            'owner',  -- SERVER-SIDE LITERAL. Never from raw_user_meta_data.
            case when new.is_anonymous then false else true end)
    on conflict (id) do update set email = coalesce(public.user_profiles.email, excluded.email);
    return new;
  end;
$function$;

alter table public.user_profiles alter column role set default 'owner';
alter table public.user_profiles alter column bo_access set default true;

update public.user_profiles p
   set role = 'owner', bo_access = true
 where p.role = 'staff'
   and p.org_id is null
   and p.location_id is null
   and not exists (select 1 from public.user_locations ul where ul.user_id = p.id);

commit;

-- VISIBLE CHECK. Expected: old_starting_point true, role_default owner, switch_default true,
-- staff_labels_left 0.
select
  (select prosrc like '%''owner'',  -- SERVER-SIDE LITERAL%' from pg_proc
    where oid = 'public.handle_new_user()'::regprocedure) as old_starting_point,
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'user_profiles' and column_name = 'role') as role_default,
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'user_profiles' and column_name = 'bo_access') as switch_default,
  (select count(*)::int from public.user_profiles p where p.role = 'staff') as staff_labels_left;
