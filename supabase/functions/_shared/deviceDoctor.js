// supabase/functions/_shared/deviceDoctor.js
//
// 5.12.226: THE DEVICE DOCTOR (Peter's AI plan: "printer moved IP: finds the printer by its fixed
// hardware address through UniFi, updates the IP, reprints stuck tickets; stop it happening again:
// asks UniFi to keep the printer's IP fixed; network health: weak WiFi, access point down; stale
// app on a POS").
//
// THE RULE (as every AI agent): it only SUGGESTS. Every fix is an action item (public.ai_actions); a
// manager or owner taps Yes or No; only Yes runs it (ai-actions, through _shared/deviceDoctorExec.ts).
// No AI model is called: these are plain rules, so the doctor costs nothing to run.
//
// PURE (no Deno, no network): node --test drives every rule here with a fixed clock
// (src/lib/deviceDoctor.test.js). ai-device-doctor (the 10 minute cron) and ai-actions import it.
//   - addresses: MAC and IPv4 checks, the version compare;
//   - is a printer down, and why (the same fault words as src/lib/printerErrorWords.js);
//   - which tickets are stuck and may be printed again (never a cash drawer kick or a ticket that
//     is already on paper);
//   - when to learn a printer's hardware address (MAC) from UniFi;
//   - the findings for one venue, as action items, and which waiting items have cleared by themselves;
//   - the UniFi classic API paths and replies (read here, fetched by the Deno side).

// ── constants ────────────────────────────────────────────────────────────────────────────────

export const DOCTOR_AGENT = 'device_doctor';
/** The kinds the doctor's Yes carries out (ai-actions runs them in deviceDoctorExec.ts, never manager-approve). */
export const DOCTOR_KINDS = Object.freeze(['printer.update_ip', 'print.retry', 'unifi.fixed_ip']);
export const isDoctorKind = (k) => DOCTOR_KINDS.includes(String(k || ''));

/** A printer failure older than this, with nothing since, is history, not a problem now. */
export const PROBLEM_WINDOW_MS = 3 * 60 * 60 * 1000;
/** A MAC is learned only from a printer that printed in this window (and has not failed since). */
export const LEARN_SUCCESS_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 5.12.358: the same, when the success was read from the print jobs (the network check runs every 30 minutes). */
export const LEARN_FROM_JOBS_WINDOW_MS = 45 * 60 * 1000;
/** Tickets that failed longer ago than this are not offered again (the food has long gone). */
export const STUCK_WINDOW_MS = 4 * 60 * 60 * 1000;
export const MAX_REPRINT = 30;
/** The network check (access points, weak WiFi, learning MACs) runs at most this often per venue. */
export const NETWORK_EVERY_MS = 30 * 60 * 1000;
/** A device is "on now" when it heartbeat this recently. */
export const HEARTBEAT_FRESH_MS = 15 * 60 * 1000;
/** UpdateGuard updates a POS by itself within minutes; only one still old after this is raised. */
export const STALE_GRACE_MS = 30 * 60 * 1000;
/** Something a manager said No to (or cleared as seen) is not raised again for this long. */
export const COOL_OFF_MS = 6 * 60 * 60 * 1000;
export const WRITE_TTL_MS = 12 * 60 * 60 * 1000;
export const NOTE_TTL_MS = 24 * 60 * 60 * 1000;
/** A reprint is offered for 2 hours: after that the tickets are too old to be useful. */
export const RETRY_TTL_MS = 2 * 60 * 60 * 1000;
export const WEAK_SIGNAL_DBM = -75;
export const WEAK_SATISFACTION = 40;
/** Never reprinted: a drawer kick would open the cash drawer; a test page is not a ticket. */
export const NEVER_REPRINT_TYPES = Object.freeze(['cash_drawer', 'test']);
const PRINTED_NOT_RECORDED = /PRINTED but not recorded/i;

// ── small helpers ────────────────────────────────────────────────────────────────────────────

/** 'aa:bb:cc:dd:ee:ff' (lower case), or null. Accepts '-' or no separators. */
export function normMac(m) {
  const hex = String(m ?? '').trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12 || /^0+$/.test(hex) || /^f+$/.test(hex)) return null;
  return hex.match(/../g).join(':');
}

/** A plain IPv4 address (what printers.ip and UniFi hold). */
export function isIPv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip ?? '').trim());
  return !!m && m.slice(1).every((n) => Number(n) <= 255) && m[1] !== '0';
}

/** >0 when version a is newer than b (numeric, as UpdateGuard compares). */
export function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };

/** "Kitchen printer" from "Kitchen"; a name that already says printer stays as it is. */
export function printerLabel(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) return 'Printer';
  return /printer/i.test(n) ? n : `${n} printer`;
}

/** 'HH:MM' on the venue clock. */
export function clockText(iso, timeZone = 'Europe/London') {
  const t = ms(iso);
  if (t == null) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t));
  } catch {
    return new Date(t).toISOString().slice(11, 16);
  }
}

// ── printer faults (the same words as src/lib/printerErrorWords.js printerErrorKind) ─────────

const FAULT_MATCHERS = [
  ['permission', /policy ?denied|-65570|local network|operation not permitted|permission denied|\beperm\b|\beacces\b/i],
  ['refused', /connection refused|econnrefused|error 61\b/i],
  ['unreachable', /host is down|no route to host|ehostdown|ehostunreach|error 6[45]\b/i],
  ['nonetwork', /network is down|network is unreachable|enetdown|enetunreach|error 5[01]\b/i],
  ['address', /unable to resolve host|no address associated|nodename nor servname|enotfound|eai_again|nosuchrecord|-65554|\bdns\b|invalid printer port|no printer ip|no printer address/i],
  ['timeout', /timed out|time out|print timeout|tcp timeout|timeout connecting|etimedout|error 60\b|after \d+ ?ms|^timeout$/i],
  ['dropped', /connection reset|econnreset|broken pipe|\bepipe\b|software caused connection abort|econnaborted|error 54\b|error 32\b/i],
];

/** Which kind of fault a raw print error describes (unreachable, timeout, refused, ...). */
export function printerFaultKind(text) {
  const t = String(text || '').trim();
  if (!t) return 'unknown';
  for (const [kind, re] of FAULT_MATCHERS) if (re.test(t)) return kind;
  return 'unknown';
}

/**
 * The faults that mean "the printer is not at its address": nothing there (unreachable, timeout)
 * or something else there (refused). Not a POS with no network (nonetwork), an iPad permission,
 * or a bad address typed in Back Office.
 */
export const AWAY_FAULTS = Object.freeze(['unreachable', 'timeout', 'refused']);

// ── stuck tickets ────────────────────────────────────────────────────────────────────────────

/**
 * The tickets for this printer that gave up and that nothing will print again: failed_permanent
 * (or failed with every attempt used), not dismissed, not printed, in the last few hours. Never a
 * cash drawer kick or a test page, never one parked as "PRINTED but not recorded" (it is on paper).
 */
export function stuckJobs(jobs, printerId, nowMs = Date.now()) {
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && String(j.printer_id || '') === String(printerId || ''))
    .filter((j) => !NEVER_REPRINT_TYPES.includes(String(j.job_type || '')))
    .filter((j) => j.status === 'failed_permanent' || (j.status === 'failed' && Number(j.attempts) >= (Number(j.max_attempts) || 5)))
    .filter((j) => !j.dismissed_at && !j.printed_at)
    .filter((j) => !PRINTED_NOT_RECORDED.test(String(j.error_message || '')))
    .filter((j) => { const t = ms(j.created_at); return t != null && nowMs - t <= STUCK_WINDOW_MS && t <= nowMs + 60000; })
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
}

