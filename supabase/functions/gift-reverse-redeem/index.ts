// supabase/functions/gift-reverse-redeem/index.ts
//
// Reverse a prior redemption. Restores the debited amount back to the card.
// Used when a POS order is refunded (store.refundCheck) or a card machine job that already took
// the gift card dies (CheckoutModal / store._reverseTerminalJobGift). Online and kiosk never call
// it (lib/giftCommit.js).
//
// Body: { card_id, original_idempotency_key, reason, staff_id?, location_id, device_hint?,
//         amount_minor?, refund_id? }
//
// v5.11.81 (19 Oct 2026): a PART refund puts back only its share. With amount_minor AND refund_id the
// reversal is that amount, claimed under refund:<original key>:<refund id> (once per part refund),
// never more than the spend less what earlier part refunds put back. A full reversal after part
// refunds puts back only what they left. A part refund after the full one puts back nothing.
//
// Database fence stage 1 (19 Sep 2026, enforced always): any session could call this, and the key
// of a spend (giftcommit:<check>:<card>) is known to the customer who made it. So a card could be
// spent on an order and then refilled, for ever. Now:
//   * only staff of the venue (the database's access rule, _shared/staffAccess.ts) or a device
//     BOUND to the venue (the device arm of pos_can_access, _shared/deviceAuthority.ts) may
//     reverse (_shared/gift-authority.ts decideGiftReverseAuthority). Refusals are logged
//     ([authority] in the function log).
//   * once per spend: the refund row (refund:<original key>, unique per card) is written FIRST, as
//     the claim, before the balance moves. A second call, or a race of two, gets
//     'already_reversed' and moves nothing.
//   * the balance moves by compare and swap, so a spend landing at the same moment is never
//     overwritten. If the balance cannot be moved the claim row is removed so a retry can finish.

