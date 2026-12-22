-- Positions use the site's Sections instead of the fixed Groups (5.12.342).
-- 1. Two new boxes on a position: its section, and "Manager or supervisor".
-- 2. First run only: every position in the old Management group is marked as a manager
--    (same tip rule as before: no tip pool at a US site), and each position joins the site's
--    section with its old group's name (Floor, Kitchen, Bar, Door, Management). Where the site
--    has no such section it is made, with no minimum cover, so the schedule shows no new warnings.
-- 3. A guard keeps the manager box in step with the old group for any older screen still open:
--    saved in Management = manager; moved out of Management = not a manager.
-- Safe to run again: a later run changes no one's choices.

begin;

do $$
declare
  first_run boolean := not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'wf_roles' and column_name = 'section_id');
begin
  alter table public.wf_roles add column if not exists is_manager boolean not null default false;
  alter table public.wf_roles add column if not exists section_id uuid;

  if first_run then
    update public.wf_roles set is_manager = true where grp = 'mgmt';

    with g(grp, name, color, ord) as (values
      ('floor',   'Floor',      '#3b82f6', 1),
      ('kitchen', 'Kitchen',    '#f59e0b', 2),
      ('bar',     'Bar',        '#8b5cf6', 3),
      ('door',    'Door',       '#64748b', 4),
      ('mgmt',    'Management', '#10b981', 5)
    ),
    need as (
      select distinct r.location_id, r.org_id, g.name, g.color, g.ord
      from public.wf_roles r join g on g.grp = r.grp
      where not exists (select 1 from public.wf_sections s
                        where s.location_id = r.location_id and lower(btrim(s.name)) = lower(g.name))
    )
    insert into public.wf_sections (location_id, org_id, name, color, min_coverage, sort_order)
    select n.location_id, n.org_id, n.name, n.color, 0,
           coalesce((select max(s.sort_order) from public.wf_sections s where s.location_id = n.location_id), 0) + n.ord
    from need n;

    with g(grp, name) as (values
      ('floor', 'Floor'), ('kitchen', 'Kitchen'), ('bar', 'Bar'), ('door', 'Door'), ('mgmt', 'Management')
    )
    update public.wf_roles r
    set section_id = (
      select s.id from public.wf_sections s
      where s.location_id = r.location_id and s.org_id = r.org_id
        and lower(btrim(s.name)) = lower(g.name)
      order by s.sort_order, s.created_at limit 1
    )
    from g
    where g.grp = r.grp;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'wf_roles_section_fk') then
    alter table public.wf_roles add constraint wf_roles_section_fk
      foreign key (section_id, org_id) references public.wf_sections (id, org_id)
      on delete set null (section_id);
  end if;
end $$;

create index if not exists idx_wf_roles_section on public.wf_roles (section_id);

create or replace function public.wf_roles_manager_follows_group()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if new.grp = 'mgmt' then
    new.is_manager := true;
  elsif tg_op = 'UPDATE' and old.grp = 'mgmt' and new.grp is distinct from 'mgmt'
        and new.is_manager is not distinct from old.is_manager then
    new.is_manager := false;
  end if;
  return new;
end
$fn$;

drop trigger if exists wf_roles_manager_follows_group on public.wf_roles;
create trigger wf_roles_manager_follows_group
  before insert or update of grp, is_manager on public.wf_roles
  for each row execute function public.wf_roles_manager_follows_group();

-- Should show every position with a section, and managers marked.
select count(*) as positions,
       count(*) filter (where section_id is null) as without_section,
       count(*) filter (where is_manager) as managers
from public.wf_roles;

commit;
