-- Positions use the site's Sections instead of the fixed Groups (5.12.342).
-- 1. Two new boxes on a position: its section, and "Manager or supervisor".
-- 2. Managers: every position in the old Management group is marked as a manager
--    (same tip rule as before: no tip pool at a US site).
-- 3. Each position joins the site's section with its old group's name
--    (Floor, Kitchen, Bar, Door, Management). Where the site has no such section
--    it is made, with no minimum cover, so the schedule shows no new warnings.
-- Safe to run twice. The old group column stays, unused by screens.

begin;

alter table wf_roles add column if not exists is_manager boolean not null default false;
alter table wf_roles add column if not exists section_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'wf_roles_section_fk') then
    alter table wf_roles add constraint wf_roles_section_fk
      foreign key (section_id, org_id) references wf_sections (id, org_id)
      on delete set null (section_id);
  end if;
end $$;

create index if not exists idx_wf_roles_section on wf_roles (section_id);

update wf_roles set is_manager = true where grp = 'mgmt' and is_manager = false;

with g(grp, name, color, ord) as (values
  ('floor',   'Floor',      '#3b82f6', 1),
  ('kitchen', 'Kitchen',    '#f59e0b', 2),
  ('bar',     'Bar',        '#8b5cf6', 3),
  ('door',    'Door',       '#64748b', 4),
  ('mgmt',    'Management', '#10b981', 5)
),
need as (
  select distinct r.location_id, r.org_id, g.name, g.color, g.ord
  from wf_roles r join g on g.grp = r.grp
  where r.section_id is null
    and not exists (select 1 from wf_sections s
                    where s.location_id = r.location_id and lower(btrim(s.name)) = lower(g.name))
)
insert into wf_sections (location_id, org_id, name, color, min_coverage, sort_order)
select n.location_id, n.org_id, n.name, n.color, 0,
       coalesce((select max(s.sort_order) from wf_sections s where s.location_id = n.location_id), 0) + n.ord
from need n;

with g(grp, name) as (values
  ('floor', 'Floor'), ('kitchen', 'Kitchen'), ('bar', 'Bar'), ('door', 'Door'), ('mgmt', 'Management')
)
update wf_roles r
set section_id = (
  select s.id from wf_sections s
  where s.location_id = r.location_id and s.org_id = r.org_id
    and lower(btrim(s.name)) = lower(g.name)
  order by s.sort_order, s.created_at limit 1
)
from g
where g.grp = r.grp and r.section_id is null;

-- Should show every position with a section, and managers marked.
select count(*) as positions,
       count(*) filter (where section_id is null) as without_section,
       count(*) filter (where is_manager) as managers
from wf_roles;

commit;
