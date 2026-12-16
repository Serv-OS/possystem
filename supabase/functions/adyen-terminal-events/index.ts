// supabase/functions/adyen-terminal-events
//
// Adyen Terminal API EVENT NOTIFICATIONS endpoint (configured in CA → event
// notifications). Two message families arrive here:
//
//   1. ASYNC cloud Terminal API results — SaleToPOIResponse (PaymentResponse)
//      for /async dispatches and for /sync calls whose connection died. Settled
//      through the SAME single settle-writer the sync path uses, matched by the
//      job's persisted nexo ServiceID.
//   2. SaleToPOIRequest EVENT notifications — most importantly SaleWakeUp
//      (staff started Pay-at-table ON the terminal). Phase 0 records them into
//      adyen_webhook_events; Phase 3 wires the POS to answer with the bill.
//
// Auth: Basic auth credentials configured on the CA endpoint —
// ADYEN_EVENTS_USER / ADYEN_EVENTS_PASS for the test set, and per live region
// ADYEN_LIVE_UK_EVENTS_USER / _PASS and ADYEN_LIVE_US_EVENTS_USER / _PASS
// (the unsuffixed ADYEN_LIVE_EVENTS_* names are the UK fallback; a live
// region with no pair of its own falls back to the test pair). ANY configured
// pair authenticates: test, UK live and US live terminals all post to this
// ONE URL. Fail closed until set. Deployed with verify_jwt=false (Adyen calls this).
//
// PER VENUE ENVIRONMENT AND REGION (7 and 8 Sep 2026): once the terminal's
// venue is known its merchant_adyen_accounts row (environment + region) picks
// the config for every reader message sent from here (menus, amount entry,
// display text), including the regional Terminal API host. The charge itself
// is kicked through adyen-terminal-charge, which resolves the venue again.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { parsePaymentResponse, buildMenuInputRequest, parseMenuInputResponse, buildAmountInputRequest, parseAmountInputResponse, buildDisplayRequest, newServiceId, adyenFetch, terminalEndpoint, adyenConfig, adyenEnvForLocation, adyenNotConfiguredMessage, webhookAuthPairsFor } from '../_shared/adyen.ts';
// v5.11.16 (R3618): the same tip write and settle hardening as adyen-terminal-charge.
import { amountEvidence, tipEvidenceKey } from '../_shared/readerTip.js';
import { recordTipWithRetry, settleRpcWithRetry, logDurable, reportParkedMismatch } from '../_shared/readerTipHeal.ts';
import { usWords, venueWord } from '../_shared/venueWords.js';   // 5.12.313: UK and US words

const opsAdmin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// The credential pairs that may post here: every configured live region pair
// (UK, then US) and the test pair, deduplicated (webhookAuthPairsFor; a live
// region with no pair of its own already falls back to the test pair inside
// the resolver). Read at call time, so a secret change needs no redeploy.
function eventCredentialSets(): { user: string; pass: string }[] {
  return webhookAuthPairsFor(true, 'events').map((c) => ({ user: c.user, pass: c.pass }));
}

function authorized(req: Request): boolean {
  const sets = eventCredentialSets();
  if (!sets.length) return false; // fail closed pre-keys
  // Accept EITHER Basic auth OR the shared key as a query param — Adyen
  // terminals post event notifications THEMSELVES and some firmware drops
  // userinfo (user:pass@) from URLs silently (14 Aug: zero arrivals at the
  // gateway with credentials-in-URL config verified stored at Adyen).
  try {
    const k = new URL(req.url).searchParams.get('k');
    if (k && sets.some((c) => k === c.pass)) return true;
  } catch { /* fall through to Basic */ }
  const h = req.headers.get('Authorization') ?? '';
  if (!h.startsWith('Basic ')) return false;
  try {
    const [u, p] = atob(h.slice(6)).split(':');
    return sets.some((c) => u === c.user && p === c.pass);
  } catch { return false; }
}

