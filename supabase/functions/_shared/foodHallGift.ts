// Food halls part 3 (19 Dec 2026): gift cards across the hall. Server side only (service role).
//
//   returnHallGift   puts a refused counter's gift part back on the customer's card, the same
//                    claim-then-compare-and-swap way gift-reverse-redeem does (refund row first,
//                    unique per spend, then the balance moves; the claim is taken back if not).
//   ensureGiftAccounts  makes each hall's "gift account" (a second Adyen balance account under the
//                    hall's account holder, with no payout) once, and saves its id.
//   runGiftTransfers works out, for each finished night, the gift money spent at each counter
//                    whose money is kept elsewhere (giftOwed in foodHallSplits.js), writes one row
//                    per counter and source (unique, so a night is never counted twice), then sends
//                    each as an Adyen internal transfer. Needs Adyen to allow transfers between
//                    account holders and the Transfers API role on the key: until then rows fail
//                    with Adyen's answer and are tried again (10 times).
import { adyenConfig, adyenAccountForLocation, platformLocationIdFor, balancePlatformBase } from './adyen.ts';
import { giftOwed, walkCard } from './foodHallSplits.js';

type Db = any;

export async function returnHallGift(platformAdmin: Db, giftKey: string, amountMinor: number, reason: string):
  Promise<{ ok: boolean; error?: string }> {
  const amt = Math.round(Number(amountMinor));
  if (!giftKey || !(amt > 0)) return { ok: true };
  const { data: spend, error: sErr } = await platformAdmin.from('gift_card_transactions')
    .select('card_id, company_id, location_id, order_id, channel, amount_minor')
    .eq('idempotency_key', giftKey).eq('type', 'redeem').maybeSingle();
  if (sErr || !spend) return { ok: false, error: sErr?.message || 'gift spend not found' };
  if (amt > Math.abs(Number(spend.amount_minor))) return { ok: false, error: 'return is more than was spent' };
  const refundKey = `refund:${giftKey}:fhreturn`;
  const { data: done } = await platformAdmin.from('gift_card_transactions').select('id, note, created_at')
    .eq('card_id', spend.card_id).eq('idempotency_key', refundKey).maybeSingle();
  if (done) {
    // A claim still marked pending means a run stopped between the claim and the balance: it may
    // or may not have reached the card, so it is never counted as done and never done twice.
    if (String(done.note || '').startsWith('pending:')) {
      const old = Date.now() - Date.parse(done.created_at) > 15 * 60_000;
      return { ok: false, error: old ? 'check by hand: a gift return stopped half way (card ledger row ' + done.id + ')' : 'busy, try again' };
    }
    return { ok: true };
  }
  const { data: card } = await platformAdmin.from('gift_cards').select('balance_minor').eq('id', spend.card_id).maybeSingle();
  const { data: claim, error: cErr } = await platformAdmin.from('gift_card_transactions').insert({
    card_id: spend.card_id, company_id: spend.company_id, type: 'refund', amount_minor: amt,
    balance_after_minor: Number(card?.balance_minor || 0) + amt, location_id: spend.location_id,
    order_id: spend.order_id, channel: spend.channel, idempotency_key: refundKey, note: `pending: ${reason}`.slice(0, 200),
  }).select('id').single();
  // Someone else is putting it back right now: not done yet; the next run finds their row (done)
  // or, if they gave up, claims it again.
  if (cErr || !claim) return { ok: false, error: cErr?.code === '23505' ? 'busy, try again' : (cErr?.message || 'claim failed') };
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: cur } = await platformAdmin.from('gift_cards').select('balance_minor, status').eq('id', spend.card_id).maybeSingle();
    if (!cur || cur.status === 'voided') break;
    const nb = Number(cur.balance_minor) + amt;
    const { data: moved } = await platformAdmin.from('gift_cards')
      .update({ balance_minor: nb, status: nb > 0 ? 'active' : cur.status })
      .eq('id', spend.card_id).eq('balance_minor', cur.balance_minor).select('id');
    if (moved?.length) {
      // The balance moved: mark the claim done (if this write is lost the row stays pending and
      // is shown for a person to check; the card already has the money).
      await platformAdmin.from('gift_card_transactions').update({ balance_after_minor: nb, note: reason }).eq('id', claim.id);
      return { ok: true };
    }
  }
  await platformAdmin.from('gift_card_transactions').delete().eq('id', claim.id);
  return { ok: false, error: 'the card was busy or void; nothing changed' };
}