/** One line per ticket, as a manager reads it: "Kitchen ticket, table 4, order 123, 3 items, 12:31". */
export function jobLine(j, timeZone) {
  const md = j?.metadata || {};
  const type = String(j?.job_type || 'print');
  const what = type === 'kitchen' ? 'Kitchen ticket' : type === 'receipt' ? (md.type === 'z-report' ? 'End of day report' : 'Receipt') : `${type.charAt(0).toUpperCase()}${type.slice(1)} ticket`;
  const bits = [what];
  if (md.tableLabel) bits.push(`table ${String(md.tableLabel).slice(0, 20)}`);
  if (md.orderNo) bits.push(`order ${String(md.orderNo).slice(0, 20)}`);
  if (Number(md.itemCount) > 0) bits.push(`${Number(md.itemCount)} item${Number(md.itemCount) === 1 ? '' : 's'}`);
  const at = clockText(j?.created_at, timeZone);
  if (at) bits.push(at);
  return bits.join(', ');
}

// ── is the printer down? ─────────────────────────────────────────────────────────────────────

/**
 * @param a.printer  printers row
 * @param a.health   printer_health row or null
 * @param a.stuck    stuckJobs() for this printer
 * @returns {{ state: 'ok' | 'down' | 'unknown', fault: string | null, lastOkMs: number | null }}
 *   down: it failed recently with an "away" fault and has not printed since (or tickets gave up
 *   since it last printed). ok: it printed and has not failed since.
 */
export function printerState({ printer, health, stuck = [], nowMs = Date.now() }) {
  if (!printer) return { state: 'unknown', fault: null, lastOkMs: null };
  const lastOk = ms(health?.last_success_at);
  const lastErr = ms(health?.last_error_at);
  const fault = printerFaultKind(health?.last_error);
  const healthDown = lastErr != null && nowMs - lastErr <= PROBLEM_WINDOW_MS && (lastOk == null || lastOk < lastErr)
    && String(health?.status || '') !== 'online' && AWAY_FAULTS.includes(fault);
  const latestStuck = stuck.reduce((m, j) => Math.max(m, ms(j.created_at) || 0), 0);
  const stuckFault = stuck.map((j) => printerFaultKind(j.error_message || j.error)).find((k) => AWAY_FAULTS.includes(k)) || null;
  const stuckDown = !!stuck.length && !!stuckFault && (lastOk == null || lastOk < latestStuck);
  if (healthDown) return { state: 'down', fault, lastOkMs: lastOk };
  if (stuckDown) return { state: 'down', fault: stuckFault, lastOkMs: lastOk };
  if (lastOk != null && (lastErr == null || lastOk >= lastErr)) return { state: 'ok', fault: null, lastOkMs: lastOk };
  return { state: 'unknown', fault: null, lastOkMs: lastOk };
}

/** A network printer with an address, which ServOS can look for in UniFi. */
export function isNetworkPrinter(p) {
  const c = String(p?.connection || 'network').toLowerCase();
  return (c === 'network' || c === 'lan' || c === 'wifi' || c === '') && isIPv4(p?.ip);
}

/**
 * Should the doctor learn this printer's hardware address now? Only a network printer with no MAC
 * stored, which printed in the last day and has not failed since: then the client at its address
 * in UniFi IS the printer.
 */
export function shouldLearnMac({ printer, health, nowMs = Date.now() }) {
  if (!isNetworkPrinter(printer) || normMac(printer?.mac)) return false;
  const lastOk = ms(health?.last_success_at);
  const lastErr = ms(health?.last_error_at);
  // 5.12.358: a success read from the print jobs must be recent, so the device at the address now
  // is the one that printed (overnight the printer can move and something else take its address).
  const window = health?.success_from_jobs ? LEARN_FROM_JOBS_WINDOW_MS : LEARN_SUCCESS_WINDOW_MS;
  if (lastOk == null || nowMs - lastOk > window) return false;
  return lastErr == null || lastOk >= lastErr;
}

/**
 * 5.12.358: printer_health is written only by the browser print path, so a printer that prints
 * through the Sunmi POS can look as if it never printed (Doncaster: 1,710 prints, no success
 * recorded), and then the doctor never learned its hardware address. The print jobs are the
 * truth. Each printer's latest done job and latest failed job AT ITS ADDRESS NOW are folded into
 * its health row (the newer of the two records wins for each time).
 *
 * @param lastJobs { [printer_id]: { done: job | null, failed: job | null } }
 *   job: { printer_ip, processed_at, created_at, error_message?, error? }
 * @returns printer_health rows (one per printer that has a row or a job)
 */
export function healthWithJobs({ printers = [], health = [], lastJobs = {} }) {
  const byId = new Map((health || []).filter(Boolean).map((h) => [String(h.printer_id), h]));
  const out = [];
  const seen = new Set();
  for (const p of printers || []) {
    if (!p?.id) continue;
    const id = String(p.id);
    seen.add(id);
    const h = byId.get(id) || null;
    const lj = lastJobs?.[id] || {};
    const atHere = (j) => j && (!j.printer_ip || String(j.printer_ip) === String(p.ip || ''));
    const jobMs = (j) => ms(j?.processed_at) ?? ms(j?.created_at);
    const done = atHere(lj.done) ? jobMs(lj.done) : null;
    const failed = atHere(lj.failed) ? jobMs(lj.failed) : null;
    if (!h && done == null && failed == null) continue;
    const hOk = ms(h?.last_success_at);
    const hErr = ms(h?.last_error_at);
    const okMs = Math.max(hOk ?? -Infinity, done ?? -Infinity);
    const errMs = Math.max(hErr ?? -Infinity, failed ?? -Infinity);
    const ok = Number.isFinite(okMs) ? okMs : null;
    const err = Number.isFinite(errMs) ? errMs : null;
    const errText = failed != null && (hErr == null || failed > hErr)
      ? String(lj.failed.error_message || lj.failed.error || '')
      : String(h?.last_error || '');
    const jobsSaySomething = done != null || failed != null;
    let status = h?.status ?? null;
    if (jobsSaySomething) status = ok != null && (err == null || ok >= err) ? 'online' : (err != null ? 'offline' : status);
    out.push({
      ...(h || {}), printer_id: id, location_id: h?.location_id ?? p.location_id ?? null, status,
      success_from_jobs: done != null && (hOk == null || done > hOk),
      last_success_at: ok != null ? new Date(ok).toISOString() : null,
      last_error_at: err != null ? new Date(err).toISOString() : null,
      last_error: errText || null,
    });
  }
  for (const h of health || []) if (h && !seen.has(String(h.printer_id))) out.push(h);
  return out;
}

/** How far back UniFi's client history is asked for (hours), and how near the last print it must be. */
export const HISTORY_HOURS = 14 * 24;
export const HISTORY_SLACK_MS = 10 * 60 * 1000;

/** A known client from UniFi's history (stat/alluser) as the doctor uses it. */
export function knownClientOf(c) {
  if (!c) return null;
  const mac = normMac(c.mac);
  if (!mac) return null;
  if (c.is_guest === true) return null;   // a guest phone that once held the address is never the printer
  const last = Number(c.last_seen);
  return {
    mac,
    last_ip: isIPv4(c.last_ip) ? String(c.last_ip) : null,
    last_seen_ms: Number.isFinite(last) && last > 0 ? last * 1000 : null,
    name: String(c.name || c.hostname || '').slice(0, 60),
  };
}