// settle card shape shared with adyen-terminal-charge (duplicated deliberately —
// edge fns bundle per-function; keep in lockstep).
function settleCard(p: ReturnType<typeof parsePaymentResponse>) {
  const c = p.card;
  if (!c.brand && !c.last4 && !c.authCode) return null;
  return { brand: c.brand, last4: c.last4, auth_code: c.authCode, read_method: c.readMethod, aid: c.aid, application_name: c.applicationName, cvm: c.cvm, account_type: null };
}

// 5.12.313: the sign a US venue reads on the card machine was £. Every other venue keeps the line it had.
const signOf = (currency: unknown) => (usWords(String(currency || '')) ? '$' : '£');

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  if (!authorized(req)) return new Response('unauthorized', { status: 401 });

  let body: any;
  try { body = await req.json(); } catch { return new Response('bad json', { status: 400 }); }

  // ── Async PaymentResponse → settle by persisted ServiceID ─────────────────
  const resp = body?.SaleToPOIResponse;
  if (resp?.PaymentResponse) {
    const serviceId = resp?.MessageHeader?.ServiceID ?? null;
    const poiid = resp?.MessageHeader?.POIID ?? null;
    if (serviceId) {
      const { data: tj } = await opsAdmin.from('terminal_jobs')
        .select('id, status, charge_minor, due_minor, currency, processor, target_terminal_id, location_id, check_draft')
        .eq('nexo_service_id', serviceId).eq('processor', 'adyen').maybeSingle();
      // v968 review hardening: ServiceIDs are now random+DB-unique, and the match
      // is additionally scoped to the sending terminal's POIID; swept 'unknown'
      // jobs recover here too (they had NO automated recovery path before).
      let poiidOk = true;
      if (tj && poiid) {
        const { data: td } = await opsAdmin.from('terminal_devices')
          .select('adyen_terminal_id').eq('id', tj.target_terminal_id).maybeSingle();
        if (td?.adyen_terminal_id && td.adyen_terminal_id !== poiid) {
          poiidOk = false;
          console.error(`[adyen-terminal-events] POIID mismatch: response from ${poiid}, job terminal ${td.adyen_terminal_id}`);
        }
      }
      if (tj && poiidOk && (tj.status === 'charging' || tj.status === 'unknown')) {
        const parsed = parsePaymentResponse(body);
        if (parsed.result !== 'Unknown') {
          const success = parsed.result === 'Success';
          // v5.6.70 — credit an ON-READER gratuity before settling, exactly as
          // adyen-terminal-charge's settleFromResponse does. This branch is the
          // recovery path for a /sync call whose connection died, and pay-at-table
          // jobs ask for a tip: without the recompute the RPC saw "processor 2200
          // vs server 2000", parked the leg needs_human, and its tip vanished from
          // the final split check (and the leg could never be reconciled).
          const chargeMinor = Number(tj.charge_minor);
          const tip = parsed.tipMinor ?? 0;
          // v5.11.16 (R3618): this write used to be fired once, its failure
          // logged, and the job settled anyway, which parked it and lost the tip.
          // Now it is retried and verified; if it still cannot be recorded the
          // settle is SKIPPED and the job stays in flight for 'result' and the
          // every minute sweep to settle WITH the tip.
          let deferred = false;
          if (success && parsed.authorizedMinor != null && parsed.authorizedMinor !== chargeMinor
              && tip > 0 && chargeMinor + tip === parsed.authorizedMinor) {
            const rec = await recordTipWithRetry(opsAdmin, { jobId: tj.id, tipMinor: tip, authorizedMinor: parsed.authorizedMinor, chargeMinor });
            if (rec === 'unrecorded') {
              deferred = true;
              console.error(`[adyen-terminal-events] tip ${tip} on job ${tj.id} could not be recorded; settle left to recovery`);
              // Fixed key: recovery (adyen-terminal-charge settleFromLedger) reads the
              // reader's exact TipAmount back and records it without the heal's cap.
              await logDurable(platformAdmin, tipEvidenceKey(tj.id), {
                source: 'event_notification', chargeMinor, tipMinor: tip, authorizedMinor: parsed.authorizedMinor, evidence: amountEvidence(parsed), at: new Date().toISOString(),
              });
            }
          }
          let settled: any = null;
          let error: { message: string } | null = deferred ? { message: 'deferred: tip not recorded' } : null;
          if (!deferred) {
            try {
              settled = await settleRpcWithRetry(opsAdmin, {
                p_job_id: tj.id,
                p_outcome: success ? 'approved' : 'declined',
                p_payment_session_id: parsed.pspReference,
                p_transaction_id: parsed.poiTransactionId ?? parsed.pspReference,
                p_auth_code: parsed.card.authCode,
                p_card: settleCard(parsed),
                p_decline_reason: success ? null : (parsed.errorCondition ?? 'declined'),
                p_source: 'event_notification',
                p_session_amount_minor: parsed.authorizedMinor ?? (success ? Number(tj.charge_minor) : null),
              });
            } catch (e) {
              error = { message: (e as Error)?.message ?? String(e) };
              console.error('[adyen-terminal-events] settle rpc', error.message);
            }
          }
          if (!error) {
            // Parked with a different amount: both figures, the evidence, the heal.
            // After the ack (waitUntil), never delaying it.
            const report = reportParkedMismatch(opsAdmin, platformAdmin, tj.id, settled, {
              success, authorizedMinor: parsed.authorizedMinor, chargeMinor, source: 'event_notification', evidence: amountEvidence(parsed),
            });
            // deno-lint-ignore no-explicit-any
            const rt = (globalThis as any).EdgeRuntime;
            if (rt?.waitUntil) rt.waitUntil(report); else await report;
          }
          // Split-leg toast (kept in lockstep with adyen-terminal-charge): a
          // PARTIAL pay-at-table leg never books a check, so this activity event
          // is the only thing the floor sees. Gate on the RPC's non-idempotent
          // approved transition — exactly-once across sync/async settle races.
          const d = (tj.check_draft ?? {}) as Record<string, unknown>;
          if (!error && (settled as any)?.ok === true && (settled as any)?.idempotent !== true
              && (settled as any)?.status === 'approved'
              && d.source === 'adyen_pay_at_table' && d.partial === true) {
            // Publish paid-so-far onto the live session FIRST — that column is
            // what every till and the reader read to know what is still owed.
            await opsAdmin.rpc('terminal_sync_table_paid', { p_job_id: tj.id })
              .then(() => {}, (e: Error) => console.error('[adyen-terminal-events] sync paid', e?.message));
            const left = Number(d.remainingAfterMinor) || 0;
            await opsAdmin.from('activity_events').insert({
              location_id: tj.location_id, kind: 'system', severity: 'action',
              title: `Part payment — ${d.tableLabel ?? d.tableId ?? 'table'}`,
              body: `${signOf(tj.currency)}${((Number(tj.due_minor) || 0) / 100).toFixed(2)} taken on the card reader. ${signOf(tj.currency)}${(left / 100).toFixed(2)} left to pay — take the rest with Pay at table.`,
              ref_type: 'terminal_job', ref_id: tj.id,
            }).then(() => {}, () => {});
          }
        }
      } else if (!tj) {
        console.log(`[adyen-terminal-events] PaymentResponse for unknown ServiceID ${serviceId} (POIID ${poiid})`);
      }
    }
    // Record raw for audit either way (idempotent on retry).
    await platformAdmin.from('adyen_webhook_events')
      .insert({ event_key: `tapi:${poiid ?? 'unknown'}:${serviceId ?? crypto.randomUUID()}`, raw: body })
      .then(() => {}, () => {});
    return new Response('ok', { status: 200 });
  }

  // ── Event notifications (SaleWakeUp = Pay-at-table started on terminal) ────
  const evt = body?.SaleToPOIRequest?.EventNotification;
  if (evt) {
    const poiid = body?.SaleToPOIRequest?.MessageHeader?.POIID ?? 'unknown';
    const eventKind = evt?.EventToNotify ?? 'unknown';
    // Phase 3 wires the POS answer (find the bill → PaymentRequest back). For
    // now the event is durably recorded so nothing is lost and the flow can be
    // bench-tested the day hardware arrives.
    await platformAdmin.from('adyen_webhook_events')
      .insert({ event_key: `tevt:${poiid}:${eventKind}:${Date.now()}`, raw: body })
      .then(() => {}, () => {});
    if (eventKind === 'SaleWakeUp') {
      // THE RESPONDER (v5.6.59, task #102). Real payload proven 14 Aug:
      //   EventDetails: "reference_id=2"  ← the table number staff typed.
      // Answer: match the table at this reader's venue, freeze its bill into a
      // terminal job (terminal_start_table_payment_for), and kick the charge
      // back at the SAME reader. Ack fast; the long charge rides waitUntil.
      const details = String(evt?.EventDetails ?? '');
      const ref = (details.match(/reference_id=([A-Za-z0-9]+)/) || [])[1]
        || (details.match(/^([A-Za-z0-9]+)$/) || [])[1] || '';
      // v5.6.82 — MEASURE, DO NOT GUESS. Peter: "takes ages to load and doesnt
      // show its loading". Every previous latency fix was reasoning about which
      // await looked slow. These marks ride into the durable menu diagnostic so
      // ONE tap says exactly where the seconds go, including whether the
      // fire-and-forget Display was accepted by the firmware at all.
      const T0 = Date.now();
      const marks: Record<string, number> = { wake: 0 };
      const mark = (k: string) => { marks[k] = Date.now() - T0; };
      const respond = async () => {
        try {
          // Pre-warm the charge fn NOW (its cold start was most of the ~25s
          // button-to-bill lag): an OPTIONS request costs nothing and runs
          // while staff are still looking at the menu.
          fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/adyen-terminal-charge`, { method: 'OPTIONS' }).catch(() => {});
          // An EMPTY reference is the "show me the tables" gesture — staff
          // pressed straight through the pin pad. Fall to the menu path (the
          // empty ref matches no candidates below).
          const { data: term } = await opsAdmin.from('terminal_devices')
            .select('id, location_id, modes').eq('adyen_terminal_id', poiid)
            .eq('status', 'paired').eq('active', true).maybeSingle();
          mark('term');
          if (!term) { console.log(`[pay-at-table] no paired terminal for ${poiid}`); return; }

          // Table match: staff type "2" for a table labelled "T2" (or "2").
          // Only tables with an OPEN session are candidates; refuse ambiguity.
          // The third query pulls this venue's settled split legs (6h window —
          // the SAME scan the RPC's paid-so-far uses) so every figure the
          // reader shows is what's LEFT to pay, not the gross bill.
          // active_sessions.paid_minor is server-maintained (terminal_sync_table_paid
          // runs after every settled leg), so "what is left" is ONE column read —
          // no windowed job scan to drift out of step with the RPC's own maths.
          // v5.6.74 — the merchant lookup depends ONLY on term.location_id, exactly
          // like the two below, but used to run AFTER them: three serial legs where
          // one round of parallel would do. Two of these cross projects (ops →
          // platform), so each was paying its own DNS/TLS/PostgREST warm-up in
          // series on a cold isolate. Collapsed into one wait.
          const [{ data: sess }, { data: floor }, { data: maaRow }] = await Promise.all([
            opsAdmin.from('active_sessions')
              .select('table_id, total_minor, paid_minor, session').eq('location_id', term.location_id),
            opsAdmin.from('floor_tables').select('id, label').eq('location_id', term.location_id),
            platformAdmin.from('locations').select('id, currency').eq('ops_location_id', term.location_id).maybeSingle(),
          ]);
          const sign = signOf(maaRow?.currency);
          mark('queries');
          const sessBy = new Map((sess || []).map((r) => [String(r.table_id), r]));
          // 16 Oct 2026 (bookings audit item 1): money a guest paid in advance for the booking
          // seated on a table comes off what the reader shows, the same rule the start function
          // charges by (terminal_start_table_payment_for, migration 20261016b). Only read when a
          // table carries a booking; any failure shows the old figure (the start function still
          // charges the right amount).
          const creditBy = new Map<string, number>();
          try {
            const bookingIds = [...new Set((sess || [])
              .map((r) => (r.session as Record<string, unknown> | null)?.booking as Record<string, unknown> | undefined)
              .map((b) => (b?.bookingId ? String(b.bookingId) : ''))
              .filter(Boolean))];
            if (bookingIds.length) {
              const { data: bp } = await opsAdmin.from('booking_payments')
                .select('booking_id, amount, refusal_reason')
                .eq('location_id', term.location_id).in('booking_id', bookingIds)
                .eq('status', 'captured').eq('applied_to_check', false).in('kind', ['prepay', 'deposit']);
              for (const r of bp || []) {
                if (/^needs refund/i.test(String(r.refusal_reason || ''))) continue;
                creditBy.set(String(r.booking_id), (creditBy.get(String(r.booking_id)) || 0) + Math.round((Number(r.amount) || 0) * 100));
              }
            }
          } catch (e) { console.log(`[pay-at-table] booking credit read skipped: ${(e as Error)?.message || e}`); }
          const creditFor = (tableId: string): number => {
            const row = sessBy.get(String(tableId));
            const bid = ((row?.session as Record<string, unknown> | null)?.booking as Record<string, unknown> | undefined)?.bookingId;
            return bid ? Math.min(creditBy.get(String(bid)) || 0, Math.max(0, Number(row?.total_minor) || 0)) : 0;
          };
          const remainingFor = (tableId: string): number => {
            const row = sessBy.get(String(tableId));
            if (!row) return 0;
            return Math.max(0, (Number(row.total_minor) || 0) - creditFor(tableId) - (Number(row.paid_minor) || 0));
          };
          const open = new Set((sess || []).map((r) => String(r.table_id)));
          const norm = (x: string) => String(x || '').toLowerCase();
          const digits = (x: string) => String(x || '').replace(/[^0-9]/g, '');
          let candidates = (floor || []).filter((f) => open.has(String(f.id)) && (
            norm(f.label) === norm(ref) || (digits(f.label) === digits(ref) && digits(ref) !== '')
          ));

          // Merchant + sync-Input plumbing, needed on EVERY path now (the
          // pay-all/split menu and amount entry ride the same pipe as the
          // table list).
          // Account row + the venue's environment in ONE wait (7 Sep 2026):
          // the config below is what every reader message goes out with.
          const platformLocId = maaRow?.id ?? term.location_id;
          const [{ data: maa }, target] = await Promise.all([
            platformAdmin.from('merchant_adyen_accounts')
              .select('merchant_account, region').eq('location_id', platformLocId).maybeSingle(),
            adyenEnvForLocation(platformAdmin, platformLocId),
          ]);
          const cfg = adyenConfig(target);   // { env, region }: the venue's secret set and hosts
          mark('merchant');
          if (!maa?.merchant_account) { console.log('[pay-at-table] no merchant account'); return; }
          if (!cfg.configured) { console.error(`[pay-at-table] ${adyenNotConfiguredMessage(cfg)} (${cfg.env})`); return; }
          const saleId = `servos-${String(term.location_id).slice(0, 8)}`;
          const askInput = (msg: unknown) =>
            adyenFetch('POST', terminalEndpoint(maa.merchant_account, poiid, 'sync', cfg.region, cfg), msg, { cfg, timeoutMs: 90_000 });

          // v5.6.70 — SAY IT ON THE READER. Every refusal below used to `return`
          // silently, so the screen simply fell back to the home menu and staff
          // had no idea why ("choose the table, fires back to the home screen").
          // A one-entry menu is the shape already proven on this hardware.
          // Fire-and-forget status text — paints immediately and does NOT wait for
          // a tap, so it can cover the preamble instead of leaving the home screen
          // up. Shape is unproven on this fleet, hence never awaited: worst case is
          // the same dead air we already had.
          const status = (text: string) => {
            adyenFetch('POST', terminalEndpoint(maa.merchant_account, poiid, 'sync', cfg.region, cfg),
              buildDisplayRequest({ poiid, saleId, serviceId: newServiceId(), text }), { cfg, timeoutMs: 8_000 })
              .then((r) => { marks[`display_${text.slice(0, 12)}`] = r.status; },
                    (e) => { marks[`display_${text.slice(0, 12)}`] = -1; console.log(`[pay-at-table] display rejected: ${(e as Error)?.message}`); });
          };

          const say = async (text: string) => {
            try {
              await askInput(buildMenuInputRequest({
                poiid, saleId, serviceId: newServiceId(),
                title: text, entries: ['OK'], maxInputTime: 20,
              }));
            } catch { /* telling staff is best-effort; never mask the real reason */ }
            console.log(`[pay-at-table] told reader: ${text}`);
          };

          // No/ambiguous match → show the OPEN TABLES as a menu ON THE READER
          // (Peter, 15 Aug: "load all the tables so I can see what's open then
          // choose"). Staff pick from the list; billed table resolved from the
          // 1-based selection.
          status('Loading tables…');

          if (candidates.length !== 1) {
            const openTables = (floor || [])
              .filter((f) => open.has(String(f.id)))
              .sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true }))
              .slice(0, 20);
            if (!openTables.length) { await say('No open tables to pay right now.'); return; }
            const menu = buildMenuInputRequest({
              poiid,
              saleId,
              serviceId: newServiceId(),
              title: 'Pay at table — choose the table',
              entries: openTables.map((f) => `${f.label}  ·  ${sign}${(remainingFor(f.id) / 100).toFixed(2)}`),
            });
            mark('menu_sent');
            const mres = await askInput(menu);
            mark('menu_answered');
            const pick = parseMenuInputResponse(mres.data);
            console.log(`[pay-at-table] menu result ${pick.result}, selected ${pick.selected}`);
            // Durable diagnostics — console logs proved unreadable through the
            // analytics API, so the reader's exact menu answer is recorded where
            // we can always query it.
            void platformAdmin.from('adyen_webhook_events').insert({
              event_key: `menu:${poiid}:${Date.now()}`,
              raw: { httpStatus: mres.status, parsed: pick, entries: openTables.map((f) => f.label), timings: marks, response: mres.data ?? null },
            }).then(() => {}, () => {});
            if (!pick.selected || pick.selected < 1 || pick.selected > openTables.length) return;
            candidates = [openTables[pick.selected - 1]];
          }

          // ── Pay all, or split? (task #103) ─────────────────────────────────
          // Always asked — it doubles as bill confirmation on the typed-number
          // path (title shows the table + what's owed before anything charges).
          const table = candidates[0];
          // The stuck-job check + RPC + charge dispatch below are several more
          // seconds of server work with nothing on screen.
          status(usWords(maaRow?.currency) ? `${table.label}: reading the check…` : `${table.label} — checking the bill…`);

          // ── Unwedge a stuck job BEFORE refusing (v5.6.70) ──────────────────
          // A job left 'unknown' (dispatched, no result — live 15 Aug on T4)
          // sits in a status the mutex treats as in-flight, so EVERY later
          // wake-up on that table was refused and the reader bounced home with
          // no explanation. The charge fn's 'result' action asks the terminal
          // what actually happened: NotFound proves nothing was charged and
          // reverts the job so it can be retried; a real outcome settles it.
          const sess0 = sessBy.get(String(table.id));
          const ckey = `${term.location_id}:${table.id}:${(sess0?.session as Record<string, unknown>)?.id ?? '-'}`;
          const LIVE = ['pending', 'claimed', 'tipping', 'charging_unsent', 'charging', 'unknown'];
          // Scope by TERMINAL as well as by check. The RPC has two mutexes —
          // one per check_key, one per target_terminal_id — and a job stuck on
          // ANY table blocks the whole reader ("this terminal is already taking
          // a payment", live 15 Aug: one 'unknown' T4 job locked every table).
          // Checking only this table's key sailed past it into that refusal.
          const { data: stuckRows } = await opsAdmin.from('terminal_jobs')
            .select('id, status, check_key, check_draft')
            .or(`check_key.eq.${ckey},target_terminal_id.eq.${term.id}`)
            .in('status', LIVE).order('created_at', { ascending: true }).limit(5);
          for (const stuck of (stuckRows || [])) {
            if (stuck.status === 'charging' || stuck.status === 'unknown') {
              const rr = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/adyen-terminal-charge`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` },
                body: JSON.stringify({ action: 'result', job_id: stuck.id }),
              }).then((r) => r.text()).catch((e) => String(e));
              console.log(`[pay-at-table] recovery on stuck ${stuck.status} job ${stuck.id}: ${rr.slice(0, 200)}`);
              const { data: after } = await opsAdmin.from('terminal_jobs')
                .select('status').eq('id', stuck.id).maybeSingle();
              void platformAdmin.from('adyen_webhook_events').insert({
                event_key: `recover:${poiid}:${Date.now()}`,
                raw: { jobId: stuck.id, was: stuck.status, now: after?.status ?? null, result: rr.slice(0, 500) },
              }).then(() => {}, () => {});
              // charging_unsent = terminal never saw it, safe to supersede.
              if (after && LIVE.includes(after.status) && after.status !== 'charging_unsent') {
                await say(`${(stuck.check_draft as Record<string, unknown>)?.tableLabel ?? 'Another table'} has a payment in progress — finish it first.`);
                return;
              }
              await opsAdmin.from('terminal_jobs')
                .update({ status: 'cancelled', last_error: 'superseded — terminal never received it (pay-at-table retry)', updated_at: new Date().toISOString() })
                .eq('id', stuck.id).eq('status', 'charging_unsent').is('payment_session_id', null);
            } else {
              await say('That table has a payment in progress. Finish it on the reader.');
              return;
            }
          }

          mark('stuck_scan');
          const remaining = remainingFor(table.id);
          if (remaining <= 0) {
            const t = Number(sess0?.total_minor);
            // 16 Oct 2026: a bill the booking money covers is closed on the till.
            await say(Number.isFinite(t) && t > 0 && creditFor(table.id) >= t
              ? `${table.label} was paid in advance on the booking. Close it on the POS.`
              : Number.isFinite(t) && t > 0
                ? `${table.label} is fully paid. Settle any difference on the POS.`
                : `${table.label} has no ${venueWord('bill', maaRow?.currency)} yet. Send the order from the POS first.`);
            return;
          }
          let amountMinor: number | null = null;               // null = charge everything owed
          mark('paymenu_sent');
          const pres = await askInput(buildMenuInputRequest({
            poiid, saleId, serviceId: newServiceId(),
            title: `${table.label}  ·  ${sign}${(remaining / 100).toFixed(2)}`,
            entries: [`Pay all  ·  ${sign}${(remaining / 100).toFixed(2)}`, 'Split — enter amount'],
            maxInputTime: 45,
          }));
          mark('paymenu_answered');
          const payPick = parseMenuInputResponse(pres.data);
          void platformAdmin.from('adyen_webhook_events').insert({
            event_key: `paymenu:${poiid}:${Date.now()}`,
            raw: { httpStatus: pres.status, parsed: payPick, remaining, timings: marks, response: pres.data ?? null },
          }).then(() => {}, () => {});
          if (!payPick.selected) return;                       // cancelled / timed out
          if (payPick.selected === 2) {
            const ares = await askInput(buildAmountInputRequest({
              poiid, saleId, serviceId: newServiceId(),
              title: 'Split — enter amount to pay',
            }));
            const amt = parseAmountInputResponse(ares.data);
            void platformAdmin.from('adyen_webhook_events').insert({
              event_key: `amount:${poiid}:${Date.now()}`,
              raw: { httpStatus: ares.status, parsed: amt, remaining, response: ares.data ?? null },
            }).then(() => {}, () => {});
            if (!amt.amountMinor || amt.amountMinor <= 0) {
              // Only silent when staff backed out. A Success we could not read
              // is a shape bug and must NOT look like a cancel (live 15 Aug:
              // the reader answered TextInput "10.00", the parser wanted
              // DigitInput, and the flow died at the home screen looking fine).
              if (amt.result === 'Success') await say('Could not read that amount — try again');
              return;
            }
            if (amt.amountMinor > remaining) {
              await say(`Only ${sign}${(remaining / 100).toFixed(2)} left on ${table.label} — taking that.`);
            }
            amountMinor = Math.min(amt.amountMinor, remaining);      // the RPC clamps too
          }

          // PIN THE OCCUPATION staff just confirmed on the reader. Menus + typing
          // take minutes; without this the RPC would bind the charge to whoever is
          // sitting there when it finally runs (a re-seat mid-flow charged the new
          // party for the old party's bill).
          const pinned = sessBy.get(String(table.id));
          const pinnedSession = (pinned?.session ?? {}) as Record<string, unknown>;
          const { data: job, error: rpcErr } = await opsAdmin.rpc('terminal_start_table_payment_for', {
            p_terminal_device_id: term.id,
            p_table_id: table.id,
            p_amount_minor: amountMinor,
            p_session_id: pinnedSession.id == null ? null : String(pinnedSession.id),
            p_seated_at: pinnedSession.seatedAt == null ? null : String(pinnedSession.seatedAt),
          });
          if (rpcErr) {
            // The RPC's messages are already written for staff ("this table has
            // already been paid", "changed while you were choosing"). Show them
            // rather than dropping to the home screen.
            console.log(`[pay-at-table] job refusal: ${rpcErr.message}`);
            await say(String(rpcErr.message || 'Could not start that payment').slice(0, 120));
            return;
          }
          const jobId = (job as Record<string, unknown>)?.job_id;
          if (!jobId) { await say('Could not start that payment — try again'); return; }

          // Kick the charge at the SAME reader — the bill appears on its screen.
          const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/adyen-terminal-charge`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` },
            body: JSON.stringify({ action: 'start', job_id: jobId }),
          });
          const out = await res.text();
          console.log(`[pay-at-table] charge kick for table ${table.label} (${amountMinor == null ? 'pay all' : `split £${(amountMinor / 100).toFixed(2)}`}): ${res.status} ${out.slice(0, 200)}`);
          if (!res.ok) {
            // The card screen never came up. Release the job we just minted so
            // the table is not wedged for the next attempt (it cannot have
            // charged — 'start' failed before or at dispatch), then say so.
            await opsAdmin.from('terminal_jobs')
              .update({ status: 'cancelled', last_error: `charge kick failed: ${out.slice(0, 200)}`, updated_at: new Date().toISOString() })
              .eq('id', jobId).eq('status', 'charging_unsent').is('payment_session_id', null);
            let why = 'Could not reach the card reader — try again';
            try { why = JSON.parse(out)?.error || why; } catch { /* keep the default */ }
            await say(String(why).slice(0, 120));
          }
        } catch (e) {
          console.error('[pay-at-table] responder failed:', (e as Error)?.message || e);
        }
      };
      // deno-lint-ignore no-explicit-any
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(respond());
      else respond();
    }
    return new Response('ok', { status: 200 });
  }

  return new Response('ok', { status: 200 });
});
