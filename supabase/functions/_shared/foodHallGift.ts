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
import { giftOwed, splitCardSpends } from './foodHallSplits.js';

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
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function runGiftTransfers(opsAdmin: Db, platformAdmin: Db, now = Date.now()): Promise<{ made: number; sent: number; errors: string[] }> {
  const errors: string[] = [];
  let made = 0, sent = 0;
  const since = new Date(now - 5 * 86_400_000).toISOString();
  const { data: halls } = await opsAdmin.from('food_hall_company').select('org_id, hall_location_id, gift_balance_account_id').eq('enabled', true);
  for (const h of halls ?? []) {
    try {
      const { data: vs } = await opsAdmin.from('food_hall_venues').select('location_id').eq('org_id', h.org_id);
      const venueIds = (vs ?? []).map((v: any) => String(v.location_id));
      if (!venueIds.length) continue;
      // Ops id <-> Platform id for the hall and its venues (gift rows carry either).
      const all = [...venueIds, String(h.hall_location_id)];
      const { data: locs } = await platformAdmin.from('locations').select('id, ops_location_id, currency, timezone').in('ops_location_id', all);
      const hallLoc: any = (locs ?? []).find((l: any) => String(l.ops_location_id) === String(h.hall_location_id)) || {};
      const hallCurrency = String(hallLoc.currency || 'GBP').toUpperCase();
      const tz = String(hallLoc.timezone || 'Europe/London');
      const today = localDate(now, tz);
      const nights = new Set([1, 2, 3].map((n) => localDate(now - n * 86_400_000, tz)).filter((d) => d < today));   // finished nights, the hall's clock
      const toOps = new Map<string, string>();
      for (const l of locs ?? []) { toOps.set(String(l.id), String(l.ops_location_id)); toOps.set(String(l.ops_location_id), String(l.ops_location_id)); }
      const anyIds = [...toOps.keys()];
      // Worked out again each run for the last 3 nights; the unique row per night, counter and
      // source means a night is only ever moved once (a crash half way is finished next run).
      const hallOps = String(h.hall_location_id);
      const dests = [...venueIds, hallOps];   // the hall's own POS can take gift cards too
      type Spend = { at: string; venue: string; amount_minor: number; card: string };
      const allSpends: Spend[] = [];
      // 1. The hall basket: each counter's share of a gift spent at the hall.
      const hp = await allRows(() => opsAdmin.from('food_hall_payments').select('placed, gift_key, created_at')
        .eq('hall_location_id', h.hall_location_id).gt('placed_gift_minor', 0).gte('created_at', since).order('created_at'));
      for (const p of hp) {
        const card = String(p.gift_key || '').split(':')[2] || '';
        for (const e of (Array.isArray(p.placed) ? p.placed : [])) {
          if (Number(e.gift_minor) > 0) allSpends.push({ at: p.created_at, venue: String(e.location_id), amount_minor: Number(e.gift_minor), card });
        }
      }
      // 2. Gift cards spent (or put back) at a counter's own POS or the hall's own POS, and a
      //    counter's refund of its part of a hall basket (booked at the counter). The basket's own
      //    rows at the hall (its spend and the gift put back for a counter that said no) are 1. above.
      const tx = await allRows(() => platformAdmin.from('gift_card_transactions').select('id, card_id, type, amount_minor, location_id, created_at, idempotency_key')
        .in('location_id', anyIds).in('type', ['redeem', 'refund']).gte('created_at', since).order('created_at').order('id'));
      for (const t of tx) {
        const venue = toOps.get(String(t.location_id)) || '';
        if (!dests.includes(venue)) continue;
        if (venue === hallOps && String(t.idempotency_key || '').includes('giftcommit:fh-')) continue;
        const amt = Math.abs(Number(t.amount_minor)) * (t.type === 'refund' ? -1 : 1);
        allSpends.push({ at: t.created_at, venue, amount_minor: amt, card: String(t.card_id) });
      }
      allSpends.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
      // Where each card's money is: where it was sold, whether its sale went into the hall gift
      // account, where later loads were made, and what it spent before this window. A failed read
      // stops the hall for this run (worked out again next run): a wrong row could not be undone.
      const cardIds = [...new Set(allSpends.map((x) => x.card).filter(Boolean))];
      const soldAt = new Map<string, string | null>();
      const saleOf = new Map<string, { net: number; face: number }>();
      const loadAt = new Map<string, string>();
      const priorOf = new Map<string, number>();
      for (let i = 0; i < cardIds.length; i += 100) {
        const ids = cardIds.slice(i, i + 100);
        const { data: cards, error: cErr } = await platformAdmin.from('gift_cards').select('id, issued_at_location_id, initial_amount_minor').in('id', ids);
        if (cErr) throw new Error(cErr.message);
        const faceOf = new Map<string, number>();
        for (const c of cards ?? []) {
          soldAt.set(String(c.id), c.issued_at_location_id ? (toOps.get(String(c.issued_at_location_id)) || String(c.issued_at_location_id)) : null);
          faceOf.set(String(c.id), Number(c.initial_amount_minor) || 0);   // the card's own value (server written)
        }
        const { data: buys, error: pErr } = await platformAdmin.from('gift_card_purchases').select('id, gift_card_id')
          .in('gift_card_id', ids).eq('status', 'fulfilled');
        if (pErr) throw new Error(pErr.message);
        const byPurchase = new Map((buys ?? []).map((b: any) => [String(b.id), b]));
        if (byPurchase.size) {
          const { data: sales, error: sErr } = await opsAdmin.from('food_hall_gift_sales').select('purchase_id, net_minor')
            .in('purchase_id', [...byPurchase.keys()]).eq('org_id', h.org_id);
          if (sErr) throw new Error(sErr.message);
          for (const sl of sales ?? []) {
            const b: any = byPurchase.get(String(sl.purchase_id));
            const face = b ? faceOf.get(String(b.gift_card_id)) || 0 : 0;
            if (b && face > 0) saleOf.set(String(b.gift_card_id), { net: Number(sl.net_minor), face });
          }
        }
        const saleIds = ids.filter((id) => saleOf.has(id));
        if (saleIds.length) {
          const before = await allRows(() => platformAdmin.from('gift_card_transactions').select('card_id, type, amount_minor, location_id')
            .in('card_id', saleIds).in('type', ['redeem', 'refund', 'load']).lt('created_at', since).order('created_at').order('id'));
          const recent = await allRows(() => platformAdmin.from('gift_card_transactions').select('card_id, location_id')
            .in('card_id', saleIds).eq('type', 'load').order('created_at').order('id'));
          for (const t of before) {
            if (t.type === 'load') continue;
            priorOf.set(String(t.card_id), (priorOf.get(String(t.card_id)) || 0) - Number(t.amount_minor));   // redeem is below 0
          }
          for (const t of recent) {
            const at = toOps.get(String(t.location_id)) || '';
            loadAt.set(String(t.card_id), venueIds.includes(at) ? `venue:${at}` : 'hall');
          }
        }
      }
      // Each spend with its source, by night (only finished nights are kept).
      const byNight = new Map<string, any[]>();
      const put = (at: string, x: any) => {
        const night = localDate(Date.parse(at), tz);
        if (!nights.has(night)) return;
        if (!byNight.has(night)) byNight.set(night, []);
        byNight.get(night)!.push({ ...x, hall_self: x.venue === hallOps });
      };
      const perCard = new Map<string, Spend[]>();
      for (const x of allSpends) {
        if (saleOf.has(x.card)) { if (!perCard.has(x.card)) perCard.set(x.card, []); perCard.get(x.card)!.push(x); }
        else {
          const sold = soldAt.get(x.card) ?? null;
          put(x.at, { venue: x.venue, amount_minor: x.amount_minor, sold_at: sold === hallOps ? null : sold });   // sold at the hall: 'hall'
        }
      }
      for (const [card, rows] of perCard) {
        const sale = saleOf.get(card)!;
        let prior = priorOf.get(card) || 0;
        for (const r of rows) {
          for (const part of splitCardSpends([r], { face: sale.face, net: sale.net, prior, loadSource: loadAt.get(card) || 'hall' })) put(r.at, part);
          prior += r.amount_minor;
        }
      }
      for (const [night, spends] of byNight) {
        const owed = giftOwed({ spends, venueIds: dests });
        for (const o of owed) {
          const { error } = await opsAdmin.from('food_hall_gift_transfers').insert({
            org_id: h.org_id, business_date: night, venue_location_id: o.venue, source: o.source,
            amount_minor: o.amount_minor, currency: hallCurrency, status: o.amount_minor > 0 ? 'to_send' : 'carried',
          });
          if (!error) made += 1; else if (error.code !== '23505') errors.push(`gift night ${night}: ${error.message}`);
        }
      }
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
        const fail = (msg: string) => opsAdmin.from('food_hall_gift_transfers')
          .update({ status: 'failed', last_error: msg.slice(0, 300), next_try_at: new Date(Date.now() + waitMs).toISOString(), updated_at: new Date().toISOString() }).eq('id', r.id);
        try {
          // 1. Fix the amount once (one database step: gift given back earlier comes off it).
          const { data: planned, error: planErr } = await opsAdmin.rpc('food_hall_gift_plan', { p_id: r.id });
          if (planErr || planned == null) { await fail(`plan: ${planErr?.message || 'no row'}`); continue; }
          const send = Number(planned);
          if (send <= 0) {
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
              amount: { currency, value: send }, balanceAccountId: srcBa, category: 'internal',
              counterparty: { balanceAccountId: destBa },
              description: `Food hall gift cards ${r.business_date}`.slice(0, 140),
              reference: `fhgift-${r.id}`.slice(0, 80), referenceForBeneficiary: `Gift cards ${r.business_date}`.slice(0, 80),
            }),
          });
          const j = await res.json().catch(() => ({}));
          // A 2xx can still say no (for example not enough money in the account).
          const refused = res.ok && ['refused', 'failed', 'error', 'returned'].includes(String(j?.status || '').toLowerCase());
          if (!res.ok || refused) {
            if (refused || clearNo(res.status)) await opsAdmin.from('food_hall_gift_transfers').update({ send_key: null, first_sent_at: null }).eq('id', r.id);
            await fail(String(j?.reason || j?.detail || j?.title || j?.message || `Adyen ${res.status}`));
            continue;
          }
          await opsAdmin.from('food_hall_gift_transfers').update({
            status: 'sent', adyen_transfer_id: j?.id || null, source_balance_account: srcBa, dest_balance_account: destBa,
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