/**
 * A printer that went away before ServOS learned its hardware address: find it in UniFi's history.
 * It is the ONE known client that had the printer's address at or after its last good print.
 * Guests are never candidates. Then, if UniFi sees that client connected at another address now,
 * it is a move (a suggestion, never healed by itself; payload from_history, so a Yes does NOT store
 * the address: it is learned the normal way once the printer prints at the new address); if UniFi
 * cannot see it now, the printer is off or off the network.
 *
 * @returns {{ kind: 'move', proposal } | { kind: 'gone', note } | null}
 */
export function historyFinding({ printer, lastDoneMs, known, clients, printers = [], tz = 'Europe/London' }) {
  if (!printer || !isNetworkPrinter(printer) || normMac(printer.mac)) return null;
  if (!Array.isArray(known) || !Array.isArray(clients) || lastDoneMs == null) return null;
  const label = printerLabel(printer.name);
  const hits = known.filter((k) => k && k.last_ip === printer.ip && k.last_seen_ms != null && k.last_seen_ms >= lastDoneMs - HISTORY_SLACK_MS);
  const macs = [...new Set(hits.map((k) => k.mac))];
  if (macs.length !== 1) return null;
  const mac = macs[0];
  const now = clients.filter((c) => c && c.mac === mac);
  const ips = [...new Set(now.map((c) => c.ip || ''))];
  if (!now.length) {
    const last = hits.reduce((m, k) => Math.max(m, k.last_seen_ms || 0), 0);
    return {
      kind: 'gone',
      note: note(`printer:${printer.id}`, `${label} is off or not on the network`,
        `UniFi last saw it${last ? ` at ${clockText(new Date(last).toISOString(), tz)}` : ''}. Check its power, and its network cable or WiFi, then print a test page.`),
    };
  }
  if (ips.length !== 1 || !isIPv4(ips[0]) || ips[0] === printer.ip) return null;
  const newIp = ips[0];
  if (clients.filter((c) => c && c.ip === newIp).length !== 1) return null;
  if ((printers || []).some((x) => x && String(x.id) !== String(printer.id) && String(x.ip || '') === newIp)) return null;
  return {
    kind: 'move',
    proposal: {
      kind: 'printer.update_ip', target_key: printer.id,
      title: `${label} moved from ${printer.ip} to ${newIp}`,
      why: `UniFi saw it at ${printer.ip} when it last printed, and sees the same device at ${newIp} now. Yes updates the POS to the new address.`,
      payload: { printer_id: printer.id, printer_name: label, old_ip: printer.ip, new_ip: newIp, mac, network_id: now[0].network_id || null, from_history: true },
      ttlMs: WRITE_TTL_MS,
    },
  };
}

/** 5.12.358: the last good print of each printer AT ITS ADDRESS NOW (ms), from its latest done job. */
export function lastDoneAtAddress({ printers = [], lastJobs = {} }) {
  const m = {};
  for (const p of printers || []) {
    const d = p?.id ? lastJobs?.[p.id]?.done : null;
    if (!d || (d.printer_ip && String(d.printer_ip) !== String(p.ip || ''))) continue;
    const t = ms(d.processed_at) ?? ms(d.created_at);
    if (t != null) m[p.id] = t;
  }
  return m;
}

/** Does this run need UniFi's client history? Only for a printer that is down with no learned address. */
export function needsHistory({ printers = [], states = {}, lastDone = {} }) {
  return (printers || []).some((p) => p && isNetworkPrinter(p) && !normMac(p.mac)
    && states[p.id]?.state === 'down' && lastDone[p.id] != null);
}

// ── UniFi (classic API) ──────────────────────────────────────────────────────────────────────

/**
 * The classic API root for a binding's controller_url. The Site Manager connector
 * (https://api.ui.com/v1/connector/consoles/<id>) is the proven path (header X-API-KEY,
 * .../proxy/network/api/s/default/self answers 200). null for an address this cannot use.
 */
