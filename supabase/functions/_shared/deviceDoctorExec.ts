// supabase/functions/_shared/deviceDoctorExec.ts
//
// 5.12.226: what a manager's YES on a Device doctor item does. Called ONLY from ai-actions decide,
// AFTER its fence (aiCaller.ts whoIsAsking: a Manager app device paired to the venue with a PIN read
// on the server, or a Back Office login that reaches the venue; then aiActions.js mayDecide: only a
// manager or owner PIN, or an owner, admin or manager login, may say Yes to a write; supervisors and
// staff are refused) and AFTER the atomic flip from pending (a double tap never runs it twice).
// These are not manager-approve actions (manager-approve is untouched); the fence above is the same
// rule manager-approve applies.
//
// Everything is checked AGAIN here, at the moment of the Yes, against the database and UniFi; the
// payload is only ever the one the doctor stored (_shared/deviceDoctor.js doctorPayload):
//   printer.update_ip  the printer is still at this venue, still at the old address, and UniFi
//                      still sees its hardware address at the new one. Then printers.ip changes
//                      (only from the old address), tickets still waiting are pointed at the new
//                      one, and the follow ups are suggested (reprint the stuck tickets, keep the
//                      address fixed in UniFi): suggestions, never done here.
//   print.retry        each ticket is still stuck (failed, not printed, not dismissed, never a cash
//                      drawer kick) and is handed back to the venue's own print path exactly as the
//                      POS Retry button does (status pending, attempts 0), at the printer's address now.
//   unifi.fixed_ip     the POS still prints to that address and UniFi still has the printer there;
//                      then UniFi is asked to keep it (classic API PUT rest/user/<id>).

import { unifiFor, readClient, readKnownClient, BINDING_COLS } from './unifiClassic.ts';
import {
  DOCTOR_AGENT, doctorPayload, checkMove, checkFixedIp, reprintPatch, stuckJobs, fixedIpProposal, jobLine, printerLabel,
  expiresAt, MAX_REPRINT, RETRY_TTL_MS,
} from './deviceDoctor.js';

type Outcome = { status: 'done' | 'failed' | 'expired'; result: any };
const fail = (error: string, status: 'failed' | 'expired' = 'failed'): Outcome => ({ status, result: { ok: false, error } });
const GONE_WORDS = 'Those tickets were printed or cleared on the POS already, or are too old now. Nothing was printed again.';
const JOB_COLS = 'id, location_id, printer_id, job_type, status, attempts, max_attempts, created_at, printed_at, dismissed_at, error_message, error, metadata';

async function readPrinter(ops: any, id: string) {
  const [{ data, error }, { data: m }] = await Promise.all([
    ops.from('printers').select('id, location_id, name, ip, port').eq('id', id).maybeSingle(),
    ops.from('device_doctor_printers').select('location_id, mac').eq('printer_id', id).maybeSingle(),
  ]);
  if (error) throw new Error(`Could not read the printer: ${error.message}`);
  if (!data) return null;
  return { ...data, mac: m && String(m.location_id) === String(data.location_id) ? m.mac : null };
}

async function unifiOf(ops: any, locationId: string) {
  const { data: b } = await ops.from('wifi_unifi_bindings').select(BINDING_COLS).eq('location_id', locationId).maybeSingle();
  return unifiFor(b);
}

/** A follow up suggestion from the doctor (never a duplicate: the unique index on pending stops it). */
async function suggest(ops: any, item: any, p: { kind: string; target_key: string; title: string; why: string; payload: any; ttlMs: number }) {
  const { error } = await ops.from('ai_actions').insert({
    org_id: item.org_id ?? null, location_id: item.location_id, agent: DOCTOR_AGENT, kind: p.kind, target_key: p.target_key,
    title: p.title, why: p.why, payload: p.payload, status: 'pending', expires_at: expiresAt(p),
  });
  if (error && String((error as any).code) !== '23505') console.error('[device-doctor] follow up', p.kind, error.message);
  return !error;
}

