-- 20270118a_OPS_new_login_no_access.sql   (run on the OPS database)
--
-- A NEW LOGIN STARTS WITH NO ACCESS (11 Dec 2026, v5.12.286)
--
-- Peter, 11 Dec 2026: "user privileges and only being able to access certain things is very very
-- important" and "fix it without breaking everything that exists".
--
-- WHAT WAS WRONG. public.handle_new_user() gives every new login a user_profiles row. It wrote
-- role 'owner' and bo_access true on every login that is not a device, the staff app's logins
-- included, and the two columns default to the same. Nothing in the database opens on that label
-- alone (every rule also asks for a company or a site link), which is why no venue was ever read.
-- But on 11 Dec a member of staff at Next Flavour Kitchens H Mall reset her password at the Back
-- Office door and was shown its menus as an owner, and when a manager gives such a login Back
-- Office access the label stays 'owner', so "what this login can open" cannot limit it.
--
-- WHAT THIS DOES. Four things, in one transaction:
--   1. handle_new_user: a new login that is not a device starts as role 'staff' with Back Office
--      OFF. 'staff' is not a rank. It opens nothing anywhere. A DEVICE login (the POS, kiosk,
--      online, QR: anonymous) is written EXACTLY as before, so nothing a customer touches changes.
--   2. The two column defaults say the same, for a row made by hand.
--   3. The logins that hold NOTHING today (no company, no site, no site link: the staff app's
--      logins, 17 on 11 Dec) get that label and the switch off. They had nothing, so they lose
--      nothing. Their staff app is untouched: it never reads this row.
--   4. A login labelled 'owner' with NO company whose only site links are manager links (3 on
--      11 Dec, all ServOS test logins at Provo) is labelled 'manager', which is what it is.
--
-- WHAT IT DOES NOT TOUCH. Any login with a company. Any login with an owner site link. ServOS
-- staff. Every device login (16,397 rows). No site link is added or removed. No password changes.
--
-- BEFORE THIS FILE: v5.12.286 must be live and create-user, signup-provision and staff-portal
-- deployed. From that version they WRITE the role and the switch when they give access, so they
-- no longer lean on the old starting point. Run this file second, never first.
--
-- Safe to run more than once: a second run changes nothing.
-- ROLLBACK: 20270118a_OPS_new_login_no_access_ROLLBACK.sql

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

-- 1. The starting point. Everything but the two values is the live definition, kept as it is
--    (SECURITY DEFINER, the fixed search path, the on conflict rule). Grants are not touched:
--    create or replace keeps them.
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
            -- SERVER-SIDE LITERALS. Never from raw_user_meta_data.
            -- A device (anonymous) is written exactly as it always was. Any other new login
            -- starts with nothing: access is given afterwards, by a person, through create-user
            -- or signup-provision, which write the real role and switch Back Office on.
            case when new.is_anonymous then 'owner' else 'staff' end,
            false)
    on conflict (id) do update set email = coalesce(public.user_profiles.email, excluded.email);
    return new;
  end;
$function$;

-- 2. The same starting point for a row made any other way.
alter table public.user_profiles alter column role set default 'staff';
alter table public.user_profiles alter column bo_access set default false;

-- 3. Logins that hold nothing: say so.
update public.user_profiles p
   set role = 'staff', bo_access = false
  from auth.users u
 where u.id = p.id
   and not coalesce(u.is_anonymous, false)
   and p.role = 'owner'
   and p.org_id is null
   and p.location_id is null
   and not exists (select 1 from public.user_locations ul where ul.user_id = p.id);

-- 4. An 'owner' label with no company, on a login whose site links are all manager links.
update public.user_profiles p
   set role = 'manager'
  from auth.users u
 where u.id = p.id
   and not coalesce(u.is_anonymous, false)
   and p.role = 'owner'
   and p.org_id is null
   and exists (select 1 from public.user_locations ul where ul.user_id = p.id)
   and not exists (select 1 from public.user_locations ul where ul.user_id = p.id and lower(ul.role) = 'owner');

commit;

-- VISIBLE CHECK. Expected: new_login_starts_with_nothing true, device_login_unchanged true,
-- role_default staff, switch_default false, empty_logins_still_owner 0,
-- owner_label_no_company_manager_links 0, staff_label_holding_a_site 0.
-- logins_with_no_access is how many logins now carry the label (17 on 11 Dec, more as staff join).
select
  (select prosrc like '%else ''staff'' end%' and prosrc like '%false)%' from pg_proc
    where oid = 'public.handle_new_user()'::regprocedure) as new_login_starts_with_nothing,
  (select prosrc like '%when new.is_anonymous then ''owner''%' from pg_proc
    where oid = 'public.handle_new_user()'::regprocedure) as device_login_unchanged,
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'user_profiles' and column_name = 'role') as role_default,
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'user_profiles' and column_name = 'bo_access') as switch_default,
  (select count(*)::int from public.user_profiles p join auth.users u on u.id = p.id
    where not coalesce(u.is_anonymous, false) and p.role = 'owner' and p.org_id is null and p.location_id is null
      and not exists (select 1 from public.user_locations ul where ul.user_id = p.id)) as empty_logins_still_owner,
  (select count(*)::int from public.user_profiles p join auth.users u on u.id = p.id
    where not coalesce(u.is_anonymous, false) and p.role = 'owner' and p.org_id is null
      and exists (select 1 from public.user_locations ul where ul.user_id = p.id)
      and not exists (select 1 from public.user_locations ul where ul.user_id = p.id and lower(ul.role) = 'owner')) as owner_label_no_company_manager_links,
  (select count(*)::int from public.user_profiles p
    where p.role = 'staff' and exists (select 1 from public.user_locations ul where ul.user_id = p.id)) as staff_label_holding_a_site,
  (select count(*)::int from public.user_profiles p where p.role = 'staff') as logins_with_no_access;