export function classicRoot(controllerUrl) {
  let s = String(controllerUrl || '').trim().replace(/\/+$/, '');
  if (!s) return null;
  if (!/^https:\/\//i.test(s)) { if (/^http:\/\//i.test(s)) return null; s = `https://${s}`; }
  if (/\/proxy\/network\/api$/.test(s)) return s;
  if (/\/proxy\/network$/.test(s)) return `${s}/api`;
  return `${s}/proxy/network/api`;
}

/** The site name in the classic API: the binding's site_id, else 'default'. Only safe path characters. */
export function siteOf(binding) {
  const s = String(binding?.site_id || '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : 'default';
}

/** A classic API path, with the site and any MAC made safe. */
export function unifiPath(site, what, mac = null) {
  const m = mac ? normMac(mac) : null;
  if (mac && !m) return null;
  const base = `/s/${encodeURIComponent(site || 'default')}/${what}`;
  return m ? `${base}/${m}` : base;
}

/**
 * Read a classic API reply: { meta: { rc: 'ok' }, data: [...] }.
 * @returns {{ ok: true, data: any[] } | { ok: false, error: string }}
 */
export function readUnifiReply(status, text) {
  if (!(status >= 200 && status < 300)) {
    const hint = status === 401 || status === 403 ? ' (the UniFi key was refused)' : status >= 500 ? ' (UniFi did not answer)' : '';
    return { ok: false, error: `UniFi answered ${status}${hint}` };
  }
  let j;
  try { j = JSON.parse(String(text || '')); } catch { return { ok: false, error: 'UniFi did not send data back' }; }
  if (j?.meta?.rc && j.meta.rc !== 'ok') return { ok: false, error: `UniFi said no: ${String(j.meta.msg || j.meta.rc).slice(0, 120)}` };
  return { ok: true, data: Array.isArray(j?.data) ? j.data : [] };
}

/** Worth trying again (api.ui.com answers 500 "failed to proxy request" now and then)? */
export const isRetryableStatus = (status) => !status || status === 408 || status === 429 || status >= 500;

/** A connected client (stat/sta) as the doctor uses it. */
export function clientOf(c) {
  if (!c) return null;
  const mac = normMac(c.mac);
  if (!mac) return null;
  return {
    mac, ip: isIPv4(c.ip) ? String(c.ip) : (isIPv4(c.fixed_ip) && c.use_fixedip ? String(c.fixed_ip) : null),
    name: String(c.name || c.hostname || '').slice(0, 60), wired: c.is_wired === true,
    signal: Number.isFinite(Number(c.signal)) ? Number(c.signal) : null,
    satisfaction: Number.isFinite(Number(c.satisfaction)) ? Number(c.satisfaction) : null,
    network_id: c.network_id ? String(c.network_id) : null,
    use_fixedip: c.use_fixedip === true, fixed_ip: isIPv4(c.fixed_ip) ? String(c.fixed_ip) : null,
  };
}

/** The UniFi device states that mean it is not working (0 disconnected, 6 heartbeat missed, 11 isolated). */
export const DEVICE_DOWN_STATES = Object.freeze([0, 6, 11]);
const DEVICE_TYPE_WORDS = { uap: 'Access point', usw: 'Switch', ugw: 'Gateway', udm: 'Gateway', uxg: 'Gateway' };

/** An access point, switch or gateway (stat/device) as the doctor uses it. */
export function netDeviceOf(d) {
  const mac = normMac(d?.mac);
  if (!mac) return null;
  const type = String(d.type || '').toLowerCase();
  return {
    mac, type, what: DEVICE_TYPE_WORDS[type] || 'Network device',
    name: String(d.name || d.model || mac).slice(0, 60),
    state: Number(d.state), down: DEVICE_DOWN_STATES.includes(Number(d.state)),
    last_seen_ms: Number(d.last_seen) > 0 ? Number(d.last_seen) * 1000 : null,
  };
}

/** The client at an address (exactly one, with a hardware address), or null. */
export function clientAtIp(clients, ip) {
  const hits = (clients || []).filter((c) => c && c.ip === ip);
  return hits.length === 1 ? hits[0] : null;
}

export function clientByMac(clients, mac) {
  const m = normMac(mac);
  return m ? (clients || []).find((c) => c && c.mac === m) || null : null;
}

// ── the findings for one venue ───────────────────────────────────────────────────────────────

const keyOf = (kind, target) => `${kind}|${target}`;

/**
 * Everything the doctor sees at one venue, as suggestions, and the waiting items that have cleared.
 *
 * @param a.venue        { id, name, timeZone }
 * @param a.printers     printers rows (with mac)
 * @param a.health       printer_health rows
 * @param a.jobs         print_jobs rows that may be stuck (this venue)
 * @param a.unifi        { clients: [] | null, devices: [] | null } read from UniFi this run (null: not read)
 * @param a.hasUnifi     the venue has a UniFi binding the doctor can use
 * @param a.heartbeats   device_heartbeats rows (this venue)
 * @param a.deployed     the version the web app serves now (null: not known)
 * @param a.staleSince   { device_id: iso } first seen on an old version (kept in device_doctor_state)
 * @param a.pending      ai_actions waiting at this venue from this agent
 * @param a.recent       ai_actions from this agent answered or closed in the cool off window
 * @param a.history      5.12.358 { known: knownClientOf[] | null (UniFi history, read only when needed), lastDone: { printer_id: ms } }
 * @returns {{ proposals, clears: { id, why }[], learn: { printer_id, mac, ip }[], staleSince, summary }}
 */
export function diagnoseVenue(a) {
  const nowMs = a.nowMs ?? Date.now();
  const tz = a.venue?.timeZone || 'Europe/London';
  const clients = Array.isArray(a.unifi?.clients) ? a.unifi.clients : null;
  const devices = Array.isArray(a.unifi?.devices) ? a.unifi.devices : null;
  const healthById = new Map((a.health || []).map((h) => [String(h.printer_id), h]));
  const printers = (a.printers || []).filter((p) => p && p.id);
  const found = [];          // proposals
  const learn = [];
  const states = {};         // printer id -> state
  const stuckById = {};
  const summary = { printers: printers.length, printers_ok: 0, printers_down: 0, stuck_tickets: 0, network_down: 0, weak_wifi: 0, old_app: 0, unifi: clients ? 'read' : (a.hasUnifi ? 'not_read' : 'none') };

  for (const p of printers) {
    const h = healthById.get(String(p.id)) || null;
    const stuck = stuckJobs(a.jobs, p.id, nowMs);
    stuckById[p.id] = stuck;
    const st = printerState({ printer: p, health: h, stuck, nowMs });
    states[p.id] = st;
    const label = printerLabel(p.name);
    const mac = normMac(p.mac);
    const seen = clients && mac ? clientByMac(clients, mac) : null;
    if (st.state === 'ok') summary.printers_ok += 1;
    summary.stuck_tickets += stuck.length;

    // Learn the hardware address of a printer that is working now.
    if (clients && shouldLearnMac({ printer: p, health: h, nowMs })) {
      const c = clientAtIp(clients, p.ip);
      if (c) {
        learn.push({ printer_id: p.id, mac: c.mac, ip: p.ip });
        if (!c.use_fixedip) found.push(fixedIpProposal(p, c.mac, p.ip, c.network_id));
      }
    }

    if (st.state === 'down') {
      summary.printers_down += 1;
      if (mac && seen && seen.ip && seen.ip !== p.ip && isIPv4(p.ip)) {
        found.push({
          kind: 'printer.update_ip', target_key: p.id,
          title: `${label} moved from ${p.ip} to ${seen.ip}`,
          why: `UniFi found it by its hardware address at ${seen.ip}. Yes updates the POS to the new address.`,
          payload: { printer_id: p.id, printer_name: label, old_ip: p.ip, new_ip: seen.ip, mac, network_id: seen.network_id || null },
          ttlMs: WRITE_TTL_MS,
        });
      } else if (mac && clients && seen && seen.ip === p.ip) {
        found.push(note(`printer:${p.id}`, `${label} is on the network but not printing`,
          `UniFi sees it at ${p.ip}. Switch it off and on again, and check the paper and the lid.`));
      } else if (mac && clients && !seen) {
        found.push(note(`printer:${p.id}`, `${label} is off or not on the network`,
          'UniFi cannot see it. Check its power and its network cable, then print a test page.'));
      } else if (!clients) {
        found.push(note(`printer:${p.id}`, `${label} is not answering at ${p.ip || 'its address'}`,
          'Check its power and its network cable. If it has a new address, print its self test page (hold FEED while switching it on) and fix the address in Back Office, Printers.'));
      }
      // mac unknown with UniFi read: 5.12.358 look in UniFi's history for the device that had its
      // address when it last printed; else the plain note.
      if (!mac && clients) {
        const hist = historyFinding({ printer: p, lastDoneMs: a.history?.lastDone?.[p.id] ?? null, known: a.history?.known ?? null, clients, printers, tz });
        if (hist?.kind === 'move') found.push(hist.proposal);
        else if (hist?.kind === 'gone') found.push(hist.note);
        else found.push(note(`printer:${p.id}`, `${label} is not answering at ${p.ip || 'its address'}`,
          'Check its power and its network cable. ServOS has not learned its hardware address yet, so it cannot look for it in UniFi.'));
      }
    }

    // Stuck tickets: only once the printer is printing again (it printed after they gave up).
    if (st.state === 'ok' && stuck.length) {
      const list = stuck.slice(-MAX_REPRINT);
      const n = list.length;
      found.push({
        kind: 'print.retry', target_key: p.id,
        title: `Reprint ${n} stuck ticket${n === 1 ? '' : 's'} on the ${label}`,
        why: `${n === 1 ? 'It' : 'They'} did not print while the printer was away. It is printing again now. Check the kitchen still needs ${n === 1 ? 'it' : 'them'} before you say Yes.`,
        payload: { printer_id: p.id, printer_name: label, job_ids: list.map((j) => j.id), count: n, display: list.map((j) => jobLine(j, tz)) },
        ttlMs: RETRY_TTL_MS,
      });
    }
  }

  // Access points, switches and gateways that UniFi has lost.
  if (devices) {
    for (const d of devices) {
      if (!d?.down) continue;
      summary.network_down += 1;
      const seenAt = d.last_seen_ms ? `, last seen at ${clockText(new Date(d.last_seen_ms).toISOString(), tz)}` : '';
      found.push(note(`netdev:${d.mac}`, `${d.what} ${d.name} is offline`, `UniFi has lost it${seenAt}. Check its power and its cable to the switch.`));
    }
  }

  // POS and kitchen screens: weak WiFi and an old version of the app.
  const staleSince = {};
  for (const hb of a.heartbeats || []) {
    const seenMs = ms(hb?.last_seen);
    if (!hb?.device_id || seenMs == null || nowMs - seenMs > HEARTBEAT_FRESH_MS) continue;
    const name = String(hb.device_name || 'A POS').slice(0, 60);
    if (clients && isIPv4(hb.ip_hint)) {
      const c = clientAtIp(clients, hb.ip_hint);
      if (c && !c.wired && ((c.signal != null && c.signal <= WEAK_SIGNAL_DBM) || (c.satisfaction != null && c.satisfaction < WEAK_SATISFACTION))) {
        summary.weak_wifi += 1;
        found.push(note(`wifi:${hb.device_id}`, `${name} has a weak WiFi signal`,
          `${c.signal != null ? `Signal ${c.signal} dBm. ` : ''}Move it nearer an access point, or give it a network cable.`));
      }
    }
    if (a.deployed && hb.version && cmpVersion(hb.version, a.deployed) < 0) {
      const since = a.staleSince?.[hb.device_id] && ms(a.staleSince[hb.device_id]) != null ? a.staleSince[hb.device_id] : new Date(nowMs).toISOString();
      staleSince[hb.device_id] = since;
      if (nowMs - ms(since) >= STALE_GRACE_MS) {
        summary.old_app += 1;
        found.push(note(`app:${hb.device_id}`, `${name} is on an old version of ServOS (${String(hb.version).slice(0, 20)})`,
          `The latest is ${a.deployed} and it has not updated by itself. Close the ServOS app fully and open it again. On a Sunmi, swipe it away from recent apps first.`));
      }
    }
  }

  // One finding per kind and thing (the first wins: a move beats a plain note for the same printer).
  const byKey = new Map();
  for (const f of found) if (!byKey.has(keyOf(f.kind, f.target_key))) byKey.set(keyOf(f.kind, f.target_key), f);
  // A printer with a move found needs no "not answering" note as well.
  for (const f of [...byKey.values()]) if (f.kind === 'printer.update_ip') byKey.delete(keyOf('note', `printer:${f.target_key}`));

  // Waiting items that cleared by themselves, or that a newer finding replaces.
  const clears = [];
  const pendingKeys = new Set();
  for (const it of a.pending || []) {
    const why = clearedWhy(it, { byKey, states, stuckById, printers, clients, devices, heartbeats: a.heartbeats || [], deployed: a.deployed, nowMs });
    if (why) clears.push({ id: it.id, why });
    else pendingKeys.add(keyOf(it.kind, it.target_key));
  }

  // Not raised again: anything still waiting, or said No to (or cleared as seen) lately.
  const cooling = new Set((a.recent || [])
    .filter((r) => (r.status === 'declined' || (r.kind === 'note' && r.status === 'done')) && nowMs - (ms(r.decided_at || r.finished_at) || 0) < COOL_OFF_MS)
    .map((r) => keyOf(r.kind, r.target_key)));
  const proposals = [...byKey.values()].filter((f) => !pendingKeys.has(keyOf(f.kind, f.target_key)) && !cooling.has(keyOf(f.kind, f.target_key)));

  // The web app's version could not be read this time: keep what was known (the grace is not reset).
  return { proposals, clears, learn, staleSince: a.deployed ? staleSince : { ...(a.staleSince || {}) }, summary, states };
}

function note(target, title, why) {
  return { kind: 'note', target_key: target, title, why, payload: {}, ttlMs: NOTE_TTL_MS };
}

/** Ask UniFi to keep a printer at its address (proposed after a move, or when learned without one). */
export function fixedIpProposal(printer, mac, ip, networkId = null) {
  const label = printerLabel(printer?.name);
  return {
    kind: 'unifi.fixed_ip', target_key: String(printer?.id),
    title: `Lock the ${label} to ${ip} so it can never move`,
    why: 'Nothing is wrong now. Yes asks UniFi to always give this printer the same address, so it can never move and stop printing.',
    payload: { printer_id: String(printer?.id), printer_name: label, mac: normMac(mac), ip, network_id: networkId || null },
    ttlMs: WRITE_TTL_MS,
  };
}

/** Why a waiting item no longer applies (words for its result), or null while it still does. */
export function clearedWhy(it, ctx) {
  const p = it?.payload || {};
  const target = String(it?.target_key || '');
  const printer = (id) => ctx.printers.find((x) => String(x.id) === String(id));
  const now = ctx.byKey.get(keyOf(it.kind, target));
  switch (it?.kind) {
    case 'printer.update_ip': {
      const pr = printer(p.printer_id);
      if (!pr) return 'That printer is no longer set up. Nothing was done.';
      if (pr.ip === p.new_ip) return `The POS already prints to ${p.new_ip}. Nothing was done.`;
      if (ctx.states[pr.id]?.state === 'ok') return 'The printer is printing again by itself. Nothing was done.';
      if (now && now.payload?.new_ip !== p.new_ip) return `It moved again, to ${now.payload.new_ip}. A new suggestion replaces this one.`;
      return null;
    }
    case 'print.retry': {
      const still = new Set((ctx.stuckById[p.printer_id] || []).map((j) => j.id));
      const ids = Array.isArray(p.job_ids) ? p.job_ids : [];
      if (!ids.some((id) => still.has(id))) return 'Those tickets were printed or cleared on the POS. Nothing was done.';
      if (now && (now.payload.job_ids || []).some((id) => !ids.includes(id))) return 'More tickets got stuck. A new suggestion covers them all.';
      return null;
    }
    case 'unifi.fixed_ip': {
      const pr = printer(p.printer_id);
      if (!pr) return 'That printer is no longer set up. Nothing was done.';
      if (pr.ip !== p.ip && ctx.states[pr.id]?.state === 'ok') return `The printer now prints at ${pr.ip}. Nothing was done.`;
      const c = ctx.clients && p.mac ? clientByMac(ctx.clients, p.mac) : null;
      if (c && c.use_fixedip && c.fixed_ip === p.ip) return `UniFi already keeps it at ${p.ip}. Nothing was done.`;
      return null;
    }
    case 'note': {
      const [topic, id] = [target.slice(0, target.indexOf(':')), target.slice(target.indexOf(':') + 1)];
      if (topic === 'printer') {
        const pr = printer(id);
        if (!pr) return 'That printer is no longer set up.';
        if (ctx.states[id]?.state === 'ok') return 'The printer is printing again.';
        if (ctx.byKey.has(keyOf('printer.update_ip', id))) return 'ServOS found where it went: see the new suggestion.';
        return null;
      }
      if (topic === 'netdev') {
        if (!ctx.devices) return null;   // not read this time: cannot tell
        const d = ctx.devices.find((x) => x.mac === id);
        return !d || !d.down ? 'It is back online.' : null;
      }
      if (topic === 'wifi') {
        if (!ctx.clients) return null;
        return ctx.byKey.has(keyOf('note', target)) ? null : 'The signal is fine now.';
      }
      if (topic === 'app') {
        const hb = ctx.heartbeats.find((h) => String(h.device_id) === id);
        const fresh = hb && ms(hb.last_seen) != null && ctx.nowMs - ms(hb.last_seen) <= HEARTBEAT_FRESH_MS;
        if (!fresh) return 'That device is not on now.';
        if (ctx.deployed && cmpVersion(hb.version, ctx.deployed) >= 0) return 'It has updated.';
        return null;
      }
      return null;
    }
    default:
      return null;
  }
}

/** When an item expires, from its time to live. */
export function expiresAt(proposal, nowMs = Date.now()) {
  return new Date(nowMs + (Number(proposal?.ttlMs) || NOTE_TTL_MS)).toISOString();
}

/** Is the venue's network check due (access points, weak WiFi, learning MACs)? */
export function networkDue(lastIso, nowMs = Date.now()) {
  const t = ms(lastIso);
  return t == null || nowMs - t >= NETWORK_EVERY_MS;
}

/**
 * Does this run need the connected clients from UniFi? Only when there is something to learn or a
 * problem to look into, or the network check is due. Keeps UniFi calls low.
 */
export function needsClients({ printers = [], health = [], jobs = [], netDue = false, nowMs = Date.now() }) {
  if (netDue) return true;
  const hById = new Map(health.map((h) => [String(h.printer_id), h]));
  return printers.some((p) => {
    const h = hById.get(String(p.id)) || null;
    if (!normMac(p.mac)) return false;   // learning waits for the network check; a down printer with no MAC cannot be looked for
    return printerState({ printer: p, health: h, stuck: stuckJobs(jobs, p.id, nowMs), nowMs }).state === 'down';
  });
}

// ── on Yes (checked again at the moment a manager taps) ──────────────────────────────────────

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Is the stored payload well formed for its kind? The executor never reads anything else.
 * @returns {object | null} the clean payload
 */
export function doctorPayload(kind, p) {
  const id = String(p?.printer_id || '').trim();
  if (!id || id.length > 80) return null;
  if (kind === 'printer.update_ip') {
    const mac = normMac(p.mac);
    if (!mac || !isIPv4(p.old_ip) || !isIPv4(p.new_ip) || p.old_ip === p.new_ip) return null;
    return { printer_id: id, mac, old_ip: p.old_ip, new_ip: p.new_ip, network_id: p.network_id ? String(p.network_id) : null, ...(p.from_history === true ? { from_history: true } : {}) };
  }
  if (kind === 'print.retry') {
    const ids = [...new Set((Array.isArray(p.job_ids) ? p.job_ids : []).map(String).filter((x) => UUIDISH.test(x)))].slice(0, MAX_REPRINT);
    return ids.length ? { printer_id: id, job_ids: ids } : null;
  }
  if (kind === 'unifi.fixed_ip') {
    const mac = normMac(p.mac);
    if (!mac || !isIPv4(p.ip)) return null;
    return { printer_id: id, mac, ip: p.ip, network_id: p.network_id ? String(p.network_id) : null };
  }
  return null;
}

/**
 * The checks at Yes for printer.update_ip. printer: the printers row now; seen: the UniFi client
 * for the MAC now (null when UniFi cannot see it); unifiError: UniFi could not be asked.
 * @returns {{ ok: true } | { ok: false, status: 'expired' | 'failed', error: string }}
 */
export function checkMove(pl, { printer, seen, unifiError = null, locationId }) {
  if (!printer || String(printer.location_id) !== String(locationId)) return { ok: false, status: 'expired', error: 'That printer is no longer set up at this venue. Nothing was done.' };
  if (normMac(printer.mac) && normMac(printer.mac) !== pl.mac) return { ok: false, status: 'expired', error: 'That printer has a different hardware address now. Nothing was done.' };
  if (printer.ip === pl.new_ip) return { ok: false, status: 'expired', error: `The POS already prints to ${pl.new_ip}. Nothing was done.` };
  if (printer.ip !== pl.old_ip) return { ok: false, status: 'expired', error: `Someone changed its address to ${printer.ip || 'nothing'} already. Nothing was done.` };
  if (unifiError) return { ok: false, status: 'failed', error: `ServOS could not check with UniFi just now (${unifiError}). Nothing was changed. Try again in a minute.` };
  if (!seen) return { ok: false, status: 'expired', error: 'UniFi cannot see the printer now. Nothing was changed: check its power and cable.' };
  if (seen.ip !== pl.new_ip) return { ok: false, status: 'expired', error: `It is not at ${pl.new_ip} any more${seen.ip ? ` (UniFi sees it at ${seen.ip})` : ''}. Nothing was changed: a new suggestion will follow.` };
  return { ok: true };
}

/**
 * The checks at Yes for unifi.fixed_ip. user: stat/user/<mac> now (null: UniFi does not know it);
 * seen: stat/sta/<mac> now (null: not connected).
 * @returns {{ ok: true, body: object, userId: string } | { ok: false, status: 'expired' | 'failed', error: string }}
 */
export function checkFixedIp(pl, { printer, user, seen, unifiError = null, locationId }) {
  if (!printer || String(printer.location_id) !== String(locationId)) return { ok: false, status: 'expired', error: 'That printer is no longer set up at this venue. Nothing was done.' };
  if (printer.ip !== pl.ip) return { ok: false, status: 'expired', error: `The POS prints to ${printer.ip || 'no address'} now, not ${pl.ip}. Nothing was changed.` };
  if (normMac(printer.mac) && normMac(printer.mac) !== pl.mac) return { ok: false, status: 'expired', error: 'That printer has a different hardware address now. Nothing was changed.' };
  if (unifiError) return { ok: false, status: 'failed', error: `ServOS could not reach UniFi just now (${unifiError}). Nothing was changed. Try again in a minute.` };
  if (!user || !user._id) return { ok: false, status: 'expired', error: 'UniFi does not know this printer yet. Nothing was changed.' };
  if (user.use_fixedip === true && user.fixed_ip === pl.ip) return { ok: false, status: 'expired', error: `UniFi already keeps it at ${pl.ip}. Nothing was changed.` };
  if (seen && seen.ip && seen.ip !== pl.ip) return { ok: false, status: 'expired', error: `UniFi sees it at ${seen.ip} now, not ${pl.ip}. Nothing was changed.` };
  const networkId = String(seen?.network_id || user.network_id || pl.network_id || '');
  if (!networkId) return { ok: false, status: 'failed', error: 'UniFi did not say which network the printer is on. Nothing was changed: set a fixed IP for it in UniFi.' };
  // The classic API body (Art of WiFi UniFi API client, edit_client_fixedip). UNVERIFIED on real hardware.
  return { ok: true, userId: String(user._id), body: { _id: String(user._id), use_fixedip: true, network_id: networkId, fixed_ip: pl.ip } };
}

/** The print_jobs update that hands a stuck ticket back to the venue's own print path (the POS Retry button). */
export function reprintPatch(printer) {
  return {
    status: 'pending', attempts: 0, next_retry_at: null, error_message: null, error: null,
    claimed_by: null, claimed_at: null, claim_expires_at: null, dismissed_at: null,
    printer_ip: isIPv4(printer?.ip) ? printer.ip : null, printer_port: Number(printer?.port) > 0 ? Number(printer.port) : 9100,
  };
}

/** The words a person reads after Yes on a doctor item that was done. */
export function doctorDoneWords(item) {
  const r = item?.result || {};
  if (item?.kind === 'printer.update_ip') return `Done: the POS now prints to ${r.new_ip || item.payload?.new_ip}.`;
  if (item?.kind === 'print.retry') { const n = Number(r.reprinted) || 0; return `Done: ${n} ticket${n === 1 ? '' : 's'} sent to print again.`; }
  if (item?.kind === 'unifi.fixed_ip') return `Done: UniFi keeps it at ${r.ip || item.payload?.ip}.`;
  return 'Done.';
}

/** What a screen shows as the item's topic (an icon on the phone): from the kind or the note's target. */
export function topicOf(item) {
  const k = String(item?.kind || '');
  if (k === 'printer.update_ip' || k === 'print.retry') return 'printer';
  if (k === 'unifi.fixed_ip') return 'network';
  if (k === 'note' && item?.agent === DOCTOR_AGENT) {
    const t = String(item.target_key || '');
    if (t.startsWith('printer:')) return 'printer';
    if (t.startsWith('netdev:') || t.startsWith('wifi:')) return 'network';
    if (t.startsWith('app:')) return 'device';
  }
  return null;
}

// ── the assistant's read (ai-assistant get_device_health) ────────────────────────────────────

/**
 * "Is the kitchen printer OK?": each printer and each POS or kitchen screen at one venue, in plain
 * words, from the same rules the doctor uses. Read only.
 * @param a.pending  the doctor's waiting action items at the venue (titles only are shown)
 */
export function deviceHealth({ printers = [], health = [], jobs = [], heartbeats = [], state = null, pending = [], nowMs = Date.now(), timeZone = 'Europe/London' } = {}) {
  const hById = new Map(health.map((h) => [String(h.printer_id), h]));
  const newest = heartbeats.reduce((v, h) => (h?.version && cmpVersion(h.version, v) > 0 ? String(h.version) : v), '0.0.0');
  const at = (iso) => { const t = ms(iso); if (t == null) return null; const mins = Math.round((nowMs - t) / 60000); return mins < 1 ? 'just now' : mins < 120 ? `${mins} minutes ago` : `at ${clockText(iso, timeZone)}`; };
  return {
    printers: printers.map((p) => {
      const h = hById.get(String(p.id)) || null;
      const stuck = stuckJobs(jobs, p.id, nowMs);
      const st = printerState({ printer: p, health: h, stuck, nowMs });
      return {
        name: printerLabel(p.name), address: p.ip || null,
        status: st.state === 'ok' ? 'printing' : st.state === 'down' ? 'not answering' : 'not known (no recent prints)',
        last_printed: at(h?.last_success_at), last_problem: st.state === 'down' ? at(h?.last_error_at) : null,
        stuck_tickets: stuck.length,
      };
    }),
    devices: heartbeats.filter((h) => h?.device_id).map((h) => {
      const seen = ms(h.last_seen);
      return {
        name: String(h.device_name || 'POS').slice(0, 60), role: h.role === 'master' ? 'main POS' : h.role || 'POS',
        on: seen != null && nowMs - seen <= HEARTBEAT_FRESH_MS, last_seen: at(h.last_seen), version: h.version || null,
        behind: !!h.version && cmpVersion(h.version, newest) < 0,
      };
    }),
    network: state ? { checked: at(state.network_checked_at), devices_offline: Number(state.summary?.network_down) || 0, weak_wifi: Number(state.summary?.weak_wifi) || 0, unifi_problem: state.unifi_error ? 'UniFi could not be read on the last check' : null } : null,
    waiting_for_a_yes: pending.slice(0, 10).map((p) => String(p.title || '').slice(0, 160)),
    note: 'Printer "printing" means its last print worked. The Device doctor checks every 10 minutes. A printer that moved address it fixes by itself when it is sure (unless the company set it to Suggest only); every other fix waits in Action items for a manager to say Yes or No. The POS Status screen shows what it fixed.',
  };
}

// ── 5.12.227: self heal (Peter: "the device doctor should be part of the POS under status so it can
// self heal and you can see that") ──────────────────────────────────────────────────────────────
//
// How far the Device doctor goes, per company (ai_agent_settings, agent 'device_doctor'):
//   'heal'     (the default) a printer that MOVED address is fixed by itself, but only when the
//              doctor is SURE (sureMove below). Everything else still waits for a Yes: stuck
//              tickets (a reprint can send food twice), keeping the address fixed in UniFi, notes.
//   'suggest'  everything waits for a Yes (5.12.226).
//   'off'      the doctor does not run.
// A self heal still writes an ai_actions row (status done, decided_by_name 'Device doctor
// (automatic)', decided_by_kind 'automatic'): the audit log and the POS Status show it.

export const DOCTOR_AUTONOMY = Object.freeze(['off', 'suggest', 'heal']);
export const DOCTOR_DEFAULT_AUTONOMY = 'heal';
export const AUTO_KIND = 'automatic';
export const AUTO_NAME = 'Device doctor (automatic)';
/** The only kind the doctor may carry out by itself. */
export const HEAL_KINDS = Object.freeze(['printer.update_ip']);

/** The Device doctor's level from the stored value. Nothing stored (or anything unknown) is the default, 'heal'. */
export function doctorAutonomyOf(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'off' || v === 'suggest' || v === 'heal' ? v : DOCTOR_DEFAULT_AUTONOMY;
}

export const AUTONOMY_WORDS = Object.freeze({
  heal: 'Fixes a moved printer by itself. Everything else waits for a Yes.',
  suggest: 'Suggests only. Nothing changes until a manager says Yes.',
  off: 'Switched off. The Device doctor does not check this company.',
});

/**
 * Is the doctor SURE a printer moved, so it may fix it by itself? Every one of:
 *   - the printer is failing at its old address now (down, with a fault that means "not there");
 *   - the POS still prints to the old address the finding names;
 *   - its learned hardware address (MAC) is the finding's, and UniFi sees that MAC at exactly ONE
 *     address, the new one (a MAC listed twice at two addresses is not sure);
 *   - exactly one client is at the new address in UniFi, and it is this printer;
 *   - no other printer at the venue is set to the new address;
 *   - the doctor has not tried this by itself and failed in the last few hours.
 * @returns {{ sure: boolean, why: string }}
 */
export function sureMove({ proposal, printer, state, clients, printers = [], recent = [], nowMs = Date.now() }) {
  const no = (why) => ({ sure: false, why });
  if (!proposal || proposal.kind !== 'printer.update_ip') return no('not a printer move');
  const pl = doctorPayload(proposal.kind, proposal.payload);
  if (!pl) return no('the finding cannot be read');
  if (!printer || String(printer.id) !== pl.printer_id) return no('no such printer');
  if (normMac(printer.mac) !== pl.mac) return no('the hardware address is not the learned one');
  if (printer.ip !== pl.old_ip) return no('the POS no longer prints to the old address');
  if (!state || state.state !== 'down' || !AWAY_FAULTS.includes(String(state.fault || ''))) return no('the printer is not failing at its old address');
  if (!Array.isArray(clients)) return no('UniFi was not read');
  const ips = new Set(clients.filter((c) => c && c.mac === pl.mac).map((c) => c.ip || ''));
  if (ips.size !== 1 || !ips.has(pl.new_ip)) return no('UniFi does not see it at exactly one new address');
  const atNew = clients.filter((c) => c && c.ip === pl.new_ip);
  if (atNew.length !== 1 || atNew[0].mac !== pl.mac) return no('something else is at the new address');
  if ((printers || []).some((p) => p && String(p.id) !== pl.printer_id && String(p.ip || '') === pl.new_ip)) return no('another printer is set to the new address');
  const triedLately = (recent || []).some((r) => r && r.kind === 'printer.update_ip' && String(r.target_key) === pl.printer_id
    && r.decided_by_kind === AUTO_KIND && (r.status === 'failed' || r.status === 'expired')
    && nowMs - (ms(r.finished_at || r.decided_at) || 0) < COOL_OFF_MS);
  if (triedLately) return no('it tried by itself lately and it did not work');
  return { sure: true, why: 'sure' };
}

/**
 * Which findings the doctor fixes by itself, and which wait for a Yes.
 * @returns {{ heal: object[], suggest: object[] }}
 */
export function healPlan({ autonomy, proposals = [], printers = [], states = {}, clients = null, recent = [], nowMs = Date.now() }) {
  const level = doctorAutonomyOf(autonomy);
  if (level === 'off') return { heal: [], suggest: [] };
  const heal = []; const suggest = [];
  for (const p of proposals) {
    if (level === 'heal' && HEAL_KINDS.includes(p.kind)) {
      const printer = printers.find((x) => String(x.id) === String(p.payload?.printer_id));
      if (sureMove({ proposal: p, printer, state: states[printer?.id], clients, printers, recent, nowMs }).sure) { heal.push(p); continue; }
    }
    suggest.push(p);
  }
  return { heal, suggest };
}

/** The ai_actions row a self heal writes before it runs (approved; done or failed once it ran). */
export function healRow(proposal, { orgId, locationId, nowMs = Date.now() }) {
  const at = new Date(nowMs).toISOString();
  return {
    org_id: orgId ?? null, location_id: locationId, agent: DOCTOR_AGENT, kind: proposal.kind, target_key: proposal.target_key,
    title: proposal.title, why: 'The Device doctor was sure, so it fixed this by itself.', payload: proposal.payload,
    status: 'approved', expires_at: expiresAt(proposal, nowMs),
    decided_by_id: DOCTOR_AGENT, decided_by_name: AUTO_NAME, decided_by_kind: AUTO_KIND, decided_at: at,
  };
}

// ── the POS Status drawer's view (ai-device-doctor 'status') ─────────────────────────────────

const UNIFI_FIX = 'Fix it in Back Office, Customers, WiFi: paste a new UniFi key there.';

/** UniFi as the venue reads it: none, ok, refused (the key), or could not be read. */
export function unifiStatus({ hasBinding, state }) {
  if (!hasBinding) return { tone: 'none', words: 'UniFi is not connected. The doctor checks the printers without it.', fix: null };
  const err = String(state?.unifi_error || '');
  if (!err) {
    return state?.network_checked_at
      ? { tone: 'ok', words: 'UniFi read OK.', fix: null }
      : { tone: 'none', words: 'UniFi has not been read yet.', fix: null };
  }
  if (/\b40[13]\b|key was refused|key could not be read/i.test(err)) return { tone: 'bad', words: 'UniFi refused the key.', fix: UNIFI_FIX };
  return { tone: 'warn', words: 'UniFi could not be read on the last check. It tries again in 10 minutes.', fix: null };
}

/** One line for something the doctor (or a manager, on its suggestion) fixed. null for anything else. */
export function fixedLine(item, timeZone = 'Europe/London') {
  if (!item || item.agent !== DOCTOR_AGENT) return null;
  const p = item.payload || {}; const r = item.result || {};
  const at = clockText(item.finished_at || item.decided_at || item.created_at, timeZone);
  const auto = item.decided_by_kind === AUTO_KIND;
  const by = auto ? 'fixed by Device doctor' : `fixed after ${String(item.decided_by_name || 'a manager').slice(0, 40)} said Yes`;
  const label = printerLabel(p.printer_name);
  let words = null;
  if (item.status === 'done') {
    if (item.kind === 'printer.update_ip') words = `${label} moved to ${r.new_ip || p.new_ip}: ${by}`;
    else if (item.kind === 'print.retry') { const n = Number(r.reprinted) || 0; words = `${n} stuck ticket${n === 1 ? '' : 's'} sent to the ${label} again: ${by}`; }
    else if (item.kind === 'unifi.fixed_ip') words = `UniFi keeps the ${label} at ${r.ip || p.ip}: ${by}`;
  } else if (auto && (item.status === 'failed' || item.status === 'expired') && item.kind === 'printer.update_ip') {
    words = `Tried to move the ${label} to ${p.new_ip} by itself, but did not: ${String(r.error || 'it could not finish').replace(/\.$/, '')}`;
  }
  return words ? { at, words, auto, ok: item.status === 'done', id: item.id || null } : null;
}

/**
 * Everything the POS Status drawer shows for the Device doctor at one venue, in plain words.
 * @param a.state     device_doctor_state row (null: never checked)
 * @param a.printers  printers rows; a.health printer_health rows; a.jobs stuck candidates
 * @param a.pending   the doctor's waiting items (full rows); a.history its answered ones (newest first)
 * @param a.hasBinding the venue has UniFi connected
 * @param a.autonomy  the company's level for this agent (raw)
 */
export function statusView({ state = null, printers = [], health = [], jobs = [], pending = [], history = [], hasBinding = false, autonomy = null, nowMs = Date.now(), timeZone = 'Europe/London' } = {}) {
  const level = doctorAutonomyOf(autonomy);
  const hById = new Map(health.map((h) => [String(h.printer_id), h]));
  const last = ms(state?.last_run_at);
  const mins = last == null ? null : Math.max(0, Math.round((nowMs - last) / 60000));
  const lastWords = last == null ? 'Not checked yet.' : mins < 1 ? 'Last check just now.' : mins < 60 ? `Last check ${mins} minute${mins === 1 ? '' : 's'} ago (${clockText(state.last_run_at, timeZone)}).` : `Last check at ${clockText(state.last_run_at, timeZone)}.`;
  const pend = (pending || []).filter((i) => i && i.status === 'pending' && i.agent === DOCTOR_AGENT);
  const noteTitles = (prefix) => pend.filter((i) => i.kind === 'note' && String(i.target_key || '').startsWith(prefix)).map((i) => String(i.title || '').slice(0, 160));
  return {
    level, level_words: AUTONOMY_WORDS[level],
    last_run_at: state?.last_run_at || null, last_words: lastWords,
    stale: last == null || nowMs - last > 30 * 60 * 1000,
    printers: (printers || []).filter((p) => p && p.id).map((p) => {
      const h = hById.get(String(p.id)) || null;
      const stuck = stuckJobs(jobs, p.id, nowMs);
      const st = printerState({ printer: p, health: h, stuck, nowMs });
      const label = printerLabel(p.name);
      const words = st.state === 'ok' ? 'Printing' : st.state === 'down' ? `Not answering at ${p.ip || 'its address'}` : 'Not known yet (nothing printed lately)';
      return { id: String(p.id), name: label, ip: p.ip || null, state: st.state, words, stuck: stuck.length };
    }),
    unifi: unifiStatus({ hasBinding, state }),
    network_down: noteTitles('netdev:'),
    weak_wifi: noteTitles('wifi:'),
    old_app: noteTitles('app:'),
    fixed: (history || []).map((i) => fixedLine(i, timeZone)).filter(Boolean).slice(0, 10),
    waiting: pend.filter((i) => i.kind !== 'note').map((i) => ({
      id: i.id, kind: i.kind, title: String(i.title || ''), why: String(i.why || ''),
      lines: Array.isArray(i.payload?.display) ? i.payload.display.slice(0, 30) : [],
    })),
    notes: pend.filter((i) => i.kind === 'note' && String(i.target_key || '').startsWith('printer:')).map((i) => ({ id: i.id, title: String(i.title || ''), why: String(i.why || '') })),
  };
}

/** "Check now" at most once a minute per venue (the last check, by anyone, counts). */
export const CHECK_NOW_EVERY_MS = 60 * 1000;
export function checkNowWait(lastRunIso, nowMs = Date.now()) {
  const t = ms(lastRunIso);
  if (t == null) return 0;
  const left = CHECK_NOW_EVERY_MS - (nowMs - t);
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
