// supabase/functions/_shared/aiCaller.ts
//
// 5.12.225: WHO IS ASKING, for the server side AI functions (ai-assistant, ai-actions,
// ai-morning-brief's manual run). Moved here from ai-assistant (5.12.224) so the three share one
// copy of the rule instead of three. Nothing in the rule changed.
//
//   (a) A Back Office login (the Owner app, Back Office): the venues it reaches, by the Owner app's
//       own rule (_shared/ownerSnapshot.js ownerVenueIds: its links, every venue of its company when
//       it is an owner; a super admin capped at 50). Owners, admins and managers see everything;
//       any other office role sees sales without labour or profit.
//   (b) A Manager app device paired to ops_location_id (ops_devices): the staff PIN is REQUIRED and
//       read here against staff_members (as manager-approve resolveOperator does); a staff id from
//       the phone is never trusted. The PIN holder's role gives the level (_shared/managerAccess.js
//       roleFlags): owner and manager full, supervisor without labour or profit, staff none.
//       One venue only: the one the device is paired to.
//
//   (c) 5.12.227: a POS paired to ops_location_id (the device arm of pos_can_access, as
//       deviceAuthority.ts: devices.device_uid = the caller, bound_via set, status active or online,
//       at THIS venue). One venue only. With a PIN it is the PIN holder (as (b)); a PIN with no
//       approvals is still let in (pos: true, mayApprove false) so the POS can say "A manager
//       decides this one". Without a PIN only where the function asks for it (opts.posWithoutPin:
//       the Device doctor's Status read and Check now), as the POS itself: level none, never approves.
//
// mayApprove: may this person say Yes to an AI action item that WRITES? The same people
// manager-approve lets approve (a PIN holder with role manager or owner, or the manager_approvals
// permission: roleFlags team_approvals), and, for a Back Office login, only a full level role
// (owner, admin, manager): a narrower rule than manager-approve's own, never a wider one.

import { ownerVenueIds, venueMeta } from './ownerSnapshot.js';
import { roleFlags } from './managerAccess.js';
import { levelOf, levelForOfficeRole, clockOf, NO_REPORTS_WORDS } from './aiAssistantCore.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Venue = { id: string; name: string; currency: string; clock: { timeZone: string; dayStart: string }; demo: boolean; orgId: string | null };
export type Caller = {
  kind: 'office' | 'device'; pos?: boolean; level: 'full' | 'view' | 'none'; allowed: string[]; userId: string | null; who: string | null;
  mayApprove: boolean; staffId: string | null; actorId: string; actorName: string;
  /** 5.12.227: a Back Office login's role and company (the agent settings switch: owners and admins). */
  officeRole?: string | null; orgId?: string | null;
};

/**
 * The caller rule, bound to this function's clients.
 * @param ctx.ops       Ops service role client
 * @param ctx.platform  Platform service role client (venue names, clocks, currencies)
 * @param ctx.serviceRole the service role key (a server is never a person here)
 */
