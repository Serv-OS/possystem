// supabase/functions/_shared/managerAccess.js
//
// 5.12.224: the Manager app's role presets, in ONE place for the phone (src/lib/manager/access.js
// re-exports roleFlags from here) and the server (ai-assistant reads a PIN holder's Reports reach
// with it). PURE: node --test and Deno share this copy.
//
// Role presets. reports_view: 'full' | 'view' | false.
const PRESETS = {
  owner:      { reports_view: 'full', team_live: true,  team_approvals: true,  ops_checks: true, kitchen: true },
  manager:    { reports_view: 'full', team_live: true,  team_approvals: true,  ops_checks: true, kitchen: true },
  supervisor: { reports_view: 'view', team_live: true,  team_approvals: false, ops_checks: true, kitchen: true },
  staff:      { reports_view: false,  team_live: false, team_approvals: false, ops_checks: true, kitchen: true },
};

// Per-person permission keys (staff_members.permissions[]) that widen a flag, regardless of role.
const PERM_TO_FLAG = {
  manager_reports: 'reports_view', manager_team: 'team_live',
  manager_approvals: 'team_approvals', manager_ops: 'ops_checks', manager_kitchen: 'kitchen',
};

/** Resolve a role + permission overrides into boolean tab flags. Unknown role → 'staff' (safest). */
export function roleFlags(role, permissions = []) {
  const key = String(role || 'staff').toLowerCase().trim();
  const preset = PRESETS[key] || PRESETS.staff;
  const perms = Array.isArray(permissions) ? permissions : [];
  const has = (flag) => Object.entries(PERM_TO_FLAG).some(([p, f]) => f === flag && perms.includes(p));

  return {
    home: true,                                            // Home always shows; it adapts to the flags
    reports_view: !!preset.reports_view || has('reports_view'),
    reports_readonly: preset.reports_view === 'view' && !has('reports_view'),
    team_live: preset.team_live || has('team_live'),
    team_approvals: preset.team_approvals || has('team_approvals'),
    ops_checks: preset.ops_checks || has('ops_checks'),
    kitchen: preset.kitchen || has('kitchen'),
  };
}