async function adyenTargetFor(platformAdmin: Db, opsOrPlatformId: string, cols: string[]) {
  const plat = await platformLocationIdFor(platformAdmin, opsOrPlatformId);
  if (!plat) return null;
  const a = await adyenAccountForLocation<Record<string, unknown>>(platformAdmin, plat, cols);
  return { plat, env: a.env, region: a.region, row: a.row, cfg: adyenConfig({ env: a.env, region: a.region } as any) };
}

export async function ensureGiftAccounts(opsAdmin: Db, platformAdmin: Db): Promise<string[]> {
  const errors: string[] = [];
  const { data: halls } = await opsAdmin.from('food_hall_company').select('org_id, hall_location_id, gift_balance_account_id')
    .eq('enabled', true).is('gift_balance_account_id', null).limit(20);
  for (const h of halls ?? []) {
    try {
      const t = await adyenTargetFor(platformAdmin, String(h.hall_location_id), ['account_holder_id']);
      const holder = t?.row?.account_holder_id as string | undefined;
      if (!t || !holder || !t.cfg.configured) { errors.push(`gift account ${h.org_id}: hall has no Adyen account holder`); continue; }
      const { data: loc } = await platformAdmin.from('locations').select('currency').eq('id', t.plat).maybeSingle();
      const res = await fetch(`${balancePlatformBase(t.cfg)}/balanceAccounts`, {
        method: 'POST',
        headers: { 'X-API-Key': t.cfg.bpKey, 'Content-Type': 'application/json', 'Idempotency-Key': `fhgiftba:${t.cfg.env}:${h.org_id}` },
        body: JSON.stringify({ accountHolderId: holder, defaultCurrencyCode: String(loc?.currency || (t.region === 'US' ? 'USD' : 'GBP')).toUpperCase(),
          description: 'Food hall gift money (ServOS)', reference: `fhgift:${h.org_id}` }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.id) { errors.push(`gift account ${h.org_id}: ${j?.message || res.status}`); continue; }
      await opsAdmin.from('food_hall_company').update({ gift_balance_account_id: j.id, updated_at: new Date().toISOString() })
        .eq('org_id', h.org_id).is('gift_balance_account_id', null);
    } catch (e) { errors.push(`gift account ${h.org_id}: ${(e as Error)?.message || e}`); }
  }
  return errors;
}

// The local date (YYYY-MM-DD) of a moment at the hall's own clock.
const localDate = (ms: number, tz: string) => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)); }
  catch { return new Date(ms).toISOString().slice(0, 10); }
};
// Every row of a query, past the 1000 row cap a request answers with.
async function allRows(q: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await q().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
  throw new Error('more than 50,000 rows: stopped rather than work from part of them');
}
// A calendar date (YYYY-MM-DD) plus n days, by the calendar (never by 24 hour steps).
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