export function aiCallerTools(ctx: { ops: any; platform: any; serviceRole: string }) {
  const { ops, platform, serviceRole } = ctx;

  // The PIN is read here, against this venue's staff (manager-approve resolveOperator's rule): an
  // active row first, so a stale inactive duplicate cannot shadow a live PIN.
  async function resolveOperator(loc: string, pin: string) {
    if (!pin) return null;
    const { data: rows } = await ops.from('staff_members').select('id, name, role, permissions, active, auth_user_id').eq('location_id', loc).eq('pin', String(pin)).limit(5);
    return (rows || []).find((r: any) => r.active !== false) || null;
  }

  // The venues a Back Office login reaches: the Owner app's list (owner-snapshot).
  async function officeVenues(user: any): Promise<{ ids: string[]; role: string | null; name: string | null; orgId?: string | null }> {
    const { data: prof } = await ops.from('user_profiles').select('role, org_id, full_name').eq('id', user.id).maybeSingle();
    const role = (prof as any)?.role ?? null;
    const orgId = (prof as any)?.org_id ?? null;
    const name = (prof as any)?.full_name || user.email || null;
    if (role === 'super_admin') {
      const { data } = await ops.from('locations').select('id').order('id').limit(50);
      return { ids: (data ?? []).map((l: any) => l.id), role, name, orgId };
    }
    const { data } = await ops.from('user_locations').select('location_id').eq('user_id', user.id);
    const linkedIds = [...new Set((data ?? []).map((r: any) => r.location_id))] as string[];
    let companyVenues: { id: string; org_id: string | null }[] = [];
    if (role === 'owner' && (prof as any)?.org_id) {
      const { data: own, error } = await ops.from('locations').select('id, org_id').eq('org_id', (prof as any).org_id).order('id');
      if (error) throw new Error(`Could not read the company's venues: ${error.message}`);
      companyVenues = (own ?? []).map((l: any) => ({ id: l.id, org_id: l.org_id ?? null }));
    }
    return { ids: ownerVenueIds({ user, profile: prof ?? null, linkedIds, companyVenues }), role, name, orgId };
  }

  /**
   * @param opts.what       the feature's words in a refusal ("the AI assistant", "action items")
   * @param opts.levelNeeded true (the assistant): a PIN holder with no Reports access is refused.
   *                        false (action items): refused only when they can neither see Reports
   *                        nor approve.
   */
  async function whoIsAsking(req: Request, loc: string, pin: string, opts: { what?: string; levelNeeded?: boolean; posWithoutPin?: boolean } = {}): Promise<{ ok: true; caller: Caller } | { ok: false; res: Response }> {
    const what = opts.what || 'the AI assistant';
    const levelNeeded = opts.levelNeeded !== false;
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
    if (!token) return { ok: false, res: json({ error: `Sign in to use ${what}.` }, 401) };
    if (token === serviceRole) return { ok: false, res: json({ error: `${what[0].toUpperCase()}${what.slice(1)} answers people, not servers.` }, 403) };
    const { data: { user } } = await ops.auth.getUser(token);
    if (!user) return { ok: false, res: json({ error: `Sign in to use ${what}.` }, 401) };

    // (b) A Manager app device paired to this venue: the PIN decides who is asking.
    if (loc) {
      const { data: dev } = await ops.from('ops_devices').select('id').eq('device_uid', user.id).eq('location_id', loc).eq('active', true).not('claimed_at', 'is', null).maybeSingle();
      if (dev) {
        if (!pin) return { ok: false, res: json({ error: `Enter your PIN to use ${what}.` }, 403) };
        const op: any = await resolveOperator(loc, pin);
        if (!op) return { ok: false, res: json({ error: 'PIN not recognised' }, 403) };
        const flags = roleFlags(op.role, op.permissions);
        const level = levelOf(flags);
        const mayApprove = flags.team_approvals === true;
        if (level === 'none' && (levelNeeded || !mayApprove)) return { ok: false, res: json({ error: NO_REPORTS_WORDS }, 403) };
        return { ok: true, caller: {
          kind: 'device', level, allowed: [loc], userId: UUID.test(String(op.auth_user_id || '')) ? String(op.auth_user_id) : null, who: op.name || null,
          mayApprove, staffId: op.id, actorId: String(op.id), actorName: op.name || 'Staff',
        } };
      }
    }
    // (c) 5.12.227: a POS paired (and bound) to this venue.
    if (loc) {
      const { data: posRows } = await ops.from('devices').select('id, name').eq('device_uid', user.id).eq('location_id', loc)
        .in('status', ['active', 'online']).not('bound_via', 'is', null).limit(1);
      const pos: any = (posRows ?? [])[0] || null;
      if (pos) {
        if (!pin) {
          if (!opts.posWithoutPin) return { ok: false, res: json({ error: 'Enter a manager PIN.' }, 403) };
          return { ok: true, caller: {
            kind: 'device', pos: true, level: 'none', allowed: [loc], userId: null, who: null,
            mayApprove: false, staffId: null, actorId: String(pos.id), actorName: pos.name || 'POS',
          } };
        }
        const op: any = await resolveOperator(loc, pin);
        if (!op) return { ok: false, res: json({ error: 'PIN not recognised' }, 403) };
        const flags = roleFlags(op.role, op.permissions);
        // The assistant (levelNeeded) still needs Reports access, as from the Manager app.
        if (levelOf(flags) === 'none' && levelNeeded) return { ok: false, res: json({ error: NO_REPORTS_WORDS }, 403) };
        return { ok: true, caller: {
          kind: 'device', pos: true, level: levelOf(flags), allowed: [loc], userId: UUID.test(String(op.auth_user_id || '')) ? String(op.auth_user_id) : null, who: op.name || null,
          mayApprove: flags.team_approvals === true, staffId: op.id, actorId: String(op.id), actorName: op.name || 'Staff',
        } };
      }
    }
    if (user.is_anonymous) return { ok: false, res: json({ error: 'This device is not paired to that venue.' }, 403) };

    // (a) A Back Office login: the venues it reaches.
    const { ids, role, name, orgId } = await officeVenues(user);
    if (!ids.length) return { ok: false, res: json({ error: 'No venues are linked to your account yet.' }, 403) };
    if (loc && !ids.includes(loc)) return { ok: false, res: json({ error: 'That venue is not one of yours.' }, 403) };
    const level = levelForOfficeRole(role) as 'full' | 'view';
    return { ok: true, caller: {
      kind: 'office', level, allowed: ids, userId: user.id, who: null,
      mayApprove: level === 'full', staffId: null, actorId: String(user.id), actorName: name || 'Back Office user',
      officeRole: role, orgId: orgId ?? null,
    } };
  }

  // Names, clocks and currencies: the Platform locations row (the reports' and Xero's clock), then the
  // Ops row (manager-snapshot's currency), then the workforce setting.
  async function readVenues(ids: string[]): Promise<Record<string, Venue>> {
    if (!ids.length) return {};
    const orFilter = ids.flatMap((id) => [`ops_location_id.eq.${id}`, `id.eq.${id}`]).join(',');
    const [{ data: plocs, error: pErr }, { data: orows }, { data: vsRows }] = await Promise.all([
      platform.from('locations').select('id, ops_location_id, name, timezone, currency, business_day_start').or(orFilter),
      ops.from('locations').select('id, name, currency, is_demo, org_id').in('id', ids),
      ops.from('wf_venue_settings').select('location_id, currency').in('location_id', ids),
    ]);
    if (pErr) throw new Error(`Could not read the venues: ${pErr.message}`);
    const meta: any = venueMeta(ids, plocs ?? [], vsRows ?? []);
    const opsRow: Record<string, any> = {};
    for (const r of orows ?? []) opsRow[(r as any).id] = r;
    const out: Record<string, Venue> = {};
    for (const id of ids) {
      const m = meta[id]; const o = opsRow[id] || {};
      out[id] = {
        id,
        name: (m.found ? m.name : o.name) || o.name || 'Venue',
        currency: String((m.found ? m.currency : (o.currency || m.currency)) || 'GBP').toUpperCase(),
        clock: clockOf({ timeZone: m.tz, dayStart: m.dayStart }),
        demo: o.is_demo === true,
        orgId: o.org_id ?? null,
      };
    }
    return out;
  }

  return { resolveOperator, officeVenues, whoIsAsking, readVenues };
}