import {
  cors, json, platformAdmin, opsAdmin, authenticateCaller, resolveCompanyForLocation,
} from '../_shared/gift-card-utils.ts';
import { callerStaffOrDevice, recordAuthority, deviceHintOf } from '../_shared/loyalty-utils.ts';
import { decideGiftReverseAuthority } from '../_shared/gift-authority.ts';
import { authorityLogRow } from '../_shared/loyalty-authority.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // Auth
  const authResult = await authenticateCaller(req);
  if (authResult instanceof Response) return authResult;
  const caller = authResult.user;

  // Parse body
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  // v5.5.207: resolve company via location_id (reliable) with user fallback
  const companyResult = await resolveCompanyForLocation(caller.id, body.location_id as string);
  if (companyResult instanceof Response) return companyResult;
  const companyId = companyResult;

  const { card_id, original_idempotency_key, reason, staff_id } = body as any;

  if (!card_id) return json({ error: 'card_id required' }, 400);
  if (!original_idempotency_key) return json({ error: 'original_idempotency_key required' }, 400);
  if (!reason) return json({ error: 'reason required' }, 400);

  // ── Who may put a spend back (stage 1, enforced always) ────────────────
  // Before anything is read: staff of the venue, or a device bound to the venue.
  const who = await callerStaffOrDevice(caller, (body.location_id as string) || null, String(companyId));
  const authority = decideGiftReverseAuthority({ user: caller, staff: who.staff, device: who.device, deviceReason: who.deviceReason });
  if (!authority.ok) {
    recordAuthority(authorityLogRow({
      fn: 'gift-reverse-redeem', mode: 'enforce', outcome: 'refused',
      decision: { ok: false, reason: authority.reason, callerKind: caller?.is_anonymous ? (who.deviceReason === 'other_venue' || who.deviceReason === 'not_bound' ? 'device_other' : 'anonymous') : 'user_no_access' },
      user: caller, companyId, locationId: body.location_id, channel: body.channel ?? null,
      deviceHint: deviceHintOf(body), detail: { device_reason: who.deviceReason },
    }));
    return json({ error: authority.error, code: 'gift_reverse_not_allowed', reason: authority.reason }, authority.status);
  }

  // Find the original redeem transaction (this company's only)
  const { data: originalTx } = await platformAdmin
    .from('gift_card_transactions')
    .select('*')
    .eq('card_id', card_id)
    .eq('company_id', companyId)
    .eq('idempotency_key', original_idempotency_key)
    .eq('type', 'redeem')
    .maybeSingle();

  if (!originalTx) {
    return json({ error: 'Original redemption not found for this card and idempotency key' }, 404);
  }

  // v5.11.81: a part refund names its amount and its own refund id.
  let partMinor: number | null = Number.isFinite(Number((body as any).amount_minor)) ? Math.max(0, Math.round(Number((body as any).amount_minor))) : null;
  let refundId = typeof (body as any).refund_id === 'string' ? String((body as any).refund_id).trim().slice(0, 80) : '';
  const fullKey = `refund:${original_idempotency_key}`;
  const partPrefix = `${fullKey}:`;

  // Food halls part 3 (19 Dec 2026): a gift card spent over a hall basket is shared by its
  // counters. A counter puts back only ITS part (from food_hall_payments.placed), always as a
  // part refund keyed to that counter, so one counter's full refund never gives back the others'.
  let hallCap: number | null = null;
  let hallPrefix = '';
  if (String(original_idempotency_key).startsWith('giftcommit:fh-')) {
    const locIn = String(body.location_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(locIn)) return json({ error: 'location_id required' }, 400);
    const { data: locRow } = await platformAdmin.from('locations').select('ops_location_id').or(`id.eq.${locIn},ops_location_id.eq.${locIn}`).limit(1);
    const venueOps = String(locRow?.[0]?.ops_location_id || locIn);
    const { data: hallPay, error: hpErr } = await opsAdmin.from('food_hall_payments').select('placed')
      .eq('gift_key', original_idempotency_key).maybeSingle();
    if (hpErr) return json({ error: 'Could not read the food hall order; nothing was changed. Try again.', code: 'gift_reverse_retry' }, 409);
    const mine = (Array.isArray(hallPay?.placed) ? hallPay.placed : []).find((e: any) => String(e.location_id) === venueOps);
    const share = Math.max(0, Math.round(Number(mine?.gift_minor) || 0));
    if (!share) return json({ error: 'This counter had no part of that gift card payment.', code: 'gift_reverse_not_yours' }, 403);
    hallPrefix = `${partPrefix}fhv-${venueOps}-`;
    hallCap = share;
    // A long POS refund id is shortened by a hash, never cut, so two refunds never share a key.
    const rid = refundId || 'full';
    const short = rid.length <= 60 ? rid : 'h' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rid)))]
      .map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 40);
    refundId = `fhv-${venueOps}-${short}`;
    if (partMinor == null) partMinor = share;
  }
  const part = partMinor != null && refundId !== '';
  const refundKey = part ? `${partPrefix}${refundId}` : fullKey;
  // What part refunds of this spend already put back (a literal prefix test: `_` is a LIKE wildcard).
  // v5.11.81 round 1: read twice before refusing. A full reversal (a card payment that died after
  // the gift card was debited) now reads the part refunds too, so one transient read error must
  // not leave the guest's balance debited. A read that fails twice still refuses (nothing changed):
  // reading it as 0 could put back more than was spent after part refunds.
  const partRestored = async (): Promise<number | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error } = await platformAdmin
        .from('gift_card_transactions')
        .select('amount_minor, idempotency_key')
        .eq('card_id', card_id)
        .eq('type', 'refund')
        .like('idempotency_key', `${partPrefix}%`);
      if (error) continue;
      return (data || []).filter((r: any) => String(r.idempotency_key).startsWith(partPrefix))
        .reduce((n: number, r: any) => n + Math.max(0, Number(r.amount_minor) || 0), 0);
    }
    return null;
  };
  const alreadyReversed = async () => {
    const { data: tx } = await platformAdmin
      .from('gift_card_transactions')
      .select('*')
      .eq('card_id', card_id)
      .eq('idempotency_key', refundKey)
      .maybeSingle();
    return tx;
  };

  // Check if already reversed (idempotency on reverse)
  const existingRefund = await alreadyReversed();
  if (existingRefund) {
    return json({
      card_id,
      restored: existingRefund.amount_minor,
      balance: existingRefund.balance_after_minor,
      status: 'already_reversed',
      idempotent: true,
    });
  }
  if (part) {
    // The whole spend already went back: a part refund after it puts back nothing.
    const { data: fullTx } = await platformAdmin.from('gift_card_transactions').select('id, balance_after_minor')
      .eq('card_id', card_id).eq('idempotency_key', fullKey).maybeSingle();
    if (fullTx) return json({ card_id, restored: 0, balance: fullTx.balance_after_minor, status: 'already_reversed', idempotent: true });
  }
  const spent = Math.abs(Number(originalTx.amount_minor) || 0);
  const putBack = await partRestored();
  if (putBack === null) return json({ error: 'Could not read the card ledger; nothing was changed. Try again.', code: 'gift_reverse_retry' }, 409);

  // Get current card state
  const { data: card } = await platformAdmin
    .from('gift_cards')
    .select('balance_minor, status')
    .eq('id', card_id)
    .eq('company_id', companyId)
    .maybeSingle();

  if (!card) return json({ error: 'Card not found' }, 404);

  // Voided cards cannot be reversed
  if (card.status === 'voided') {
    return json({ error: 'Cannot reverse on a voided card' }, 400);
  }

  // Restore the debited amount (originalTx.amount_minor is negative), less what part refunds put
  // back; a part refund restores its own amount, never more than is left.
  let restoreAmount = part ? Math.min(partMinor as number, Math.max(0, spent - putBack)) : Math.max(0, spent - putBack);
  if (hallCap != null) {
    // This counter's own part, less what it already put back.
    const { data: mineBack, error: mbErr } = await platformAdmin.from('gift_card_transactions').select('amount_minor, idempotency_key')
      .eq('card_id', card_id).eq('type', 'refund').like('idempotency_key', `${hallPrefix}%`);
    if (mbErr) return json({ error: 'Could not read the card ledger; nothing was changed. Try again.', code: 'gift_reverse_retry' }, 409);
    const venueBack = (mineBack || []).filter((r: any) => String(r.idempotency_key).startsWith(hallPrefix))
      .reduce((n: number, r: any) => n + Math.max(0, Number(r.amount_minor) || 0), 0);
    restoreAmount = Math.min(restoreAmount, Math.max(0, hallCap - venueBack));
  }
  if (!(restoreAmount > 0)) {
    return json({ card_id, restored: 0, balance: card.balance_minor, status: 'nothing_left' });
  }

  // ── The claim: the refund row goes in FIRST ─────────────────────────────
  // (card_id, idempotency_key) is unique, so exactly one reversal of this spend can ever write
  // it. balance_after is provisional here and corrected once the balance has moved.
  const { data: claim, error: txErr } = await platformAdmin
    .from('gift_card_transactions')
    .insert({
      card_id,
      company_id: companyId,
      type: 'refund',
      amount_minor: restoreAmount,        // positive = credit
      balance_after_minor: Number(card.balance_minor) + restoreAmount,
      // Food halls part 3: a spend at the hall is shared by its counters, so a counter's refund of
      // its part is booked at THAT counter (the nightly gift money moves net it off there).
      location_id: String(originalTx.idempotency_key || '').startsWith('giftcommit:fh-') && body.location_id
        ? body.location_id : originalTx.location_id,
      order_id: originalTx.order_id,
      channel: originalTx.channel,
      idempotency_key: refundKey,
      staff_id: staff_id || null,
      note: reason,
    })
    .select('id')
    .single();

  if (txErr || !claim) {
    if (txErr?.code === '23505') {
      // A concurrent reversal of the same spend won the claim.
      const raceTx = await alreadyReversed();
      if (raceTx) {
        return json({
          card_id,
          restored: raceTx.amount_minor,
          balance: raceTx.balance_after_minor,
          status: 'already_reversed',
          idempotent: true,
        });
      }
    }
    return json({ error: `Ledger write failed: ${txErr?.message || 'no row'}` }, 500);
  }

  // v5.11.81: two part refunds racing must never put back more than was spent: counted again
  // after the claim, and the claim taken back if they did.
  {
    const after = await partRestored();   // the part rows (this part's own claim included)
    const total = after === null ? null : (part ? after : after + restoreAmount);
    let venueOver = false;
    if (hallCap != null) {
      const { data: again, error: aErr } = await platformAdmin.from('gift_card_transactions').select('amount_minor, idempotency_key')
        .eq('card_id', card_id).eq('type', 'refund').like('idempotency_key', `${hallPrefix}%`);
      venueOver = !!aErr || (again || []).filter((r: any) => String(r.idempotency_key).startsWith(hallPrefix))
        .reduce((n: number, r: any) => n + Math.max(0, Number(r.amount_minor) || 0), 0) > hallCap;
    }
    if (total === null || total > spent || venueOver) {
      await platformAdmin.from('gift_card_transactions').delete().eq('id', claim.id);
      return json({ error: 'The card was busy; nothing was changed. Try again.', code: 'gift_reverse_retry' }, 409);
    }
  }

  // ── Move the balance by compare and swap ───────────────────────────────
  let newBalance: number | null = null;
  let newStatus: string | null = null;
  for (let attempt = 0; attempt < 5 && newBalance === null; attempt++) {
    const { data: cur } = await platformAdmin
      .from('gift_cards')
      .select('balance_minor, status')
      .eq('id', card_id)
      .eq('company_id', companyId)
      .maybeSingle();
    if (!cur || cur.status === 'voided') break;
    const nb = Number(cur.balance_minor) + restoreAmount;
    const ns = nb > 0 ? 'active' : cur.status;
    const { data: moved } = await platformAdmin
      .from('gift_cards')
      .update({ balance_minor: nb, status: ns })
      .eq('id', card_id)
      .eq('balance_minor', cur.balance_minor)
      .select('id');
    if (moved?.length) { newBalance = nb; newStatus = ns; }
  }

  if (newBalance === null) {
    // The balance did not move: take the claim back so a retry can do the whole job.
    await platformAdmin.from('gift_card_transactions').delete().eq('id', claim.id);
    return json({ error: 'The card was busy; nothing was changed. Try again.', code: 'gift_reverse_retry' }, 409);
  }

  await platformAdmin
    .from('gift_card_transactions')
    .update({ balance_after_minor: newBalance })
    .eq('id', claim.id);

  return json({
    card_id,
    restored: restoreAmount,
    balance: newBalance,
    status: newStatus,
  });
});