export async function runGiftTransfers(opsAdmin: Db, platformAdmin: Db, now = Date.now()): Promise<{ made: number; sent: number; errors: string[] }> {
  const errors: string[] = [];
  let made = 0, sent = 0;
  const since = new Date(now - 7 * 86_400_000).toISOString();
  const { data: halls } = await opsAdmin.from('food_hall_company').select('org_id, hall_location_id, gift_balance_account_id').eq('enabled', true);
  for (const h of halls ?? []) {
    try {
      const { data: vs } = await opsAdmin.from('food_hall_venues').select('location_id').eq('org_id', h.org_id);
      const venueIds = (vs ?? []).map((v: any) => String(v.location_id));
      if (!venueIds.length) continue;
      // Ops id <-> Platform id for the hall and its venues (gift rows carry either).
      const all = [...venueIds, String(h.hall_location_id)];
      const { data: locs, error: locErr } = await platformAdmin.from('locations').select('id, ops_location_id, currency, timezone').in('ops_location_id', all);
      if (locErr) throw new Error(`sites: ${locErr.message}`);   // never lock a night on a failed read
      const hallLoc: any = (locs ?? []).find((l: any) => String(l.ops_location_id) === String(h.hall_location_id));
      if (!hallLoc) throw new Error('the hall site has no Platform row');
      const hallCurrency = String(hallLoc.currency || 'GBP').toUpperCase();
      const tz = String(hallLoc.timezone || 'Europe/London');
      const today = localDate(now, tz);
      // Finished nights (two hours past the hall's midnight, so late writes are in) not yet locked:
      // every night after the last locked one (at most 31 back), or the last 5 the first time.
      const doneBy = localDate(now - 2 * 3_600_000, tz);
      const { data: lastLock, error: llErr } = await opsAdmin.from('food_hall_gift_nights').select('business_date')
        .eq('org_id', h.org_id).order('business_date', { ascending: false }).limit(1);
      if (llErr) throw new Error(llErr.message);
      const lastDone = lastLock?.[0]?.business_date ? String(lastLock[0].business_date) : null;
      // Oldest first, from the night after the last locked one (5 nights back the first time),
      // at most 31 a run; a backlog is worked through over several runs, never skipped.
      const nights = new Set<string>();
      let d = lastDone ? addDays(lastDone, 1) : addDays(today, -5);
      for (let n = 0; n < 31 && d < doneBy && d < today; n += 1, d = addDays(d, 1)) nights.add(d);
      const nightSince = nights.size ? new Date(Date.parse(`${[...nights].sort()[0]}T00:00:00Z`) - 2 * 86_400_000).toISOString() : since;
      const toOps = new Map<string, string>();
      for (const id of all) toOps.set(id, id);   // a counter with no Platform row is still found by its Ops id
      for (const l of locs ?? []) { toOps.set(String(l.id), String(l.ops_location_id)); toOps.set(String(l.ops_location_id), String(l.ops_location_id)); }
      const anyIds = [...toOps.keys()];
      // A night is worked out ONCE and then locked (food_hall_gift_record_night writes its moves
      // and the lock in one step), so a later run can never pay it a second time.
      const { data: frozen, error: fzErr } = await opsAdmin.from('food_hall_gift_nights').select('business_date')
        .eq('org_id', h.org_id).in('business_date', [...nights]);
      if (fzErr) throw new Error(fzErr.message);
      const todo = new Set([...nights].filter((n) => !(frozen ?? []).some((f: any) => String(f.business_date) === n)));
      const hallOps = String(h.hall_location_id);
      const dests = [...venueIds, hallOps];   // the hall's own POS can take gift cards too
      if (todo.size) {
        // Cards used at the hall or a counter in the window.
        const cardSet = new Set<string>();
        const recent = await allRows(() => platformAdmin.from('gift_card_transactions').select('id, card_id')
          .in('location_id', anyIds).in('type', ['redeem', 'refund']).gte('created_at', nightSince).order('created_at').order('id'));
        for (const t of recent) cardSet.add(String(t.card_id));
        const cardIds = [...cardSet];
        const byNight = new Map<string, any[]>();
        const notes: Record<string, string[]> = {};
        const waiting = new Map<string, { key: string; at: string }>();   // nights with a hall basket not yet placed or given back
        const placeOf = (loc: string | null | undefined, opsOf: Map<string, string>) => {
          if (!loc) return 'hall';
          const o = opsOf.get(String(loc)) || String(loc);
          return o === hallOps ? 'hall' : `venue:${o}`;
        };
        for (let i = 0; i < cardIds.length; i += 100) {
          const ids = cardIds.slice(i, i + 100);
          // Each card's whole life (a night's answer never depends on where this run's window starts).
          const life = await allRows(() => platformAdmin.from('gift_card_transactions')
            .select('id, card_id, type, amount_minor, location_id, created_at, idempotency_key, note')
            .in('card_id', ids).in('type', ['load', 'redeem', 'refund']).order('created_at').order('id'));
          const { data: cards, error: cErr } = await platformAdmin.from('gift_cards').select('id, issued_at_location_id, initial_amount_minor').in('id', ids);
          if (cErr) throw new Error(cErr.message);
          // Ops ids for every place these cards were used or loaded (company sites outside the hall too).
          const opsOf = new Map(toOps);
          const unknown = [...new Set([...life.map((t: any) => t.location_id), ...(cards ?? []).map((c: any) => c.issued_at_location_id)]
            .filter((x) => x && !opsOf.has(String(x))).map(String))];
          for (let k = 0; k < unknown.length; k += 100) {
            const part = unknown.slice(k, k + 100);
            for (const col of ['id', 'ops_location_id']) {
              const { data: more, error: lErr } = await platformAdmin.from('locations').select('id, ops_location_id').in(col, part);
              if (lErr) throw new Error(lErr.message);
              for (const l of more ?? []) { opsOf.set(String(l.id), String(l.ops_location_id)); opsOf.set(String(l.ops_location_id), String(l.ops_location_id)); }
            }
          }
          // Which cards were sold online at the hall (their first value is in the hall gift account).
          const saleOf = new Map<string, number>();
          const { data: buys, error: pErr } = await platformAdmin.from('gift_card_purchases').select('id, gift_card_id').in('gift_card_id', ids).eq('status', 'fulfilled');
          if (pErr) throw new Error(pErr.message);
          const byPurchase = new Map((buys ?? []).map((b: any) => [String(b.id), String(b.gift_card_id)]));
          if (byPurchase.size) {
            const { data: sales, error: sErr } = await opsAdmin.from('food_hall_gift_sales').select('purchase_id, net_minor')
              .in('purchase_id', [...byPurchase.keys()]).eq('org_id', h.org_id);
            if (sErr) throw new Error(sErr.message);
            for (const sl of sales ?? []) { const c = byPurchase.get(String(sl.purchase_id)); if (c) saleOf.set(c, Number(sl.net_minor)); }
          }
          // Hall baskets: each counter's share stands in for the hall's own spend and give-back rows.
          const fhKeys = [...new Set(life.filter((t: any) => t.type === 'redeem' && String(t.idempotency_key || '').startsWith('giftcommit:fh-')).map((t: any) => String(t.idempotency_key)))];
          const placedOf = new Map<string, any>();
          for (let k = 0; k < fhKeys.length; k += 100) {
            const { data: hp, error: hErr } = await opsAdmin.from('food_hall_payments').select('placed, gift_key, created_at').in('gift_key', fhKeys.slice(k, k + 100));
            if (hErr) throw new Error(hErr.message);
            for (const p of hp ?? []) placedOf.set(String(p.gift_key), p);
          }
          const givenBack = new Set(life.filter((t: any) => t.type === 'refund' && !String(t.note || '').startsWith('pending:'))
            .map((t: any) => String(t.idempotency_key || '')));
          for (const c of cards ?? []) {
            const card = String(c.id);
            const face = Number(c.initial_amount_minor) || 0;
            const items: any[] = [];
            for (const t of life) {
              if (String(t.card_id) !== card) continue;
              const key = String(t.idempotency_key || '');
              const where = opsOf.get(String(t.location_id)) || String(t.location_id || '');
              // Switching on a blank card writes a load row AND sets the card's first value: count it once.
              if (t.type === 'load' && String(t.note || '') === 'activate') continue;
              if (t.type === 'load') { items.push({ kind: 'load', amount_minor: Math.abs(Number(t.amount_minor)), source: placeOf(t.location_id, opsOf) }); continue; }
              if (key.includes('giftcommit:fh-') && where === hallOps) {
                // The basket spend becomes one use per counter that took its order; the hall's own
                // give-back rows for refused counters are already left out of those shares.
                const p = t.type === 'redeem' ? placedOf.get(key) : null;
                if (t.type === 'redeem' && !p && !givenBack.has(`refund:${key}:fhreturn`)) {
                  const wn = localDate(Date.parse(t.created_at), tz);   // not settled yet: do not lock its night
                  if (!waiting.has(wn)) waiting.set(wn, { key, at: t.created_at });
                }
                for (const e of (Array.isArray(p?.placed) ? p.placed : [])) {
                  if (Number(e.gift_minor) > 0) items.push({ kind: 'use', amount_minor: Number(e.gift_minor), venue: String(e.location_id), at: t.created_at });
                }
                continue;
              }
              const amt = Math.abs(Number(t.amount_minor)) * (t.type === 'refund' ? -1 : 1);
              items.push({ kind: 'use', amount_minor: amt, venue: where, at: t.created_at });
            }
            const sale = saleOf.get(card);
            const first = sale != null ? { size: face, source: 'hall_gift', net: sale } : { size: face, source: placeOf(c.issued_at_location_id, opsOf) };
            for (const { item, parts } of walkCard(items, first)) {
              if (!dests.includes(item.venue)) continue;
              const night = localDate(Date.parse(item.at), tz);
              if (!todo.has(night)) continue;
              for (const pt of parts) {
                if (pt.source == null) { (notes[night] ||= []).push(`card ${card.slice(0, 8)}: ${pt.amount_minor} not explained by its history`); continue; }
                if (!byNight.has(night)) byNight.set(night, []);
                byNight.get(night)!.push({ venue: item.venue, amount_minor: pt.amount_minor, source: pt.source, hall_self: item.venue === hallOps });
              }
            }
          }
        }
        // Nights in order; stop at the first one still waiting (the next run tries again).
        for (const night of [...todo].sort()) {
          const w = waiting.get(night);
          if (w) {
            const hours = Math.round((now - Date.parse(w.at)) / 3_600_000);
            errors.push(`gift night ${night} waits: hall basket ${w.key.slice(0, 60)} is neither placed nor given back (${hours} hours)${hours > 24 ? ', check by hand' : ''}`);
            break;
          }
          const owed = giftOwed({ spends: byNight.get(night) || [], venueIds: dests });
          const { data: n, error } = await opsAdmin.rpc('food_hall_gift_record_night', {
            p_org: h.org_id, p_date: night, p_currency: hallCurrency,
            p_rows: owed.map((o: any) => ({ venue: o.venue, source: o.source, amount_minor: o.amount_minor })),
            p_note: notes[night]?.length ? notes[night].join('; ').slice(0, 1000) : null,
          });
          if (error) { errors.push(`gift night ${night}: ${error.message}`); break; }   // never lock a later night over a failed one
          if (Number(n) > 0) made += Number(n);
        }
      }
      // Gift given back on a night that no later move to that counter has taken off within 3 days
      // goes back as a move of its own (from the counter to where the money came from), so no
      // account is left paying out more than it took in.
      const backBy = localDate(now - 3 * 86_400_000, tz);
      await opsAdmin.from('food_hall_gift_transfers').update({ status: 'to_send', updated_at: new Date().toISOString() })
        .eq('org_id', h.org_id).eq('status', 'carried').lt('amount_minor', 0).lte('business_date', backBy);
      // Send what is waiting. A move's amount (less gift given back earlier) is fixed ONCE, before
      // its first send, so every retry sends exactly the same thing under the same key. Retries
      // never stop: they wait longer each time (30 minutes doubling, at most a day). Adyen keeps
      // a key for at least 7 days, so a move whose answer was lost is sent again with the same
      // key only inside 6 days of its first try; after that it waits for a person to check.
      const { data: rows } = await opsAdmin.from('food_hall_gift_transfers').select('*').eq('org_id', h.org_id)
        .in('status', ['to_send', 'failed', 'sending']).lt('business_date', today)
        .or(`next_try_at.is.null,next_try_at.lte.${new Date().toISOString()}`).order('business_date').limit(100);
      for (const r of rows ?? []) {
        const waitMs = Math.min(86_400_000, 30 * 60_000 * 2 ** Math.max(0, Number(r.attempts || 0)));
        if (r.status === 'sending' && Date.now() - Date.parse(r.updated_at) < 15 * 60_000) continue;   // another run is on it
        if (r.send_key && r.first_sent_at && Date.now() - Date.parse(r.first_sent_at) > 6 * 86_400_000) {
          await opsAdmin.from('food_hall_gift_transfers').update({ status: 'check', updated_at: new Date().toISOString() })
            .eq('id', r.id).eq('status', r.status);
          continue;
        }
        const { data: claimed } = await opsAdmin.from('food_hall_gift_transfers')
          .update({ status: 'sending', attempts: Number(r.attempts || 0) + 1, updated_at: new Date().toISOString() })
          .eq('id', r.id).eq('status', r.status).eq('attempts', Number(r.attempts || 0)).select('id');
        if (!claimed?.length) continue;
        const fail = (msg: string, extra: Record<string, unknown> = {}) => opsAdmin.from('food_hall_gift_transfers')
          .update({ ...extra, status: 'failed', last_error: msg.slice(0, 300), next_try_at: new Date(Date.now() + waitMs).toISOString(), updated_at: new Date().toISOString() }).eq('id', r.id);
        try {
          // 1. Fix the amount once (one database step: gift given back earlier comes off it).
          const { data: planned, error: planErr } = await opsAdmin.rpc('food_hall_gift_plan', { p_id: r.id });
          if (planErr || planned == null) { await fail(`plan: ${planErr?.message || 'no row'}`); continue; }
          const send = Number(planned);
          if (send === 0) {
            await opsAdmin.from('food_hall_gift_transfers').update({ status: 'netted', last_error: 'all taken off by gift given back', updated_at: new Date().toISOString() }).eq('id', r.id);
            continue;
          }
          const dest = await adyenTargetFor(platformAdmin, String(r.venue_location_id), ['balance_account_id']);
          const srcLoc = r.source === 'hall_gift' || r.source === 'hall' ? String(h.hall_location_id) : String(r.source).slice(6);
          const src = await adyenTargetFor(platformAdmin, srcLoc, ['balance_account_id']);
          const destBa = dest?.row?.balance_account_id as string | undefined;
          const srcBa = r.source === 'hall_gift' ? (h.gift_balance_account_id as string | null) : (src?.row?.balance_account_id as string);
          if (!dest || !src || !destBa || !srcBa) { await fail('a card account is missing'); continue; }
          if (dest.env !== src.env || dest.region !== src.region) { await fail('the accounts are on different Adyen platforms'); continue; }
          const currency = String(r.currency || 'GBP').toUpperCase();
          // The send key: kept while an answer is unknown (so Adyen never runs it twice), new after
          // a clear no (nothing was sent, and Adyen may keep that no against the old key).
          const key = r.send_key || `fhgift:${r.id}:${Number(r.attempts || 0) + 1}`;
          if (!r.send_key) {
            const { data: keyed, error: kErr } = await opsAdmin.from('food_hall_gift_transfers')
              .update({ send_key: key, first_sent_at: new Date().toISOString() }).eq('id', r.id).is('send_key', null).select('id');
            if (kErr || !keyed?.length) { await fail(`key: ${kErr?.message || 'changed'}`); continue; }   // never send with a key that is not saved
          }
          const clearNo = (status: number) => status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status);
          const res = await fetch(`${balancePlatformBase(dest.cfg).replace(/\/bcl\/v\d+$/, '/btl/v4')}/transfers`, {
            method: 'POST',
            headers: { 'X-API-Key': dest.cfg.bpKey, 'Content-Type': 'application/json', 'Idempotency-Key': key },
            body: JSON.stringify({
              // Below 0: money going back from the counter to where it came from.
              amount: { currency, value: Math.abs(send) }, balanceAccountId: send < 0 ? destBa : srcBa, category: 'internal',
              counterparty: { balanceAccountId: send < 0 ? srcBa : destBa },
              description: `Food hall gift cards ${r.business_date}`.slice(0, 140),
              reference: `fhgift-${r.id}`.slice(0, 80), referenceForBeneficiary: `Gift cards ${r.business_date}`.slice(0, 80),
            }),
          });
          const j = await res.json().catch(() => ({}));
          // A 2xx can still say no (for example not enough money in the account).
          const refused = res.ok && ['refused', 'failed', 'error', 'returned'].includes(String(j?.status || '').toLowerCase());
          if (!res.ok || refused) {
            // A clear no: nothing was sent, so the next try gets a new key (in the same write).
            await fail(String(j?.reason || j?.detail || j?.title || j?.message || `Adyen ${res.status}`),
              refused || clearNo(res.status) ? { send_key: null, first_sent_at: null } : {});
            continue;
          }
          await opsAdmin.from('food_hall_gift_transfers').update({
            status: 'sent', adyen_transfer_id: j?.id || null,
            source_balance_account: send < 0 ? destBa : srcBa, dest_balance_account: send < 0 ? srcBa : destBa,   // as the money actually moved
            last_error: null, updated_at: new Date().toISOString(),
          }).eq('id', r.id);
          sent += 1;
        } catch (e) { await fail(String((e as Error)?.message || e)); }
      }
    } catch (e) { errors.push(`gift transfers ${h.org_id}: ${(e as Error)?.message || e}`); }
  }
  return { made, sent, errors };
}