export async function runDoctorAction(ops: any, item: any, opts: { timeZone?: string } = {}): Promise<Outcome> {
  const pl: any = doctorPayload(item?.kind, item?.payload);
  if (!pl) return fail('ServOS could not read what this would do. Nothing was done.');
  const loc = String(item.location_id);

  // ── the printer moved ─────────────────────────────────────────────────────────────────
  if (item.kind === 'printer.update_ip') {
    const printer = await readPrinter(ops, pl.printer_id);
    const api = printer && String(printer.location_id) === loc ? await unifiOf(ops, loc) : null;
    let seen: any = null; let unifiError: string | null = null;
    if (printer && String(printer.location_id) === loc) {
      if (!api) unifiError = 'UniFi is not connected for this venue';
      else {
        const r = await readClient(api, pl.mac);
        if (r.ok) seen = r.client; else unifiError = r.error;
      }
    }
    const ok = checkMove(pl, { printer, seen, unifiError, locationId: loc });
    if (!ok.ok) return fail(ok.error, ok.status);

    // Only from the old address: a change made by hand in the meantime is never overwritten.
    const nowIso = new Date().toISOString();
    const { data: moved, error } = await ops.from('printers')
      .update({ ip: pl.new_ip, updated_at: nowIso })
      .eq('id', pl.printer_id).eq('location_id', loc).eq('ip', pl.old_ip).select('id, name, ip, port').maybeSingle();
    if (error) return fail(`The printer could not be updated: ${error.message}. Nothing was changed.`);
    if (!moved) return fail('Someone changed the printer at the same moment. Nothing was changed.', 'expired');
    // 5.12.358: a move found in UniFi's history is not stored as learned: the address is learned the
    // normal way once the printer prints at the new address (a wrong match can never self heal later).
    if (!pl.from_history) {
      await ops.from('device_doctor_printers').upsert({ printer_id: pl.printer_id, location_id: loc, mac: pl.mac, learned_ip: pl.new_ip, learned_at: nowIso }, { onConflict: 'printer_id' });
    }

    // Tickets still waiting for this printer go to the new address (the POS re-reads the printer
    // list when it changes, so new tickets do too).
    await ops.from('print_jobs').update({ printer_ip: pl.new_ip })
      .eq('location_id', loc).eq('printer_id', pl.printer_id).eq('printer_ip', pl.old_ip).in('status', ['pending', 'failed']);

    // The follow ups, as suggestions: reprint what got stuck, and keep the address fixed.
    const chained: string[] = [];
    const since = new Date(Date.now() - 4 * 3600000).toISOString();
    const { data: jobs } = await ops.from('print_jobs').select(JOB_COLS).eq('location_id', loc).eq('printer_id', pl.printer_id)
      .in('status', ['failed_permanent', 'failed']).gte('created_at', since).is('dismissed_at', null).order('created_at').limit(200);
    const stuck = stuckJobs(jobs ?? [], pl.printer_id).slice(-MAX_REPRINT);
    const label = printerLabel(moved.name);
    if (stuck.length) {
      const n = stuck.length;
      if (await suggest(ops, item, {
        kind: 'print.retry', target_key: pl.printer_id, ttlMs: RETRY_TTL_MS,
        title: `Reprint ${n} stuck ticket${n === 1 ? '' : 's'} on the ${label}`,
        why: `${n === 1 ? 'It' : 'They'} did not print while the printer was at its old address. Check the kitchen still needs ${n === 1 ? 'it' : 'them'} before you say Yes.`,
        payload: { printer_id: pl.printer_id, printer_name: label, job_ids: stuck.map((j: any) => j.id), count: n, display: stuck.map((j: any) => jobLine(j, opts.timeZone)) },
      })) chained.push('print.retry');
    }
    // A history match is not pinned in UniFi yet: that is offered once it prints there and is learned.
    if (api && !pl.from_history && await suggest(ops, item, fixedIpProposal(moved, pl.mac, pl.new_ip, seen?.network_id || pl.network_id))) chained.push('unifi.fixed_ip');
    return { status: 'done', result: { ok: true, old_ip: pl.old_ip, new_ip: pl.new_ip, suggested_next: chained } };
  }

  // ── reprint the stuck tickets ─────────────────────────────────────────────────────────
  if (item.kind === 'print.retry') {
    const printer = await readPrinter(ops, pl.printer_id);
    if (!printer || String(printer.location_id) !== loc) return fail('That printer is no longer set up at this venue. Nothing was printed.', 'expired');
    const { data: rows, error: rErr } = await ops.from('print_jobs').select(JOB_COLS).eq('location_id', loc).eq('printer_id', pl.printer_id).in('id', pl.job_ids);
    if (rErr) return fail(`The tickets could not be read: ${rErr.message}. Nothing was printed.`);
    // Still stuck NOW, by the same rule that suggested them (a ticket over 4 hours old is never sent).
    const still = stuckJobs(rows ?? [], pl.printer_id, Date.now()).map((j: any) => j.id);
    if (!still.length) return fail(GONE_WORDS, 'expired');
    const { data: done, error } = await ops.from('print_jobs').update(reprintPatch(printer))
      .eq('location_id', loc).eq('printer_id', pl.printer_id).in('id', still)
      .in('status', ['failed_permanent', 'failed']).is('dismissed_at', null).is('printed_at', null)
      .select('id');
    if (error) return fail(`The tickets could not be sent again: ${error.message}.`);
    const n = (done ?? []).length;
    if (!n) return fail(GONE_WORDS, 'expired');
    return { status: 'done', result: { ok: true, reprinted: n, skipped: pl.job_ids.length - n, printer_ip: printer.ip || null } };
  }

  // ── keep the address fixed in UniFi ───────────────────────────────────────────────────
  if (item.kind === 'unifi.fixed_ip') {
    const printer = await readPrinter(ops, pl.printer_id);
    let user: any = null; let seen: any = null; let unifiError: string | null = null;
    let api = null;
    if (printer && String(printer.location_id) === loc && printer.ip === pl.ip) {
      api = await unifiOf(ops, loc);
      if (!api) unifiError = 'UniFi is not connected for this venue';
      else {
        const [u, s] = [await readKnownClient(api, pl.mac), await readClient(api, pl.mac)];
        if (!u.ok) unifiError = u.error; else user = u.user;
        if (s.ok) seen = s.client;
      }
    }
    const ok = checkFixedIp(pl, { printer, user, seen, unifiError, locationId: loc });
    if (!ok.ok) return fail(ok.error, ok.status);
    const r = await api!.put('rest/user', ok.userId, ok.body);
    if (!r.ok) return fail(`UniFi did not take the change (${r.error}). Nothing was changed: set a fixed IP for it in UniFi.`);
    // Read it back: the reply of a PUT is not proof on every version.
    const back = await readKnownClient(api!, pl.mac);
    const kept = back.ok && back.user?.use_fixedip === true && back.user?.fixed_ip === pl.ip;
    if (back.ok && !kept) return fail('UniFi answered but did not keep the address. Set a fixed IP for it in UniFi.');
    return { status: 'done', result: { ok: true, ip: pl.ip, checked: back.ok } };
  }

  return fail('ServOS cannot carry this one out.');
}
