// src/lib/manager/access.js
//
// Role-adaptive access for the ServOS Manager app. Pure — unit-tested. Maps a signed-in staff
// role (+ any per-person permission overrides from staff_members.permissions) to the feature
// flags that gate the tabs. Defaults reproduce the §3 role presets; any individual permission key
// can widen a person's access without changing their role. The SERVER (requireAccess) is the real
// gate for management actions — these flags only decide which tabs/cards render.

// 5.12.224: the presets and roleFlags live in supabase/functions/_shared/managerAccess.js, so the
// server (the AI assistant's PIN check) reads a person's reach by the very same rule.
import { roleFlags } from '../../../supabase/functions/_shared/managerAccess.js';
export { roleFlags };

// Tab definitions — each gated by a flag. Icons are ServOSIcons names.
export const TABS = [
  { key: 'home',    flag: 'home',         label: 'Home',    icon: 'home' },
  { key: 'reports', flag: 'reports_view', label: 'Reports', icon: 'reports' },
  { key: 'team',    flag: 'team_live',    label: 'Team',    icon: 'team' },
  // 5.11.102: Team chat and Reports to check (managers: the same people who approve).
  { key: 'chat',    flag: 'team_approvals', label: 'Chat',  icon: 'chat' },
  { key: 'ops',     flag: 'ops_checks',   label: 'Ops',     icon: 'clipboard' },
  { key: 'kitchen', flag: 'kitchen',      label: 'Kitchen', icon: 'fire' },
];