/**
 * A gift card spent at the hall for an order that never went in (the customer's card failed
 * after the gift was taken, or the screen lost the answer). Closes the gift proof first, so no
 * order can use it later, then puts the whole spend back on the card. Answers in_use if an
 * order already holds the proof (that order's row settles it instead).
 */
export async function releaseHallGift(opsAdmin: Db, platformAdmin: Db, hallOpsId: string, hallRef: string, giftKey: string, hallIds: string[]):
  Promise<{ ok: boolean; reason?: string }> {
  if (!giftKey.startsWith(`giftcommit:fh-${hallRef}:`)) return { ok: false, reason: 'bad_request' };
  const { data: row } = await opsAdmin.from('food_hall_payments').select('id').eq('gift_key', giftKey).maybeSingle();
  if (row) return { ok: false, reason: 'in_use' };
  const { data: spend } = await platformAdmin.from('gift_card_transactions').select('amount_minor, location_id')
    .eq('idempotency_key', giftKey).eq('type', 'redeem').maybeSingle();
  if (!spend) return { ok: true };   // nothing was taken
  if (!hallIds.includes(String(spend.location_id))) return { ok: false, reason: 'other_venue' };   // only this hall's own spends
  const mark = `released:${hallRef}`.slice(0, 120);
  // A proof row that says "released" (made here if the screen never asked for one), so a late
  // payment-proof call or order finds it closed.
  await opsAdmin.from('payment_proofs').upsert({
    processor: 'gift', payment_ref: giftKey, kind: 'gift', location_id: hallOpsId,
    amount_minor: Math.abs(Number(spend.amount_minor)), verified_at: new Date().toISOString(),
    verified_by: 'food_hall_release', meta: {}, used_by_ref: mark, used_at: new Date().toISOString(),
  }, { onConflict: 'processor,payment_ref,kind', ignoreDuplicates: true });
  await opsAdmin.from('payment_proofs').update({ used_by_ref: mark, used_at: new Date().toISOString() })
    .eq('processor', 'gift').eq('payment_ref', giftKey).eq('kind', 'gift').is('used_by_ref', null);
  const { data: proof } = await opsAdmin.from('payment_proofs').select('used_by_ref')
    .eq('processor', 'gift').eq('payment_ref', giftKey).eq('kind', 'gift').maybeSingle();
  if (!proof || !String(proof.used_by_ref || '').startsWith('released:')) return { ok: false, reason: 'in_use' };
  const g = await returnHallGift(platformAdmin, giftKey, Math.abs(Number(spend.amount_minor)), `Food hall ${hallRef}: the order did not go in`);
  return g.ok ? { ok: true } : { ok: false, reason: g.error || 'gift' };
}

/** Sweep: hall gift spends 30 minutes to 7 days old with no order, put back on the card. */
export async function releaseOrphanHallGifts(opsAdmin: Db, platformAdmin: Db): Promise<{ released: number; errors: string[] }> {
  const errors: string[] = [];
  let released = 0;
  const { data: halls } = await opsAdmin.from('food_hall_company').select('hall_location_id');
  if (!halls?.length) return { released, errors };
  const hallOps = halls.map((h: any) => String(h.hall_location_id));
  const { data: locs } = await platformAdmin.from('locations').select('id, ops_location_id').in('ops_location_id', hallOps);
  const toOps = new Map<string, string>();
  for (const l of locs ?? []) { toOps.set(String(l.id), String(l.ops_location_id)); toOps.set(String(l.ops_location_id), String(l.ops_location_id)); }
  for (const id of hallOps) toOps.set(id, id);
  const now = Date.now();
  // Every hall gift spend in the window, oldest first (all of them, not a first page).
  const spends = await allRows(() => platformAdmin.from('gift_card_transactions').select('idempotency_key, location_id, card_id')
    .eq('type', 'redeem').like('idempotency_key', 'giftcommit:fh-%').in('location_id', [...toOps.keys()])
    .lt('created_at', new Date(now - 30 * 60_000).toISOString()).gt('created_at', new Date(now - 7 * 86_400_000).toISOString())
    .order('created_at').order('id'));
  for (let i = 0; i < spends.length; i += 50) {
    const chunk = spends.slice(i, i + 50);
    const keys = chunk.map((x: any) => String(x.idempotency_key));
    const { data: used, error: uErr } = await opsAdmin.from('food_hall_payments').select('gift_key').in('gift_key', keys);
    const { data: back, error: bErr } = await platformAdmin.from('gift_card_transactions').select('idempotency_key')
      .in('idempotency_key', keys.map((k) => `refund:${k}:fhreturn`));
    if (uErr || bErr) { errors.push(`gift orphans: ${(uErr || bErr)?.message}`); continue; }
    const usedSet = new Set((used ?? []).map((u: any) => String(u.gift_key)));
    const backSet = new Set((back ?? []).map((r: any) => String(r.idempotency_key)));
    for (const x of chunk) {
      const key = String(x.idempotency_key);
      if (usedSet.has(key) || backSet.has(`refund:${key}:fhreturn`)) continue;
      const hallRef = key.split(':')[1].slice(3);
      const hallOpsId = toOps.get(String(x.location_id)) || '';
      const ids = [hallOpsId, ...[...toOps.entries()].filter(([, o]) => o === hallOpsId).map(([k]) => k)];
      const r = await releaseHallGift(opsAdmin, platformAdmin, hallOpsId, hallRef, key, ids);
      if (r.ok) released += 1; else if (r.reason !== 'in_use') errors.push(`gift ${hallRef}: ${r.reason}`);
    }
  }
  return { released, errors };
}
