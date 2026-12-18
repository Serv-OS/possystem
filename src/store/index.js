import { create } from 'zustand';
import { propagatedFields, isMasterRow } from '../lib/shareCopy';
import { supabase, platformSupabase, isMock, getLocationId, ensureAuthToken, getActiveLocationSync, getResolvedLocationIdSync, isHostStandMode, isBackOfficeMode, getDeviceMode, whenDeviceClaimed, claimPairedDeviceOnBoot, readLocalDevice } from '../lib/supabase';
import { taxCtxHasConfig, isLegacyMirror } from '../lib/taxCompute';
import { rateForNewProduct } from '../lib/taxProfileWords';
import { resolveServiceCharge } from '../lib/serviceCharge';
import { evaluateAutoDiscounts, toAppliedDiscount } from '../lib/discountEngine';
import { buildScheduleCtx } from '../lib/locationTime';
import { resolveItemPrice, refusesNoPriceLine } from '../lib/menuPricing';
import { resolveCentresForItem, resolveOrderTypeKey, orderTypeFallbackMessage, orderTypeLabelOf, buildCatParentMap as catParentMapOf, mergeCatParentMaps, snapshotCategoriesFor, channelFallbackCentre } from '../lib/productionRouting';
import { stickerRuns } from '../lib/itemSticker';
// 12 Oct 2026 (Coffee Boy Preston, QR drinks on the Food screen; Peter: "you need to fix the master
// thing"). ONE rule answers "am I this venue's master till" (lib/masterTill.js, read here through
// lib/masterTillDevice.js), and every channel ticket records who routed it and with what
// (lib/channelRouteGate.js). Nothing in these three reads the network.
import { isMasterTillHere, autoRouteGate, routerIdentity, hydratableDeviceConfig } from '../lib/masterTillDevice';
import { venueHoldsMenu, buildRouteStamp, countParentLinks, noticeLines, fallbackNotice } from '../lib/channelRouteGate';
import { VERSION } from '../lib/version';
import { clockStatusForPos } from '../lib/posClockIn';
import { computeCheckTotals, sessionServiceMajor } from '../lib/payments/checkTotals';
import { headlessTaxBreakdown, headlessService, headlessDiscounts, taxForChargedGoods } from '../lib/headlessTax';
import { ratesFromSnapshot, venueRowsFromSnapshot, ratesAfterRead, clientTrustsEmpty, noTaxRatesAlert } from '../lib/venueTaxRates';
// 8 Oct 2026 (VAT audit, Fix 3): the till refuses a tender while it cannot book the VAT
// (lib/tillVatGate.js), re reads its rates until it can, and every sale meets the save time guard
// (lib/saleVatGuard.js) with this till's rates. The in memory record is rounded like the row.
import { tillVatGate, afterTaxRatesRead, taxRatesRetryMs, noRatesAlertDue, NO_RATES_ALERT_KEY } from '../lib/tillVatGate';
import { venueExpectsRates } from '../lib/customerRates';
import { setVenueTaxSource, venueTaxFromStore, onSaleVatEvent, isSaleVatError } from '../lib/saleVatGuard';
import { roundVat } from '../lib/taxRule';
import { venueRowsOnly } from '../lib/boVenueBoot';
import { runBulkTax, bulkTaxSaver } from '../lib/bulkTax';
import { creditDiscountsFromPayment, chargedTaxOf, stampDiscountAmounts } from '../lib/taxBasis';
import { operatorSwitchPatch, logoutPatch } from '../lib/cartHold';
import { kitchenOverride, receiptOverride, kitchenLineName, isSizeOnlyKitchenName } from '../lib/itemDisplay';
// The till's own kitchen name chain (send, reprint, bar round, transfer notice), unchanged but
// for one case (2 Oct 2026, lib/itemDisplay.js): a kitchen name that is only the size at the end
// of "<product> — <size>" is skipped, so the kitchen always reads the product AND the size.
const tillKitchenName = (i) => (!isSizeOnlyKitchenName(i) && i.kitchenName) || i.menu_name || i.menuName || i.name;
import { buildTicketMeta, joinNotes, withRouteStamp } from '../lib/kds/kdsTicket';
import { isMissingColumnError } from '../lib/kds/kdsSettings';
import { normaliseMenuRow, assembleTaxProfiles, mapMenuItemRow, venueTaxRates, mapTaxRateRow } from '../lib/rowMapping';
import { createMenuWriters, categoryInsertRetry, runItemEditWrites, putBackFollowers } from '../lib/menuWriters';
import { deleteRowChecked, writeWithin, MENU_WAIT_MS } from '../lib/menuRowWrite';
import { menuItemRow, categoryRow, menuRow } from '../lib/menuItemWrite';
import { readVenueMenu, menuPatchFromRead, parentsFirst, rowVenue, emptyItemsReadSuspect, venueItemCount, suspectReadWords, readIdsOf, withItemExtras } from '../lib/venueMenuRead';
import { saveModifierGroupChecked, createLatestQueue, insertModifierGroupOnce } from '../lib/modifierGroupWrite';
import { runBulkEdits, bulkSummaryWords } from '../lib/menuBulk';
import { scheduleMenuTranslate } from '../lib/menuTranslateTrigger';
import { createScopedPropagator, savedForPropagation } from '../lib/scopedPropagation';
import { isMsmManaged, isMsmManagedGroup, msmManagedState, msmMenuDeleteWords } from '../lib/msm/msmManaged.js';
import { siteCategoryDeleteWords } from '../lib/categoryDelete.js';
import { lockedItemPatch, lockedGroupPatch, lockedOptionPatch, droppedWords } from '../lib/msm/msmLock.js';
import { withTimeout } from '../lib/withTimeout';
import { buildLegacyProfiles } from '../lib/taxAdapter';
import { qrCloseDecision } from '../lib/qrTabStranded';
import { nextCheckNumber, checkIdFor, checkLabelFor, afterCheckDropped, newCheckTarget } from '../lib/tableChecks';
import { propagateScopedEdit, propagateModifierGroupEdit, setMenuItemScope, fetchArchivedMenuItems, upsertFloorTable, deleteFloorTable, insertKDSTicket, insertClosedCheck, upsertClosedCheck, toggle86DB, getNextOrderRefLocal, updateClosedCheckRefunds, fetchClosedCheckCardRow, upsertStockLevel, deleteStockLevel, decrementStockRPC, restoreStockRPC, upsertModifierGroup, deleteModifierGroup } from '../lib/db';
import { isSessionClosed } from '../sync/sessionClosure';
import { applyPushTables, loadPlanState, savePlanState, recordTombstone, forgetTombstone, pushSeqFor, nextSeq } from '../lib/tablePlan';
import { defaultSections, loadSavedSections, storeSavedSections, pickPushedSections, resolveSections, normaliseSections, sectionsSignature } from '../lib/sectionPlan';
// Same import shape bookingsSlice already uses; SessionSync touches the store
// only at call time, so the module cycle is benign.
import { persistTransfer } from '../sync/SessionSync';
// Database fence stage 1, fix round 2 (the zero row blocker): updates and deletes that must
// change a row count the rows they changed and are kept while this device is not linked.
import { mustChangeRow } from '../lib/rowWrites';
import { mayRemoveQueueRow } from '../lib/queueDeleteRule';
import { readQueueRole } from '../lib/queueDevice';
import { newSessionOrderId } from '../lib/sessionOrderId';
import { applyBookingPayment } from '../lib/bookings/applyBookingPayment';
import { patchPendingCheck, isPendingCheck } from '../sync/DataSafe';
import { markJobReconciled, closeTerminalSession, recallJob, forgetJob, cancelTerminalJob, buildCheckKey, fetchJob, fetchJobCapture } from '../lib/payments/terminalJobs';
import { usableOrderRef, bookingLegsMinor, giftLegsMinor, closerGrandMinor, closerMethod, closerCardIntents, closerCreditsMinor, withBookingIntents } from '../lib/payments/terminalJobCloser';
import { printService } from '../lib/printer';
// Delivery app orders (HubRise history and the neutral 'delivery_app' source) share one rule and one
// push router: the order goes back through the pipe it came in on; stock goes to every connected pipe.
import { pushOrderStatus, pushStock as deliveryAppPushStock, isDeliveryAppConnected, isDeliveryAutoReceipt, setDeliveryAppBlockedHandler } from '../lib/deliveryAppPush';
import { isDeliveryAppSource, channelCheckId, deliveryAppName, deliveryProvider } from '../../supabase/functions/_shared/deliveryApp.js';
import { blockedSentence, collectedAction, deliveryKitchenNote, deliveryInfoLines, scheduledFireAt, receiptAtKitchenTime, isUrbanpiperOrder, TRAINING_DELIVERY_WORDS, receiptOrder, voidMayGoOn } from '../lib/urbanpiperPos.js';
import { getUrbanpiperDefaultPrep } from '../lib/deliveryAppPush';
import { buildChannelCloseFields } from '../lib/channelMoney';
import { tillLineTaxRefs, tillLineTaxFields, tillLineCat, tillLineCats, tillLineUnitPrice } from '../lib/tillLine';
import { isSoldAs, notSoldAsWords } from '../lib/soldAs.js';
// 5.12.123: Combo products (a set price built from real products). The rules are lib/combo.js,
// the lines are built in lib/comboLines.js; the actions below only move them as one.
import { comboHasSteps, comboSteps, comboMissing, comboUids, comboIsSent, isComboLine, isComboParent, isComboPick, comboNotHereWords, picksFromLines, unitsUsed, keepsCombosWhole, voidGroup, comboDiscount, draftLineTest, COMBO_WORDS } from '../lib/combo.js';
import { comboOrderLines, changedPickLine, repricedPickLine, comboPosContext } from '../lib/comboLines.js';
import { answersWithNote } from '../lib/optionAnswers.js';
import { logActivity } from '../lib/activity';
import { depleteForSale, reverseForSale } from '../lib/stock/deplete';
import { setTrainingMode as applyTrainingFlag, isTrainingMode } from '../lib/trainingMode';
import { getDeliveryQuote, recordDeliverySurcharge } from '../lib/delivery/quoteService';
import { dispatchDelivery, sendDeliveryTrackingSMS } from '../lib/delivery/dispatch';
import { STALE_ORDER_FLOOR_MS } from '../sync/staleness';
import { giftRecordFrom, giftLegs, reverseGiftCard, giftReversalFailedMessage } from '../lib/giftCommit';
import { tendersFromPaymentInfo, channelTenders, finishTenders, tender, giftTenders, bookingTenders } from '../lib/accounting/tenders';
import { writeClosedCheckRow } from '../lib/closedCheckWrite';
import { scrubDiscount } from '../lib/discountApprover';
// v5.6.79 (#107/#108) — refund money maths + the per-leg processor router.
import {
  refundBreakdown,
  rollUpLegStatus, retryableLegs, refundTaxAmount, chargedGoodsOf,
  refundBillOf,
} from '../lib/payments/refundMath';
import { refundMoneySplit } from '../lib/payments/refundSplit';
import { resolveRefundCardLegs } from '../lib/payments/refundCardLegs';
import { reverseCardLeg } from '../lib/payments/cardReversal';
import { commitRedemption, setDeviceClaimHooks, parkEarn, earnReplyRetryable } from '../lib/commitRedemptions';
import { redemptionsOf, withSlots, rewardsRecord } from '../lib/loyaltyMultiRedeem';
import { promoRedeemBasket } from '../lib/promoBasis';   // 30 Sep 2026: more than one reward on an order
import { quoteForWalkIn } from '../lib/orderPlacedFrom';   // v5.11.78 round 1: an order's own delivery fee counts only while that order is on the till
import { memberTokenFor } from '../lib/memberSession.js';
import { CUSTOMER_MERGE_FN } from '../lib/customerMerge.js';
import { upsertCustomerRow, autoJoinCustomer } from '../lib/customerAutoJoinRun.js';
import { searchPhonelessMembers, linkOrderCustomer, linkRefused } from '../lib/customerLinkRun.js';
import { phonelessResults } from '../lib/customerLink.js';
import { parseCustomerScan, scanWelcome } from '../lib/customerScan.js';
import { allergyWords, joinAllergy } from '../lib/allergyDeclared.js';
import { fetchCustomerByPhone, normalisePhone as phoneKeyOfVenue, activePhoneRegion } from '../lib/customerLookup';
import { phoneVariants } from '../lib/customerAutoJoin.js';

// Database fence stage 1 (money functions): loyalty-redeem, loyalty-earn and loyalty-refund accept
// a till or kiosk only when its session is BOUND to its devices row at this venue (the device arm
// of pos_can_access). Every loyalty call from this store (and the kiosk's, which uses
// commitRedemption) waits for the boot link first and re-links once after a 403, the way
// openShift does since v5.8.97. See lib/commitRedemptions setDeviceClaimHooks.
setDeviceClaimHooks({ waitForClaim: () => whenDeviceClaimed(), reclaim: () => claimPairedDeviceOnBoot() });

// POST to a loyalty edge function the way openShift writes a shift: wait (bounded) for the device
// link, and on a 403 re-link and try ONCE more. Returns the last Response, or null with no auth
// token. Only used for calls that are idempotent server side (earn:<check>, refund:<check>), so a
// retry can never count twice.
// 5.12.280: which of these production centres print labels (One ticket per item), in the same order.
// The "2 of 3" on a label counts labels only, never the items on another centre's ordinary ticket.
function labelCentres(centreIds) {
  // The same reading as every sender's own getRoutingConfig: the store's copy (pushed from Back
  // Office), else the copy this device kept.
  let centres = [];
  try {
    const stored = useStore.getState().printRouting;
    const cfg = stored?.centres?.length ? stored : JSON.parse(localStorage.getItem('rpos-print-routing') || 'null');
    centres = cfg?.centres || [];
  } catch { centres = []; }
  return (centreIds || []).map((id) => !!centres.find((c) => c.id === id)?.splitPerItem);
}

// 5.12.279: customers scanned at this POS since it was opened (memory only, at most 500).
const scannedCustomers = new Map();
const scanKey = (scan) => (scan.memberCode ? `m:${scan.memberCode}` : `c:${scan.customerId}`);
function rememberScanned(key, found) {
  scannedCustomers.delete(key);
  scannedCustomers.set(key, found);
  if (scannedCustomers.size > 500) scannedCustomers.delete(scannedCustomers.keys().next().value);
}

async function postLoyaltyWithDeviceLink(fn, body) {
  // device_hint names this till or kiosk in the server's authority log (never trusted).
  let hint = null;
  try { hint = readLocalDevice()?.id || null; } catch { hint = null; }
  const payload = hint && !body.device_hint ? { ...body, device_hint: hint } : body;
  const send = async () => {
    const token = await ensureAuthToken();
    if (!token) return null;
    return fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${fn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  };
  await whenDeviceClaimed();
  let res = await send();
  if (res && res.status === 403) {
    try { await claimPairedDeviceOnBoot(); } catch { /* best effort */ }
    res = await send();
  }
  // loyalty-earn reads the server's own closed_checks row. When the till calls it a moment before
  // that row has landed it answers 409 check_not_found (once it enforces); wait and try again a
  // few times. Idempotent server side on the check id, so a retry never double earns.
  for (const waitMs of [3000, 10000, 30000]) {
    if (fn !== 'loyalty-earn' || !res || res.status !== 409) break;
    let code = null;
    try { code = (await res.clone().json())?.code || null; } catch { /* not json */ }
    if (code !== 'check_not_found') break;
    await new Promise((r) => setTimeout(r, waitMs));
    res = await send();
  }
  return res;
}

// 27 Sep 2026: customer-merge from a till, ONLY for the customer forms' automatic join by email
// (the empty profile the portal or the customer display made from a phone, folded into the
// profile the email is on; lib/customerAutoJoinRun.js) and the order chip's "Link to existing
// member" (the same fold into the member staff tapped; lib/customerLinkRun.js). A till is let in only once its session is
// BOUND to its devices row at this venue (the device arm of pos_can_access), and then only to
// fold in an empty profile; so wait for the boot link first and re-link once after a 403
// not_allowed. Never throws: { status, body }, status 0 when nothing came back. Safe to send
// twice: a preview writes nothing, and a merge resumes and never counts twice.
async function postCustomerMerge(body) {
  const send = async () => {
    const token = await ensureAuthToken().catch(() => null);
    if (!token) return null;
    return fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${CUSTOMER_MERGE_FN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  };
  try {
    await whenDeviceClaimed();
    let res = await send();
    let json = res ? await res.clone().json().catch(() => ({})) : {};
    if (res && res.status === 403 && json?.code === 'not_allowed') {
      try { await claimPairedDeviceOnBoot(); } catch { /* best effort */ }
      res = await send();
      json = res ? await res.clone().json().catch(() => ({})) : {};
    }
    return { status: res ? res.status : 0, body: json || {} };
  } catch (e) {
    console.warn('[customer-merge] call failed:', e?.message || e);
    return { status: 0, body: {} };
  }
}

// 27 Sep 2026: after an automatic join, the email's owner is told once (customer-join-notice
// checks the profile itself and sends at most one notice per phone). Fire and forget: the order
// never waits for it, and a failed email never undoes the join.
async function postJoinNotice(body) {
  try {
    const token = await ensureAuthToken().catch(() => null);
    if (!token) return;
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-join-notice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.warn('[customer-join-notice]', res.status);
  } catch (e) {
    console.warn('[customer-join-notice] call failed:', e?.message || e);
  }
}
import { waitlistSlice } from './waitlistSlice';
import { bookingsSlice } from './bookingsSlice';
import { reportSave } from '../lib/saveHealth';
import { bumpChallenge21 } from '../lib/challenge21Counter';
import { shouldKeepPaidOrderInQueue, markQueueEntryPaid, paidQueueRefToClearOnRefund } from '../lib/orderScreen/keepPaidOrder';
import { alcoholCategorySet, orderHasAlcohol, kioskTicketLabels, kioskTableForTicket } from '../lib/kioskStaffFlags';
// 30 Sep 2026 (Peter, Coffee Boy): the till's default order type and the dine in flag number.
// 5 Nov 2026: the Order details pop up (guests, order type, new customer) rides the same file.
import { defaultOrderTypeFor, orderFlag, flagTableLabel, flagTicketLabel, cleanFlagNumber, orderCovers, orderIsNewCustomer, cleanOrderDetails } from '../lib/tillOrderType';
import { resolveSoldAlone, soldAlonePatchForTypeChange, namesPatchForRename, resolveOptionItem, findNameClash, inNameRule, nameToCheckForEdit, nameTakenWords, shareNameTakenSummary } from '../lib/menuRules';
import { voidOccupationKey } from '../lib/rowWriteFence';
// 30 Sep 2026: the void rules (who can be voided, the records a void writes, how a kitchen
// ticket learns about it) live in lib/voidRules.js so tables, walk ins and the order screens
// all void the same way.
import { voidableLines, lineUids, ticketHasLines, voidTicketItems, voidLogEntry, buildVoidTombstone, tombstoneLine, orderVoidLabel, voidLinesText } from '../lib/voidRules';
// 30 Sep 2026: how long a voided queue row stays (status 'cancelled') before it is deleted,
// so the customer's order tracker (5 s poll) can show the cancellation.
const VOID_QUEUE_ROW_LINGER_MS = 30_000;
import {
  NOT_RELEASABLE_STATUSES_PG, RELEASABLE_OR_FILTER, mayBookOurCourier, mayTakeOrRefundMoney,
  isEzcaterOrder, ezcaterOrderNumber,
} from '../lib/ezcaterCatering';

// Kiosk ticket flags (table, CHECK ID): reads made after routeKioskOrderPrints has claimed an
// order must never hold its ticket. A plain function timer, never a timer called as an object
// method (the v5.8.56 "Illegal invocation" outage). Resolves the fallback on a hang or an error.
function kioskFlagRead(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, ms);
    Promise.resolve(promise).then(
      (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback); } },
    );
  });
}
const KIOSK_FLAG_READ_MS = 3000;
// A minute: the kiosk reads Challenge 21 fresh for the customer's message, so CHECK ID on the
// staff ticket follows a manager switching it on or off within a minute.
const KIOSK_C21_MAX_AGE_MS = 60 * 1000;
let _kioskC21LoadedAt = 0;

// v5.5.944: terminal jobs whose closed_check upsert failed and were flagged to the
// activity feed — once per job per boot, so the 8s retry loop doesn't spam the feed.
const _closeFailFlagged = new Set();

// ── Closed-check ceiling (v5.6.83) ───────────────────────────────────────────
// closedChecks was prepend-only and never trimmed — printJobs has been capped at 50
// for ages, this one never was. A till left running for days grew the array without
// limit, and until v5.6.83 every entry was also being re-serialised into localStorage
// on every order change.
//
// 2000 is deliberately set ABOVE the largest deliberate read in the app (MPOS order
// history asks for 2000 on its "All" range; every other path asks for 500). So the
// cap can only ever trim runaway growth and can never silently truncate history an
// operator has just asked to see.
export const MAX_CLOSED_CHECKS = 2000;
export const capClosedChecks = (list) =>
  list.length > MAX_CLOSED_CHECKS ? list.slice(0, MAX_CLOSED_CHECKS) : list;

// ── Auto-print age gate ──────────────────────────────────────────────────────
// An order that has been sitting around for hours must never produce a receipt
// just because a screen opened. (Three tabs opening Back Office re-printed two
// orders from 22 July — six receipts in 0.6s.) The clock that decides is the
// ORDER's own created_at, never this device's boot/read time.
//
// 6h: comfortably longer than any legitimate placed-to-printed lag inside one
// service — a channel order still unprinted 6h after it was placed is not being
// cooked — and far short of the ~24h back to the same point in yesterday's
// service.
const AUTO_PRINT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

// True when <order> is too old to print WITHOUT a human asking for it. Fails
// OPEN in every uncertain case (no created_at, unparseable, clock skew putting
// it in the future): an extra receipt is an annoyance, a missing one is not.
const tooOldToAutoPrint = (order, label) => {
  const raw = order?.createdAt ?? order?.created_at;
  if (raw == null) return false;
  const ms = typeof raw === 'number' ? raw : Date.parse(raw);
  if (!Number.isFinite(ms)) return false;
  const ageMs = Date.now() - ms;
  if (ageMs <= AUTO_PRINT_MAX_AGE_MS) return false;
  console.warn(`[${label}] auto-print BLOCKED — ${order?.ref || '(no ref)'} was created ${(ageMs / 3_600_000).toFixed(1)}h ago (limit ${AUTO_PRINT_MAX_AGE_MS / 3_600_000}h). Print it from Orders if that was intended.`);
  return true;
};

// ── Payment-intent normaliser ────────────────────────────────────────────────
// v5.5.323: a check can have MULTIPLE card PaymentIntents — one per card portion
// of a split. Collapse whatever the checkout flow handed us into a single array
// [{ id, amountMinor }] stored on the closed check, so refundCheck can refund
// every card leg back to its own card. Falls back to the legacy single-id field
// (single-card POS flow) so that path is byte-for-byte unchanged.
// v5.5.719: persist the card-scheme receipt block on the payment leg it belongs to (single-card
// payments → the only leg). payment_intents is jsonb, so the card object rides into closed_checks
// with no migration and re-prints/emails from history can render it.
function attachCardToIntents(intents, cardReceipt) {
  if (!cardReceipt) return intents;
  if (!intents || !intents.length) return intents;
  return [{ ...intents[0], card: cardReceipt }, ...intents.slice(1)];
}

// v5.7.5 - TIP ON PRINTED RECEIPT. Stamp the open capture window onto the card
// leg it belongs to (slot 0 - ALWAYS the till's own leg: single-card sales have
// one leg, and on a reader split the till's final leg deliberately keeps slot 0,
// which is also the only leg that can be a manual-capture auth). The server's
// applyTipToClosedCheck matches this leg back by captureId, then psp, then the
// single-leg fallback, and moves the flag pending → adjusting/capturing →
// captured | failed as the money actually moves. Legs without a window are
// untouched - every other sale keeps its exact prior shape.
const CAPTURE_LEG_STATES = ['pending', 'adjusting', 'capturing', 'captured', 'failed', 'expired', 'cancelled'];
// v5.7.8 - History capture-window self-heal. Check ids whose capture status has
// already been looked up this session (hit or miss), so opening the same check
// twice never re-fires the read. Module-level on purpose: survives store updates,
// dies with the tab, exactly the "once per check per session" contract.
const _captureStatusChecked = new Set();
function attachCaptureToIntents(intents, capture) {
  if (!capture) return intents;
  const legPatch = {
    capture: CAPTURE_LEG_STATES.includes(capture.status) ? capture.status : 'pending',
    ...(capture.id ? { captureId: capture.id } : {}),
    ...(capture.psp_reference ? { capturePsp: capture.psp_reference } : {}),
    ...(capture.deadline_at ? { captureDeadline: capture.deadline_at } : {}),
    ...(Number.isFinite(Number(capture.auth_minor)) ? { captureAuthMinor: Number(capture.auth_minor) } : {}),
  };
  if (!intents || !intents.length) {
    // An approved settle can carry no pspReference at all (leg id null) - an
    // open window must still be visible in History, so mint an amount-only leg.
    return [{ id: null, amountMinor: legPatch.captureAuthMinor ?? null, ...legPatch }];
  }
  return [{ ...intents[0], ...legPatch }, ...intents.slice(1)];
}

function derivePaymentIntents(paymentInfo = {}) {
  const list = Array.isArray(paymentInfo.paymentIntents) ? paymentInfo.paymentIntents : null;
  if (list && list.length) {
    // v5.6.70: keep a leg that has a real AMOUNT but no processor id (an approved
    // settle can carry no pspReference) — dropping it silently made the intents
    // stop summing to the check total and shifted position 0, which is the slot
    // attachCardToIntents stamps the card onto. Also carries any per-leg card
    // block through (reader splits snapshot one per leg).
    const clean = list
      .filter(p => p && (p.id || Number.isFinite(p.amountMinor)))
      .map(p => ({
        id: p.id || null,
        amountMinor: Number.isFinite(p.amountMinor) ? p.amountMinor : null,
        ...(p.card ? { card: p.card } : {}),
        // v5.7.21 — booking tender legs (method 'booking_prepaid' /
        // 'booking_deposit', id null) ride payment_intents so the credit that
        // paid part of the check is on the record. cardLegsOf filters on p.id,
        // so refunds can never aim card money at one of these.
        ...(p.method ? { method: p.method } : {}),
      }));
    return clean.length ? clean : null;
  }
  if (paymentInfo.stripePaymentIntentId) {
    return [{ id: paymentInfo.stripePaymentIntentId, amountMinor: Math.round((paymentInfo.grand || 0) * 100) || null }];
  }
  // Single-flow card-present hands back the id as `paymentIntentId`. Capture
  // it so the check is refundable; refundCheck routes by the check's processor.
  if (paymentInfo.paymentIntentId) {
    return [{ id: paymentInfo.paymentIntentId, amountMinor: Math.round((paymentInfo.grand || 0) * 100) || null }];
  }
  return null;
}

// Marketing promo → an entry in the closed_check.discounts jsonb (reuses the existing discount slot).
function promoDiscountEntry(promo) {
  if (!promo?.code) return [];
  // v5.11.81: an order's own promo (placed online, by QR or catering, paid later here) names the
  // order its use was recorded under, so a full refund can give the code back (promoRelease.js).
  return [{ source: 'promo', code: promo.code, name: promo.label || promo.code, type: promo.type, value: promo.value, amount: Number(promo.amount) || 0,
    ...(promo.redemptionOrderId ? { redemptionOrderId: String(promo.redemptionOrderId) } : {}) }];
}

// v5.11.81: give the promo codes of a fully refunded or voided order back (promo-redeem 'release',
// once per use server side). Fire and forget: the refund is recorded whatever happens here.
function releasePromoCodes({ orderIds = [], orderRef = null, locationId, reason }) {
  if ((!orderIds.length && !orderRef) || !locationId || isTrainingMode()) return;
  postLoyaltyWithDeviceLink('promo-redeem', {
    action: 'release', order_ids: orderIds, ...(orderRef ? { order_ref: orderRef } : {}), location_id: locationId, reason: reason || 'refund',
  }).then(async (res) => {
    if (!res) return;
    const j = await res.json().catch(() => ({}));
    if (res.ok) { if (j.released > 0) console.info('[promo] code given back:', j.released); }
    else console.warn('[promo] release HTTP', res.status, j.error || '');
  }).catch((e) => console.warn('[promo] release failed:', e?.message || e));
}

// ── Supabase helpers ─────────────────────────────────────────────────────────
// v5.5.954 — ONE serialised write chain for menus AND categories. The banner caught
// menu_categories_menu_id_fkey live: a category referencing a menu whose own insert
// had failed SILENTLY (sbUpsertMenu was still console.error-only). Chain order =
// creation order, so a new menu's row always lands before its first category, and a
// parent category before its subs (v5.5.952). 27 Sep 2026: the category and menu writers
// (menuWriters below) run each of their jobs in this chain.
let _menuWriteChain = Promise.resolve();
// v5.8.65: run a job IN the same serialised chain and hand back its own result (or throw).
// CategoryPhotoField saves the photo through this, so a category upsert queued before the
// photo change always lands BEFORE it, and every upsert queued after it reads the new photo.
export const runInMenuWriteQueue = (job) => {
  const run = _menuWriteChain.then(job);
  _menuWriteChain = run.catch(() => {});
  return run;
};
// ── The Back Office's menu writers (27 Sep 2026) ─────────────────────────────
// Peter, 27 Sep 2026: "I archived choc babychino but its still on the menu board". Every
// menu save used to upsert the WHOLE row from this tab's memory, and Push to POS did the
// same for every product and category. A second Back Office loaded before the archive wrote
// archived=false back, and its old tax rates over the ones just set. Now (lib/menuWriters.js):
// an edit writes only the columns it changed, compare and set on the row's updated_at
// (srvAt); a row changed elsewhere since this tab read it is re-read, and the edit is either
// sent once more (only other columns moved) or refused in plain words with the database row
// put on screen. A creation is an insert that never overwrites. Categories and menus still
// run in the one serial chain above (parent before child, v5.5.952/954).
// v5.7.15 (a snake only menus row un-starred the default) and the v5.8.65 photo rules live
// in lib/menuItemWrite.js menuRow / categoryRow, the one mapping every writer uses.
const MENU_SLICE = { items: 'menuItems', categories: 'menuCategories', menus: 'menus' };
// A refusal is a long sentence: it stays up long enough to read (the red bar stays too).
const MENU_TOAST_MS = 9000;
// 27 Sep 2026: the venue a Back Office menu, category, modifier group, tax or discount write
// takes, and the venue a row made here is stamped with. getActiveLocationSync reads
// rpos-bo-location, which EVERY tab of the browser shares: switching venue in another Back
// Office tab rewrote it, and this tab's new products were inserted at that other venue while
// its edits were refused as "belongs to another venue". In Back Office the venue is the one
// THIS tab resolved (lib/supabase.js getResolvedLocationIdSync, kept per tab). Tills, kiosks
// and every other surface keep getActiveLocationSync (their paired venue), unchanged.
export const tabVenue = () => (isBackOfficeMode() && getResolvedLocationIdSync()) || getActiveLocationSync();
const menuWriters = createMenuWriters({
  getClient: () => (isMock ? null : supabase),
  resolveLocation: async () => tabVenue() || await getLocationId(),
  getRow: (kind, id) => (useStore.getState()[MENU_SLICE[kind]] || []).find((r) => r.id === id),
  updateRow: (kind, id, fn) => useStore.setState((s) => {
    const key = MENU_SLICE[kind];
    const list = s[key] || [];
    const i = list.findIndex((r) => r.id === id);
    if (i < 0) return {};
    const next = list.slice();
    next[i] = fn(list[i]);
    return { [key]: next };
  }),
  reportSave,
  toast: (msg, type) => useStore.getState().showToast?.(msg, type, type === 'error' ? MENU_TOAST_MS : undefined),
  chain: (fn) => runInMenuWriteQueue(fn),
  // Kiosk translations follow the English (v5.8.82), as every item and category save did.
  onSaved: (kind, loc) => { if (kind !== 'menus' && loc) scheduleMenuTranslate(loc); },
});

// New groups being written whole (addModifierGroupDef), id → the write: a reload must not
// drop them from the screen while their first save is on its way.
const _groupCreates = new Map();
// 27 Sep 2026 (review round 3): groups made in this tab whose FIRST save failed. Push to POS
// offers exactly these, insert only (lib/venueMenuRead.js unsavedMenuRows), never a group that
// is only missing from the read (that one was deleted in another window and stays deleted).
const _groupCreateFailed = new Set();
// 27 Sep 2026: the same rule for every kind. The menu writers remember each product, category
// and menu whose first save failed in this window (lib/menuWriters.js failedCreateIds); a
// category or menu deleted in another window used to be offered back by Push to POS.
export const failedCreateIds = () => ({
  menus: menuWriters.menus.failedCreateIds(),
  categories: menuWriters.categories.failedCreateIds(),
  items: menuWriters.items.failedCreateIds(),
  groups: new Set(_groupCreateFailed),
});

// 27 Sep 2026 (review round 3): a menu row made in this tab carries its venue from birth, so a
// reload after a venue switch never carries it into another venue, its first save is never
// inserted at another venue, and Push to POS offers it only to its own (lib/venueMenuRead.js).
const venueAtBirth = () => {
  const loc = tabVenue();
  return loc && loc !== 'loc-demo' ? { location_id: loc } : {};
};
// Modifier groups: a save re-reads the group and lays only this tab's change onto it
// (lib/modifierGroupWrite.js). One save per group at a time; saves that wait fold into one.
const modifierGroupSaves = createLatestQueue(async (id, { base, mine }) => {
  if (isMock || !supabase) return { ok: true, outcome: 'noop', group: mine };
  // A group created a moment ago: its first write lands before this edit reads it back.
  const creating = _groupCreates.get(id);
  if (creating) await creating;
  let loc = null;
  try { loc = tabVenue() || await getLocationId(); } catch { loc = null; }
  // 27 Sep 2026: with a time limit (writeWithin, MENU_WAIT_MS). A save that never answered held
  // this group's queue, and Push to POS waits for every group save, so no push went out.
  const r = await writeWithin(saveModifierGroupChecked({ client: supabase, locationId: loc, base, mine }), `saving modifier group ${id}`);
  if (r.ok && r.group && !modifierGroupSaves.hasQueued(id)) {
    // Show what was saved (another tab's option changes included), unless a newer edit of
    // ours is already waiting: its save will show the result.
    useStore.setState((s) => ({ modifierGroupDefs: (s.modifierGroupDefs || []).map((g) => (g.id === id ? { ...g, ...r.group } : g)) }));
  }
  if (r.ok && loc) scheduleMenuTranslate(loc);
  return r;
});

/** Is a Back Office save of this menu row still on its way? (Realtime and reloads leave it alone.) */
export const isMenuRowPending = (kind, id) => (menuWriters[kind]?.isPending(id) || false);

/**
 * Resolves when every menu save this tab has started has landed (or failed): item edits,
 * the categories and menus chain, and modifier group saves. Push to POS waits on this before
 * it reads the menu, so the tills get what was saved, never what was on its way.
 */
export async function whenMenuWritesIdle() {
  for (let i = 0; i < 10; i++) {
    await Promise.all([
      menuWriters.items.whenIdle(), menuWriters.categories.whenIdle(), menuWriters.menus.whenIdle(),
      runInMenuWriteQueue(() => null).catch(() => null), modifierGroupSaves.whenIdle(),
    ]);
    // 27 Sep 2026 (review round 3): modifier group saves count too. The rename cascade starts
    // them only once its product's save has landed, after the wait above may have begun.
    const busy = menuWriters.items.pendingIds().size + menuWriters.categories.pendingIds().size
      + menuWriters.menus.pendingIds().size + _groupCreates.size + modifierGroupSaves.pendingKeys().size;
    if (!busy) return;
    if (_groupCreates.size) await new Promise((r) => setTimeout(r, 150));
  }
}

// ── Reading the venue's menu (27 Sep 2026) ───────────────────────────────────
// Venue loads in flight (BackOfficeApp.loadLocationData). Push to POS and the bulk actions
// wait for them: on 27 Sep Peter pressed Push half a second after returning to the tab and
// the push went out with the menu from BEFORE the reload.
let _menuLoads = 0;
let _menuLoadWaiters = [];
const beginMenuLoad = () => {
  _menuLoads += 1;
  if (_menuLoads === 1) useStore.setState({ menuLoading: true });
};
const endMenuLoad = () => {
  _menuLoads = Math.max(0, _menuLoads - 1);
  if (_menuLoads) return;
  useStore.setState({ menuLoading: false });
  const w = _menuLoadWaiters; _menuLoadWaiters = [];
  w.forEach((fn) => fn());
};
/** Resolves once no venue load is running (at once when none is). */
export const whenMenuLoadIdle = () => (_menuLoads ? new Promise((r) => _menuLoadWaiters.push(r)) : Promise.resolve());

// Instruction groups have no table, only pushes (27 Sep 2026). The list this tab last RECEIVED
// from a push (applyConfigUpdate) or last pushed itself: Push to POS lays this tab's changes
// since then onto the latest push's list (lib/threeWayMerge.js mergeInstructionGroups), so a
// window left open no longer undoes groups another window added. null = never received one.
let _instructionBase = null;
export const instructionGroupsBase = () => _instructionBase;
export const setInstructionGroupsBase = (list) => { _instructionBase = Array.isArray(list) ? list : null; };

// Every read gets a ticket when it STARTS: `seq` orders reads (an older read that lands after
// a newer one is not applied), `mark` is this tab's write clock, so a row whose save landed
// after the read started keeps this tab's copy (the read cannot have seen it).
let _readSeq = 0;
let _lastAppliedRead = 0;
export const beginMenuRead = () => ({ seq: ++_readSeq, mark: menuWriters.mark() });

/**
 * Lay a fresh read of the venue's menu over the store (lib/venueMenuRead.js menuPatchFromRead):
 * the database wins, except rows with a save of this tab on its way or landed since the read
 * began. Tax rates take the read as it is, an empty list included (27 Sep: Leeds had no rates
 * and the Back Office kept Train Station's). Returns false when a newer read was applied, or
 * when an empty product read looked suspect and nothing was applied.
 */
export function applyVenueMenuRead(read, { seq = null, mark = null, locationId = null } = {}) {
  if (!read) return false;
  if (seq != null) {
    if (seq < _lastAppliedRead) return false;
    _lastAppliedRead = seq;
  }
  const since = mark == null ? Infinity : mark;
  // 27 Sep 2026: a row whose first save FAILED in this window is kept on screen through a reload
  // (the read cannot have it), so Push to POS can still offer it (failedCreateIds). One the read
  // DOES have landed after all (an insert that answered too late): it is no longer offered, and
  // the database's copy is shown.
  const settleFailed = (kind) => {
    const inRead = readIdsOf(read, kind);
    if (!inRead) return;
    for (const id of menuWriters[kind].failedCreateIds()) if (inRead.has(id)) menuWriters[kind].forgetCreate(id);
  };
  const keepOf = (kind) => {
    const keep = new Set(menuWriters[kind].pendingIds());
    for (const id of menuWriters[kind].landedSince(since)) keep.add(id);
    for (const id of menuWriters[kind].failedCreateIds()) keep.add(id);
    return keep;
  };
  for (const kind of ['items', 'categories', 'menus']) settleFailed(kind);
  const groupsInRead = readIdsOf(read, 'groups');
  if (groupsInRead) for (const id of [..._groupCreateFailed]) if (groupsInRead.has(id)) _groupCreateFailed.delete(id);
  // 27 Sep 2026 (review round 3): an EMPTY product read while this screen holds this venue's
  // products is suspect (a narrowed read answers with no rows and no error): nothing is applied,
  // the menu stays on screen and the person is told (lib/venueMenuRead.js emptyItemsReadSuspect).
  const items = keepOf('items');
  const now = useStore.getState();
  if (emptyItemsReadSuspect(now, read, locationId, { keep: items })) {
    console.warn('[menu] the product read came back EMPTY while this screen holds this venue\'s products: not applied');
    now.showToast?.(suspectReadWords(venueItemCount(now, locationId)), 'warning', MENU_TOAST_MS);
    return false;
  }
  const groups = new Set([...modifierGroupSaves.pendingKeys(), ..._groupCreates.keys(), ..._groupCreateFailed]);
  useStore.setState((s) => menuPatchFromRead(s, read, {
    keep: { items, categories: keepOf('categories'), menus: keepOf('menus'), groups },
    locationId,
  }));
  return true;
}

/**
 * Read this venue's menu from the database and show it (the Back Office load: on sign in and
 * every time the tab comes back to the front). Resolves { ok, read }. While it runs the store
 * says menuLoading, so Push to POS and the bulk actions wait for it.
 */
// A menu read or a wait for one has a time limit. A read that hangs (a stale socket just after
// Safari resumes a tab, the exact moment the reload runs) used to leave menuLoading on, so Push
// to POS stayed disabled with a wait cursor and the bulk strips waited forever, with no word.
// 27 Sep 2026: every menu write has it too; the value lives in lib/menuRowWrite.js (MENU_WAIT_MS,
// 15 s), where the writers use it, and is re exported here for Back Office.
export { MENU_WAIT_MS };
export async function loadVenueMenu(locationId) {
  if (isMock || !supabase || !locationId || locationId === 'loc-demo') return { ok: false, read: null };
  beginMenuLoad();
  try {
    const ticket = beginMenuRead();
    const read = await withTimeout(readVenueMenu(supabase, locationId), MENU_WAIT_MS, 'menu read');
    if (!read.ok) console.warn('[menu] venue read incomplete (the parts that did read are shown):', read.failed.join(', '), read.error?.message || '');
    // 27 Sep 2026: `applied` says the screen now shows this read (false: a newer read was shown,
    // or an empty product read looked suspect). The bulk tax apply plans only from a shown read.
    const applied = applyVenueMenuRead(read, { ...ticket, locationId });
    return { ok: read.ok, read, applied };
  } catch (e) {
    console.warn('[menu] venue read failed:', e?.message || e);
    return { ok: false, read: null, error: e };
  } finally {
    endMenuLoad();
  }
}

/**
 * Save rows that are on this screen but not in the database (Push to POS lists them first),
 * INSERT ONLY: an id that exists is never overwritten. Menus, then categories parents first
 * (the serial chain keeps that order), then products parents first.
 * Resolves { ok, saved, failed: [{ kind, name, error }], toTopLevel: [category names] }.
 * toTopLevel (27 Sep 2026): sub categories saved at the TOP level because their parent category
 * is not in the database any more (deleted in another window: lib/menuWriters.js
 * categoryParentRetry). Push to POS says so.
 */
export async function saveUnsavedMenuRows(unsaved) {
  const failed = [];
  const toTopLevel = [];
  let saved = 0;
  const live = (key, id) => (useStore.getState()[key] || []).find((r) => r.id === id);
  const note = (kind, name) => (r) => {
    if (r?.ok) { saved += 1; return; }
    failed.push({ kind, name, error: r?.error?.message || r?.outcome || 'not saved' });
  };
  // Each row goes to the venue it was made at, or not at all (menuWriters create locationId).
  const first = [
    ...(unsaved.menus || []).map((m) => menuWriters.menus.create(m.id, () => menuRow(live('menus', m.id) || m),
      { label: m.name, quiet: true, locationId: rowVenue(m) }).then(note('menu', m.name))),
    // v5.9.22: a category is never lost over a menu that is not there (the link is dropped).
    ...parentsFirst(unsaved.menuCategories || []).map((c) => menuWriters.categories.create(c.id,
      () => categoryRow(live('menuCategories', c.id) || c, live('menuCategories', c.id)),
      { label: c.label, quiet: true, retryWithout: categoryInsertRetry, locationId: rowVenue(c) })
      .then((r) => { if (r?.parentDropped) toTopLevel.push(c.label || 'A category'); return r; })
      .then(note('category', c.label))),
    // 27 Sep 2026 (review round 3): modifier groups whose first save failed, insert only.
    ...(unsaved.modifierGroupDefs || []).map((g) => saveGroupFirstTime(live('modifierGroupDefs', g.id) || g).then(note('modifier group', g.name))),
  ];
  await Promise.all(first);
  const items = [...(unsaved.menuItems || [])].sort((a, b) => (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0));
  await Promise.all(items.map((i) => menuWriters.items.create(i.id,
    () => menuItemRow(live('menuItems', i.id) || i), { label: i.menuName || i.name, quiet: true, locationId: rowVenue(i) })
    .then(note('product', i.menuName || i.name))));
  return { ok: failed.length === 0, saved, failed, toTopLevel };
}

// A modifier group whose first save failed, saved INSERT ONLY (Push to POS lists it first). It
// is held in _groupCreates while it runs, so a reload keeps it on screen and an edit of it waits.
async function saveGroupFirstTime(group) {
  if (isMock || !supabase) return { ok: true, outcome: 'noop' };
  let loc = null;
  try { loc = tabVenue() || await getLocationId(); } catch { loc = null; }
  const write = insertModifierGroupOnce({ client: supabase, locationId: loc, group });
  _groupCreates.set(group.id, write.catch(() => null));
  let r;
  try { r = await write; } finally { _groupCreates.delete(group.id); }
  reportSave('modifier group', r.ok ? null : r.error);
  if (!r.ok) return r;
  _groupCreateFailed.delete(group.id);
  const at = r.row?.updated_at ?? null;
  useStore.setState((s) => ({ modifierGroupDefs: (s.modifierGroupDefs || []).map((g) => (g.id === group.id ? { ...g, srvAt: at, location_id: loc } : g)) }));
  scheduleMenuTranslate(loc);
  return r;
}

/**
 * One change to many products (the tax, profile and sharing strips), bounded and awaited, so
 * the person is told what really saved (lib/menuBulk.js). entries: [{ id, patch, onlyIf?(row) }].
 * Waits for a venue load that is running first. Resolves { saved, skipped, gone, failed, unchanged, total }.
 */
export async function bulkUpdateMenuItems(entries, { concurrency = 6, onProgress = null } = {}) {
  await whenMenuLoadIdle();
  return runBulkEdits(entries, {
    getRow: (id) => (useStore.getState().menuItems || []).find((r) => r.id === id),
    update: (id, patch) => useStore.getState().updateMenuItem(id, patch, { quiet: true }),
    concurrency, onProgress,
  });
}

/** The one line a bulk action ends with: "Standard 20% set on 428, 3 skipped: changed elsewhere". */
export { bulkSummaryWords };

// 27 Sep 2026: a delete checks it removed the row (deleteRowChecked) and runs in the row's
// save queue, after a creation or edit of it that is still on its way (a menu deleted a moment
// after it was made used to come back when its first save landed after the delete).
// v5.5.279: scoped to the venue, never across tenants.
// 27 Sep 2026: a deleted row is never offered back by Push to POS (forgetCreate), and the delete
// has a time limit (it runs in the categories and menus chain, which every later save waits on).
const sbDeleteMenu = (id) => (isMock ? Promise.resolve({ ok: true, outcome: 'noop' }) : menuWriters.menus.task(id, async () => {
  menuWriters.menus.forgetCreate(id);
  const locationId = tabVenue() || await getLocationId().catch(() => null);
  const r = await writeWithin(deleteRowChecked({ client: supabase, table: 'menus', id, locationId }), `deleting menu ${id}`);
  reportSave('menu delete', r.ok ? null : r.error);   // v5.5.954
  return r;
}));
// v5.5.952: category writes run SERIALISED in call order, with one delayed retry for a parent
// still landing (the "sub categories vanish on refresh" race: create "Beer", then its sub
// "Draught" a moment later, and the child reached Postgres first). They go through
// menuWriters.categories on the serial chain above; a creation's row is built when the write
// RUNS, from the live store row, so a photo set meanwhile is included (v5.8.65).
const sbCreateCategory = (cat) => menuWriters.categories.create(cat.id,
  () => categoryRow(cat, useStore.getState().menuCategories?.find((c) => c.id === cat.id)),
  { label: cat.label, locationId: rowVenue(cat) });
const sbDeleteCategory = (id) => (isMock ? Promise.resolve({ ok: true, outcome: 'noop' }) : menuWriters.categories.task(id, async () => {
  menuWriters.categories.forgetCreate(id);
  const locationId = tabVenue() || await getLocationId().catch(() => null);
  const r = await writeWithin(deleteRowChecked({ client: supabase, table: 'menu_categories', id, locationId }), `deleting category ${id}`);
  reportSave('category delete', r.ok ? null : r.error);   // v5.5.951
  return r;
}));
// A delete the database refused: the row is put back on screen and the person is told.
const putBackIfRefused = (key, row, words) => (r) => {
  if (!row || !r || r.ok) return;
  useStore.setState((s) => ((s[key] || []).some((x) => x.id === row.id) ? {} : { [key]: [...(s[key] || []), row] }));
  useStore.getState().showToast?.(words, 'error', MENU_TOAST_MS);
};
// Menu item columns have ONE mapping: menuItemRow in lib/menuItemWrite.js (edits through
// menuWriters.items above, creations there and in db.js insertMenuItem). A second, unused
// copy lived here (sbUpsertMenuItem) with its own Sold alone default. Removed 17 Sep 2026 so
// the two can never disagree (menuRulesUsage.test.js checks this file never writes that column).
import { INITIAL_KDS, SHIFT, MENU_ITEMS, CATEGORIES, STAFF as STAFF_SEED, QUICK_IDS, ALLERGENS as ALLERGEN_DEFS } from '../data/seed';
import { money } from '../lib/currency';
import { activeCountry } from '../lib/regionPack';
import { demoDeliveryAppSales } from '../../supabase/functions/_shared/demoHistory.js';
import { orderCollectionLabel } from '../lib/collectionLabel';
import { withoutRecordNotes } from '../lib/orderCustomerNotes';
// 16 Oct 2026: the stored subtotal of a closed check is the goods on its own lines (voided lines
// out), the same sum the VAT share is taken from (lib/taxShare.js linesGoods). Its money fields
// (subtotal, total, tenders) come from one pure helper both close paths share (lib/closeMoney.js).
import { linesGoods } from '../lib/taxShare.js';
import { closeMoney } from '../lib/closeMoney.js';
import { mintCheckId, usableCheckId, walkInCloseId, bookedCheck, secondCardOnBooked } from '../lib/walkInCheckId.js';
import { loyaltyEarnItems, earnChannelFor, partRefundLoyaltyBody, channelEarnCustomer } from '../lib/loyaltyEarnItems.js';
import { giftCardSaleLine, cleanGiftAmountMinor, giftLinesTotal, isNoDiscountLine } from '../lib/giftCardLine.js';
import { promoReleaseOrderIds } from '../../supabase/functions/_shared/promoRelease.js';
import { withVenueServiceRule } from '../lib/venueServiceRule.js';   // v5.11.81 round 1: Pay at table books the service the reader charged
import { activeText, activeUsWords, activeWord } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { activeTaxText } from '../lib/taxWords.js';   // 5.12.313: UK and US words
import { localeTimeString, storedTime } from '../lib/venueDates.js';   // 5.12.313: the venue's way

// v5.7.35 — ?mode=kds pins the KDS surface for this page load (read once; the
// mode param is the operator's explicit intent, so profile defaults must not
// override it). Extendable to other internal surfaces if more links need pins.
const URL_SURFACE_PIN = (() => {
  try {
    return new URLSearchParams(window.location.search).get('mode') === 'kds' ? 'kds' : null;
  } catch { return null; }
})();


// ─── ID helpers ──────────────────────────────────────────────────────────────
let _itemUid = 1;
const uid = () => `i${_itemUid++}`;
// 5.12.123: a Combo's lines are found by their ids for as long as the order lives (another POS, a
// reload), so they never come from the per page counter above.
const comboRand = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const newComboId = () => `cmb-${comboRand()}`;
const comboLineUid = () => `cl-${comboRand()}`;
// 16 Oct 2026 (bookings audit item 6): order ids are minted by lib/sessionOrderId.js
// (device + time + random). The old per page counter gave every device ORD-1001 after a reload.
let _tabNum   = 1;
let _autoSignoutTimer = null;   // v5.5.734: pending auto-sign-out timeout, cancelled on any login/logout

const CAT_COURSE = { starters:1, mains:2, pizza:2, sides:2, desserts:3, drinks:0, cocktails:0, quick:1 };

// ─── Tables with static config + runtime session ──────────────────────────────
// session: null | { id, items[], firedCourses[], sentAt, server, covers, seatedAt, note }
const TABLES_CONFIG = [
  { id:'t1',  label:'T1',        maxCovers:2, shape:'sq', x:18,  y:30,  w:70,  h:60,  section:'main'  },
  { id:'t2',  label:'T2',        maxCovers:4, shape:'sq', x:110, y:30,  w:80,  h:60,  section:'main'  },
  { id:'t3',  label:'T3',        maxCovers:2, shape:'sq', x:214, y:30,  w:70,  h:60,  section:'main'  },
  { id:'t4',  label:'T4',        maxCovers:4, shape:'sq', x:306, y:30,  w:80,  h:60,  section:'main'  },
  { id:'t5',  label:'T5',        maxCovers:3, shape:'rd', x:18,  y:118, w:78,  h:78,  section:'main'  },
  { id:'t6',  label:'T6',        maxCovers:3, shape:'rd', x:120, y:118, w:78,  h:78,  section:'main'  },
  { id:'t7',  label:'Banquette', maxCovers:8, shape:'sq', x:224, y:120, w:150, h:68,  section:'main'  },
  { id:'t8',  label:'T8',        maxCovers:2, shape:'sq', x:18,  y:220, w:68,  h:60,  section:'main'  },
  { id:'t9',  label:'T9',        maxCovers:4, shape:'sq', x:108, y:220, w:80,  h:60,  section:'main'  },
  { id:'t10', label:'T10',       maxCovers:4, shape:'sq', x:208, y:220, w:80,  h:60,  section:'main'  },
  { id:'b1',  label:'B1',        maxCovers:1, shape:'rd', x:415, y:30,  w:50,  h:50,  section:'bar'   },
  { id:'b2',  label:'B2',        maxCovers:1, shape:'rd', x:415, y:96,  w:50,  h:50,  section:'bar'   },
  { id:'b3',  label:'B3',        maxCovers:1, shape:'rd', x:415, y:162, w:50,  h:50,  section:'bar'   },
  { id:'b4',  label:'B4',        maxCovers:1, shape:'rd', x:415, y:228, w:50,  h:50,  section:'bar'   },
  { id:'p1',  label:'P1',        maxCovers:4, shape:'sq', x:500, y:30,  w:78,  h:64,  section:'patio' },
  { id:'p2',  label:'P2',        maxCovers:4, shape:'sq', x:500, y:118, w:78,  h:64,  section:'patio' },
  { id:'p3',  label:'P3',        maxCovers:6, shape:'sq', x:500, y:206, w:90,  h:68,  section:'patio' },
];

// Seed with a couple of occupied tables for demo
function buildInitialTables() {
  return TABLES_CONFIG.map(t => {
    const base = { ...t, status:'available', session:null, reservation:null };
    if (t.id==='t2') return { ...base, status:'occupied', session:{ id:'ORD-DEMO1', items:[
      { uid:'d1', itemId:'m-soup',    name:'Soup of the day',  price:6.5,  qty:2, mods:[], notes:'', allergens:['gluten','milk'], course:1, fired:true, status:'sent', seat:'shared' },
      { uid:'d2', itemId:'m-salmon',  name:'Grilled salmon',   price:19.0, qty:2, mods:[], notes:'', allergens:['fish','milk'],   course:2, fired:true, status:'sent', seat:'shared' },
      { uid:'d3', itemId:'m-hwine-250',name:'House white 250ml',price:8.5, qty:1, mods:[], notes:'', allergens:['sulphites'],    course:0, fired:true, status:'sent', seat:'shared' },
    ], firedCourses:[0,1], sentAt:Date.now()-18*60000, server:'Sarah', covers:2, seatedAt:Date.now()-22*60000, note:'', orderNote:'' } };
    if (t.id==='t5') return { ...base, status:'occupied', session:{ id:'ORD-DEMO2', items:[
      { uid:'d4', itemId:'m-rib8',    name:'8oz Ribeye',       price:28.0, qty:1, mods:[{label:'Side: Chips',price:0},{label:'Sauce: Peppercorn',price:0}], notes:'', allergens:['milk'], course:2, fired:true, status:'sent', seat:'shared' },
      { uid:'d5', itemId:'m-sir6',    name:'6oz Sirloin',      price:22.0, qty:1, mods:[{label:'Side: Side salad',price:0},{label:'Cooking: Medium rare',price:0}], notes:'', allergens:['milk'], course:2, fired:true, status:'sent', seat:'shared' },
      { uid:'d6', itemId:'m-hrwine-175',name:'House red 175ml',price:6.5,  qty:2, mods:[], notes:'', allergens:['sulphites'], course:0, fired:true, status:'sent', seat:'shared' },
    ], firedCourses:[0,2], sentAt:Date.now()-35*60000, server:'Tom', covers:2, seatedAt:Date.now()-40*60000, note:'', orderNote:'' } };
    if (t.id==='t3') return { ...base, status:'reserved', reservation:{ name:'Johnson party', phone:'07700 900111', time:'7:30 PM', partySize:2 } };
    if (t.id==='p2') return { ...base, status:'reserved', reservation:{ name:'Chen table',   phone:'07700 900222', time:'8:00 PM', partySize:4 } };
    return base;
  });
}

// ─── Utility: recalc session totals ──────────────────────────────────────────
function calcSessionTotals(session) {
  if (!session) return null;
  const subtotal = session.items.reduce((s,i) => s + i.price * i.qty, 0);
  return { ...session, subtotal, total: subtotal * 1.125 };
}

// Collection slots for a staff-taken phone or counter order.
//
// This used to hard-code "now + 15 minutes" and ignore the venue's lead time
// entirely, so at a venue set to 45 minutes a member of staff read "18:15" off
// their screen and told the caller that, while the website quoted 18:45 or
// later for the same kitchen at the same moment. It also formatted labels on
// the DEVICE clock, which is wrong for any till not set to venue time.
//
// leadMin should already include the busy uplift where the caller can compute
// it (see kitchenLoadFromStore + prepMinutes).
export function getCollectionSlots(leadMin = 15, tz = undefined) {
  const lead = Math.max(0, Number(leadMin) || 0);
  const slots = [], now = new Date();
  const start = new Date(now.getTime() + lead * 60000);
  start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0);
  const opts = { hour: '2-digit', minute: '2-digit' };
  if (tz) opts.timeZone = tz;
  for (let i=0; i<12; i++) {
    const t = new Date(start.getTime() + i*15*60000);
    slots.push({ value:t.toISOString(), label:t.toLocaleTimeString('en-GB', opts), isASAP:i===0 });
  }
  return slots;
}

// ─── Store ────────────────────────────────────────────────────────────────────
// Restore back-office config from localStorage — ONLY in mock mode
// In real mode, data comes from Supabase (loaded in BackOfficeApp on mount)
const _isMockMode = import.meta.env.VITE_USE_MOCK === 'true';
const _savedBO = (() => {
  if (!_isMockMode) return {}; // real mode: always load from Supabase
  try { return JSON.parse(localStorage.getItem('rpos-bo-config')||'{}'); } catch { return {}; }
})();

// ── Duplicate product-name rule (v5.5.797) ───────────────────────────────────
// Within one location, live TOP-LEVEL products must have unique display names,
// compared case-insensitively on the trimmed name. Exempt: variants (parentId
// set — sizes legitimately repeat "Small"/"Large" across parents), spacers, and
// archived items. Returns the conflicting item, or null.
// The store menuItems list is already scoped to the active location.
// 15 Dec 2026: SUB ITEMS are in the rule too (lib/menuRules.js rule 12, findNameClash): products
// and sub items share one name space at a site. Two sub items called "Hot Chick Miso Mayo" made
// an option show the other one's picture, and nobody could tell them apart.
export const findDuplicateProductName = (items, name, excludeId = null) => findNameClash(items, name, { excludeId });

// ── Kitchen print routing: which production centre(s) does an item belong to? ──
// v5.5.974: these three were declared with `const` INSIDE sendToKitchen, but
// transferTable also calls getCentresForItem — from a different function scope, so it
// threw "getCentresForItem is not defined" every time. The throw landed in
// transferTable's `catch (err) { console.warn(...) }`, so transferring a table has
// never printed the transfer notice: the operator saw "Transferred to Table 12" and
// the kitchen was never told the food had moved. Lifted to module scope so both
// callers share one implementation.
// v5.8.63: the two further near-copies (addRoundToTab's bar-round router and
// routeKioskOrderPrints' channel router) have now been folded in. There is ONE
// implementation of the rule, and it lives in src/lib/productionRouting.js so node:test
// can pin it. Production centres are filtered by ORDER TYPE as well as category there.

// catId → parentId, for walking the category hierarchy. The map itself is built by the
// shared catParentMapOf (lib/productionRouting.js buildCatParentMap), the same one the
// Back Office Production centres screen uses, so the tree the till routes by and the tree
// the screen shows are one tree.
// 12 Oct 2026 (Preston, D7): the till's OWN tree, merged, the live store first. This used to
// read the 'rpos-config-snapshot' key whenever it held a menuCategories array, an empty one
// too, and only then the store. That key is written by Back Office alone, at push time, so on
// a browser that also runs Back Office it is whichever venue was pushed last. Now a parent
// known by either copy is used, and a snapshot of another venue is ignored
// (snapshotCategoriesFor). No network (Peter: local first, towards offline, not away from it).
// The venue is tabVenue(): on a till that is its paired venue, exactly as before; in a Back
// Office tab it is the venue THIS tab resolved, never the key every tab shares (27 Sep 2026).
const buildCatParentMap = () => {
  let fromStore = {};
  try { fromStore = catParentMapOf(useStore.getState().menuCategories || []); } catch { fromStore = {}; }
  let fromSnapshot = {};
  try {
    const snap = JSON.parse(localStorage.getItem('rpos-config-snapshot') || 'null');
    fromSnapshot = catParentMapOf(snapshotCategoriesFor(snap, tabVenue()));
  } catch { fromSnapshot = {}; }
  return mergeCatParentMaps(fromStore, fromSnapshot);
};

// The word before ' · Name' on a walk in kitchen ticket and KDS card. Every key
// capitalises as itself ('Takeaway · Sam'); drive thru (16 Sep 2026) would read
// 'Drive-thru', so it alone is mapped. The KDS legacy label reader
// (src/lib/kds/kdsTicket.js parseLegacyTicket) must accept what this returns.
const walkInTypeLabel = (t) => t === 'drive-thru' ? 'Drive thru' : `${t.charAt(0).toUpperCase()}${t.slice(1)}`;

// The whole routing decision is resolveCentresForItem, imported from
// src/lib/productionRouting.js: category ticks AND order type ticks, both read from
// print_routing.routing[centreId]. It returns { centreIds, byCategory, usedTypeFallback,
// typeKey }, and it is RENAMED from this file's old getCentresForItem on purpose, because
// it returns an object now, not an array: any call site the v5.8.63 fold missed becomes
// an eslint no-undef error instead of silently iterating an object, which is the
// v5.5.974 failure mode described above.
//
// The context it needs is built ONCE PER SEND by makeRoutingCtx, never per line.
// buildCatParentMap JSON.parses the whole pushed config snapshot out of localStorage
// (menuItems, menuCategories and menus, commonly a few hundred KB), so building it
// per item made a 150 line catering or HubRise order parse that blob 150 times,
// synchronously, on the one path that must not stall a Sunmi.
// orderType is 'dine-in' | 'takeaway' | 'collection' | 'delivery'; null or unknown
// matches every centre, so the rule is never narrower than before.
const makeRoutingCtx = (orderType) => ({
  menuItems: useStore.getState().menuItems || [],
  catParents: buildCatParentMap(),
  orderType,
});

// v5.8.66: the POS name on a KDS ticket is this paired device's own name ("Till 2").
// Only the till paths use it. routeKioskOrderPrints runs on the MASTER till for kiosk,
// online and delivery app orders, so those tickets name their channel instead.
const thisDeviceName = () => {
  try { return JSON.parse(localStorage.getItem('rpos-device') || 'null')?.name || null; }
  catch { return null; }
};

// ── Tax context (v5.7.33, delivery only — no consumer computes with it yet) ──
// Packages everything lib/taxEngine.js needs into one object:
//   profilesById          — DB tax profiles (normalised) MERGED with the
//                           per-legacy-rate adapter profiles from
//                           lib/taxAdapter.js buildLegacyProfiles(taxRates)
//   itemProfileIds        — itemId -> tax_profile_id (menuItems[].taxProfileId)
//   categoryProfileIds    — categoryId -> tax_profile_id (menuCategories[].taxProfileId)
//   defaultProfileId /    — locations.default_tax_profile_id (both spellings so
//   venueDefaultProfileId   the object spreads straight into makeCascadeResolver)
//   legacyRateToProfileId — tax_rates.id -> adapter profile id
//   legacyDefaultProfileId— adapter profile id of the is_default legacy rate
//   taxRates              — the legacy rows themselves, untouched
// The future cutover is: const ctx = useStore.getState().getTaxContext();
// computeTax({ ..., profilesById: ctx.profilesById,
//              resolveProfileId: makeCascadeResolver(ctx) }).
// Memoised on the identity of its five input slices, so calling it on every
// render is free until one of them actually changes.
let _taxCtxCache = null;
function _buildTaxContext(s) {
  const { taxProfiles, menuItems, menuCategories, venueDefaultTaxProfileId, taxRates } = s;
  const c = _taxCtxCache;
  if (c
      && c.taxProfiles === taxProfiles
      && c.menuItems === menuItems
      && c.menuCategories === menuCategories
      && c.venueDefaultTaxProfileId === venueDefaultTaxProfileId
      && c.taxRates === taxRates) {
    return c.ctx;
  }
  const { profilesById: legacyProfiles, legacyRateToProfileId, legacyDefaultProfileId } =
    buildLegacyProfiles(taxRates || []);
  // DB profiles are keyed by their real uuid; adapter profiles by 'legacy:<rateId>' —
  // the namespaces can never collide. Inactive DB profiles resolve nothing,
  // exactly like inactive legacy rates in the adapter.
  const profilesById = { ...legacyProfiles };
  for (const p of (taxProfiles || [])) {
    if (p && p.id && p.active !== false) profilesById[p.id] = p;
  }
  const itemProfileIds = {};
  for (const i of (menuItems || [])) {
    const pid = i?.taxProfileId ?? i?.tax_profile_id ?? null;
    if (pid && i.id != null) itemProfileIds[i.id] = pid;
  }
  const categoryProfileIds = {};
  for (const cat of (menuCategories || [])) {
    const pid = cat?.taxProfileId ?? cat?.tax_profile_id ?? null;
    if (pid && cat.id != null) categoryProfileIds[cat.id] = pid;
  }
  const defaultProfileId = venueDefaultTaxProfileId || null;
  const ctx = {
    profilesById,
    itemProfileIds,
    categoryProfileIds,
    defaultProfileId,
    venueDefaultProfileId: defaultProfileId,
    legacyRateToProfileId,
    legacyDefaultProfileId,
    taxRates: taxRates || [],
  };
  _taxCtxCache = { taxProfiles, menuItems, menuCategories, venueDefaultTaxProfileId, taxRates, ctx };
  return ctx;
}

// 23 Sep 2026: SHARED / GLOBAL EDITS FOLLOW TO EVERY VENUE, without a storm.
// updateMenuItem fires on every keystroke and drag. Propagation is (1) skipped
// unless a field that actually follows changed, (2) coalesced per product with a
// trailing 750 ms wait, (3) single-flight: one run per product at a time, and a
// dirty flag re-runs once with the LATEST row when it ends, so an older value
// can never land last. Same for modifier groups.
// 27 Sep 2026 (Peter: "I archived choc babychino but its still on the menu board"): only an edit
// the database ACCEPTED is copied, and the copy is made from the product as the database holds
// it when the copy runs, never from this tab's memory (lib/scopedPropagation.js). It used to be
// scheduled whatever became of the save, and to copy this tab's row: an edit refused as "changed
// in another window", or a window loaded before another window's archive, still reached every
// venue (Global carries archived).
const _snake = (k) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const _scopedPropagator = createScopedPropagator({
  readRow: async (id) => {
    if (isMock || !supabase) return { row: null, error: null };
    const loc = tabVenue() || await getLocationId().catch(() => null);
    if (!loc || loc === 'loc-demo') return { row: null, error: new Error('Shared product edit: no venue to read the product from') };
    const { data, error } = await supabase.from('menu_items').select('*').eq('id', id).eq('location_id', loc).maybeSingle();
    return { row: data || null, error: error || null };
  },
  propagate: (row, keys) => propagateScopedEdit(row, keys),
  onResult: (latest, r) => {
    const name = latest.menu_name || latest.menuName || latest.name;
    if (r && Array.isArray(r.failed) && r.failed.length) {
      reportSave('shared product edit', new Error(`${name}: not updated at ${r.failed.map((f) => f.venue).join(', ')} (${r.failed[0].error})`));
    } else if (r && r.ok === false) reportSave('shared product edit', r.error);
    if (r && Array.isArray(r.unmapped) && r.unmapped.length) {
      // Words, not uuids: "Location 2: tax rate 'VAT 20%'" so the operator knows what to create there.
      const words = r.unmapped.slice(0, 4).map((u) => u.replace('|', ': ')).join('; ');
      useStore.getState().showToast?.(`${name}: no equivalent at ${words}${r.unmapped.length > 4 ? '…' : ''}`, 'info');
    }
    // One name, one item at a site (lib/menuRules.js shareCopyNameCheck): a copy that kept its name.
    if (r && Array.isArray(r.nameTaken) && r.nameTaken.length) useStore.getState().showToast?.(shareNameTakenSummary(r.nameTaken), 'warning', 9000);
  },
  onError: (e) => reportSave('shared product edit', e),
});
// Call ONLY once the product's save has landed (savedForPropagation). getRow is this tab's copy,
// used here only to decide whether anything follows at all; savedRow is what the save returned
// (used only when the page closes before the copy runs).
function scheduleScopedPropagation(getRow, id, patchKeys, savedRow = null) {
  const row = getRow(id);
  if (!row) return;
  // 17 Oct 2026 (Multi site menu, design 1.8): a product the Multi site menu manages at this venue is
  // never fanned out by the sharing engine; head office publishes it to every site. Empty for every
  // company that is not switched on (lib/msm/msmManaged.js), so nothing changes for them.
  if (isMsmManaged(id)) return;
  const scope = row.scope || 'local';
  if (scope === 'local') return;
  if (!isMasterRow(row)) return;   // a copy never propagates; the master does (its master_id is its own id after a share)
  const owner = row.parentId ? (getRow(row.parentId) || row) : row;   // a size takes Lock pricing from its product
  const follows = new Set(propagatedFields(scope, { lockPricing: !!(owner.lockPricing ?? owner.lock_pricing) }));
  if (patchKeys && patchKeys.length && !patchKeys.some((k) => follows.has(_snake(k)) || follows.has(k))) return;
  // The changed keys are remembered across the wait, so a name only edit does not re-copy
  // every modifier group to every venue.
  _scopedPropagator.schedule(id, patchKeys, savedRow);
}
// 17 Oct 2026 (Multi site menu round 2, design 3.2): the Menu Manager lock lives in the store, so
// every screen respects it (Menu Manager, the menu visualiser, the canvas menu, the AI tools, bulk
// VAT). A field head office owns on a product or option group the Multi site menu manages at this venue
// is not saved here (the next publish would replace it), and the person is told why, once. Empty
// lists (every company not switched on, or a failed read) lock nothing, so nothing changes for them.
let _msmLockToastAt = 0;
function msmLockToast(words) {
  if (!words) return;
  const now = Date.now();
  if (now - _msmLockToastAt < 2500) return;     // a bulk action says it once
  _msmLockToastAt = now;
  try { useStore.getState().showToast?.(words, 'info'); } catch { /* a toast never breaks a save */ }
}
function msmItemPatch(id, patch, cur) {
  if (!isMsmManaged(id)) return patch;
  const st = msmManagedState();
  const r = lockedItemPatch(patch, cur, st.kept.get(id) || []);
  if (r.dropped.length) msmLockToast(droppedWords(cur?.menuName || cur?.name, r.dropped));
  return r.patch;
}
function msmGroupPatch(id, patch, cur) {
  if (!isMsmManagedGroup(id)) return patch;
  const st = msmManagedState();
  const r = lockedGroupPatch(patch, cur, st.groupKept.get(id) || [], st.groupOptions.get(id) || []);
  if (r.dropped.length) msmLockToast(droppedWords(`"${cur?.name || 'This option group'}"`, r.dropped));
  return r.patch;
}
const _groupTimers = new Map();
const _groupBusy = new Map();    // groupId → { dirty, latest }
function scheduleGroupPropagation(group) {
  if (!group?.id) return;
  // 17 Oct 2026 (Multi site menu round 2, design 1.10): an option group the Multi site menu manages at
  // this venue is never fanned out by the sharing engine; head office publishes it. The engine also
  // skips managed groups at the OTHER venues itself (db.js, the target side gate). Empty for every
  // company that is not switched on, so nothing changes for them.
  if (isMsmManagedGroup(group.id)) return;
  clearTimeout(_groupTimers.get(group.id));
  _groupTimers.set(group.id, setTimeout(async () => {
    _groupTimers.delete(group.id);
    const busy = _groupBusy.get(group.id);
    if (busy) { busy.dirty = true; busy.latest = group; return; }
    const state = { dirty: false, latest: group };
    _groupBusy.set(group.id, state);
    try {
      do {
        state.dirty = false;
        const r = await propagateModifierGroupEdit(state.latest);
        if (r && r.ok === false) reportSave('shared modifier group', r.error);
        if (r && Array.isArray(r.nameTaken) && r.nameTaken.length) useStore.getState().showToast?.(shareNameTakenSummary(r.nameTaken), 'warning', 9000);
      } while (state.dirty);
    } catch (e) { reportSave('shared modifier group', e); }
    finally { _groupBusy.delete(group.id); }
  }, 750));
}
// Leaving the page inside the 750 ms window must not lose the edit: fire now.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    // 27 Sep 2026: from the row each save returned (what the database accepted), never this tab's copy.
    _scopedPropagator.flush((row, keys) => { propagateScopedEdit(row, keys).catch(() => {}); });
    for (const [, t] of _groupTimers) clearTimeout(t);
    _groupTimers.clear();
  });
}

// The venue a new session belongs to: the boot venue, else the active one (lib/localSessions.js rule 2).
const venueTag = () => { try { return useStore.getState().bootLocationId || getActiveLocationSync() || null; } catch { return getActiveLocationSync() || null; } };

export const useStore = create((set, get) => ({
  // Tables Ready — walk-in waitlist / live table-queue (slice in ./waitlistSlice.js).
  ...waitlistSlice(set, get),

  // Table Bookings — diary/optimiser/rules (slice in ./bookingsSlice.js).
  ...bookingsSlice(set, get),

  // ── Location integrity (v5.5.238) ─────────
  // Stamps which location the in-memory data belongs to. SyncBridge sets this
  // after loading data. If a subsequent boot detects a mismatch, it purges
  // stale data BEFORE loading fresh — preventing cross-location bleed.
  _dataLocationId: null,
  // 12 Oct 2026 (Preston): the venue whose category read SUCCEEDED at boot and found NONE.
  // SyncBridge sets it from the read it already makes. lib/channelRouteGate.js venueHoldsMenu
  // reads it, so a brand new venue with no categories is not made to wait for a menu that
  // will never come, and a boot whose category read failed is not taken for "no categories".
  // It is NOT set for a read that found rows (review, same day): those rows reach the store
  // later in the boot, and until they do this till does not hold its menu.
  _catsReadLocationId: null,

  // ── Auth ──────────────────────────────────
  staff: null,
  staffMembers: isMock ? STAFF_SEED : [],
  addStaffMember:    s    => set(st => ({ staffMembers: [...st.staffMembers, { ...s, id: s.id || `s-${Date.now()}` }] })),
  updateStaffMember: (id,patch) => set(st => ({ staffMembers: st.staffMembers.map(s => s.id===id ? {...s,...patch} : s) })),
  removeStaffMember: id  => set(st => ({ staffMembers: st.staffMembers.filter(s => s.id!==id) })),
  // v5.5.734: per-operator counter checkout on a shared till. When the operator changes, the
  // outgoing person's in-progress COUNTER order (walkInOrder + its context) is PARKED under their
  // staff id, and the incoming person gets THEIR parked order back — or a clean, empty checkout.
  // So one user can add items and walk away without sending/paying, another can sign in and ring up
  // their own sale, and the first user's order is waiting for them when they sign back in. Table
  // orders are NOT touched — those live on the table (tables[].session). Pure logic + tests in
  // lib/cartHold.js. Holds are in-memory (like walkInOrder itself — ephemeral until sent/paid).
  heldOrders: {},   // { [staffId]: { walkInOrder, customer, orderType, pendingLoyaltyReward, deliveryQuote, parkedAt } }

  login: (newStaff) => {
    if (_autoSignoutTimer) { clearTimeout(_autoSignoutTimer); _autoSignoutTimer = null; }   // cancel a stale pay/send sign-out
    const { patch, restored } = operatorSwitchPatch(get(), newStaff, Date.now());
    set(patch);
    if (restored && restored.count) {
      get().showToast?.(`Your held order is back — ${restored.count} item${restored.count === 1 ? '' : 's'}`, 'info');
    }
    // Offer to start their shift, if the venue asked for it and they are not
    // already clocked in. Fire-and-forget: signing in must never wait on, or be
    // blocked by, the clock.
    get().maybeOfferShiftStart?.(newStaff);
  },

  // ── Shift start on first till sign-in of the day ──────────────────────────
  // Asked once per operator per day, per device. Training mode never clocks
  // anybody in — it commits nothing, by invariant.
  shiftStartPrompt: null,
  clearShiftStartPrompt: () => set({ shiftStartPrompt: null }),
  maybeOfferShiftStart: async (member) => {
    try {
      if (!member?.pin || isTrainingMode()) return;
      const locationId = getActiveLocationSync();
      if (!locationId || locationId === 'loc-demo') return;
      // Once a day per operator: a sign-out and back in mid-shift must not
      // re-ask, and neither should a second till.
      const today = new Date().toISOString().slice(0, 10);
      const key = `rpos-shift-offer-${member.id}-${today}`;
      try { if (localStorage.getItem(key)) return; } catch { /* private mode */ }

      const st = await clockStatusForPos({ locationId, pin: member.pin });
      if (!st?.posLoginClockIn) return;          // venue has not switched it on
      if (st.state === 'in' || st.state === 'break') return;  // already on shift
      try { localStorage.setItem(key, '1'); } catch { /* noop */ }
      // Only prompt if this operator is still the one signed in.
      if (String(get().staff?.id) !== String(member.id)) return;
      set({ shiftStartPrompt: { id: member.id, name: member.name, pin: member.pin, locationId } });
    } catch { /* the clock is never allowed to break signing in */ }
  },

  logout: () => {
    if (_autoSignoutTimer) { clearTimeout(_autoSignoutTimer); _autoSignoutTimer = null; }
    set(logoutPatch(get(), Date.now()));
  },

  // v5.5.731: per-device auto sign-out policy (deviceConfig.signout). trigger 'pay' = a check was
  // cashed off; 'send' = an order went to the kitchen. Short delay so the confirmation shows first.
  // The idle-timeout trigger lives in the <AutoSignout> component (needs DOM activity listeners).
  maybeAutoSignout: (trigger) => {
    const { deviceConfig, staff } = get();
    const so = deviceConfig?.signout;
    if (!staff || !so) return;
    if ((trigger === 'pay' && so.onPay) || (trigger === 'send' && so.onSend)) {
      const who = staff.name?.split(' ')[0] || '';
      const sid = staff.id;   // v5.5.734: only sign out if it's STILL this operator — a card-swap in
      if (_autoSignoutTimer) clearTimeout(_autoSignoutTimer);   // the 1.4s window must not sign the NEW
      _autoSignoutTimer = setTimeout(() => {                    // operator out; and a new pay/send supersedes.
        _autoSignoutTimer = null;
        const now = get().staff;
        if (now && String(now.id) === String(sid)) { get().logout(); get().showToast?.(`Signed out ${who}`.trim(), 'info'); }
      }, 1400);
    }
  },

  // v5.5.983: sign out after a successful cash-up. Separate from maybeAutoSignout because that one
  // is gated on the per-device signout policy (onPay / onSend) and cashing up should always end the
  // operator's session — the drawer is counted and closed, there is nothing left for them to do.
  //
  // The delay is the whole reason this is not a bare logout() at the call site. Logging out swaps
  // the tree to PINScreen, which renders no Toast, so an immediate logout destroys the message
  // cashOutDrawer just set — and that message is the variance figure, or the warning that the
  // variance was NOT written to the cash ledger. Toasts clear themselves at 2800ms (showToast), so
  // this waits longer than that and the operator always sees the number before the screen changes.
  //
  // Same two guards as maybeAutoSignout: cancel any pending timer, and only sign out if the SAME
  // operator is still signed in, so a card-swap during the wait cannot sign the new person out.
  signOutAfterCashUp: () => {
    const { staff } = get();
    if (!staff) return;
    const who = staff.name?.split(' ')[0] || '';
    const sid = staff.id;
    if (_autoSignoutTimer) clearTimeout(_autoSignoutTimer);
    _autoSignoutTimer = setTimeout(() => {
      _autoSignoutTimer = null;
      const now = get().staff;
      if (now && String(now.id) === String(sid)) {
        get().logout();
        get().showToast?.(`Drawer closed. Signed out ${who}`.trim(), 'info');
      }
    }, 3200);
  },

  // v5.5.731: a re-entrant guard that stops the idle auto-sign-out from firing mid-transaction.
  // Any open payment surface (CheckoutModal, CardTerminal collect) holds this while mounted, so a
  // customer taking >15s to tap the reader — which is NOT POS DOM activity — can never sign the
  // operator out and orphan the charge. The idle timer re-arms instead of logging out while held.
  _signoutBlock: 0,
  blockSignout: () => set(s => ({ _signoutBlock: (s._signoutBlock || 0) + 1 })),
  unblockSignout: () => set(s => ({ _signoutBlock: Math.max(0, (s._signoutBlock || 0) - 1) })),

  // ── Navigation ────────────────────────────
  surface: (() => {
    // v5.7.35: an explicit ?mode=kds in the URL is operator INTENT and pins the
    // KDS surface — before this, the link fell through to the POS app and the
    // profile defaultSurface snapped it to 'pos' at boot, so the KDS link
    // "loaded the POS" on any POS-paired browser. The pin also suppresses the
    // boot defaultSurface snap (see setDeviceConfig).
    if (URL_SURFACE_PIN) return URL_SURFACE_PIN;
    // Apply defaultSurface from device config on startup
    try {
      const dc = JSON.parse(localStorage.getItem('rpos-device-config') || 'null');
      if (dc?.defaultSurface) return dc.defaultSurface;
    } catch {}
    return 'tables';
  })(),
  setSurface: s => set({ surface:s }),

  // ── Back Office config push workflow ────────────────────────────────────────
  // pendingBOChanges: count of BO changes not yet pushed to POS
  // configVersion: incremented on each push — POS compares this to know if it's stale
  // Print routing config — read from localStorage, updated via Push to POS
  printRouting: (() => {
    try { return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres:[], routing:{} }; }
    catch { return { centres:[], routing:{} }; }
  })(),

  // configUpdateAvailable: true on POS when a push has been received but not applied
  // configUpdateSnapshot: the incoming config snapshot waiting to be applied
  pendingBOChanges: 0,
  configVersion: 0,
  configUpdateAvailable: false,
  configUpdateSnapshot: null,
  markBOChange: () => set(s => ({ pendingBOChanges: s.pendingBOChanges + 1 })),
  // 27 Sep 2026, the Items "Apply to all" tax (lib/bulkTax.js). Peter: "I have re applied Tax to
  // all products but thats wrong please chase". Each assignment writes ONLY that product's tax
  // rate, through the compare and set writer every Back Office edit uses (menuWriters.items),
  // checked against the rate the plan started from (`expect`): a row given another rate somewhere
  // else since this page read it is refused, left as the database has it and shown so. No size
  // cascade here (the plan sends each size itself, after its product: runBulkTax), every save is
  // awaited and counted, and the screen changes only for rows that saved. A Shared or Global
  // master that saved sends the rate on to its copies (tax_rate_id follows the master).
  applyBulkTaxRates: async ({ assign, onProgress, shouldStop, ownRateIds = [] } = {}) => {
    await whenMenuLoadIdle();
    let landed = 0;
    const saveOne = bulkTaxSaver({
      getRow: (id) => (get().menuItems || []).find(i => i.id === id),
      // 27 Sep 2026: checked against the row as the plan saw it (opened = a.item: its updated_at
      // is the token, its rate the base), never this page's newer copy (lib/bulkTax.js).
      edit: (id, patch, prev, next, opened) => menuWriters.items.edit(id, patch, prev, next, { quiet: true, opened }),
      onSaved: (a, r) => {
        landed += 1;
        set(s => ({ menuItems: s.menuItems.map(i => (i.id === a.id ? { ...i, taxRateId: a.taxRateId, tax_rate_id: a.taxRateId } : i)) }));
        if (savedForPropagation(r)) scheduleScopedPropagation((iid) => useStore.getState().menuItems.find(i => i.id === iid), a.id, ['taxRateId'], r.row || null);
      },
    });
    // 17 Oct 2026 (Multi site menu round 2, design 3.2): a product head office manages keeps the
    // VAT the Multi site menu gives it (unless this site keeps its own), and is counted as not saved.
    const save = (a) => ((isMsmManaged(a.id) && !(msmManagedState().kept.get(a.id) || []).includes('tax_rate_id'))
      ? Promise.resolve({ error: new Error(activeTaxText('its VAT is set by head office in the Multi site menu', { mid: true })) })
      : saveOne(a));
    const result = await runBulkTax({ assign, onProgress, shouldStop, ownRateIds, save });
    if (landed) get().markBOChange();
    return result;
  },
  clearBOChanges: () => set({ pendingBOChanges: 0 }),
  setConfigUpdate: (snapshot) => {
    // v5.9.4 table plan: remember when THIS machine first saw this push (a counter, never a
    // clock). Every later apply of the same push (boot cache, banner, refetch) is judged by it,
    // so an old push never counts as newer than a plan read made after it arrived.
    try { pushSeqFor(snapshot?.locationId || getActiveLocationSync() || null, snapshot?.version); } catch { /* best effort */ }
    set({ configUpdateAvailable: true, configUpdateSnapshot: snapshot });
  },
  applyConfigUpdate: () => {
    const snap = useStore.getState().configUpdateSnapshot;
    if (!snap) return;

    // v5.5.893: keep the boot cache fresh on EVERY apply (boot fetch, live config push) so the
    // next boot paints the newest menu instantly and an offline boot still has one. Offline-
    // fallback caching is the sanctioned localStorage exception. Best-effort; keyed by location
    // so the SyncBridge cache-apply honours the cross-location purge guard.
    try {
      const locId = getActiveLocationSync();
      if (locId && locId !== 'loc-demo') {
        localStorage.setItem('rpos-config-cache', JSON.stringify({ locationId: locId, snapshot: snap, at: Date.now() }));
      }
    } catch { /* cache is best-effort */ }

    // Tables: merge the snapshot's DEFINITIONS into the live tables (lib/tablePlan.js).
    // v5.9.4 (Peter 18 Sep: "rename, delete them etc, on refresh they come back and names go
    // back"): this used to overwrite every label/layout with the snapshot's copy and re-add every
    // snapshot table the store lacked. The latest push is usually OLDER than the plan (a rename or
    // delete in Back Office writes floor_tables and is often never pushed), and SyncBridge applies
    // it at every boot (cache, then fetch) and the banner applies it again, so a deleted table
    // walked back in and a new name went back. Now (applyPushTables): a copy wins only if it is
    // newer by the database clock (srvAt), or, unstamped, if this machine saw the push after its
    // last plan read; an old-code push (no stamps) can rename or add nothing a plan read has
    // decided; the push's tombstones remove; a table holding an open order is never dropped.
    // No device clock is compared anywhere. Sessions are never touched here.
    // v5.5.2: preserve table.locationId on every merge path (snapshot row, else snap.locationId).
    let updatedTables = useStore.getState().tables;
    {
      const planLoc = snap.locationId || getActiveLocationSync() || null;
      if (planLoc && (Array.isArray(snap.tables) || snap.tableTombstones)) {
        const state = loadPlanState(planLoc);
        const pushSeq = pushSeqFor(planLoc, snap.version);
        const r = applyPushTables(updatedTables, snap, { tombs: state.tombs, plan: state.plan, pushSeq, cleared: state.cleared, isClosed: isSessionClosed });
        savePlanState(planLoc, { tombs: r.tombs });
        updatedTables = r.tables;
      } else if (!planLoc && Array.isArray(snap.tables) && !updatedTables.length) {
        // No location at all (should not happen on a paired till): the pre-existing behaviour
        // for an empty store, add the snapshot's tables.
        updatedTables = applyPushTables([], snap, {}).tables;
      }
    }

    // v5.5.833: every ARRAY slice below is guarded on `?.length`, NEVER on plain
    // truthiness. An empty array is TRUTHY in JavaScript, so a partial or empty
    // snapshot carrying e.g. `modifierGroupDefs: []` used to full-replace good data
    // with nothing — that is the "modifier groups disappear on refresh" bug. Same
    // trap applied to menuItems / menus / menuCategories / discounts / instructions.
    // An absent-or-empty slice must be a NO-OP: keep what the store already has.
    // Do NOT "simplify" these back to `snap.x ? ... : {}`.
    // printRouting is an OBJECT (`{ centres, routing }`), so it gets the equivalent
    // non-empty-object guard — `{}` is truthy too and would wipe the routing table.
    const hasEntries = (o) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0;

    // 27 Sep 2026 (Peter: "every products tax rate has been removed ... please chase"): only THIS
    // venue's tax rates, discount presets, auto discount rules and packages are taken from a push
    // (lib/venueTaxRates.js, lib/boVenueBoot.js). Every Leeds push since 26 Sep 06:47 carried Train
    // Station's rates and presets and Provo's rules and packages (another organisation), and the
    // Leeds tills booked Leeds VAT against Train Station's rate. A push for another venue gives
    // nothing; a row tagged for another venue is dropped; an untagged row (Back Office code older
    // than this) only while the till holds none of its own (get().taxRates and the rest).
    // (tabVenue: in Back Office the venue THIS tab resolved, never one another tab switched to.)
    const pushVenue = tabVenue() || snap.locationId || null;
    const snapTaxRates = ratesFromSnapshot(snap, pushVenue, get().taxRates);
    const snapPresets = venueRowsFromSnapshot(snap.discountPresets, snap, pushVenue, get().discountPresets);
    const snapRules = venueRowsFromSnapshot(snap.discountRules, snap, pushVenue, get().discountRules);
    const snapPackages = venueRowsOnly(snap.packages, pushVenue);
    // Tax profiles carry no venue on each row: a push labelled for ANOTHER venue gives none.
    const snapIsHere = !snap.locationId || !pushVenue || String(snap.locationId) === String(pushVenue);

    // Sections (lib/sectionPlan.js, 18 Sep 2026): the venue's SAVED list (public.sections, this
    // device's copy of the last read) wins over the pushed one; the pushed list applies only when
    // the venue has none saved, and an absent or EMPTY pushed list is a no-op (it used to replace
    // on `[]`, which is truthy). A push is followed by a fresh read (TablePlanSync), which brings
    // the newest saved list in.
    const secLoc = snap.locationId || getActiveLocationSync() || null;
    const savedSecs = loadSavedSections(secLoc);
    const nextSecs = pickPushedSections({ pushed: snap.locationSections, saved: savedSecs, current: useStore.getState().locationSections });
    const sectionsPatch = nextSecs === useStore.getState().locationSections ? {} : {
      locationSections: nextSecs,
      ...(secLoc ? { _sectionsLocationId: secLoc } : {}),
    };

    // 27 Sep 2026 (Peter: "I archived choc babychino but its still on the menu board"): in Back
    // Office the menu on screen is the DATABASE's (loadVenueMenu), and the last push is older
    // than it. SyncBridge applies that push at every boot, and when it landed after the fresh
    // read it put the old menu, and another venue's tax rates, back on screen. Once a fresh
    // read of this venue has been shown, a push snapshot leaves the menu slices alone here.
    // The tills are unchanged: they run from the push.
    const boMenuFromDb = isBackOfficeMode() && !!useStore.getState().menuReadLocationId
      && useStore.getState().menuReadLocationId === (snap.locationId || getActiveLocationSync() || null);
    // 27 Sep 2026: the product fields with no database column (variantLabel, the pizza fields:
    // lib/menuItemWrite.js ITEM_EXTRA_KEYS) live only in pushes. The menu on screen keeps its
    // database rows, but takes those fields from the push where a row lacks them, so the next
    // Push to POS still sends them (it copies them from this window's rows).
    const boExtras = boMenuFromDb && snap.menuItems?.length ? withItemExtras(useStore.getState().menuItems, snap.menuItems) : null;
    const menuSlices = boMenuFromDb ? (boExtras && boExtras !== useStore.getState().menuItems ? { menuItems: boExtras } : {}) : {
      // Menu items — full replace with pushed version
      ...(snap.menuItems?.length ? { menuItems: snap.menuItems } : {}),
      // Menus list
      // v5.7.11: same camelCase normalisation as SyncBridge's DB read — push
      // snapshots carry raw snake rows and MenuManager reads isDefault/isActive.
      // v5.7.17: the shared normaliser in lib/rowMapping.js is the one copy.
      ...(snap.menus?.length ? { menus: snap.menus.map(normaliseMenuRow) } : {}),
      // Menu categories — full replace
      // v5.7.33: normalise tax_profile_id → taxProfileId on apply (push snapshots
      // may carry raw snake rows; camel wins when both are present). Delivery
      // only — nothing computes with the assignment yet.
      ...(snap.menuCategories?.length ? { menuCategories: snap.menuCategories.map(c => ({
        ...c,
        taxProfileId: c.taxProfileId ?? c.tax_profile_id ?? null,
        image: c.image ?? null,   // v5.8.65: category photo rides the push (display only on tills)
      })) } : {}),
      // Tax rates: full replace, with this venue's own rates only (snapTaxRates above).
      ...(snapTaxRates.length ? { taxRates: snapTaxRates } : {}),
      // v5.7.33: tax profiles ride the push (same non-empty no-clear guard —
      // a partial snapshot must never wipe a till's profiles). Normalised via
      // the one shared assembler so raw-ish rows and store-shaped rows both land
      // in the store shape. venueDefaultTaxProfileId only applies when SET —
      // absent/null is a no-op, never a clear.
      ...(snapIsHere && snap.taxProfiles?.length ? { taxProfiles: assembleTaxProfiles(snap.taxProfiles, null) } : {}),
      ...(snapIsHere && 'venueDefaultTaxProfileId' in snap ? { venueDefaultTaxProfileId: snap.venueDefaultTaxProfileId ?? null } : {}),
      // Modifier groups: full replace
      ...(snap.modifierGroupDefs?.length ? { modifierGroupDefs: snap.modifierGroupDefs } : {}),
    };
    // 27 Sep 2026: the instruction groups this tab received, the base Push to POS merges from.
    if (snap.instructionGroupDefs?.length) setInstructionGroupsBase(snap.instructionGroupDefs);

    set({
      tables: updatedTables,
      ...sectionsPatch,
      ...menuSlices,
      // Discount presets + rules: full replace, with this venue's own only (snapPresets above).
      ...(snapPresets ? { discountPresets: snapPresets } : {}),
      ...(snapRules ? { discountRules: snapRules } : {}),
      // Instruction groups: full replace (modifier groups are in menuSlices above)
      ...(snap.instructionGroupDefs?.length ? { instructionGroupDefs: snap.instructionGroupDefs } : {}),

      // Print routing config from back office
      ...(hasEntries(snap.printRouting) ? { printRouting: snap.printRouting } : {}),

      // v5.5.799: takeaway customer-details level rides the push so tills pick
      // up a Location settings change without a reboot (boot path: SyncBridge).
      ...(snap.takeawayCustomerDetails ? { takeawayCustomerDetails: snap.takeawayCustomerDetails } : {}),

      // v5.5.962: quick screen rides the push. quickScreenIds was in every snapshot
      // since day one but this merge silently dropped it — tills only ever picked
      // pins up on reboot. Same non-empty guard as menus: a push can never CLEAR a
      // till's quick screen, only replace it.
      ...(snap.quickScreenIds?.length ? { quickScreenIds: snap.quickScreenIds } : {}),
      ...(['manual','auto','hybrid'].includes(snap.quickScreenMode) ? { quickScreenMode: snap.quickScreenMode } : {}),
      ...(hasEntries(snap.quickScreenAuto?.lists) ? { quickScreenAuto: snap.quickScreenAuto } : {}),

      // v5.6.25 Table Bookings — packages + rules ride the push (same non-empty
      // guards: a push can never CLEAR a till's packages, only replace them).
      // 27 Sep 2026: only this venue's packages (snapPackages above); Leeds pushed Provo's.
      ...(snapPackages.length ? { packages: snapPackages } : {}),
      ...(hasEntries(snap.bookingRules) ? { bookingRules: snap.bookingRules } : {}),

      configVersion: snap.version,
      configUpdateAvailable: false,
      configUpdateSnapshot: null,
    });
    // Persist print routing to localStorage so it survives reload
    // v5.5.833: same non-empty-object guard as the store write above — otherwise an
    // empty `{}` would be cached to localStorage and re-hydrated as empty on next boot.
    if (hasEntries(snap.printRouting)) {
      try { localStorage.setItem('rpos-print-routing', JSON.stringify(snap.printRouting)); } catch {}
    }
    // Sync printers registry to this device so FOH and print service can read them
    if (snap.printers?.length) {
      try { localStorage.setItem('rpos-printers', JSON.stringify(snap.printers)); } catch {}
      try { window.dispatchEvent(new Event('rpos-printers-updated')); } catch {}
    }
    try { sessionStorage.setItem('rpos-config-version', String(snap.version)); } catch {}
  },
  // The built in defaults (lib/sectionPlan.js DEFAULT_SECTIONS) until the venue's saved list is
  // read. 18 Sep 2026: Back Office section edits are SAVED straight away (FloorPlanBuilder, whole list
  // to public.sections); these setters only change the screen.
  locationSections: defaultSections(),
  _sectionsLocationId: null,          // the venue locationSections belongs to (null = not known)
  _sectionsBase: null,                // { loc, sig }: the saved list this tab last read or wrote
  // Apply a read of public.sections for `loc` (rows, or null when the read failed). A failed or
  // empty read never replaces a saved list this device already has; a venue with nothing saved
  // keeps what it shows (or gets the defaults when the store belongs to another venue).
  applySavedSections: (loc, rows) => {
    if (!loc || loc === 'loc-demo') return;
    const st = useStore.getState();
    const r = resolveSections({ loc, read: rows, current: st.locationSections, currentLoc: st._sectionsLocationId, cached: loadSavedSections(loc) });
    if (Array.isArray(rows) && rows.length) storeSavedSections(loc, r.sections);
    const patch = { _sectionsLocationId: loc };
    if (sectionsSignature(r.sections) !== sectionsSignature(st.locationSections)) patch.locationSections = r.sections;
    if (r.base !== undefined) patch._sectionsBase = { loc, sig: r.base };
    else if (st._sectionsBase?.loc !== loc) patch._sectionsBase = null;
    set(patch);
  },
  // A save went through: the list on screen is the venue's saved list.
  markSectionsSaved: (loc, list) => {
    const n = normaliseSections(list);
    if (!loc || !n || !n.length) return;
    storeSavedSections(loc, n);
    // Also put the saved list back on screen: a plan read that landed while the save was in
    // flight may have shown the old rows, and the next edit would then save over this change.
    set({ locationSections: n, _sectionsLocationId: loc, _sectionsBase: { loc, sig: sectionsSignature(n) } });
  },
  setLocationSections: (list) => {
    const n = normaliseSections(list);
    if (n && n.length) set({ locationSections: n });
  },
  addSection: (section) => set(s => ({ locationSections: [...s.locationSections, { id:`sec-${Date.now()}`, ...section }] })),
  updateSection: (id, patch) => set(s => ({ locationSections: s.locationSections.map(sec => sec.id===id ? { ...sec, ...patch } : sec) })),
  // 18 Sep 2026: removes the section only. It used to move the section's tables to 'main' in memory
  // (never saved, and 'main' may not exist any more). FloorPlanBuilder refuses to remove a section
  // that still has tables (sectionPlan.removeSectionRefusal); a table whose section is gone still
  // shows on every till (under All, and under Other).
  removeSection: (id) => set(s => ({
    locationSections: s.locationSections.filter(sec => sec.id !== id),
  })),
  // v4.6.56: reorder a section by moving it up or down within the array.
  moveSection: (id, direction) => set(s => {
    const arr = [...(s.locationSections || [])];
    const idx = arr.findIndex(sec => sec.id === id);
    if (idx < 0) return s;
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= arr.length) return s;
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    return { locationSections: arr };
  }),

  // ── Sync status — tracks whether POS config is current ───────────────────
  syncStatus: {
    lastConfigChange: null,      // timestamp when BO last pushed a change
    lastTerminalSync: Date.now(), // timestamp when this terminal last received config
    pendingChanges: false,
    printerOnline: true,
    paymentTerminalOnline: true,
    kdsOnline: true,
  },
  setSyncStatus: (patch) => set(s => ({ syncStatus: { ...s.syncStatus, ...patch } })),
  markConfigChanged: () => set(s => ({
    syncStatus: { ...s.syncStatus, lastConfigChange: Date.now(), pendingChanges: true }
  })),
  markTerminalSynced: () => set(s => ({
    syncStatus: { ...s.syncStatus, lastTerminalSync: Date.now(), pendingChanges: false }
  })),
  appMode: 'pos',
  setAppMode: mode => set({ appMode: mode }),

  // ── Organisations & Locations ──────────────────────────────────────────────
  currentLocationId: 'loc-demo',
  locations: [
    { id:'loc-demo', name:'The Anchor — High Street', address:'1 High Street, London EC1A 1BB', timezone:'Europe/London', currency:'GBP', vat:20, serviceCharge:12.5, plan:'standard', isActive:true, receiptHeader:'', receiptFooter:'Thank you for dining with us!', createdAt:Date.now() },
  ],
  setCurrentLocation: id => set({ currentLocationId: id }),
  addLocation: loc => set(s => ({ locations: [...s.locations, loc] })),
  updateLocation: (id, patch) => set(s => ({ locations: s.locations.map(l => l.id===id ? { ...l,...patch } : l) })),
  removeLocation: id => set(s => ({ locations: s.locations.filter(l => l.id!==id) })),

  // ── Device config — uses sessionStorage so each browser tab is a separate terminal
  // URL param ?t=bar or ?t=counter2 overrides on load (for testing)
  // In Phase 2: loaded from Supabase by device ID on pairing
  deviceConfig: (() => {
    try {
      // Check URL param first — ?t=bar, ?t=counter, ?t=handheld etc.
      const urlParam = new URLSearchParams(window.location.search).get('t');
      const PRESET_PROFILES = {
        'counter':  { terminalName:'Counter 1',  profileName:'Main counter',    defaultSurface:'tables', enabledOrderTypes:['dine-in','takeaway','collection'], assignedSection:null,  hiddenFeatures:[],                    tableServiceEnabled:true,  quickScreenEnabled:true },
        'counter2': { terminalName:'Counter 2',  profileName:'Main counter',    defaultSurface:'tables', enabledOrderTypes:['dine-in','takeaway','collection'], assignedSection:null,  hiddenFeatures:[],                    tableServiceEnabled:true,  quickScreenEnabled:true },
        'bar':      { terminalName:'Bar',        profileName:'Bar terminal',     defaultSurface:'bar',    enabledOrderTypes:['dine-in'],                         assignedSection:'bar', hiddenFeatures:['courses','reports'], tableServiceEnabled:false, quickScreenEnabled:true, menuId:'menu-2' },
        'handheld': { terminalName:'Handheld 1', profileName:'Server handheld', defaultSurface:'pos',    enabledOrderTypes:['dine-in'],                         assignedSection:null,  hiddenFeatures:['reports','kiosk'],   tableServiceEnabled:true,  quickScreenEnabled:true },
        'kiosk':    { terminalName:'Kiosk 1',    profileName:'Kiosk',           defaultSurface:'pos',    enabledOrderTypes:['dine-in','takeaway'],               assignedSection:null,  hiddenFeatures:['reports','staff'],   tableServiceEnabled:false, quickScreenEnabled:true },
        'kds':      { terminalName:'KDS',        profileName:'Kitchen display',  defaultSurface:'kds',   enabledOrderTypes:[],                                   assignedSection:null,  hiddenFeatures:['reports'],           tableServiceEnabled:false, quickScreenEnabled:false },
      };
      if (urlParam && PRESET_PROFILES[urlParam]) {
        const config = { ...PRESET_PROFILES[urlParam], source:'url-param', param:urlParam };
        try { sessionStorage.setItem('rpos-terminal-config', JSON.stringify(config)); } catch {}
        return config;
      }
      // Then check sessionStorage (tab-specific — each tab is a separate terminal)
      const saved = sessionStorage.getItem('rpos-terminal-config');
      if (saved) {
        const cfg = JSON.parse(saved);
        // Backfill serviceCharge from stored profiles if missing
        if (!cfg.serviceCharge && cfg.profileId) {
          const profiles = JSON.parse(localStorage.getItem('rpos-device-profiles') || '[]');
          const match = profiles.find(p => p.id === cfg.profileId);
          if (match?.serviceCharge) cfg.serviceCharge = match.serviceCharge;
        }
        return cfg;
      }
      // Fall back to localStorage device config (set when device was paired/profiled)
      // 12 Oct 2026 (review): through hydratableDeviceConfig, not the key itself. The tenant
      // fence now KEEPS this key when the browser moves to another venue (the paired till needs
      // it, lib/supabase.js TENANT_FENCE_KEEP) and it used to wipe it. So a Back Office,
      // Bookings, Waitlist or kiosk page for another venue would have started from a till's
      // config for good. The paired till's own page reads it as before; any other page only
      // for the venue this browser was last used for (lib/masterTill.js hydratableConfig).
      const cfg = hydratableDeviceConfig();
      if (cfg) {
        // Backfill serviceCharge from stored profiles if missing
        if (!cfg.serviceCharge && cfg.profileId) {
          const profiles = JSON.parse(localStorage.getItem('rpos-device-profiles') || '[]');
          const match = profiles.find(p => p.id === cfg.profileId);
          if (match?.serviceCharge) cfg.serviceCharge = match.serviceCharge;
        }
        return cfg;
      }
      return null;
    } catch { return null; }
  })(),
  // v5.5.645: per-device Training Mode. Initialised from the cached device config at
  // module load (so a training till is gated before App's profile fetch completes)
  // and kept authoritative by setDeviceConfig (boot + device_profiles realtime).
  // 12 Oct 2026 (review): the shared copy is read through hydratableDeviceConfig (see the
  // deviceConfig initialiser above). Training mode is the one that matters: a till's training
  // flag carried into a Bookings or Back Office page for ANOTHER venue made that page answer
  // "saved" while saving nothing. This tab's own session copy is read first, as before.
  trainingMode: (() => {
    try {
      const tab = sessionStorage.getItem('rpos-terminal-config');
      const cfg = tab ? JSON.parse(tab) : hydratableDeviceConfig();
      const on = !!cfg?.trainingMode;
      applyTrainingFlag(on);   // seed the module singleton read by db.js / sync gates
      return on;
    } catch { return false; }
  })(),
  setDeviceConfig: (config) => {
    // Always backfill serviceCharge from stored profiles if the config is missing it
    let finalConfig = config;
    if (config && !config.serviceCharge && config.profileId) {
      try {
        const profiles = JSON.parse(localStorage.getItem('rpos-device-profiles') || '[]');
        const match = profiles.find(p => p.id === config.profileId);
        if (match?.serviceCharge) finalConfig = { ...config, serviceCharge: match.serviceCharge };
      } catch {}
    }
    try { sessionStorage.setItem('rpos-terminal-config', JSON.stringify(finalConfig)); } catch {}
    // v5.5.645: per-device Training Mode rides the device profile. Mirror it into the
    // module singleton (read by db.js / sync / surfaces gates) AND the React state
    // (drives the banner). setDeviceConfig is the single funnel for boot + realtime.
    const training = !!finalConfig?.trainingMode;
    applyTrainingFlag(training);
    // v5.7.7: snap to the profile's default surface only when the DEFAULT
    // actually changed (or on first apply). A silent profile refresh that
    // re-applies an identical profile must never yank the operator off the
    // screen they are working on mid-shift.
    const prevDefaultSurface = get().deviceConfig?.defaultSurface;
    set({ deviceConfig: finalConfig, trainingMode: training });
    // 30 Sep 2026 (Peter, Coffee Boy): the till starts on the profile's default order type
    // (lib/tillOrderType.js defaultOrderTypeFor), so a drive thru only till no longer opens on
    // Dine in. Boot, Apply to this terminal and Push to POS all land here. Only while nothing is
    // being rung up: a floor table is always dine in, and a walk in order with items keeps the
    // type staff picked for it. clearWalkIn applies the same default after every order.
    if (!get().activeTableId && !get().walkInOrder?.items?.length) {
      const startType = defaultOrderTypeFor(finalConfig);
      if (startType !== get().orderType) set({ orderType: startType });
    }
    // v5.7.35: an explicit URL surface pin (?mode=kds) beats the profile's
    // default surface — the operator asked for a specific screen by link.
    if (finalConfig?.defaultSurface && finalConfig.defaultSurface !== prevDefaultSurface && !URL_SURFACE_PIN) set({ surface: finalConfig.defaultSurface });
  },
  // v5.5.645: explicit setter (used at boot + by any manual override). Keeps the
  // module singleton and the React state in lock-step.
  setTrainingMode: (on) => { applyTrainingFlag(!!on); set({ trainingMode: !!on }); },
  clearDeviceConfig: () => {
    try { sessionStorage.removeItem('rpos-terminal-config'); } catch {}
    set({ deviceConfig: null });
  },

  // ── Registered POS terminals ───────────────────────────────────────────────
  devices: isMock ? [
    { id:'dev-1', label:'Counter 1', type:'counter', section:'main', status:'online', hardwareModel:'Sunmi T2s', ipAddress:'192.168.1.10' },
    { id:'dev-2', label:'Counter 2', type:'counter', section:'bar',  status:'offline',hardwareModel:'Sunmi T2s', ipAddress:'192.168.1.11' },
    { id:'dev-3', label:'Handheld 1',type:'handheld',section:'main', status:'online', hardwareModel:'Sunmi V2s', ipAddress:'192.168.1.20' },
  ] : [],
  addDevice: (device) => set(s => ({ devices:[...s.devices, { id:`dev-${Date.now()}`, status:'offline', ...device }] })),
  updateDevice: (id, patch) => set(s => ({ devices:s.devices.map(d=>d.id===id?{...d,...patch}:d) })),
  removeDevice: (id) => set(s => ({ devices:s.devices.filter(d=>d.id!==id) })),

  // ── Menus (multiple menus per location, assigned to device profiles) ─────────
  menus: _savedBO.menus || (isMock ? [
    { id:'menu-1', name:'Main menu',    description:'Full food and drinks', scope:'local', assignedProfiles:[], isDefault:true,  isActive:true, sortOrder:0 },
    { id:'menu-2', name:'Bar menu',     description:'Drinks and bar snacks',scope:'local', assignedProfiles:['prof-2'],isDefault:false, isActive:true, sortOrder:1 },
    { id:'menu-3', name:'Lunch menu',   description:'Midday menu',          scope:'local', assignedProfiles:[], isDefault:false, isActive:true, sortOrder:2 },
  ] : []),
  // The menu the till's resolver picked (POSSurface mirrors deviceMenuId here).
  // null until the first resolve: the old 'menu-1' default was a phantom id that
  // never matched a real tier, and the charge path below never read it anyway.
  activeMenuId: null,
  setActiveMenuId: id => set({ activeMenuId: id }),
  // v5.7.18 - menu_category_links, store-held. The links used to live in
  // one-shot component fetches inside POSSurface/BarSurface; when the fetch
  // raced boot (location id not resolved yet) it silently stored [] forever,
  // every links-only menu counted as EMPTY, and the active-menu resolver could
  // never pick a timed menu whose categories are attached via links (live
  // 20 Aug: the Doboy 5-6pm window lost to the default every day). Loaded at
  // boot by SyncBridge and refreshed by the App self-heal cycle.
  categoryLinks: [],
  setCategoryLinks: rows => set({ categoryLinks: Array.isArray(rows) ? rows : [] }),
  addMenu: menu => {
    // 27 Sep 2026 (review round 3): stamped with its venue (venueAtBirth).
    const newMenu = { id:`menu-${Date.now()}`, ...menu, ...venueAtBirth() };
    set(s => ({ menus: [...s.menus, newMenu] }));
    // 27 Sep 2026: a creation is an insert that never overwrites (lib/menuWriters.js).
    menuWriters.menus.create(newMenu.id, menuRow(newMenu), { label: newMenu.name, locationId: rowVenue(newMenu) });
    return newMenu;   // v5.5.958: callers auto-creating a first menu need the id
  },
  // 27 Sep 2026: only the fields in `patch` are written, compare and set on the row's
  // updated_at (a stale tab can no longer put back another window's schedule or default).
  updateMenu: (id, patch) => {
    const prev = useStore.getState().menus.find(m => m.id===id);
    set(s => ({ menus: s.menus.map(m => m.id===id ? { ...m, ...patch } : m) }));
    const updated = useStore.getState().menus.find(m => m.id===id);
    if (!prev || !updated) return Promise.resolve({ ok: false, outcome: 'noop' });
    return menuWriters.menus.edit(id, patch, prev, updated);
  },
  removeMenu: id => {
    // 5.12.130 (Peter, 28 Nov 2026: he deleted the menu the Multi site menu writes into at Mozz
    // Sandy and nothing stopped it). A menu the Multi site menu uses at this site is not deleted
    // here; the words say where to change it. The database refuses it too (20261218a).
    const locked = msmMenuDeleteWords(id);
    if (locked) { useStore.getState().showToast?.(locked, 'error'); return Promise.resolve({ ok: false, locked: true, words: locked }); }
    const removed = useStore.getState().menus.find(m => m.id===id);
    set(s => ({ menus: s.menus.filter(m => m.id!==id) }));
    menuWriters.menus.forgetCreate(id);   // 27 Sep 2026: never offered back by Push to POS
    return sbDeleteMenu(id).then(putBackIfRefused('menus', removed,
      `"${removed?.name || 'Menu'}" was NOT deleted: it will come back on refresh. Check you're signed in, then try again`));
  },

  // ── Categories (hierarchical — parentId for subcategories) ───────────────────
  // accountingGroup → for financial reporting (P&L, tax)
  // statisticGroup  → for operational reporting (bestsellers, waste)
  menuCategories: _savedBO.menuCategories || (isMock ? [
    // ── The Anchor — category tree ──────────────────────────────────────────
    // Root categories
    { id:'cat-starters',  menuId:'menu-1', parentId:null, label:'Starters',  icon:'🥗', color:'#22c55e', accountingGroup:'Food',      sortOrder:0 },
    { id:'cat-mains',     menuId:'menu-1', parentId:null, label:'Mains',     icon:'🍖', color:'#e8a020', accountingGroup:'Food',      sortOrder:1 },
    { id:'cat-pizza',     menuId:'menu-1', parentId:null, label:'Pizza',     icon:'🍕', color:'#f97316', accountingGroup:'Food',      sortOrder:2 },
    { id:'cat-desserts',  menuId:'menu-1', parentId:null, label:'Desserts',  icon:'🎂', color:'#ec4899', accountingGroup:'Food',      sortOrder:3 },
    { id:'cat-drinks',    menuId:'menu-1', parentId:null, label:'Drinks',    icon:'🍸', color:'#a855f7', accountingGroup:'Beverages', sortOrder:4 },
    { id:'cat-hot',       menuId:'menu-1', parentId:null, label:'Hot drinks',icon:'☕', color:'#78716c', accountingGroup:'Beverages', sortOrder:5 },
    // Mains subcategories
    { id:'cat-grills',    menuId:'menu-1', parentId:'cat-mains',  label:'From the grill', icon:'🥩', color:'#ef4444', accountingGroup:'Food',      sortOrder:0 },
    { id:'cat-fish',      menuId:'menu-1', parentId:'cat-mains',  label:'Fish',           icon:'🐟', color:'#3b82f6', accountingGroup:'Food',      sortOrder:1 },
    { id:'cat-veggie',    menuId:'menu-1', parentId:'cat-mains',  label:'Vegetarian',     icon:'🌿', color:'#22c55e', accountingGroup:'Food',      sortOrder:2 },
    // Drinks subcategories
    { id:'cat-draught',   menuId:'menu-1', parentId:'cat-drinks', label:'Draught beer', icon:'🍺', color:'#e8a020', accountingGroup:'Beverages', sortOrder:0 },
    { id:'cat-wine',      menuId:'menu-1', parentId:'cat-drinks', label:'Wine',         icon:'🍷', color:'#8b1e3f', accountingGroup:'Beverages', sortOrder:1 },
    { id:'cat-softs',     menuId:'menu-1', parentId:'cat-drinks', label:'Soft drinks',  icon:'🥤', color:'#22d3ee', accountingGroup:'Beverages', sortOrder:2 },

    // ── Bar menu (menu-2) ───────────────────────────────────────────────────
    { id:'bcat-draught',  menuId:'menu-2', parentId:null, label:'Draught',      icon:'🍺', color:'#e8a020', accountingGroup:'Beverages', sortOrder:0 },
    { id:'bcat-wine',     menuId:'menu-2', parentId:null, label:'Wine',         icon:'🍷', color:'#8b1e3f', accountingGroup:'Beverages', sortOrder:1 },
    { id:'bcat-spirits',  menuId:'menu-2', parentId:null, label:'Spirits',      icon:'🥃', color:'#a855f7', accountingGroup:'Beverages', sortOrder:2 },
    { id:'bcat-softs',    menuId:'menu-2', parentId:null, label:'Soft drinks',  icon:'🥤', color:'#22d3ee', accountingGroup:'Beverages', sortOrder:3 },
    { id:'bcat-hot',      menuId:'menu-2', parentId:null, label:'Hot drinks',   icon:'☕', color:'#78716c', accountingGroup:'Beverages', sortOrder:4 },
    { id:'bcat-snacks',   menuId:'menu-2', parentId:null, label:'Bar snacks',   icon:'🍟', color:'#22c55e', accountingGroup:'Food',      sortOrder:5 },
  ] : []),
  addCategory: cat => {
    // 27 Sep 2026 (review round 3): stamped with its venue (venueAtBirth).
    const newCat = { id:`cat-${Date.now()}`, ...cat, ...venueAtBirth() };
    set(s => ({ menuCategories: [...s.menuCategories, newCat] }));
    sbCreateCategory(newCat);
  },
  // 27 Sep 2026: only the fields in `patch` are written, compare and set on updated_at, in
  // the serial chain (lib/menuWriters.js). opts.opened: the category as a form had it when it
  // OPENED (the category editor). The edit is then checked against that, not against the row
  // as it is now: a reload while the form was open refreshes the row but not the form.
  updateCategory: (id, patch, opts = {}) => {
    const prev = useStore.getState().menuCategories.find(c => c.id===id);
    set(s => ({ menuCategories: s.menuCategories.map(c => c.id===id ? { ...c, ...patch } : c) }));
    const updated = useStore.getState().menuCategories.find(c => c.id===id);
    if (!prev || !updated) return Promise.resolve({ ok: false, outcome: 'noop' });
    return menuWriters.categories.edit(id, patch, prev, updated, { liveRow: updated, opened: opts.opened || null });
  },
  removeCategory: id => {
    // 5.12.145 (Peter, 28 Nov 2026): never a category the Multi site menu manages, one that still
    // has products, or one with sub categories (they would go with it). lib/categoryDelete.js.
    const why = siteCategoryDeleteWords(id, useStore.getState().menuCategories, useStore.getState().menuItems);
    if (why) { useStore.getState().showToast?.(why, 'error'); return Promise.resolve({ ok: false, words: why }); }
    const removed = useStore.getState().menuCategories.find(c => c.id===id);
    set(s => ({ menuCategories: s.menuCategories.filter(c => c.id!==id) }));
    menuWriters.categories.forgetCreate(id);   // 27 Sep 2026: never offered back by Push to POS
    return sbDeleteCategory(id).then(putBackIfRefused('menuCategories', removed,
      `"${removed?.label || 'Category'}" was NOT deleted: it will come back on refresh. Check you're signed in, then try again`));
  },

  // ── Modifier library — create modifiers here, add to groups ─────────────────
  modifierLibrary: [
    { id:'ml-1',  name:'Rare',           price:0,    category:'Cooking',   allergens:[] },
    { id:'ml-2',  name:'Medium rare',    price:0,    category:'Cooking',   allergens:[] },
    { id:'ml-3',  name:'Medium',         price:0,    category:'Cooking',   allergens:[] },
    { id:'ml-4',  name:'Medium well',    price:0,    category:'Cooking',   allergens:[] },
    { id:'ml-5',  name:'Well done',      price:0,    category:'Cooking',   allergens:[] },
    { id:'ml-6',  name:'Peppercorn',     price:0,    category:'Sauce',     allergens:['milk'] },
    { id:'ml-7',  name:'Béarnaise',      price:0,    category:'Sauce',     allergens:['eggs','milk'] },
    { id:'ml-8',  name:'Chimichurri',    price:0,    category:'Sauce',     allergens:[] },
    { id:'ml-9',  name:'No sauce',       price:0,    category:'Sauce',     allergens:[] },
    { id:'ml-10', name:'Truffle oil',    price:3.50, category:'Extra',     allergens:[] },
    { id:'ml-11', name:'Extra pancetta', price:2.50, category:'Extra',     allergens:[] },
    { id:'ml-12', name:'Side salad',     price:0,    category:'Side swap', allergens:[] },
    { id:'ml-13', name:'Mac & cheese',   price:3.00, category:'Side swap', allergens:['gluten','milk','eggs'] },
    { id:'ml-14', name:'Chips',          price:0,    category:'Side swap', allergens:['gluten'] },
    { id:'ml-15', name:'Gluten-free base',price:2.00,category:'Pizza base', allergens:[] },
    { id:'ml-16', name:'Sourdough base', price:0,    category:'Pizza base', allergens:['gluten'] },
    { id:'ml-17', name:'With bread',     price:0,    category:'Bread',     allergens:['gluten'] },
    { id:'ml-18', name:'No bread',       price:0,    category:'Bread',     allergens:[] },
  ],
  addModifier: mod => set(s => ({ modifierLibrary: [...s.modifierLibrary, { id:`ml-${Date.now()}`, ...mod }] })),
  updateModifier: (id, patch) => set(s => ({ modifierLibrary: s.modifierLibrary.map(m => m.id===id ? {...m,...patch} : m) })),
  removeModifier: id => set(s => ({ modifierLibrary: s.modifierLibrary.filter(m => m.id!==id) })),

  // ── Modifier groups — reusable paid option groups ─────────────────────────
  // These change the price. Assigned to items in the Product Builder.
  modifierGroupDefs: isMock ? [
    // Options reference sub item IDs from MENU_ITEMS (type:'subitem')
    { id:'mgd-sides',        name:'Side choice',       min:1, max:1,
      options:[
        {id:'sub-chips',   name:'Chips',               price:0,   soldAlone:true,  soldAloneCat:'cat-starters'},
        {id:'sub-salad',   name:'Side salad',          price:0,   soldAlone:true,  soldAloneCat:'cat-starters'},
        {id:'sub-spfries', name:'Sweet potato fries',  price:1.5, soldAlone:true,  soldAloneCat:'cat-starters'},
        {id:'sub-mash',    name:'Creamy mash',         price:0,   soldAlone:false},
      ]},
    { id:'mgd-sauces',       name:'Sauce',              min:0, max:1,
      options:[
        {id:'sub-pepper',  name:'Peppercorn sauce',    price:0, subGroupId:'mgd-sauce-temp'},
        {id:'sub-bearn',   name:'Béarnaise',           price:0},
        {id:'sub-chimich', name:'Chimichurri',         price:0},
        {id:'sub-nosace',  name:'No sauce',            price:0},
      ]},
    { id:'mgd-sauce-temp',   name:'Sauce preference',   min:0, max:1,
      options:[
        {id:'sub-st-hot',  name:'Served hot',          price:0},
        {id:'sub-st-side', name:'On the side',         price:0},
      ]},
    { id:'mgd-pizza-extras', name:'Pizza extras',       min:0, max:5,
      options:[
        {id:'sub-extra-ch',  name:'Extra cheese',      price:1.5},
        {id:'sub-extra-pep', name:'Extra pepperoni',   price:1.5},
        {id:'sub-truffle',   name:'Truffle oil',       price:3.0},
      ]},
    { id:'mgd-milk',         name:'Milk choice',        min:1, max:1,
      options:[
        {id:'sub-whole',   name:'Whole milk',          price:0},
        {id:'sub-oat',     name:'Oat milk',            price:0.5},
        {id:'sub-almond',  name:'Almond milk',         price:0.5},
        {id:'sub-soy',     name:'Soy milk',            price:0.5},
      ]},
  ] : [],
  // Helper: persist a modifier group to Supabase (upsert by id).
  // Returns true on success, false on failure — callers that need to know
  // (the item-rename cascade) check it; existing callers ignore it.
  // v5.5.834: was a raw fetch() that sent the ANON KEY as the bearer token, so the
  // 13 Jul RLS lock (20260713f) 403'd every write — see db.upsertModifierGroup for
  // the full story. Now goes through the authenticated client like every other
  // writer in the app.
  // 27 Sep 2026: `base` is the group as this tab had it BEFORE the edit. With it the save
  // re-reads the group and keeps every field and option this tab did not change at the
  // database's value (lib/modifierGroupWrite.js), so a window left open can no longer put
  // back option names and prices saved in another. Without it (a brand new group) the row
  // is written whole, as before.
  _saveModGroup: async (group, base = null) => {
    if (isMock) return true;
    try {
      if (base) {
        const r = await modifierGroupSaves.request(group.id, { base, mine: group });
        if (!r.ok) {
          reportSave('modifier group', r.error || new Error('modifier group not saved'));
          if (r.outcome === 'gone') useStore.getState().showToast?.(`"${group?.name || 'Modifier group'}" was deleted in another window. Your change was NOT saved.`, 'error', MENU_TOAST_MS);
          if (r.outcome === 'conflict') useStore.getState().showToast?.(`"${group?.name || 'Modifier group'}" kept changing in another window while this one saved. Your change was NOT saved; reload to see the latest, then make it again if it is still needed.`, 'error', MENU_TOAST_MS);
          return (r.outcome === 'gone' || r.outcome === 'conflict') ? null : false;
        }
        reportSave('modifier group', null);
        group = r.group || group;   // what was saved (another window's option changes included)
      } else {
        // A new group, written whole. An edit made before this lands waits for it
        // (modifierGroupSaves), and a reload keeps it on screen meanwhile.
        // 27 Sep 2026: with a time limit, so a hung first save never holds this group's later
        // saves (they wait for it) or Push to POS. Out of time counts as a failed first save.
        const write = withTimeout(upsertModifierGroup(group), MENU_WAIT_MS, `saving new modifier group ${group.id}`)
          .catch((e) => ({ data: null, error: e }));
        _groupCreates.set(group.id, write.catch(() => null));
        let error = null;
        try { ({ error } = await write); } finally { _groupCreates.delete(group.id); }
        reportSave('modifier group', error);   // v5.5.971: toast alone; now raises the banner too
        if (error) { _groupCreateFailed.add(group.id); console.warn('modifier group save failed:', error.message); return false; }
        _groupCreateFailed.delete(group.id);
      }
      // 23 Sep 2026: the group's copies at other venues follow this edit (coalesced).
      scheduleGroupPropagation(group);
      return true;
    } catch (e) {
      if (!base) _groupCreateFailed.add(group.id);   // a first save that threw (27 Sep 2026)
      reportSave('modifier group', e);
      console.warn('modifier group save failed', e); return false;
    }
  },

  // v5.5.834: a failed modifier-group write must be VISIBLE. The old code
  // console.warn'd and moved on, so the optimistic set() above it showed "saved"
  // while the DB never changed — the operator only found out on the next refresh,
  // which is what turned a hard regression into "a mysterious intermittent thing".
  // (null = already told: the group was deleted in another window.)
  _saveModGroupOrWarn: (group, base = null) => {
    useStore.getState()._saveModGroup(group, base).then(ok => {
      if (ok === false) useStore.getState().showToast?.(`"${group?.name || 'Modifier group'}" was NOT saved: your change is only on this screen. Check you're signed in, then try again`, 'error');
    });
  },

  addModifierGroupDef: g => {
    // 27 Sep 2026 (review round 3): stamped with its venue (venueAtBirth).
    const newGroup = { id: `mgd-${Date.now()}`, ...g, ...venueAtBirth() };
    set(s => ({ modifierGroupDefs: [...s.modifierGroupDefs, newGroup] }));
    useStore.getState()._saveModGroupOrWarn(newGroup);
  },
  updateModifierGroupDef: (id, patch) => set(s => {
    const base = s.modifierGroupDefs.find(g => g.id === id);
    patch = msmGroupPatch(id, patch, base);
    if (!Object.keys(patch || {}).length) return {};
    const updated = s.modifierGroupDefs.map(g => g.id === id ? { ...g, ...patch } : g);
    const group = updated.find(g => g.id === id);
    if (group) useStore.getState()._saveModGroupOrWarn(group, base);
    return { modifierGroupDefs: updated };
  }),
  updateModifierGroupOption: (groupId, optId, patch) => set(s => {
    const base = s.modifierGroupDefs.find(g => g.id === groupId);
    if (isMsmManagedGroup(groupId) && (msmManagedState().groupOptions.get(groupId) || new Set()).has(optId)) {
      const r = lockedOptionPatch(patch, (base?.options || []).find(o => o.id === optId));
      if (r.dropped.length) msmLockToast(droppedWords(`"${base?.name || 'This option group'}"`, r.dropped));
      patch = r.patch;
      if (!Object.keys(patch || {}).length) return {};
    }
    const updated = s.modifierGroupDefs.map(g =>
      g.id === groupId ? { ...g, options: (g.options||[]).map(o => o.id===optId ? { ...o, ...patch } : o) } : g
    );
    const group = updated.find(g => g.id === groupId);
    if (group) useStore.getState()._saveModGroupOrWarn(group, base);
    return { modifierGroupDefs: updated };
  }),
  removeModifierGroupDef: id => {
    const removed = useStore.getState().modifierGroupDefs.find(g => g.id === id);
    // A group head office manages is never deleted at a site (its products, old orders and the
    // price fence use it); Menu Manager offers a copy for the site's own products instead.
    if (isMsmManagedGroup(id)) {
      msmLockToast(`"${removed?.name || 'This option group'}" is managed by head office in the Multi site menu, so it cannot be deleted here. Make a copy for this site's own products instead.`);
      return;
    }
    set(s => ({ modifierGroupDefs: s.modifierGroupDefs.filter(g => g.id !== id) }));
    _groupCreateFailed.delete(id);
    if (isMock) return;
    // v5.5.834: authenticated client + a location_id filter (the old raw fetch
    // deleted on id ALONE — cross-tenant hazard) + a VISIBLE failure. The old
    // .catch(() => {}) meant a 403'd delete looked done until the group came
    // straight back on the next refresh.
    const warn = () => useStore.getState().showToast?.(`"${removed?.name || 'Modifier group'}" was NOT deleted — it will come back on refresh. Check you're signed in, then try again`, 'error');
    // 27 Sep 2026: in the menu write chain (runInMenuWriteQueue), so Push to POS waits for it
    // (whenMenuWritesIdle) and never sends the tills a group this window has just deleted. With
    // a time limit, as it now sits in the chain every later category and menu save waits on.
    runInMenuWriteQueue(() => withTimeout(deleteModifierGroup(id), MENU_WAIT_MS, `deleting modifier group ${id}`))
      .then(({ error }) => {
        reportSave('modifier group delete', error);   // v5.5.971
        if (error) {
          console.warn('modifier group delete failed:', error.message);
          // Put it back — the row still exists and returns on the next refresh.
          if (removed) set(s => (s.modifierGroupDefs.some(g => g.id === id) ? {} : { modifierGroupDefs: [...s.modifierGroupDefs, removed] }));
          warn();
        }
      })
      .catch(e => {
        reportSave('modifier group delete', e);
        console.warn('modifier group delete failed', e);
        if (removed) set(s => (s.modifierGroupDefs.some(g => g.id === id) ? {} : { modifierGroupDefs: [...s.modifierGroupDefs, removed] }));
        warn();
      });
  },
  reorderModifierGroupDefs: (fromIdx, toIdx) => set(s => {
    const arr = [...s.modifierGroupDefs];
    const [moved] = arr.splice(fromIdx, 1);
    arr.splice(toIdx, 0, moved);
    // v5.5.834: RETURN the remapped array. Previously the DB was written with the
    // new sortOrder while the store kept every group's STALE one, so store and DB
    // disagreed about the order until the next boot re-read.
    const remapped = arr.map((g, i) => ({ ...g, sortOrder: i }));
    // One toast for the whole reorder, not one per group.
    const warn = () => useStore.getState().showToast?.('Modifier group order was NOT saved — check you\'re signed in, then try again', 'error');
    // 27 Sep 2026: only the groups whose position moved are saved, each against the copy this
    // tab had (only sortOrder changes, so another window's option edits stand).
    const before = new Map(s.modifierGroupDefs.map(g => [g.id, g]));
    Promise.all(remapped.filter(g => (before.get(g.id)?.sortOrder ?? null) !== g.sortOrder)
      .map(g => useStore.getState()._saveModGroup(g, before.get(g.id) || null)))
      .then(results => { if (results.some(r => r === false)) warn(); })
      .catch(warn);
    return { modifierGroupDefs: remapped };
  }),

  // ── Instruction groups — preparation instructions (no price change) ────────
  // These DON'T change the price. e.g. "Cooking preference: Rare / Medium / Well done"
  instructionGroupDefs: [
    { id:'igd-cook-temp', name:'Cooking preference',
      options:['Rare','Medium rare','Medium','Medium well','Well done'] },
    { id:'igd-bread',     name:'Bread service',
      options:['With bread','No bread','Gluten-free bread (+£1)'] },
    { id:'igd-spice',     name:'Spice level',
      options:['Mild','Medium','Hot','Extra hot'] },
    { id:'igd-allergen',  name:'Allergy note',
      options:['Gluten-free option please','Dairy-free please','Nut allergy — check with kitchen','Speak to server'] },
  ],
  addInstructionGroupDef: g => set(s => ({ instructionGroupDefs:[...s.instructionGroupDefs,{id:`igd-${Date.now()}`,...g}] })),
  updateInstructionGroupDef: (id,patch) => set(s => ({ instructionGroupDefs:s.instructionGroupDefs.map(g=>g.id===id?{...g,...patch}:g) })),
  removeInstructionGroupDef: id => set(s => ({ instructionGroupDefs:s.instructionGroupDefs.filter(g=>g.id!==id) })),
  reorderInstructionGroupDefs: (fromIdx, toIdx) => set(s => {
    const arr = [...s.instructionGroupDefs];
    const [moved] = arr.splice(fromIdx, 1);
    arr.splice(toIdx, 0, moved);
    return { instructionGroupDefs: arr };
  }),

  // ── Menu items — full enhanced model ─────────────────────────────────────────
  //
  // Triple naming:  menuName | receiptName | kitchenName
  // Pricing:        per order type (dineIn / takeaway / collection / delivery)
  //                 null = use base price for that channel
  // Scope:          local | shared | global
  // Routing:        productionCentreId (null = inherit from category), course
  // Type:           simple | modifiers | variants | pizza | bundle
  // Visibility:     { pos, kiosk, online, onlineDelivery }
  //
  // Quick Screen — list of item IDs shown on the ⚡ Quick tab, ordered
  quickScreenIds: isMock ? QUICK_IDS : [],
  // v5.5.962 Smart Quick Screen: 'manual' = pins only (default), 'auto' = best
  // sellers for the current daypart, 'hybrid' = pins first + best-seller fill.
  // quickScreenAuto = { computed_at, days, lists: { breakfast/lunch/dinner/late: [ids] } }
  // — computed in Back Office from closed_checks, stored on locations, read-only here.
  quickScreenMode: 'manual',
  quickScreenAuto: null,
  locationConfig: { timezone: 'Europe/London', businessDayStart: '06:00', shifts: [] },
  taxRates: [],
  // 27 Sep 2026 (Back Office): a venue menu read is running (loadVenueMenu). Push to POS and
  // the bulk strips wait for it. menuReadLocationId: the venue the menu on screen was last
  // read from the database for (a push snapshot then leaves the menu alone, applyConfigUpdate).
  menuLoading: false,
  menuReadLocationId: null,
  // ── Tax profiles (v5.7.33, delivery only) ──────────────────────────────────
  // Normalised camelCase profiles with nested lines (lib/rowMapping.js
  // assembleTaxProfiles is the one normaliser). NOTHING computes with these
  // yet — the engine (lib/taxEngine.js) is landed dark and every consumer
  // still runs calculateOrderTax against taxRates above. Item assignments
  // ride menuItems[].taxProfileId, category assignments menuCategories[]
  // .taxProfileId, and the venue default (locations.default_tax_profile_id)
  // lands here:
  taxProfiles: [],
  venueDefaultTaxProfileId: null,
  // getTaxContext(): selector-shaped helper packaging everything the engine's
  // makeCascadeResolver + computeTax need, memoised on its input slices so a
  // future consumer can call it on every render for free. See _buildTaxContext.
  getTaxContext: () => _buildTaxContext(get()),
  // ── 8 Oct 2026 (VAT audit, Fix 3): the till books VAT or it does not sell ──────────────
  // vatGate(): null when a tender may start; { code, message } when this till holds no tax set
  // up although its menu names rates (lib/tillVatGate.js). Every card start asks it first
  // (CheckoutModal, BarSurface held card capture, Orders Hub captures, MPOS), so a sale is never
  // charged that the till cannot book with VAT. A venue whose menu names no rate is never blocked.
  vatGate: () => tillVatGate({ taxCtx: get().getTaxContext(), menuItems: get().menuItems || [] }),
  // refreshTaxRates(): read this venue's tax_rates again, now (Try again on the gate, and the
  // background retry below). The same rule as the boot read (SyncBridge): rows replace the slice
  // tagged with this venue; an empty answer is believed only from a session the database answers
  // truthfully (lib/venueTaxRates.js); a failed read keeps what the till holds. Never throws.
  refreshTaxRates: async ({ attempt = 0 } = {}) => {
    const locationId = getActiveLocationSync();
    if (!supabase || !locationId) return { res: null, trusted: false };
    const trusted = isBackOfficeMode() || await clientTrustsEmpty(supabase);
    let res = null;
    try {
      res = await supabase.from('tax_rates').select('*').eq('location_id', locationId).eq('active', true).order('rate', { ascending: false });
    } catch (e) { res = { data: null, error: e }; }
    const rows = res && !res.error && Array.isArray(res.data) ? { data: res.data.map(mapTaxRateRow), error: null } : res;
    set(s => ({ taxRates: ratesAfterRead(rows, locationId, s.taxRates, { trusted }) }));
    get().afterTaxRatesRead({ res, trusted, attempt });
    return { res, trusted };
  },
  // afterTaxRatesRead(): what a tax_rates read leaves the till with. While the gate is shut (the
  // menu names rates the till does not hold) the read is repeated on its own, quick first then
  // every five minutes (taxRatesRetryMs), and staff see one plain toast. A trusted EMPTY answer at
  // such a venue means the venue really has no rates: the activity feed gets the owner's alert
  // (venueTaxRates.noTaxRatesAlert) once a day. Back Office is never retried (it reads its own).
  // On a cold boot the menu lands seconds after the rates read, so an empty menu is judged again
  // shortly rather than read as "names no rate". `attempt` counts the retries of one gap.
  _taxRatesRetry: null,
  afterTaxRatesRead: ({ res = null, trusted = false, attempt = 0 } = {}) => {
    if (isBackOfficeMode()) return;
    const s = get();
    if (s._taxRatesRetry) { clearTimeout(s._taxRatesRetry.timer); }
    if (!(s.menuItems || []).length) {
      const timer = setTimeout(() => { get().afterTaxRatesRead({ res, trusted, attempt }); }, 15000);
      set({ _taxRatesRetry: { attempt, timer } });
      return;
    }
    const next = afterTaxRatesRead({
      res, trusted,
      expectsRates: venueExpectsRates(s.menuItems || []),
      hasTaxConfig: taxCtxHasConfig(s.getTaxContext()),
    });
    if (!next.retry) { set({ _taxRatesRetry: null }); return; }
    if (attempt === 0) get().showToast?.(activeTaxText('VAT rates have not loaded on this POS. Loading them again. Payments wait until they load.'), 'error', 9000);
    const timer = setTimeout(() => { get().refreshTaxRates({ attempt: attempt + 1 }).catch(() => {}); }, taxRatesRetryMs(attempt));
    set({ _taxRatesRetry: { attempt, timer } });
    if (next.alert) {
      const locationId = getActiveLocationSync();
      const today = new Date().toISOString().slice(0, 10);
      let lastDay = null;
      try { lastDay = localStorage.getItem(NO_RATES_ALERT_KEY); } catch { lastDay = null; }
      const alert = noTaxRatesAlert({ trusted: true, rateCount: 0, hasProfiles: (s.taxProfiles || []).length > 0, currency: s.locationConfig?.currency || 'GBP' });
      if (alert && locationId && noRatesAlertDue(lastDay, today)) {
        try { localStorage.setItem(NO_RATES_ALERT_KEY, today); } catch { /* latch only */ }
        logActivity(locationId, { kind: 'ops', severity: 'urgent', title: alert.title, body: alert.body, refType: 'tax_rates', refId: locationId }).catch(() => {});
      }
    }
  },
  discountPresets: [],   // from discounts table — manual presets staff can apply
  discountRules: [],     // from discount_rules table — auto-discount rules
  venueServiceRule: null, // v5.11.81: the venue's one table service rule (SyncBridge, venue_service_rule); null = not read
  setQuickScreenIds: (ids) => set({ quickScreenIds: ids }),
  setQuickScreenMode: (m) => set({ quickScreenMode: m }),
  setQuickScreenAuto: (a) => set({ quickScreenAuto: a }),

  menuItems: (isMock ? MENU_ITEMS : []).map((item, idx) => ({
    ...item,
    sortOrder: item.sortOrder ?? idx,  // assign sequential sortOrder if not set
    menuName:    item.menuName    || item.name,
    receiptName: item.receiptName || item.name,
    kitchenName: item.kitchenName || item.name,
    scope: item.scope || 'local',
    // Per-order-type pricing (replaces per-menu pricing)
    pricing: item.pricing || {
      base:       item.price || 0,
      dineIn:     null,   // null = use base
      takeaway:   null,
      collection: null,
      delivery:   null,
    },
    productionCentreId: item.centreId || null,
    course: item.course || null,
    instructions: item.instructions || '',
    image: item.image || null,
    tags: item.tags || [],
    visibility: item.visibility || { pos:true, kiosk:true, online:true, onlineDelivery:true },
  })),

  // 27 Sep 2026 (Peter: "I archived choc babychino but its still on the menu board"): an edit
  // saves ONLY the fields in `patch` and the ones they move (lib/menuItemWrite.js), compare and
  // set on the row's updated_at (menuWriters.items). It used to write the WHOLE row from this
  // tab's memory, so a tab loaded before another window's archive or tax change put the old
  // values back. Resolves with the save's outcome ({ ok, outcome }) so a bulk action can count
  // what really saved. opts.quiet: no toast per row (the bulk strips show one summary).
  updateMenuItem: (id, patch, opts = {}) => {
    // Rule 10 (lib/menuRules.js, 19 Nov 2026): a rename carries the kitchen and receipt names
    // that only mirrored the old name (or still said "New item"), before the multi site locks
    // decide what this venue may change.
    const current = useStore.getState().menuItems.find(i => i.id === id);
    patch = { ...patch, ...namesPatchForRename(current, patch) };
    patch = msmItemPatch(id, patch, current);
    if (!patch || !Object.keys(patch).length) return Promise.resolve({ ok: false, outcome: 'managed' });
    const writes = [];      // { id, patch, main?, cascade?, derived? } in the order they go out
    const groupSaves = [];  // { group, base } from the rename cascade
    let blocked = false;
    let before = null;
    let after = null;
    set(s => {
      // DUPLICATE-NAME GUARD (v5.5.797) — refuse a rename that would give two
      // live top-level products the same (trimmed, case-insensitive) name.
      // The BO editors pre-check and show their own visible errors; this is
      // the choke-point backstop so no caller can persist a duplicate. Only
      // fires when the display name actually CHANGES — pre-existing
      // duplicates stay editable (price etc.) until someone renames them.
      // 15 Dec 2026 (lib/menuRules.js rule 12): sub items too, and also when an item comes INTO the
      // rule (a size made a product, a spacer made an item, an archived item brought back), which
      // nameToCheckForEdit decides. A type change between product and sub item is never refused.
      // The refusal is said in words (showToast below), never only in the console.
      {
        const cur = s.menuItems.find(i => i.id === id);
        const nextDisplay = cur ? nameToCheckForEdit(cur, patch) : null;
        if (nextDisplay) {
          const dup = findNameClash(s.menuItems, nextDisplay, { excludeId: id });
          if (dup) {
            console.warn(`[store] updateMenuItem blocked: an item called "${nextDisplay}" already exists (${dup.id})`);
            blocked = nameTakenWords(nextDisplay, dup);
            return {};
          }
        }
      }
      let items = s.menuItems.map(item => {
        if (item.id !== id) return item;
        // Sold alone follows a real change of type into or out of 'subitem', unless this same
        // edit set it (lib/menuRules.js rule 7). An item that already is a sub item, and any
        // edit that does not change the type, is never touched.
        const updated = { ...item, ...patch, ...soldAlonePatchForTypeChange(item, patch) };
        // v5.12.86: the row keeps the database's sort_order beside sortOrder (lib/rowMapping.js spreads
        // the row). A drag writes sortOrder; the raw column follows so no reader sees the old position.
        if ('sortOrder' in patch && 'sort_order' in updated) updated.sort_order = patch.sortOrder;
        if (patch.modifierGroups !== undefined && !['subitem','variants','combo','pizza'].includes(updated.type)) {
          updated.type = patch.modifierGroups?.length > 0 ? 'modifiable' : 'simple';
        }
        // v5.5.797: AUTO-MODIFIABLE — the BO editor attaches modifier groups
        // via assignedModifierGroups (NOT the legacy modifierGroups field
        // above), so the auto-type flip never fired and the till skipped the
        // options screen for those products (POSSurface needsModal hard-skips
        // type='simple'). A top-level product with groups attached and still
        // on the plain type flips to 'modifiable' on any save; emptying the
        // attach list flips it back (unless instruction groups still need the
        // modal). Never overrides an explicit type in the same patch and
        // never touches subitem/variants/combo/pizza/spacer types.
        if (!('type' in patch) && !updated.parentId) {
          const t = updated.type || 'simple';
          const nMods = updated.assignedModifierGroups?.length || 0;
          const nInst = updated.assignedInstructionGroups?.length || 0;
          if (t === 'simple' && nMods > 0) updated.type = 'modifiable';
          else if (t === 'modifiable' && nMods === 0 && nInst === 0 && patch.assignedModifierGroups !== undefined) updated.type = 'simple';
        }
        return updated;
      });
      // A size moved under a product makes it a sized product, and the last size moved out
      // makes it plain again. 27 Sep 2026: that parent's type is now saved as its own edit.
      // Every save used to write the whole row, so the parent's type only reached the
      // database on its next save of anything; a save now carries only what changed.
      const flips = [];
      if (patch.parentId) {
        items = items.map(item => {
          if (item.id !== patch.parentId || item.type === 'subitem') return item;
          if (item.type !== 'variants') flips.push({ id: item.id, type: 'variants' });
          return { ...item, type: 'variants' };
        });
      }
      if ('parentId' in patch && !patch.parentId) {
        const oldParentId = s.menuItems.find(i => i.id === id)?.parentId;
        if (oldParentId) {
          const remainingChildren = items.filter(i => i.parentId === oldParentId && i.id !== id && !i.archived);
          if (remainingChildren.length === 0) {
            const oldParent = items.find(i => i.id === oldParentId);
            if (oldParent && oldParent.type !== 'simple') flips.push({ id: oldParentId, type: 'simple' });
            items = items.map(item => item.id === oldParentId ? { ...item, type: 'simple' } : item);
          }
        }
      }
      const fullItem = items.find(i => i.id === id);
      if (fullItem) writes.push({ id, patch, main: true });
      for (const f of flips) writes.push({ id: f.id, patch: { type: f.type }, derived: true });

      // v5.5.261: VARIANT INHERITANCE CASCADE — when certain parent fields
      // change, push them to every child variant. Variants are just sizes of
      // the same product — they must share category, allergens, tax rate, KDS
      // centre, and secondary categories with their parent. Without this,
      // moving a product to a new category (or editing allergens, tax, etc.)
      // leaves variants with stale data, breaking reports, stamp cards, KDS
      // routing, compliance, and more.
      // v5.7.33: taxProfileId joins the cascade — variants are sizes of the same
      // product and must share the parent's tax profile override like taxRateId.
      const CASCADE_FIELDS = ['cat', 'cats', 'allergens', 'taxRateId', 'taxOverrides', 'taxProfileId', 'centreId'];
      const hasCascade = CASCADE_FIELDS.some(f => f in patch);
      if (hasCascade && fullItem && !fullItem.parentId) {
        const cascadePatch = {};
        CASCADE_FIELDS.forEach(f => { if (f in patch) cascadePatch[f] = fullItem[f]; });
        items = items.map(i => {
          if (i.parentId !== id) return i;
          // Only update children that actually differ
          const needsUpdate = Object.keys(cascadePatch).some(f =>
            JSON.stringify(i[f]) !== JSON.stringify(cascadePatch[f])
          );
          if (!needsUpdate) return i;
          // 27 Sep 2026: each size saves the cascaded fields only (its own edit, compare and set).
          writes.push({ id: i.id, patch: cascadePatch, cascade: true });
          return { ...i, ...cascadePatch };
        });
      }

      // RENAME CASCADE — if the display name changed, walk modifier_groups
      // and update any option that references this menu_item, so the picker
      // labels (and the cart-line mod entries built from them) reflect the
      // new name. Options link three ways:
      //   1. opt.itemId === item.id — the primary linkage (BO "add item as
      //      option" sets it; also how the kiosk 86-check resolves).
      //   2. Legacy composite ids of the form "opt-NNN-m-<menu_item_id>" —
      //      match on the m-<id> tail (only works for m-* item ids).
      //   3. No itemId at all — the resolveOptItemId name-match fallback.
      //      Rename those whose name matches the OLD item name (same
      //      trim+lowercase normalisation) so the 86 fallback keeps working.
      //      15 Dec 2026: not when that name finds ANOTHER item (lib/menuRules
      //      resolveOptionItem, read before the rename): two items can share a
      //      name, and an unlinked option belongs to the one every screen finds.
      const nameChanged = (
        ('menuName' in patch && patch.menuName !== undefined) ||
        ('name'     in patch && patch.name     !== undefined) ||
        ('menu_name' in patch && patch.menu_name !== undefined)
      ) && fullItem;
      before = s.menuItems;
      after = items;
      if (nameChanged) {
        const prevItem = s.menuItems.find(i => i.id === id);
        const oldName = prevItem ? (prevItem.menuName || prevItem.name || '') : '';
        const oldKey = String(oldName).trim().toLowerCase();
        const newName = fullItem.menuName || fullItem.name || 'Item';
        const idTail = `-m-${id.replace(/^m-/, '')}`;
        let touched = 0;
        const updatedGroups = s.modifierGroupDefs.map(g => {
          if (!Array.isArray(g.options) || g.options.length === 0) return g;
          // 17 Oct 2026 (Multi site menu round 2): option names in a group head office manages are
          // set there (each site may keep its own); a sub item renamed here never rewrites them.
          if (isMsmManagedGroup(g.id)) return g;
          let groupChanged = false;
          const newOptions = g.options.map(o => {
            const optItemId = o.itemId || o.item_id || null;
            const byOldName = !optItemId && oldKey && String(o.name || '').trim().toLowerCase() === oldKey;
            const nameFindsOther = byOldName && (() => { const r = resolveOptionItem(o, s.menuItems).item; return !!r && r.id !== id; })();
            const matchesId = optItemId === id
              || o.id === id
              || (typeof o.id === 'string' && o.id.endsWith(idTail))
              || (byOldName && !nameFindsOther);
            if (!matchesId) return o;
            if (o.name === newName) return o;
            groupChanged = true;
            touched++;
            return { ...o, name: newName };
          });
          return groupChanged ? { ...g, options: newOptions } : g;
        });
        if (touched > 0) {
          // Persist every group whose options changed (rare, so the parallel saves are
          // bounded), each against the group as this tab had it, so only the renamed
          // options are written and another window's option changes stand (27 Sep 2026).
          updatedGroups.forEach((g, i) => {
            if (g !== s.modifierGroupDefs[i]) groupSaves.push({ group: g, base: s.modifierGroupDefs[i] });
          });
          return { menuItems: items, modifierGroupDefs: updatedGroups };
        }
      }
      return { menuItems: items };
    });
    if (blocked) {
      // A refusal is a long sentence: it stays up long enough to read (MENU_TOAST_MS).
      if (!opts.quiet) useStore.getState().showToast?.(blocked, 'error', MENU_TOAST_MS);
      return Promise.resolve({ ok: false, outcome: 'blocked', words: blocked });
    }
    const rowOf = (list, iid) => (list || []).find(i => i.id === iid);
    const editRow = (w) => {
      const p = menuWriters.items.edit(w.id, w.patch, rowOf(before, w.id), rowOf(after, w.id), { quiet: !!(opts.quiet || w.derived) });
      // 23 Sep 2026: a Shared or Global product's edit follows to its copies at every other
      // venue (gated, coalesced, single-flight: scheduleScopedPropagation). 27 Sep 2026: only
      // once the database has ACCEPTED this save, and copied from the database's row, so an edit
      // refused as "changed in another window" never reaches another venue.
      if (w.main || w.cascade) {
        const keys = Object.keys(w.patch || {});
        p.then((r) => {
          if (savedForPropagation(r)) scheduleScopedPropagation((iid) => useStore.getState().menuItems.find(i => i.id === iid), w.id, keys, r.row || null);
        }).catch(() => {});
      }
      return p;
    };
    // 27 Sep 2026 (review round 3): what follows from this edit (the sizes' cascaded fields, a
    // parent's type flip, the new name in modifier group options) is saved only once the
    // product's own save has LANDED (lib/menuWriters.js runItemEditWrites). A save refused as
    // changed in another window used to change the sizes and the groups anyway; now they are
    // left alone, and the screen shows them as they were.
    return runItemEditWrites(writes, {
      editRow,
      onLanded: () => {
        if (!groupSaves.length) return;
        // A group save failure must NEVER fail the item save: warn so the operator re-checks the lists.
        Promise.all(groupSaves.map(({ group, base }) => useStore.getState()._saveModGroup(group, base)))
          .then(results => {
            if (results.some(r => r === false)) useStore.getState().showToast?.('Item saved. Modifier lists may need a manual refresh', 'warning');
          })
          .catch(() => useStore.getState().showToast?.('Item saved. Modifier lists may need a manual refresh', 'warning'));
      },
      onSkipped: () => {
        const followers = writes.filter(w => !w.main);
        if (!followers.length && !groupSaves.length) return;
        set(s => ({
          menuItems: putBackFollowers(s.menuItems, followers, before, after),
          // A renamed group goes back only while it is still exactly as this edit left it.
          ...(groupSaves.length ? { modifierGroupDefs: s.modifierGroupDefs.map(g => groupSaves.find(x => x.group === g)?.base || g) } : {}),
        }));
      },
    });
  },
  addMenuItem: item => {
    const base = item.price || item.basePrice || 0;
    const isSubitem = item.type === 'subitem';
    // DUPLICATE-NAME GUARD (v5.5.797) — a live top-level product may not share
    // a (trimmed, case-insensitive) name with another. Refuse + return null;
    // callers surface the visible error (store toasts don't render in BO).
    // 15 Dec 2026 (lib/menuRules.js rule 12): a sub item too (products and sub items share one
    // name space; sizes, spacers and archived items are left out). Every caller says the refusal
    // in its own words (nameTakenWords): Menu manager, the importer, the AI assistant.
    if (inNameRule(item)) {
      const wanted = item.menuName || item.name || 'New item';
      const dup = findNameClash(useStore.getState().menuItems, wanted);
      if (dup) {
        console.warn(`[store] addMenuItem blocked: an item called "${wanted}" already exists (${dup.id})`);
        return null;
      }
    }
    const newItem = {
      id:`m-${Date.now()}`, scope:'local', instructions:'', image:null, tags:[],
      // Subitems are hidden from POS/kiosk/online by default - they only appear in modifier groups
      visibility: isSubitem
        ? { pos:false, kiosk:false, online:false, onlineDelivery:false }
        : (item.visibility || { pos:true, kiosk:true, online:true, onlineDelivery:true }),
      sortOrder: useStore.getState().menuItems.length,
      ...item,
      menuName:    item.menuName    || item.name || 'New item',
      receiptName: item.receiptName || item.name || 'New item',
      kitchenName: item.kitchenName || item.name || 'New item',
      pricing: item.pricing || { base, dineIn:null, takeaway:null, collection:null, delivery:null },
      // 27 Sep 2026 (review round 3): stamped with its venue (venueAtBirth).
      ...venueAtBirth(),
    };
    // v5.5.797: AUTO-MODIFIABLE on create — a top-level product born with
    // modifier groups attached (clone, import, AI add) and the plain type
    // must be 'modifiable' or the till skips its options screen.
    if (!newItem.parentId && (newItem.type || 'simple') === 'simple' && (newItem.assignedModifierGroups?.length > 0)) {
      newItem.type = 'modifiable';
    }
    // Sold alone is stamped at birth, so what Back Office shows and what is saved agree from
    // the first save (lib/menuRules.js rule 6: the caller's choice is kept; with none, a sub
    // item is not sold alone and every other type is). It used to be left undefined here while
    // the save wrote true, so the switch read OFF until a refresh and then ON.
    newItem.soldAlone = resolveSoldAlone(newItem);
    // v5.5.961: new products are born with the venue's default tax rate stamped on
    // (same resolution as lib/tax.js), so pricing before/after setting up tax rates
    // never leaves items untaxed. An explicit taxRateId from the caller wins.
    // 27 Sep 2026: in Back Office only THIS venue's rates count (Leeds had none of its own
    // and every new product took Train Station's default from the last push). THIS venue is the
    // one this tab resolved (tabVenue), whatever another tab switched rpos-bo-location to.
    if (!newItem.taxRateId && newItem.type !== 'spacer') {
      const rates = isBackOfficeMode() ? venueTaxRates(useStore.getState().taxRates, tabVenue()) : (useStore.getState().taxRates || []);
      // 5.12.103 (Mozz Sandy, 25 Nov 2026): never at a venue that charges through a real tax
      // profile. The old rate comes before the profile, so the stamp made four new salad sizes
      // charge 7.45% where the venue charges 8.45% (lib/taxProfileWords.js rateForNewProduct).
      const st = useStore.getState();
      const stamp = rateForNewProduct({ taxRates: rates, taxProfiles: st.taxProfiles, venueDefaultProfileId: st.venueDefaultTaxProfileId, isMirror: isLegacyMirror });
      if (stamp) newItem.taxRateId = stamp;
    }
    set(s => ({ menuItems: [...s.menuItems, newItem] }));
    // 27 Sep 2026: a creation is an INSERT that never overwrites (lib/menuWriters.js). The row is
    // built when the write runs, from the live store row, so an edit made meanwhile is included.
    const created = menuWriters.items.create(newItem.id,
      () => menuItemRow(useStore.getState().menuItems.find(i => i.id === newItem.id) || newItem),
      { label: newItem.menuName, locationId: rowVenue(newItem) });
    // 23 Sep 2026: a new size under a Shared/Global product reaches every venue by
    // re-sending the product, which copies the size and re-points its groups.
    // 27 Sep 2026: once the size's own insert has LANDED (it used to be a fixed 800 ms wait, and
    // the re-send reads the sizes from the database), and setMenuItemScope re-reads the product
    // from the database first, so this tab's copy of it is never what travels.
    if (newItem.parentId) {
      const parent = useStore.getState().menuItems.find(i => i.id === newItem.parentId);
      if (parent && ['shared', 'global'].includes(parent.scope || 'local') && isMasterRow(parent)) {
        created.then((c) => {
          if (!c?.ok) return;
          return setMenuItemScope(parent, parent.scope).then((r) => {
            if (r && r.ok === false) reportSave('shared product size', r.error);
            if (r && Array.isArray(r.nameTaken) && r.nameTaken.length) useStore.getState().showToast?.(shareNameTakenSummary(r.nameTaken), 'warning', 9000);
          });
        }).catch((e) => reportSave('shared product size', e));
      }
    }
    return newItem;
  },

  // Get effective price for an order type
  // v4.7.7: per-menu pricing tiers. Resolution order:
  //   1. p.menus[menuId][channel]   — menu-specific channel price (e.g. Deliveroo takeaway)
  //   2. p.menus[menuId].all        — menu-wide flat (applies to every channel for this menu)
  //   3. p[channel]                 — channel default (the existing dineIn/takeaway/collection/delivery)
  //   4. p.base                     — fallback
  // Backward compatible: callers passing (item, orderType) still work — menuId is optional.
  // The precedence itself lives in src/lib/menuPricing.js (ONE resolver shared with the
  // kiosk, menu board, online and QR). This is a thin delegate so callers do not change.
  getItemPrice: (item, orderType = 'dineIn', menuId = null) => resolveItemPrice(item, orderType, menuId),

  // Reorder items within a category
  reorderMenuItems: (catId, fromIdx, toIdx) => {
    set(s => {
      const catItems = s.menuItems.filter(i => i.cat === catId).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
      const others   = s.menuItems.filter(i => i.cat !== catId);
      const moved    = [...catItems];
      const [item]   = moved.splice(fromIdx, 1);
      moved.splice(toIdx, 0, item);
      const reindexed = moved.map((it, idx) => ({ ...it, sortOrder: idx, ...('sort_order' in it ? { sort_order: idx } : {}) }));
      return { menuItems: [...others, ...reindexed] };
    });
  },

  // Reorder categories
  reorderCategories: (fromIdx, toIdx) => {
    set(s => {
      const cats = [...s.menuCategories];
      const [cat] = cats.splice(fromIdx, 1);
      cats.splice(toIdx, 0, cat);
      const reindexed = cats.map((c, idx) => ({ ...c, sortOrder: idx }));
      return { menuCategories: reindexed };
    });
  },
  duplicateMenuItem: id => {
    const source = useStore.getState().menuItems.find(i => i.id === id);
    if (!source) return;
    const dupe = { ...source, id:`m-${Date.now()}`, menuName:`${source.menuName} (copy)`, receiptName:`${source.receiptName} (copy)`, kitchenName:`${source.kitchenName} (copy)` };
    set(s => ({ menuItems: [...s.menuItems, dupe] }));
  },
  // v5.5.971: was two fire-and-forget .then(console.error) writes behind an optimistic
  // set() — the archive looked done and came straight back on the next refresh. Now
  // awaited, reported to saveHealth, and REVERTED locally when the DB refuses.
  // 24 Sep 2026: the Archived view asks the database. Rows already in memory win
  // (they may carry unsaved edits); everything else is merged in, mapped exactly
  // as a live row is.
  loadArchivedMenuItems: async () => {
    if (isMock) return { ok: true, added: 0 };
    try {
      const { data, error } = await fetchArchivedMenuItems();
      if (error) { reportSave('archived items', error); return { ok: false, error }; }
      const rows = (data || []).map(mapMenuItemRow);
      let added = 0;
      set((s) => {
        const have = new Set(s.menuItems.map((i) => i.id));
        const fresh = rows.filter((r) => !have.has(r.id));
        added = fresh.length;
        return fresh.length ? { menuItems: [...s.menuItems, ...fresh] } : {};
      });
      return { ok: true, added };
    } catch (e) { reportSave('archived items', e); return { ok: false, error: e }; }
  },
  archiveMenuItem: async id => {
    // v5.5.261: CASCADE — archiving a parent also archives all its variants.
    // Orphaned variants with no parent would break the menu display and create
    // ghost items that appear in reports but not on the POS.
    const _target = useStore.getState().menuItems.find(i => i.id === id);
    const itemName = _target?.menuName || _target?.name || 'Item';
    let flippedChildIds = [];
    set(s => {
      const target = s.menuItems.find(i => i.id === id);
      const childIds = target && !target.parentId
        ? s.menuItems.filter(i => i.parentId === id && !i.archived).map(i => i.id)
        : [];
      flippedChildIds = childIds;
      return {
        menuItems: s.menuItems.map(item => {
          if (item.id === id) return { ...item, archived: true };
          if (childIds.includes(item.id)) return { ...item, archived: true };
          return item;
        }),
      };
    });
    if (isMock) return true;
    // Only un-archive the rows THIS call flipped — anything already archived
    // before we started must stay archived.
    const unarchive = (ids) => set(s => ({
      menuItems: s.menuItems.map(it => ids.includes(it.id) ? { ...it, archived: false } : it),
    }));
    // v5.5.279: location_id guard on archive operations. Fall back to the async
    // resolve (same as archiveVariantRow) — with the 0-row check below, an
    // unresolved sync cache would otherwise read as a refused archive.
    // 27 Sep 2026: this tab's venue (tabVenue), never one another Back Office tab switched to.
    const locId = tabVenue() || await getLocationId().catch(() => null);
    const patch = { archived: true, parent_id: null, updated_at: new Date().toISOString() };
    // 27 Sep 2026: the narrow write runs in this product's save queue (after any edit of it
    // still on its way), and the row's new updated_at becomes this tab's compare and set token,
    // so this tab's next edit of it is not mistaken for a stale one.
    const stampSrv = (rows) => {
      const at = new Map((rows || []).map(r => [r.id, r.updated_at ?? null]));
      if (!at.size) return;
      for (const rid of at.keys()) menuWriters.items.markLanded(rid);
      set(s => ({ menuItems: s.menuItems.map(it => at.has(it.id) ? { ...it, srvAt: at.get(it.id), updated_at: at.get(it.id) } : it) }));
    };
    // 27 Sep 2026: with a time limit (MENU_WAIT_MS), so an archive that never answers does not
    // hold this product's later saves and every Push to POS. Out of time is put back below as
    // not archived; if it lands later the next venue read shows it archived.
    const { data, error } = await menuWriters.items.task(id, async () => {
      try {
        return await withTimeout(supabase.from('menu_items')
          .update(patch)
          .eq('id', id)
          .eq('location_id', locId)
          .select('id, updated_at'), MENU_WAIT_MS, 'item archive');
      } catch (e) { return { data: null, error: e }; }
    });
    // An update that matched NO rows comes back as a plain success with an empty body —
    // an RLS refusal, or a row scoped to another location, reads exactly like a save, and
    // the caller toasts "Archived" for an item still selling on every till. Ask for the id
    // back and treat nothing as the failure it is.
    const err = error || (!data?.length
      ? new Error('Item archive matched 0 rows — RLS blocked it or the row is scoped to another location')
      : null);
    reportSave('item archive', err);
    if (err) {
      unarchive([id, ...flippedChildIds]);
      useStore.getState().showToast?.(`"${itemName}" was NOT archived — it will come back on refresh. Check you're signed in, then try again`, 'error');
      return false;
    }
    stampSrv(data);
    // 23 Sep 2026: retiring a GLOBAL product retires it everywhere, sizes included,
    // and only once the database has accepted the archive here.
    // 27 Sep 2026: each copy is made from the database's row once ITS archive has landed, so a
    // size is scheduled only after the sizes' own write below comes back.
    const _archTarget = useStore.getState().menuItems.find(i => i.id === id);
    const _archGlobal = !!_archTarget && (_archTarget.scope || 'local') === 'global';
    const getArchRow = (iid) => useStore.getState().menuItems.find(i => i.id === iid);
    if (_archGlobal) scheduleScopedPropagation(getArchRow, id, ['archived']);
    // Archive children in DB too
    const children = useStore.getState().menuItems.filter(i => i.parentId === id);
    if (children.length > 0) {
      const { data: childRows, error: childErr } = await supabase.from('menu_items')
        .update(patch)
        .in('id', children.map(c => c.id))
        .eq('location_id', locId)
        .select('id, updated_at');
      const cErr = childErr || (!childRows?.length
        ? new Error('Variant archive matched 0 rows — RLS blocked it or the rows are scoped to another location')
        : null);
      reportSave('item archive (variants)', cErr);
      if (cErr) {
        // The parent DID archive, so only the variants are rolled back.
        unarchive(flippedChildIds);
        useStore.getState().showToast?.(`"${itemName}" was archived but its variants were NOT — they will reappear on refresh`, 'error');
        return false;
      }
      stampSrv(childRows);
      if (_archGlobal) {
        const landed = new Set((childRows || []).map(r => r.id));
        for (const cid of flippedChildIds) if (landed.has(cid)) scheduleScopedPropagation(getArchRow, cid, ['archived']);
      }
    }
    return true;
  },

  // ── Editable floor plan ────────────────────────────────────────────────────
  // Tables state already exists in `tables` — floor plan builder just edits positions
  updateTableLayout: (id, patch) => {
    // v5.9.4: LOCAL ONLY. The write is FloorPlanBuilder.confirmTable (compare-and-set against what
    // this tab last read, serialised per table). This used to upsert the whole row on every drag
    // mousemove with no conflict check, so an out of date Back Office tab could put back an old
    // name or a deleted table, and overlapping writes raced each other. The edit is marked
    // _pending (no push, broadcast or read can replace it under the operator) and gets a fresh
    // observation mark (_seq, a counter, never a clock).
    const seq = nextSeq();
    set(s => ({ tables: s.tables.map(t => t.id===id ? { ...t, ...patch, _seq: seq, _pending: true } : t) }));
  },
  addTableToLayout: async (table) => {
    // v5.5.2: stamp locationId at creation time so the cross-location guard has data to work with.
    let locId = null;
    try { locId = getActiveLocationSync() || await getLocationId(); } catch {}
    const wantLoc = table.locationId || locId || null;
    // v5.5.739: table labels must be unique per location — a duplicate "number" breaks seating,
    // session sync (matched by table) and reports. Backstop the UI guard here so no path creates one.
    const norm = (s) => String(s || '').trim().toLowerCase();
    const dup = useStore.getState().tables.some(t =>
      !t.parentId && !t.planRemoved && norm(t.label) === norm(table.label) &&
      (!t.locationId || !wantLoc || t.locationId === wantLoc));
    if (dup) {
      useStore.getState().showToast?.(`Table “${String(table.label || '').trim()}” already exists`, 'error');
      return;
    }
    // v5.9.4: LOCAL ONLY, flagged _isNew. FloorPlanBuilder.confirmTable INSERTS it (never an
    // upsert, so an id that already exists is refused rather than overwritten).
    const newTable = { id:`t-${Date.now()}`, status:'available', session:null, locationId: locId, ...table, _isNew: true, _pending: true, _seq: nextSeq() };
    // If caller passed an explicit locationId in `table`, that wins (spread above).
    set(s => ({ tables: [...s.tables, newTable] }));
  },
  // v5.9.4: `dbDeleted` = the caller (FloorPlanBuilder) has already deleted the row and checked it
  // is gone. Then this is local only: the second delete it used to send could fail on a network
  // blip, "forget" the tombstone and put the table back on the screen although the row was gone.
  // Without it, a delete is sent here, and the table is put back ONLY when the database provably
  // still holds the row (a probe read), never on a mere network error.
  removeTableFromLayout: (id, { dbDeleted = false, tomb = null } = {}) => {
    // v5.5.2: pull the table's locationId BEFORE we filter it out of state, so the DB delete
    // can be scoped to that exact location (defense against the cross-location-leak class).
    const tbl = useStore.getState().tables.find(t => t.id === id);
    const locId = tbl?.locationId || null;
    const removed = useStore.getState().tables.filter(t => t.id === id || t.parentId === id);
    // A delete is an explicit marker. Record the tombstone (every tab on this machine reads it;
    // Push to POS carries it to every till) so no merge can bring the table back. `tomb` is the
    // server's copy (deleted_at from floor_table_tombstones) when the caller has it.
    const tombLoc = locId || getActiveLocationSync() || null;
    const seq = nextSeq();
    recordTombstone(tombLoc, id, tomb?.at ? { at: tomb.at, srv: !!tomb.srv, seq, label: tbl?.label || null } : { at: Date.now(), srv: false, seq, label: tbl?.label || null });
    set(s => ({ tables: s.tables.filter(t => t.id!==id && t.parentId!==id) }));
    if (dbDeleted) { reportSave('table delete', null); return; }
    // v4.6.5 Bug 6: previously removed from local state only, so it re-appeared on every boot.
    // v5.5.971: PostgREST returns { error } on a RESOLVED promise, so check the outcome.
    const putBack = (err) => {
      reportSave('table delete', err);
      forgetTombstone(tombLoc, id);
      set(s => ({ tables: [...s.tables, ...removed.filter(r => !s.tables.some(t => t.id === r.id))] }));
      useStore.getState().showToast?.(`"${tbl?.label || 'Table'}" was NOT deleted, check you're signed in, then try again`, 'error');
    };
    const stillThere = async () => {
      try {
        if (!supabase) return false;
        let q = supabase.from('floor_tables').select('id').eq('id', id);
        if (locId) q = q.eq('location_id', locId);
        const { data, error } = await q.maybeSingle();
        return !error && !!data;
      } catch { return false; }
    };
    Promise.resolve(deleteFloorTable(id, locId))
      .then(async ({ error }) => {
        if (!error) { reportSave('table delete', null); return; }
        if (await stillThere()) putBack(error);
        else console.warn('[removeTableFromLayout] delete reported an error but the row is not there (or could not be checked); keeping the tombstone:', error?.message || error);
      })
      .catch(async e => {
        console.warn('[removeTableFromLayout] DB delete failed:', e?.message || e);
        if (await stillThere()) putBack(e);
      });
  },

  // ── Tables (source of truth for all orders) ──────────
  // v5.9.71 VENUE FENCE: the venue this tab BOOTED for (SyncBridge sets it). SessionSync publishes
  // for this venue only; sessions are tagged with it when they are created (lib/localSessions.js).
  bootLocationId: null,
  tables: isMock ? buildInitialTables() : [],

  // Helper to update a single table
  _updateTable: (id, patch) => set(s => ({ tables: s.tables.map(t => t.id===id ? { ...t, ...patch } : t) })),

  // Seat a table: create session, go to POS
  // v5.7.21: optional `booking` — the seated booking's identity + captured
  // prepay/deposit credit (minor units), stamped on the session so the POS
  // shows "Package X PAID" from seating and CheckoutModal applies the money
  // as a tender leg at close. Rides the session jsonb into active_sessions,
  // so it survives cross-device pickup like everything else on the session.
  seatTable: (tableId, { covers, server, customer, booking = null } = {}) => {
    // v4.6.67: pull the existing reservation's customer (if any) into the session
    // so the dine-in flow attributes loyalty automatically. v5.5.x: an explicit
    // `customer` (e.g. from Tables Ready seating a waitlist party) takes precedence —
    // this carries the guest's phone/profile onto the table so checkout can trigger
    // the loyalty flow (or use their existing membership) automatically.
    const tbl = get().tables.find(t => t.id === tableId);
    // 30 Sep 2026 (Barnsley KDS #58 "6 expired"): the order takes the guest, never the customer
    // RECORD's notes. A reservation saved the whole search row (customers.notes included), and
    // the kitchen reads the order customer's notes (lib/orderCustomerNotes.js).
    const seatCustomer = withoutRecordNotes(customer || tbl?.reservation?.customer || null);
    const session = {
      id: newSessionOrderId(),
      items: [], firedCourses: [],
      sentAt: null, covers, server,
      seatedAt: Date.now(), _loc: venueTag(), note: '', orderNote: '',
      subtotal: 0, total: 0,
      customer: seatCustomer,
      ...(booking ? { booking } : {}),
    };
    get()._updateTable(tableId, { status:'open', session, reservation:null });
    set({ activeTableId:tableId, surface:'pos', orderType:'dine-in' });
    // Auto-apply the customer's stored allergens (if any) on next visit.
    if (seatCustomer?.allergens?.length) {
      set({ allergens: [...seatCustomer.allergens] });
      get().showToast?.(`Allergen filter applied — ${seatCustomer.name} is allergic to ${seatCustomer.allergens.join(', ')}`, 'info');
    }
  },

  // Seat a table AND pre-populate its session with walk-in items.
  // v5.6.27: optional customer (bookings hand the guest across so dine-in
  // checkout gets loyalty + allergens, exactly like seatTable).
  // v5.7.21: optional `booking` — same contract as seatTable above.
  seatTableWithItems: (tableId, items, { covers, server, customer = null, booking = null }) => {
    const now = Date.now();
    const session = {
      id: newSessionOrderId(),
      items: items.map(i => ({ ...i, status:'pending' })),
      firedCourses: [], sentAt: null, covers, server,
      seatedAt: now, _loc: venueTag(), note: '', orderNote: '',
      subtotal: items.reduce((s,i)=>s+i.price*i.qty, 0),
      total: items.reduce((s,i)=>s+i.price*i.qty, 0) * 1.125,
      ...(customer ? { customer } : {}),
      ...(booking ? { booking } : {}),
    };
    get()._updateTable(tableId, { status:'open', session, reservation:null });
    if (customer?.allergens?.length) {
      set({ allergens: [...customer.allergens] });
      get().showToast?.(`Allergen filter applied — ${customer.name} is allergic to ${customer.allergens.join(', ')}`, 'info');
    }
    set({ newCheckFor:null });   // 24 Nov 2026: an order taken for a new check has landed on its table
    set({ activeTableId:tableId, surface:'pos', orderType:'dine-in', walkInOrder:null, customer:null });
    get().showToast(`Items moved to ${get().tables.find(t=>t.id===tableId)?.label}`, 'success');
  },

  // Merge walk-in items into an already-occupied table
  mergeItemsToTable: (tableId, newItems) => {
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        const items = [...t.session.items, ...newItems.map(i=>({...i, status:'pending'}))];
        const subtotal = items.reduce((s,i)=>s+i.price*i.qty, 0);
        return { ...t, session: { ...t.session, items, subtotal, total: subtotal*1.125 } };
      }),
      walkInOrder: null, customer: null, newCheckFor: null,
    }));
    set({ activeTableId:tableId, surface:'pos', orderType:'dine-in' });
    get().showToast(`Items merged into ${get().tables.find(t=>t.id===tableId)?.label}`, 'success');
  },

  // Split a table — create a child table (T1.2) with the given items
  splitTableCheck: (parentTableId, splitItems, staffName) => {
    const parent = get().tables.find(t => t.id === parentTableId);
    if (!parent) return;

    // The check number is the lowest one free (lib/tableChecks.js rule 1). Counting the children
    // reused a number once an earlier check had been paid, and the new check landed on a live id.
    const checkNum = nextCheckNumber(get().tables, parentTableId);
    const childLabel = checkLabelFor(parent.label, checkNum);
    const childId = checkIdFor(parentTableId, checkNum);

    const childSession = {
      id: newSessionOrderId(),
      items: splitItems.map(i => ({...i, status:'pending'})),
      firedCourses: [], sentAt: null,
      covers: parent.session?.covers || 2,
      server: staffName || parent.session?.server || 'Server',
      seatedAt: Date.now(), _loc: venueTag(), note: '', orderNote: '',
      subtotal: splitItems.reduce((s,i)=>s+i.price*i.qty, 0),
      total: splitItems.reduce((s,i)=>s+i.price*i.qty, 0) * 1.125,
    };

    // Remove split items from parent
    const parentItems = (parent.session?.items || []).filter(
      pi => !splitItems.some(si => si.uid === pi.uid)
    );
    const parentSub = parentItems.reduce((s,i)=>s+i.price*i.qty, 0);

    // Child table — same position as parent, flagged virtual
    const childTable = {
      ...parent,
      id: childId,
      label: childLabel,
      parentId: parentTableId,
      status: 'open',
      session: childSession,
      reservation: null,
    };

    set(s => ({
      tables: [
        ...s.tables.map(t => {
          if (t.id !== parentTableId) return t;
          const childIds = [...new Set([...(t.childIds||[]), childId])];
          // 24 Nov 2026: the first check is only rewritten when lines really left it. A table
          // whose first check is already paid has no session, and must not be handed an empty one.
          if (!t.session || parentItems.length === (t.session.items || []).length) return { ...t, childIds };
          const session = { ...t.session, items: parentItems, subtotal: parentSub, total: parentSub*1.125 };
          return { ...t, session, childIds };
        }),
        childTable,
      ],
      walkInOrder: null, customer: null, newCheckFor: null,
      activeTableId: childId, surface: 'pos', orderType: 'dine-in',
    }));
    get().showToast(`Check ${checkNum} created: ${childLabel}`, 'success');
  },

  // 24 Nov 2026 (Peter, Provo: "how do we open another check on the same table?"). New check on
  // the floor plan: the till opens as an order with no table, marked for this table. Nothing is
  // written to the table yet, so staff who back out leave no empty check behind. Send or Pay
  // then makes the check (POSSurface, through newCheckTarget and splitTableCheck).
  newCheckFor: null,   // { tableId, label } while an order is being taken for a new check
  startNewCheck: (tableId) => {
    const t = get().tables.find(x => x.id === tableId && !x.parentId);
    if (!t) return false;
    // A QR tab on the table is left alone: the new check is a separate till check beside it.
    if (!newCheckTarget(get().tables, tableId)) return false;
    set({ newCheckFor: { tableId, label: t.label || tableId }, activeTableId: null, surface: 'pos', orderType: 'dine-in' });
    return true;
  },
  cancelNewCheck: () => set({ newCheckFor: null }),

  // Open an already-seated table (go to its POS)
  openTableInPOS: (tableId) => {
    // A QR open-tab carries a held card pre-auth that ONLY OrdersHub force-close can capture. Opening
    // it in the POS to take a fresh payment would DOUBLE-charge (new charge + uncaptured hold) and the
    // close would write a source-less, un-cleaned check. Redirect to Orders Hub instead.
    const t = get().tables.find(x => x.id === tableId);
    // Same rule as clearTable: a QR tab that is still in the queue belongs to
    // Orders Hub, one whose row has gone belongs to whoever is standing at the till.
    if (qrCloseDecision({ session: t?.session, tableId, orderQueue: get().orderQueue }).block) {
      get().showToast('QR tab — close it from Orders Hub → Open QR tabs (captures the card hold + saves to history)', 'info');
      return;
    }
    set({ activeTableId:tableId, surface:'pos', orderType:'dine-in', newCheckFor:null });
  },

  // Save a table session without sending to kitchen — creates session if needed (seats the table)
  saveTableSession: (tableId, covers) => {
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId) return t;
        const session = t.session || {
          id: newSessionOrderId(),
          items: [], firedCourses: [], sentAt: null,
          covers: covers || 2,
          server: s.staff?.name || 'Staff',
          seatedAt: Date.now(), _loc: venueTag(),
          note: '', orderNote: '', subtotal: 0, total: 0,
        };
        // Update covers if changed
        const updatedSession = { ...session, covers: covers || session.covers };
        return { ...t, status: 'occupied', session: updatedSession };
      }),
    }));
  },

  // Close / clear a table after payment
  clearTable: (tableId, paymentInfo = {}) => {
    // QR open-tabs MUST be closed via OrdersHub force-close (captures the held pre-auth, writes a
    // source='qr' closed_check, marks the order_queue rounds collected + clears the session). The
    // floor-plan close path (recordClosedCheck) is QR-blind — it would lose the capture, write a
    // source-less check and orphan the queue/session. Block it and point the operator to Orders Hub.
    const qrTable = get().tables.find(t => t.id === tableId);
    // ...UNLESS the tab itself is gone. 21 Sep 2026, live: table t1 at Provo held
    // GBP 46 as a QR session whose order_queue row no longer existed, so this
    // refusal sent staff to an Orders Hub with nothing in it, the floor plan
    // called it "Removed table", and the money could not be closed by ANY route.
    // With no tab in the queue there is no hold to capture and nothing to orphan,
    // so the till closes it like any other check.
    const qrClose = qrCloseDecision({ session: qrTable?.session, tableId, orderQueue: get().orderQueue });
    if (qrClose.block) {
      get().showToast('QR tab — close it from Orders Hub → Open QR tabs (captures the card hold + saves to history)', 'info');
      return;
    }
    if (qrClose.reason === 'stranded') {
      console.warn('[clearTable] QR session with no open tab in the queue — closing it here rather than stranding it:', tableId);
    }
    // v5.5.792: PAYING MUST GUARANTEE PRODUCTION. If the check being paid still has
    // lines the kitchen never fired (never sent, or sent-but-held courses), fire them
    // ALL now in one combined send — course holds ignored, the customer is paying.
    // Gated on a real payment (method present) so a manual table clear/void never
    // fires the kitchen. Lines already sent+fired are excluded (no double-fire).
    // KDS insert / print / queue writes are training-gated at the leaf fns.
    if (paymentInfo?.method) {
      const closing = get().tables.find(t => t.id === tableId);
      const hasUnfired = closing?.session?.items?.some(i =>
        !i.voided && (i.status === 'pending' || (i.status === 'sent' && !i.fired)));
      if (hasUnfired) get().sendToKitchen({ fireAll: true, tableId });
    }
    // v5.5.851: closing the check by ANY tender cancels a terminal job still live for
    // it. Live wedge this fixes: staff sent the bill to the PAX, customer paid cash
    // instead, staff cashed off — the claimed job then held BOTH the reader and the
    // POS panel forever. The pax path itself can't self-cancel here: PaxTerminal
    // forgets its handle BEFORE complete() runs, so recallJob finds nothing. And
    // terminal_job_cancel is safe by construction — the server refuses the moment a
    // card may have been charged, so a mid-charge job is never yanked.
    try {
      const _locId = getActiveLocationSync();
      const _sess = get().tables.find(t => t.id === tableId)?.session;
      const _key = buildCheckKey({ locationId: _locId, tableId, sessionId: _sess?.id });
      const _handle = recallJob(_key);
      if (_handle?.jobId) {
        const _jobId = _handle.jobId;
        // v5.5.903: that job may have DEBITED A GIFT CARD when it was dispatched — the
        // PAX path commits at dispatch, not at close (CheckoutModal.startTerminalJob).
        // Cancelling it leaves the debit with no check to live on, so it has to go back
        // on the card. EXCEPT where the check we are recording instead legitimately
        // claims the same leg (staff backed out to cash, and the idempotent re-commit
        // booked it here): reversing that one would hand the customer the goods AND
        // their balance back.
        const _claimedKeys = giftLegs({ giftCard: giftRecordFrom(paymentInfo) })
          .map(g => g?.idempotency_key).filter(Boolean);
        cancelTerminalJob(_jobId)
          .then(r => {
            // ONLY a server-confirmed cancel proves no card was charged. A refusal
            // (ALREADY_CAPTURED, or mid-charge) means the sale may still settle and be
            // closed by the reconciler WITH that gift leg recorded on it — never
            // reverse on a refusal, or the card is credited for a check that kept it.
            if (!r?.ok) { console.warn('[clearTable] terminal job not cancellable:', r?.reason || r?.status); return undefined; }
            return get()._reverseTerminalJobGift(_jobId, _claimedKeys, 'Card machine payment cancelled at the POS');
          })
          .catch(() => {});
        forgetJob(_key);
      }
    } catch { /* never block a cash-off on cleanup */ }
    get().recordClosedCheck(tableId, paymentInfo);
    get()._dropTableFromFloor(tableId);
  },

  // Remove a table (and its children) from the floor and clear it as the active table.
  // Extracted from clearTable so the terminal-job reconciler can drop a table it has
  // closed WITHOUT re-recording the check. Idempotent — a table already gone is a no-op.
  _dropTableFromFloor: (tableId) => {
    // lib/tableChecks.js afterCheckDropped: a child check is removed (its parent is freed when it
    // was the last one and the parent holds no lines); a first check is cleared and every other
    // check that still holds lines STAYS. Until 24 Nov 2026 closing the first check dropped all
    // the others, so an unpaid T6.2 left the floor when T6 was paid.
    set(s => ({ tables: afterCheckDropped(s.tables, tableId) }));
    set(s => ({ activeTableId: s.activeTableId === tableId ? null : s.activeTableId }));
  },

  // Add/remove reservation — since v5.6.27 a reservation IS a booking (Peter,
  // 11 Aug: bookings replace the thin per-table reservation entirely). The
  // signature survives for existing call sites; the body writes through the
  // bookings slice. The Tables screen derives its "reserved" display from
  // upcomingBookingForTable — table.reservation is no longer persisted state.
  setReservation: (tableId, res) => {
    if (!res) {
      const b = get().upcomingBookingForTable?.(tableId);
      if (b) get().cancelBooking?.(b.id, { reason: 'cancelled at the table' });
      get()._updateTable(tableId, { status: 'available', reservation: null });
      return;
    }
    const customer = res.customer
      ? { ...res.customer, name: res.customer.name || res.name, phone: res.customer.phone || res.phone }
      : { name: res.name || 'Guest', phone: res.phone || null };
    get().createBooking?.({
      covers: res.partySize || 2,
      time: res.time,
      date: res.date || undefined,           // createBooking defaults to today
      tables: [tableId],
      primaryTableId: tableId,
      customerId: res.customer?.customerId || res.customer?.id || null,
      customer,
      note: res.notes || '',
      source: 'pos',
    }).then((r) => {
      if (!r?.ok) {
        get().showToast?.(r?.error === 'table_taken'
          ? 'That table is already booked for this time'
          : `Reservation NOT saved: ${r?.message || r?.error || 'write refused'}`, 'error');
      }
    }).catch(() => {});
  },

  // Update covers count mid-service
  updateCovers: (tableId, covers) => {
    set(s => ({
      tables: s.tables.map(t =>
        t.id === tableId && t.session
          ? { ...t, session: { ...t.session, covers } }
          : t
      ),
    }));
  },

  // Transfer or combine a table's session onto another table.
  // v4.6.28:
  //   - Destination empty: straight transfer (session moves across, source freed).
  //   - Destination has a session: COMBINE — destination keeps its items and we
  //     append the source's items. Covers sum, totals recomputed.
  //   - If the source had any sent items, a transfer-notice docket is fired to
  //     every centre that saw any of those items, so kitchen/expo sees the new
  //     location for already-prepared food.
  transferTable: (fromId, toId) => {
    const { tables } = get();
    const from = tables.find(t => t.id === fromId);
    const to   = tables.find(t => t.id === toId);
    if (!from?.session || !to) return;

    const destHasSession = !!to.session;
    const fromItems = from.session.items || [];
    const toItems   = to.session?.items || [];
    // 5.12.123: a line the kitchen never had (a Combo's own line, a gift card) is not on the notice.
    const sentItems = fromItems.filter(i => i.status === 'sent' && !i.voided && !i.noKitchen);

    const mergedItems = destHasSession ? [...toItems, ...fromItems] : fromItems;
    const mergedSubtotal = mergedItems.reduce((s, i) => s + (i.price||0)*(i.qty||1), 0);
    // absorbedSessions = the ids of every session merged INTO this one. The
    // reconciler's one-session-one-table guards key on session id, and a combine
    // makes the source's id vanish into the destination's; without this lineage a
    // device that slept through the combine would self-heal the source table back
    // onto the floor with its items, next to the merged copy.
    const mergedSession = destHasSession
      ? {
          ...to.session,
          items: mergedItems,
          covers: (to.session.covers || 0) + (from.session.covers || 0),
          subtotal: mergedSubtotal,
          total: mergedSubtotal * 1.125,
          absorbedSessions: [...new Set([
            ...(to.session.absorbedSessions || []),
            ...(from.session.absorbedSessions || []),
            from.session.id,
          ].filter(Boolean))],
        }
      : { ...from.session, items: mergedItems, subtotal: mergedSubtotal, total: mergedSubtotal * 1.125 };

    set(s => ({
      tables: s.tables.map(t => {
        if (t.id === fromId) return { ...t, status:'available', session:null, childIds:[] };
        if (t.id === toId)   return { ...t, status:'occupied', session: mergedSession, reservation:null };
        return t;
      }),
      activeTableId: toId,
    }));

    // Persist the move NOW, not on the debounced flush. The debounce plus the
    // delete-pass grace left the source's active_sessions row alive for ~4s, and
    // the SessionReconciler re-adds any DB-open table missing from the store
    // every 10s, so a tick in that window resurrected the source table and the
    // party appeared on BOTH tables with the items duplicated (26 Aug: T1→T3,
    // then →B6). An operator transfer is deliberate; it writes through at once.
    persistTransfer(fromId, toId).catch(e => console.warn('[transferTable] persist failed:', e?.message || e));

    if (sentItems.length) {
      try {
        const routingConfig = (() => {
          try {
            const stored = get().printRouting;
            if (stored?.centres?.length) return stored;
            return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
          } catch { return { centres: [], routing: {} }; }
        })();
        const byCenter = {};
        // A table transfer is an eat in order by definition.
        const routingCtx = makeRoutingCtx('dine-in');
        sentItems.forEach(item => {
          const centres = resolveCentresForItem(item, routingConfig, routingCtx).centreIds;
          centres.forEach(cid => {
            if (!byCenter[cid]) byCenter[cid] = [];
            byCenter[cid].push(item);
          });
        });
        const centrePrinterName = (centreId) => {
          const c = routingConfig.centres?.find(x => x.id === centreId);
          return c?.printer?.name || c?.name || 'Kitchen';
        };
        Object.entries(byCenter).forEach(([centreId, items]) => {
          get().routePrintJob({
            centreId,
            printerName: centrePrinterName(centreId),
            fromTable: from.label,
            tableLabel: to.label,
            items: items.map(i => ({
              qty: i.qty,
              name: tillKitchenName(i),
              mods: i.mods,
              course: i.course,
            })),
            server: from.session?.server || to.session?.server || '',
            type: 'transfer-notice',
          });
        });
      } catch (err) {
        // A printing failure must never block the in-memory transfer.
        console.warn('[transferTable] transfer notice failed:', err);
      }
    }

    get().showToast(
      destHasSession
        ? `Combined ${from.label} into ${to.label}`
        : `Transferred to ${to.label}`,
      'success'
    );
  },

  // ── Active table context ───────────────────
  activeTableId: null,
  setActiveTableId: id => set(id ? { activeTableId:id, newCheckFor:null } : { activeTableId:id }),

  getActiveTable: () => get().tables.find(t => t.id === get().activeTableId) || null,

  // ── Add item to active table's session ────
  addItem: (item, mods=[], pizzaConfig=null, opts={}) => {
    const { activeTableId, staff, tables } = get();
    const qty = opts.qty || 1;
    // v4.5.5 / v4.5.7: the unit price the cart charges. The branch (no linePrice
    // = resolved price; linePrice == base * qty = the dumb-base shortcut, swap in
    // the resolved price; otherwise scale the modifier-laden line by the
    // resolved / base ratio) now lives in src/lib/menuPricing.js cartUnitPrice so
    // node --test covers it. It is passed the store's activeMenuId (mirrored from
    // the till's resolver) so the tier the tile shows is the tier the cart
    // charges; before, the charge path never read the menu and charged base
    // while the tile showed the lunch price.
    const _currentOrderType = get().orderType;
    // 19 Oct 2026 (v5.11.78, channel parity): the call and its fallback live in lib/tillLine.js,
    // which a bar tab round now calls too. Same maths, byte for byte.
    const price = tillLineUnitPrice(item, _currentOrderType, get().activeMenuId, opts.linePrice, qty);
    // v5.11.81: a row with no price set is never sold for 0.00 (menuPricing.hasNoSellPrice, the
    // multi site menu's "no price" rule). Paid options can still price it.
    if (refusesNoPriceLine(item, _currentOrderType, get().activeMenuId, price)) {
      get().showToast?.(`${opts.displayName || item.name} has no price set. Set one in Back Office before selling it.`, 'error');
      return null;
    }
    // 5.12.115 (lib/soldAs.js; Peter, 26 Nov 2026: wine is dine in only): a product is never added
    // to an order of a type it is not sold on, whichever way it was asked for (a tile, a scan, a
    // search, the assistant). A floor table is always dine in. A booking's pre ordered line is
    // what the guest already chose and paid towards, so it is left alone.
    const _soldAsType = activeTableId ? 'dine-in' : _currentOrderType;
    if (!opts.fromPreorder && !isSoldAs(item, _soldAsType, get().menuItems)) {
      get().showToast?.(notSoldAsWords({ ...item, name: opts.displayName || item.name, menuName: null }, _soldAsType, activeWord), 'error');
      return null;
    }
    // 5.12.123: a Combo with steps is never one plain line (it would be sold at the set price with
    // nothing in it, and print in the kitchen as itself). The POS builds it through addCombo; every
    // other way of adding a product (the phone POS, voice order, the assistant, a scan) is refused
    // here in words. A Combo with no steps is the product it always was.
    if (comboHasSteps(item)) {
      get().showToast?.(comboNotHereWords(item), 'error');
      return null;
    }
    const newItem = {
      uid: uid(), itemId: item.id,
      name: opts.displayName || item.name,
      // Triple-naming: snapshot the item's explicit kitchen/receipt names onto
      // the line (null when not set — see itemDisplay.js). KDS tickets read
      // kitchenName || name (createKdsTickets), receipts read receiptName ||
      // name (printer.js / sendReceipt.js). The POS order panel keeps `name`.
      kitchenName: kitchenOverride(item),
      receiptName: receiptOverride(item),
      price, qty, mods: mods||[], notes: opts.notes||'',
      pizzaConfig, allergens: item.allergens||[],
      centreId: item.centreId,
      // v5.5.259: Variants use the parent's category. Variant rows in the DB
      // can have a stale/wrong cat from creation or reassignment bugs.
      // (19 Oct 2026: lib/tillLine.js tillLineCat, shared with the bar tab round.)
      cat: tillLineCat(item, useStore.getState().menuItems),
      // Round 1 fix (19 Oct 2026): and its "Also in" categories, so an automatic deal reaches the
      // item here as it does on the kiosk, online, QR and the server (lib/tillLine.js lineCategories).
      ...tillLineCats(item, useStore.getState().menuItems),
      parentId: item.parentId || null,
      // v5.5.338: variants inherit the parent's tax settings (default rate +
      // per-order-type overrides). Variant rows store empty tax_overrides, so
      // without this a sized item's takeaway/zero-rate override is lost and it's
      // taxed at the default rate. Mirrors the category inheritance above.
      ...(() => {
        // 19 Oct 2026 (v5.11.78, channel parity): the size rule is lib/taxRefs.js sizeTaxRefs, the
        // one copy every channel (kiosk, QR close, online, catering, HubRise, bar tabs) now calls,
        // through lib/tillLine.js tillLineTaxRefs. Same maths as before, byte for byte.
        // 27 Sep 2026 (review of the Leeds tax fix): a rate id this till does not hold (another
        // venue's, or a deleted rate) resolved to NO rate and the line booked no VAT, silently.
        // It is dropped here, so the line takes this venue's default rate like any product with no
        // rate, on every till (lib/venueTaxRates.js lineTaxRefs), and the till says so in its log.
        // 8 Oct 2026 (D4): the line also carries WHY (taxFallback), so the tax engine records it on
        // the sale (tax_breakdown.fallbacks) and the owner sees it, not only the console.
        const refs = tillLineTaxRefs(item, useStore.getState().menuItems, useStore.getState().taxRates);
        if (refs.dropped.length) console.warn('[tax] product', item.id, 'names rate id(s)', refs.dropped.join(', '), 'that this venue does not have: charged at the venue default instead');
        return tillLineTaxFields(refs);
      })(),
      seat: 'shared',
      course: (() => {
        const cats = useStore.getState().menuCategories || [];
        const cat = cats.find(c => c.id === item.cat) ||
                    cats.find(c => c.id === item.cats?.[0]) ||
                    (item.parentId ? cats.find(c => c.id === (useStore.getState().menuItems||[]).find(m=>m.id===item.parentId)?.cat) : null);
        return cat?.defaultCourse ?? 1;
      })(),
      fired: (() => {
        const cats = useStore.getState().menuCategories || [];
        const cat = cats.find(c => c.id === item.cat) ||
                    cats.find(c => c.id === item.cats?.[0]) ||
                    (item.parentId ? cats.find(c => c.id === (useStore.getState().menuItems||[]).find(m=>m.id===item.parentId)?.cat) : null);
        return (cat?.defaultCourse ?? 1) === 0;
      })(),
      status: 'pending',
    };

    // Decrement daily count if set (respects qty per v4.6.11)
    if (item.id) get().decrementDailyCount(item.id, qty);
    // v5.5.189: also decrement daily counts for modifier options that reference
    // menu items (e.g. "Bueno Donut" as a sub-item in a "Box of 3" combo).
    // Each mod's usage = (mod.qty || 1) per parent unit × parent qty.
    if (mods?.length) {
      mods.forEach(mod => {
        if (mod.itemId) get().decrementDailyCount(mod.itemId, (mod.qty || 1) * qty);
      });
    }

    if (activeTableId) {
      // Add to the table's session
      set(s => ({
        tables: s.tables.map(t => {
          if (t.id !== activeTableId) return t;
          const session = t.session || { id:newSessionOrderId(), items:[], firedCourses:[], sentAt:null, covers:2, server:staff?.name||'Staff', seatedAt:Date.now(), _loc:venueTag(), note:'', orderNote:'', subtotal:0, total:0 };
          const items = [...session.items, newItem];
          const subtotal = items.reduce((s,i)=>s+i.price*i.qty, 0);
          return { ...t, status:t.status==='available'?'open':t.status, session:{ ...session, items, subtotal, total:subtotal*1.125, lastUpdated: Date.now() } };
        }),
      }));
    } else {
      // Walk-in / takeaway: use standalone order
      set(s => {
        const items = [...(s.walkInOrder?.items||[]), newItem];
        const subtotal = items.reduce((a,i)=>a+i.price*i.qty, 0);
        return { walkInOrder:{ ...(s.walkInOrder||{id:newSessionOrderId()}), items, subtotal, total:subtotal } };
      });
    }
    // v5.11.81 round 1: the line added (null above when a row with no price is refused), so a
    // screen shows "added" only for a line that really was added.
    return newItem;
  },

  addCustomItem: (name, price, notes) => {
    const { activeTableId, staff } = get();
    const newItem = { uid:uid(), itemId:'custom', name, price:parseFloat(price)||0, qty:1, mods:[], notes, allergens:[], seat:'shared', course:1, fired:false, status:'pending' };
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if (t.id!==activeTableId) return t;
        const session = t.session||{ id:newSessionOrderId(), items:[], firedCourses:[], sentAt:null, covers:2, server:staff?.name||'Staff', seatedAt:Date.now(), _loc:venueTag(), note:'', orderNote:'', subtotal:0, total:0 };
        const items=[...session.items, newItem];
        const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
        return {...t, session:{...session, items, subtotal, total:subtotal*1.125, lastUpdated: Date.now()}};
      }) }));
    } else {
      set(s=>{const items=[...(s.walkInOrder?.items||[]),newItem];return{walkInOrder:{...(s.walkInOrder||{id:newSessionOrderId()}),items}};});
    }
  },

  // 29 Oct 2026 (v5.11.118, Drop C): one gift card sold at the till = one line (two cards = two
  // lines). `amountMinor` is whole minor units, 500..50000 (giftCardLine.cleanGiftAmountMinor).
  // The line is outside tax, never discounted, earns no loyalty, has no stock and never goes to
  // the kitchen (giftCardLine.js). Added to the table session or the walk in order exactly as a
  // custom item is. Returns the line, or null when the amount is refused.
  addGiftCardLine: (amountMinor) => {
    const minor = cleanGiftAmountMinor(Number(amountMinor) / 100);
    if (minor == null) return null;
    const { activeTableId, staff } = get();
    const newItem = giftCardSaleLine(minor, uid());
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if (t.id!==activeTableId) return t;
        const session = t.session||{ id:newSessionOrderId(), items:[], firedCourses:[], sentAt:null, covers:2, server:staff?.name||'Staff', seatedAt:Date.now(), _loc:venueTag(), note:'', orderNote:'', subtotal:0, total:0 };
        const items=[...session.items, newItem];
        const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
        return {...t, session:{...session, items, subtotal, total:subtotal*1.125, lastUpdated: Date.now()}};
      }) }));
    } else {
      set(s=>{const items=[...(s.walkInOrder?.items||[]),newItem];return{walkInOrder:{...(s.walkInOrder||{id:newSessionOrderId()}),items}};});
    }
    return newItem;
  },

  // ── COMBO PRODUCTS (5.12.123, stage 1; the rules are lib/combo.js) ─────────
  //
  // Peter, 27 Nov 2026: "composite product ... Step 1 ... add the products for this step set rules
  // around it ... keeps price or is part of set price", and "we need this to go to the KDS and
  // kitchen correctly not as sub items but as normal order where the products just show without
  // the master product".
  //
  // A finished Combo is ONE line with the set price that never reaches the kitchen (noKitchen) and
  // ONE REAL line per pick (the product's own id, options, course, routing and stock), all sharing a
  // comboId. They are added together, and every line action in this store treats them as one:
  //   remove, void, seat, discount, refund   the whole Combo (removeCombo, voidGroup, comboDiscount)
  //   quantity                               refused in words (every unit is its own pick)
  //   order type switch                      a pick keeps its own rule (lib/comboLines.js repricedPickLine)
  // The lines themselves are built in ONE place, lib/comboLines.js comboOrderLines.

  // The order on the POS (the active table's session, else the walk in order) with its lines
  // changed by fn, in ONE write. create: start the session or the order when there is none.
  _withOrderItems: (fn, { create = false } = {}) => {
    const { activeTableId, staff } = get();
    const sum = (items) => items.filter(i => !i.voided).reduce((a, i) => a + i.price * i.qty, 0);
    if (activeTableId) {
      set(s => ({
        tables: s.tables.map(t => {
          if (t.id !== activeTableId) return t;
          if (!t.session && !create) return t;
          const session = t.session || { id:newSessionOrderId(), items:[], firedCourses:[], sentAt:null, covers:2, server:staff?.name||'Staff', seatedAt:Date.now(), _loc:venueTag(), note:'', orderNote:'', subtotal:0, total:0 };
          const items = fn(session.items || []);
          const subtotal = sum(items);
          return { ...t, status: create && t.status==='available' ? 'open' : t.status, session:{ ...session, items, subtotal, total:subtotal*1.125, lastUpdated: Date.now() } };
        }),
      }));
    } else {
      set(s => {
        if (!s.walkInOrder && !create) return {};
        const items = fn(s.walkInOrder?.items || []);
        const subtotal = sum(items);
        return { walkInOrder:{ ...(s.walkInOrder||{id:newSessionOrderId()}), items, subtotal, total:subtotal } };
      });
    }
  },

  // What the POS knows right now, for the Combo rules (86, daily counts, Sold as, hidden by head
  // office, required options). The Combo screen and addCombo read the SAME context.
  comboContext: (item, { giveBack = null } = {}) => {
    const st = get();
    return comboPosContext({
      item, menuItems: st.menuItems || [], eightySixIds: st.eightySixIds || [], dailyCounts: st.dailyCounts || {},
      orderType: st.activeTableId ? 'dine-in' : st.orderType,
      modifierGroupDefs: st.modifierGroupDefs || [], instructionGroupDefs: st.instructionGroupDefs || [],
      giveBack,
      // A pick that keeps its own price is a sale of that product: never 0.00 for a product with no
      // price set (menuPricing.refusesNoPriceLine, the rule addItem applies to every line).
      noPriceLine: (row, extras = 0) => refusesNoPriceLine(row, st.orderType, st.activeMenuId, tillLineUnitPrice(row, st.orderType, st.activeMenuId, null, 1) + (Number(extras) || 0)),
    });
  },

  // Add one finished Combo: its own line and one line per pick, together or not at all.
  //   item    the Combo product (a menu row of type 'combo' with steps)
  //   picks   lib/combo.js picks ({ stepId, entryId, itemId, mods, notes, answers, configured })
  //   opts    { comboId, at, seat, discount }: only when a Combo already on the order is changed
  // Returns { ok: true, comboId, lines } or { ok: false, words } (the words are also shown).
  addCombo: (item, picks, opts = {}) => {
    const st = get();
    const fail = (words) => { if (!opts.quiet) st.showToast?.(words, 'error'); return { ok: false, words }; };
    const name = item?.menuName || item?.name || 'That product';
    if (!comboHasSteps(item)) return fail(`${name} has no steps to pick from.`);
    const orderType = st.orderType;
    const menuId = st.activeMenuId;
    const soldType = st.activeTableId ? 'dine-in' : orderType;
    const menuItems = st.menuItems || [];
    if ((st.eightySixIds || []).includes(item.id)) return fail(`${name} is 86'd`);
    if (!isSoldAs(item, soldType, menuItems)) return fail(notSoldAsWords(item, soldType, activeWord));
    const priceOf = (row) => tillLineUnitPrice(row, orderType, menuId, null, 1);
    const setPrice = priceOf(item);
    // A Combo with no price set is never sold for 0.00 (menuPricing.hasNoSellPrice, as addItem).
    if (refusesNoPriceLine(item, orderType, menuId, setPrice)) return fail(`${name} has no price set. Set one in Back Office before selling it.`);
    const ctx = get().comboContext(item, { giveBack: opts.giveBack || null });
    const own = ctx.remainingOf(item.id);
    if (own != null && own < 1) return fail(`${name} is out of stock`);
    // The last word on the rules: every step, every pick's size and required options, and the
    // daily counts across all the picks together. Nothing is added when anything is missing.
    const missing = comboMissing(comboSteps(item), picks, ctx);
    if (missing) return fail(missing);
    const comboId = opts.comboId || newComboId();
    const built = comboOrderLines({
      item, comboId, picks, setPrice, priceOf, uid: comboLineUid,
      menuItems, menuCategories: st.menuCategories || [], taxRates: st.taxRates || [],
    });
    built.dropped.forEach(d => console.warn('[tax] product', d.itemId, 'names rate id', d.rateId, 'that this venue does not have: charged at the venue default instead'));
    let lines = built.lines;
    if (opts.seat != null) lines = lines.map(l => ({ ...l, seat: opts.seat }));
    if (opts.discount) lines = comboDiscount(lines, lines[0], opts.discount);
    // Daily counts: the Combo itself, every pick (a size also counts against its product) and
    // every option that is linked to a product, exactly as addItem takes them.
    lines.forEach(l => {
      get().decrementDailyCount(l.itemId, 1);
      (l.mods || []).forEach(m => { if (m.itemId) get().decrementDailyCount(m.itemId, m.qty || 1); });
    });
    const at = Number.isInteger(opts.at) ? opts.at : null;
    get()._withOrderItems(items => (at != null && at <= items.length ? [...items.slice(0, at), ...lines, ...items.slice(at)] : [...items, ...lines]), { create: true });
    return { ok: true, comboId, lines };
  },

  // Take a Combo off the order: every line of it. A Combo with a line at the kitchen is never
  // removed (it is voided, with a manager, like any sent line).
  removeCombo: (comboId) => {
    const items = get().getPOSItems();
    const lines = items.filter(i => i.comboId === comboId);
    if (!lines.length) return false;
    if (comboIsSent(items, comboId)) { get().showToast?.('This Combo has gone to the kitchen. Void it to take it off.', 'error'); return false; }
    get()._restoreDailyCounts(lines);
    get()._withOrderItems(list => list.filter(i => i.comboId !== comboId));
    return true;
  },

  // Change ONE pick's own options (or its size) on a Combo that has not gone to the kitchen.
  //   target   the row now sold: the product, or the size picked in the option flow
  // The pick's price follows its own rule again (0.00 or its own price, its bump, its options).
  configureComboPick: (itemUid, { target, mods = [], notes = '', answers = null } = {}) => {
    const st = get();
    const items = st.getPOSItems();
    const line = items.find(i => i.uid === itemUid);
    if (!isComboPick(line) || line.voided || !target) return false;
    if (comboIsSent(items, line.comboId)) { st.showToast?.(COMBO_WORDS.sentChange, 'error'); return false; }
    const menuItems = st.menuItems || [];
    // Only the product the step lists, or one of its sizes.
    const entryId = line.comboEntryId ?? line.itemId;
    const targetParent = target.parentId ?? target.parent_id ?? null;
    if (target.id !== entryId && targetParent !== entryId) return false;
    const orderType = st.orderType;
    const next = changedPickLine({
      line, target, mods, notes, answers,
      priceOf: (row) => tillLineUnitPrice(row, orderType, st.activeMenuId, null, 1),
      menuItems, menuCategories: st.menuCategories || [], taxRates: st.taxRates || [],
    });
    if (!next) return false;
    // Daily counts. `held` and `want` count a size against its product too (what the counts hold).
    const rowsById = new Map(menuItems.filter(Boolean).map(r => [r.id, r]));
    const unitsOf = (l, rows) => unitsUsed([{ itemId: l.itemId, mods: l.mods }], { rowsById: rows });
    const held = unitsOf(line, rowsById);
    const want = unitsOf(next, rowsById);
    // The new units must be there, with this pick's own units counted as free (an option linked to
    // a product with none left, a size that ran out). What the line already holds is never refused.
    const ctx = st.comboContext(null, { giveBack: held });
    const label = (id) => rowsById.get(id)?.menuName || rowsById.get(id)?.name || 'That';
    for (const [id, units] of want) {
      if (ctx.eightySix.has(id) && !held.has(id)) { st.showToast?.(`${label(id)} is 86'd`, 'error'); return false; }
      const left = ctx.remainingOf(id);
      if (left != null && units > left) { st.showToast?.(`Only ${Math.max(0, left)} × ${label(id)} left`, 'error'); return false; }
    }
    // They move only by what changed (giving a unit back and taking it again would say "sold out"
    // twice). No rows here: decrementDailyCount passes a size on to its product itself.
    const before = unitsOf(line, new Map());
    const after = unitsOf(next, new Map());
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const delta = (after.get(id) || 0) - (before.get(id) || 0);
      if (delta) get().decrementDailyCount(id, delta);
    }
    get()._withOrderItems(list => list.map(i => (i.uid === itemUid ? next : i)));
    return true;
  },

  // "Another the same": the same Combo with the same picks and options, as a Combo of its own.
  duplicateCombo: (comboId) => {
    const st = get();
    const lines = st.getPOSItems().filter(i => i.comboId === comboId && !i.voided);
    const parent = lines.find(isComboParent);
    const item = parent ? (st.menuItems || []).find(m => m.id === parent.itemId) : null;
    if (!item) { st.showToast?.('That Combo is not on the menu any more.', 'error'); return { ok: false }; }
    return get().addCombo(item, picksFromLines(lines, () => comboLineUid()));
  },

  removeItem: (itemUid) => {
    const { activeTableId } = get();
    // v4.6.11: restore daily count for the removed item (only if it was never sent —
    // sent items can't be removed via this path, only voided). Look up before mutation.
    const sourceItems = activeTableId
      ? (get().tables.find(t => t.id === activeTableId)?.session?.items || [])
      : (get().walkInOrder?.items || []);
    const removed = sourceItems.find(i => i.uid === itemUid);
    // 5.12.123: any line of a Combo names the whole Combo (lib/combo.js): it is removed as one.
    if (isComboLine(removed)) { get().removeCombo(removed.comboId); return; }
    if (removed && !removed.voided && removed.status !== 'sent') {
      get().decrementDailyCount(removed.itemId, -(removed.qty || 1));
      // v5.5.189: restore modifier sub-item counts too
      (removed.mods || []).forEach(mod => {
        if (mod.itemId) get().decrementDailyCount(mod.itemId, -((mod.qty || 1) * (removed.qty || 1)));
      });
    }
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        const items=t.session.items.filter(i=>i.uid!==itemUid);
        const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
        return {...t, session:{...t.session, items, subtotal, total:subtotal*1.125}};
      })}) );
    } else {
      set(s=>{const items=(s.walkInOrder?.items||[]).filter(i=>i.uid!==itemUid);return{walkInOrder:{...s.walkInOrder,items}};});
    }
  },

  // v5.5.644: clear ONLY the unsent draft (status 'pending', not voided) on a
  // table. Sent items and the table session are preserved. This replaces the old
  // POS "Clear → clearTable" path, which wiped a whole occupied table's order
  // (incl. already-sent food) with no payment — a data-loss / lost-table risk.
  // To remove a SENT item you must void it (auditable); to discard the draft you
  // built but haven't fired, use this. Daily counts are restored per discarded
  // line + its modifier sub-items, mirroring removeItem.
  clearDraftItems: (tableId) => {
    const table = get().tables.find(t => t.id === tableId);
    // 5.12.123: a Combo with any line at the kitchen is sent as a whole: its unsent lines stay
    // (it is voided as one, never half cleared).
    const all = table?.session?.items || [];
    const isDraft = draftLineTest(all);
    const draft = all.filter(isDraft);
    if (!draft.length) return;
    draft.forEach(removed => {
      get().decrementDailyCount(removed.itemId, -(removed.qty || 1));
      (removed.mods || []).forEach(mod => {
        if (mod.itemId) get().decrementDailyCount(mod.itemId, -((mod.qty || 1) * (removed.qty || 1)));
      });
    });
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        const items = t.session.items.filter(i => !isDraft(i));
        const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
        const hasSent = items.some(i => i.status === 'sent' && !i.voided);
        // If nothing fired remains, the table is just "seated" again (open), not occupied.
        return {
          ...t,
          status: (t.status === 'occupied' && !hasSent) ? 'open' : t.status,
          session: { ...t.session, items, subtotal, total: subtotal * 1.125 },
        };
      }),
    }));
  },

  updateItemQty: (itemUid, delta) => {
    const { activeTableId } = get();
    // v4.6.11: compute actual qty change first so we can adjust inventory.
    // The clamp can swallow a portion of delta (e.g. qty=1, delta=-1 → newQty=1,
    // actual change = 0) so we rely on the observed change, not the requested delta.
    const sourceItems = activeTableId
      ? (get().tables.find(t => t.id === activeTableId)?.session?.items || [])
      : (get().walkInOrder?.items || []);
    const target = sourceItems.find(i => i.uid === itemUid);
    // 5.12.123: every unit of a Combo is its own pick, so a Combo has no quantity to change.
    if (isComboLine(target)) { get().showToast?.(COMBO_WORDS.qty, 'info'); return; }
    let actualChange = 0;
    if (target && !target.voided) {
      const newQty = Math.max(1, target.qty + delta);
      actualChange = newQty - target.qty;
      if (actualChange !== 0) {
        get().decrementDailyCount(target.itemId, actualChange);
        // v5.5.189: adjust modifier sub-item counts too
        (target.mods || []).forEach(mod => {
          if (mod.itemId) get().decrementDailyCount(mod.itemId, (mod.qty || 1) * actualChange);
        });
      }
    }

    const applyQty = items => {
      const item = items.find(i => i.uid === itemUid);
      if (!item || item.voided) return items;
      const newQty = Math.max(1, item.qty + delta); // Clamp at 1 — never auto-remove
      return items.map(i => i.uid === itemUid ? { ...i, qty: newQty } : i);
    };
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        const items=applyQty(t.session.items);
        const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
        return {...t,session:{...t.session,items,subtotal,total:subtotal*1.125}};
      })}) );
    } else {
      set(s=>{const items=applyQty(s.walkInOrder?.items||[]);return{walkInOrder:{...s.walkInOrder,items}};});
    }
  },

  updateItemNote: (itemUid, note) => {
    const { activeTableId } = get();
    // 5.12.123: a line that remembers its option answers (a Combo's pick) remembers the note too.
    // The line's note is the truth, so the record follows it (lib/optionAnswers.js answersWithNote).
    const withNote = (i) => {
      const next = { ...i, notes: note };
      if (!i.optionAnswers) return next;
      const rec = answersWithNote(i.optionAnswers, note);
      if (rec) next.optionAnswers = rec; else delete next.optionAnswers;
      return next;
    };
    const apply = items => items.map(i=>i.uid===itemUid?withNote(i):i);
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        return {...t,session:{...t.session,items:apply(t.session.items)}};
      })}) );
    } else {
      set(s=>({walkInOrder:{...s.walkInOrder,items:apply(s.walkInOrder?.items||[])}}));
    }
  },

  // v5.7.27 — set options on an EXISTING line in place (same uid). Built for
  // materialised booking pre-order lines ("16oz Ribeye" seated bare — nobody
  // asked how the guest wants it cooked): the POS opens the SAME InlineItemFlow
  // the add flow uses and this replaces the line's mods/variant/notes. Pricing
  // rule: the line's base price is untouched (prepay lines stay 0.00 — the food
  // is already paid) and modifier PRICES, if any, add on top per unit, exactly
  // like a normal item. Notes MERGE (the line's existing note carries
  // "Seat N · Guest" — replacing it would lose whose plate it is). Modifier
  // sub-item daily counts decrement here, mirroring addItem, so removeItem /
  // updateItemQty restore maths stay balanced.
  configureLineOptions: (itemUid, { mods = [], notes = '', variantName = null } = {}) => {
    const { activeTableId } = get();
    const sourceItems = activeTableId
      ? (get().tables.find(t => t.id === activeTableId)?.session?.items || [])
      : (get().walkInOrder?.items || []);
    const line = sourceItems.find(i => i.uid === itemUid);
    if (!line || line.voided || line.status === 'sent') return;
    if (isComboLine(line)) return;   // 5.12.123: a Combo pick is changed through configureComboPick (its price has its own rule)

    // Base = current unit price minus whatever the current mods already add
    // (fresh pre-order lines have mods: [], so base is simply the line price).
    const modSum = arr => (arr || []).reduce((s, m) => s + (Number(m?.price) || 0), 0);
    const base = (Number(line.price) || 0) - modSum(line.mods);
    const price = base + modSum(mods);

    // Daily counts: restore the old mods' linked items, decrement the new ones
    // (per parent unit × line qty — the same maths addItem uses).
    (line.mods || []).forEach(mod => {
      if (mod.itemId) get().decrementDailyCount(mod.itemId, -((mod.qty || 1) * (line.qty || 1)));
    });
    (mods || []).forEach(mod => {
      if (mod.itemId) get().decrementDailyCount(mod.itemId, (mod.qty || 1) * (line.qty || 1));
    });

    const nextNotes = [line.notes, (notes || '').trim()].filter(Boolean).join(' · ');
    const apply = items => items.map(i => i.uid !== itemUid ? i : {
      ...i,
      mods: mods || [],
      notes: nextNotes,
      price,
      // A line that already carries a size (a guest's pick) drops the old
      // " · Size" before the new one goes on, so it never reads twice.
      ...(variantName ? {
        variantName,
        name: `${i.variantName && String(i.name || '').endsWith(` · ${i.variantName}`)
          ? String(i.name).slice(0, -(` · ${i.variantName}`.length)) : i.name} · ${variantName}`,
      } : {}),
    });
    if (activeTableId) {
      set(s => ({ tables: s.tables.map(t => {
        if (t.id !== activeTableId || !t.session) return t;
        const items = apply(t.session.items);
        const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
        return { ...t, session: { ...t.session, items, subtotal, total: subtotal * 1.125, lastUpdated: Date.now() } };
      }) }));
    } else {
      set(s => {
        const items = apply(s.walkInOrder?.items || []);
        const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
        return { walkInOrder: { ...s.walkInOrder, items, subtotal, total: subtotal } };
      });
    }
  },

  setOrderNote: (note) => {
    const { activeTableId } = get();
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>t.id===activeTableId&&t.session?{...t,session:{...t.session,orderNote:note}}:t) }));
    } else {
      set(s=>({ walkInOrder:{...s.walkInOrder,orderNote:note} }));
    }
  },

  // Toggle service charge waiver for the current order
  toggleServiceCharge: () => {
    const { activeTableId } = get();
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        return {...t,session:{...t.session,serviceChargeWaived:!t.session.serviceChargeWaived}};
      })}));
    } else {
      set(s=>({ walkInOrder:{...s.walkInOrder,serviceChargeWaived:!s.walkInOrder?.serviceChargeWaived} }));
    }
  },

  updateItemSeat: (itemUid, seat) => {
    const { activeTableId } = get();
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        // 5.12.123: a Combo sits at one seat. Moving any line of it moves every line (lib/combo.js
        // comboUids), so a split by seat can never cut it.
        const move = new Set(comboUids(t.session.items, itemUid));
        return {...t,session:{...t.session,items:t.session.items.map(i=>move.has(i.uid)?{...i,seat}:i)}};
      })}) );
    }
  },

  updateItemCourse: (itemUid, course) => {
    const { activeTableId } = get();
    // 5.12.123: the Combo's own line never reaches the kitchen, so it has no course. A pick keeps
    // its own course and can be moved like any line (kitchen timing only: no money moves with it).
    if (isComboParent(get().getPOSItems().find(i => i.uid === itemUid))) return;
    if (activeTableId) {
      set(s=>({ tables:s.tables.map(t=>{
        if(t.id!==activeTableId||!t.session)return t;
        return {...t,session:{...t.session,items:t.session.items.map(i=>i.uid===itemUid?{...i,course}:i)}};
      })}) );
    } else {
      // Walk-in / takeaway / collection order
      set(s=>({ walkInOrder: s.walkInOrder ? {
        ...s.walkInOrder,
        items: (s.walkInOrder.items||[]).map(i=>i.uid===itemUid?{...i,course}:i)
      } : s.walkInOrder }));
    }
  },

  // ── SEND TO KITCHEN ────────────────────────
  // Fires courses 0+1, marks table occupied, updates totals
  // v5.7.72: reprint production tickets for already-sent lines. The Reprint modal
  // existed for ages but its confirm handler only ever showed a toast — nothing
  // reached a printer. This routes the SAME per-centre jobs sendToKitchen builds,
  // marked REPRINT on the docket, WITHOUT touching item status/fired state and
  // WITHOUT minting KDS tickets (KDS has its own recall). Returns the number of
  // station jobs routed so the caller can toast honestly.
  reprintKitchenTickets: (uids) => {
    const { activeTableId, tables, staff, orderType } = get();
    const uidSet = new Set(uids || []);
    if (!uidSet.size) return 0;
    const table = tables.find(t => t.id === activeTableId);
    const session = table?.session;
    const source = session?.items || get().walkInOrder?.items || [];
    const items = source.filter(i => uidSet.has(i.uid) && !i.voided && !i.noKitchen);
    if (!items.length) { get().showToast('Nothing to reprint for this order', 'warn'); return 0; }
    const routingConfig = (() => {
      try {
        const stored = get().printRouting;
        if (stored?.centres?.length) return stored;
        return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
      } catch { return { centres: [], routing: {} }; }
    })();
    const byCentre = {};
    const routingCtx = makeRoutingCtx(orderType);
    items.forEach(item => {
      resolveCentresForItem(item, routingConfig, routingCtx).centreIds.forEach(cid => {
        if (!byCentre[cid]) byCentre[cid] = [];
        byCentre[cid].push(item);
      });
    });
    const centreNameOf = (cid) => {
      const centre = routingConfig.centres?.find(c => c.id === cid);
      return centre?.printer?.name || centre?.name || { pc1:'Hot kitchen', pc2:'Cold section', pc3:'Pizza oven', pc4:'Bar', pc5:'Expo / pass' }[cid] || 'Kitchen';
    };
    let stations = 0;
    Object.entries(byCentre).forEach(([centreId, centreItems]) => {
      stations++;
      get().routePrintJob({
        centreId,
        printerName: centreNameOf(centreId),
        tableLabel: table?.label || orderType || 'Walk-in',
        server: staff?.name || session?.server || 'Server',
        covers: session?.covers || 0,
        course: centreItems[0]?.course ?? 1,
        reprint: true,
        type: 'kitchen',
        items: centreItems.map(i => ({
          qty: i.qty, name: tillKitchenName(i),
          mods: [
            ...(i.mods?.map(m => (m._instruction ? m.label : (m.name || m.label))).filter(Boolean) || []),
            ...(i.allergens?.length ? [`⚠ ${i.allergens.map(a=>a.toUpperCase()).join(' · ')}`] : []),
            ...(i.notes ? [`📝 ${i.notes}`] : []),
          ],
          course: i.course ?? 1,
          // Reprint means the kitchen wants the docket again NOW — never HOLD headers.
          fired: true,
          centreId, uid: i.uid,
        })),
      });
    });
    return stations;
  },

  sendToKitchen: (opts) => {
    // v4.6.44: tolerate any arg shape. POSSurface legacy callers pass
    // sendToKitchen(null) or sendToKitchen(tableId) as positional args.
    // Destructuring `null` throws; this internal default doesn't.
    const bypassSchedule = (opts && typeof opts === 'object') ? !!opts.bypassSchedule : false;
    // v5.5.792: payment-time fire (see clearTable / recordWalkInClosed). fireAll
    // sends EVERY line the kitchen has never fired — never-sent lines AND
    // sent-but-held later courses — in ONE combined send with course holds
    // ignored (the customer is paying; course sequencing no longer applies).
    // Lines already sent AND fired are excluded, so nothing double-fires.
    const fireAll = (opts && typeof opts === 'object') ? !!opts.fireAll : false;
    const { activeTableId, staff, orderType, customer, addToQueue, tables } = get();
    // fireAll callers pass the table being closed explicitly (clearTable can run
    // with a tableId that is not the activeTableId, e.g. MPOS).
    const targetTableId = (opts && typeof opts === 'object' && 'tableId' in opts) ? opts.tableId : activeTableId;
    // The lines a send should pick up. Normal send: pending only (original
    // behaviour). fireAll: pending PLUS sent-but-held (fired === false).
    const isUnsentLine = (i) => !i.voided && (i.status === 'pending' || (fireAll && i.status === 'sent' && !i.fired));

    // Get routing config — prefer store value (pushed from back office), fall back to localStorage
    const getRoutingConfig = () => {
      try {
        const stored = useStore.getState().printRouting;
        if (stored?.centres?.length) return stored;
        return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres:[], routing:{} };
      } catch { return { centres:[], routing:{} }; }
    };

    // buildCatParentMap / resolveCentresForItem now live at module scope (see the block
    // above useStore) — transferTable needs them too and could not see these local copies.

    // v5.5.191: compute which courses auto-fire on send. Always includes 0
    // (immediate) and 1 (starters). If the lowest occupied course is higher
    // than 1 (e.g. only course 2 items exist), auto-fire all empty leading
    // courses up through it so the kitchen doesn't hold items for a course
    // that has no food in it.
    const computeFiredOnSend = (items) => {
      // v5.5.792: fireAll = payment-time send — every unsent line's course fires
      // at once, regardless of course number or hold state.
      if (fireAll) {
        return [...new Set([0, ...(items || []).filter(isUnsentLine).map(i => i.course ?? 1)])].sort((a,b) => a-b);
      }
      const pending = (items || []).filter(i => !i.voided && (i.status === 'pending' || i.status === 'sent'));
      const courses = [...new Set(pending.map(i => i.course ?? 1))].filter(c => c >= 1).sort((a,b) => a-b);
      const lowest = courses[0] || 1;
      const fired = [0];
      for (let c = 1; c <= lowest; c++) fired.push(c);
      return fired;
    };

    // v5.8.66: `meta` is the ticket's own order type, name, number and till name for the
    // redesigned KDS (kds_tickets.meta, see src/lib/kds/kdsTicket.js). table_label keeps
    // its old text because fireCourse matches tickets on it.
    const createKdsTickets = (items, tableLabel, serverName, covers, _firedOnSend, meta = null) => {
      const routingConfig = getRoutingConfig();
      const byCenter = {};
      const FIRED_ON_SEND = _firedOnSend;
      // Send ALL non-voided pending items — not just courses 0+1
      // (v5.5.792: in fireAll mode isUnsentLine also picks up sent-but-held lines)
      // v5.7.28: noKitchen lines (the prepaid booking package revenue line) never
      // reach KDS or the kitchen printers — the print jobs below are built FROM
      // these tickets, so this one filter covers both. buildKitchenTicket
      // (printer.js) guards again at the docket builder.
      // v5.8.63: production centres are filtered by ORDER TYPE as well as category.
      // If a category matched but no centre takes this order type the food still goes to
      // every centre the category matched, and the operator is told once below.
      // targetTableId means a table's food, which is Eat in by definition, matching
      // transferTable and fireCourse. The walk in branch is the only one that routes by
      // the store's orderType: clearTable's payment-time fire can run for a table that is
      // not the active one, so a stale takeaway orderType must never reach a table's food.
      const routingCtx = makeRoutingCtx(targetTableId ? 'dine-in' : orderType);
      let typeFallback = false;
      items.filter(isUnsentLine).filter(i => !i.noKitchen).forEach(item => {
        const { centreIds, usedTypeFallback } = resolveCentresForItem(item, routingConfig, routingCtx);
        if (usedTypeFallback) typeFallback = true;
        centreIds.forEach(cid => {
          if (!byCenter[cid]) byCenter[cid] = [];
          byCenter[cid].push(item);
        });
      });
      // Delayed on purpose: every caller fires a success toast immediately after
      // sendToKitchen, and showToast is a single slot, so a warning raised here would be
      // overwritten before it painted. See showDelayedToast.
      if (typeFallback) get().showDelayedToast(orderTypeFallbackMessage(resolveOrderTypeKey({ type: routingCtx.orderType })), 'warning');
      return Object.entries(byCenter).map(([centreId, centreItems]) => {
        const allCourses = [...new Set(centreItems.map(i => i.course ?? 1))].sort((a,b)=>a-b);
        return {
          id: `kds-${Date.now()}-${centreId}-${Math.random().toString(36).slice(2,6)}`,
          table: tableLabel, server: serverName, covers, centreId,
          sentAt: Date.now(), minutes: 0,
          firedCourses: FIRED_ON_SEND,
          allCourses,
          meta,
          items: centreItems.map(i => ({
            qty: i.qty, name: tillKitchenName(i),
            mods: [
              // v4.6.10: drop the `${groupLabel}: ` prefix on mods shown on KDS and
              // production dockets. Kitchens care about the modifier itself, not which
              // picker group it came from. The groupLabel field stays on the source mod
              // object (BarSurface.jsx:677) as metadata in case we need it later.
              // v5.5.965: ONE pass in line order — the old two-filter concat forced
              // instructions last on every ticket, overriding the BO flow order the
              // line was committed with (v964).
              ...(i.mods?.map(m => (m._instruction ? m.label : (m.name || m.label))).filter(Boolean) || []),
              ...(i.allergens?.length ? [`⚠ ${i.allergens.map(a=>a.toUpperCase()).join(' · ')}`] : []),
              ...(i.notes ? [`📝 ${i.notes}`] : []),
            ],
            course: i.course ?? 1,
            fired: FIRED_ON_SEND.includes(i.course ?? 1),
            centreId, uid: i.uid,
          })),
        };
      });
    };

    if (targetTableId) {
      const table = tables.find(t => t.id === targetTableId);
      const session = table?.session;
      const pendingItems = session?.items?.filter(isUnsentLine) || [];
      const firedOnSend = computeFiredOnSend(session?.items || []);
      // 5.12.283: the allergies selected on the POS now, plus any this table was already sent with
      // (a later round still warns the kitchen even if the POS selection was cleared in between).
      const tableAllergy = joinAllergy(session?.allergy, allergyWords(get().allergens, ALLERGEN_DEFS));
      const tableMeta = buildTicketMeta({
        channel: 'table', isTable: true,
        customerName: session?.customer?.name,
        source: thisDeviceName(), staff: staff?.name,
        note: joinNotes(session?.orderNote, session?.customer?.notes),
        allergy: tableAllergy,
      });
      const newTickets = createKdsTickets(pendingItems, table?.label || targetTableId, staff?.name || 'Server', session?.covers || 2, firedOnSend, tableMeta);
      // Route print jobs for each ticket (fires to mapped printer per centre)
      const printConfig = getRoutingConfig();
      const getCentrePrinter = (centreId) => {
        const centre = printConfig.centres?.find(c => c.id === centreId);
        return centre?.printer?.name || centre?.name || { pc1:'Hot kitchen', pc2:'Cold section', pc3:'Pizza oven', pc4:'Bar', pc5:'Expo / pass' }[centreId] || 'Kitchen';
      };
      const stickerRunsHere = stickerRuns(newTickets.map(t => t.items), labelCentres(newTickets.map(t => t.centreId)));   // "2 of 3" across the order's LABELS (5.12.280)
      newTickets.forEach((t, ti) => {
        // v4.6.9: print ALL items — the docket mirrors the KDS, grouping by course
        // with FIRING/HOLD headers (see buildKitchenTicket). A later fireCourse()
        // emits a separate "FIRE COURSE N" marker docket. Revert of the v4.6.8
        // fired-only filter.
        if (t.items.length) get().routePrintJob({
          centreId: t.centreId,
          printerName: getCentrePrinter(t.centreId),
          tableLabel: t.table,
          server: t.server,
          covers: t.covers,
          course: t.firedCourses?.[0] ?? 1,
          items: t.items,
          type: 'kitchen',
          meta: t.meta, stickerRun: stickerRunsHere[ti],
        });
      });
      set(s=>({
        tables: s.tables.map(t=>{
          if(t.id!==targetTableId||!t.session)return t;
          // v5.5.4: TWO independent concepts on each item:
          //   status: 'pending' | 'sent'  — whether the kitchen has SEEN this item yet.
          //                                  An item is 'sent' as soon as it's printed.
          //   fired:  bool                — whether the kitchen should COOK it now.
          //                                  Course 0/1 are auto-fired, course 2+ are
          //                                  printed on a HOLD ticket and only become
          //                                  fired:true when fireCourse(N) is called.
          // Pre-v5.5.4 bug: this map only updated status to 'sent' when the course
          // was in firedCourses (= auto-fire courses). Course 2+ items stayed
          // 'pending' even after save+send had printed them, so the NEXT save+send
          // re-included them in pendingItems and re-printed every fired course's
          // tickets. Now: every printed item flips to status:'sent', and only the
          // 'fired' flag gates fire-vs-hold.
          const firedCourses=[...new Set([...(t.session.firedCourses||[]),...firedOnSend])];
          const items=t.session.items.map(i => {
            // v5.5.792: isUnsentLine ≡ the old (status==='pending' && !voided) guard
            // for a normal send; in fireAll mode it also flips sent-but-held lines.
            if (!isUnsentLine(i)) return i;
            return { ...i, fired: firedCourses.includes(i.course), status: 'sent' };
          });
          const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
          return {...t, status:'occupied', session:{...t.session, ...(tableAllergy.length ? { allergy: tableAllergy } : {}), items, firedCourses, sentAt:t.session.sentAt||Date.now(), server:staff?.name||t.session.server, subtotal, total:subtotal*1.125, lastUpdated: Date.now() }};
        }),
        kdsTickets: [...s.kdsTickets, ...newTickets],
      }));
      newTickets.forEach(t => insertKDSTicket(t));
      get().showToast('Sent to kitchen','success');
      // v5.5.792: fireAll runs mid-payment-close — let the payment path's own
      // maybeAutoSignout('pay') handle sign-out; signing out here would yank the
      // staff context before recordClosedCheck writes the check.
      if (!fireAll) get().maybeAutoSignout('send');   // v5.5.731 per-device sign-out-on-send
    } else {
      const order = get().walkInOrder;
      if (!order?.items?.length) return;

      // v4.6.29: scheduled-collection deferral. If the customer set a
      // non-ASAP collection time that's more than 30 minutes away, skip
      // the kitchen send entirely and stash the order as status=scheduled
      // with a scheduledFireAt timestamp. A background tick
      // (tickScheduledOrders → fireScheduledOrder) runs the print + KDS
      // path 30 minutes before the collection time.
      const _parseCollectionTimeToMs = (timeStr) => {
        if (!timeStr || typeof timeStr !== 'string') return null;
        const [h, m] = timeStr.split(':').map(Number);
        if (Number.isNaN(h) || Number.isNaN(m)) return null;
        const d = new Date();
        d.setHours(h, m, 0, 0);
        // If that time has already passed today, assume tomorrow
        // (handles overnight pre-orders).
        if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
        return d.getTime();
      };
      // 28 Sep 2026 (Leeds, R9001 and R8674): a DINE-IN order is never held back. Staff added a
      // loyalty customer with the "Later" 11:00 slot picked, the till parked two paid dine-in
      // orders as 'scheduled', nothing reached the kitchen and nothing in Orders could clear them.
      // Only collection, takeaway and delivery pre-orders wait for their time.
      if (!bypassSchedule && orderType !== 'dine-in' && customer?.collectionTime && !customer?.isASAP) {
        const collectAt = _parseCollectionTimeToMs(customer.collectionTime);
        // v4.6.60: lead time configurable via Location settings (default 30min, 5-min increments)
      const _leadMin = (typeof get().locationConfig?.collectionLeadMinutes === 'number') ? get().locationConfig.collectionLeadMinutes : 30;
      const LEAD_MS = _leadMin * 60 * 1000;
        if (collectAt && collectAt - Date.now() > LEAD_MS) {
          const scheduledFireAt = collectAt - LEAD_MS;
          const pendingItems = order.items.filter(i => i.status === 'pending' && !i.voided);
          if (!pendingItems.length) return;
          const label = customer?.name
            ? `${walkInTypeLabel(orderType)} · ${customer.name}`
            : orderType;
          const ref = order.ref || getNextOrderRefLocal();
          const scheduledEntry = {
            ref, type: orderType,
            customer: { ...customer },
            // Keep items as pending — nothing has hit the kitchen yet.
            items: pendingItems.map(i => ({ ...i })),
            total: pendingItems.reduce((s, i) => s + i.price * i.qty, 0),
            status: 'scheduled',
            scheduledFireAt,
            createdAt: order.createdAt || Date.now(),
            collectionTime: customer.collectionTime,
            isASAP: false,
            staff: staff?.name,
            label,
          };
          const alreadyQueued = get().orderQueue.find(o => o.ref === ref);
          if (alreadyQueued) {
            set(s => ({ orderQueue: s.orderQueue.map(o => o.ref === ref ? { ...o, ...scheduledEntry } : o) }));
          } else {
            addToQueue(scheduledEntry);
          }
          const fireTime = localeTimeString(new Date(scheduledFireAt), { hour:'2-digit', minute:'2-digit' });
          get().showToast(
            customer?.name
              ? `${customer.name} — ${activeWord('collection')} ${storedTime(customer.collectionTime)}, kitchen fires ${fireTime}`
              : `Scheduled — kitchen fires at ${fireTime}`,
            'success'
          );
          return;
        }
      }
      const pendingItems = order.items.filter(isUnsentLine);
      const wiFiredOnSend = computeFiredOnSend(order.items || []);
      // v5.8.66: the ref is taken HERE, before the tickets, so the KDS can show the receipt
      // number (#35). It was taken a few lines further down; the value and the single
      // getNextOrderRefLocal call are unchanged, only the moment moved.
      const ref = order.ref || getNextOrderRefLocal();
      // 30 Sep 2026 (Peter, Coffee Boy): a dine in order with a flag number is a table ticket,
      // "Table 30 · #09", exactly as a kiosk flag order (kioskTicketLabels rule 2): the KDS
      // headline is the table, the paper header too, and no floor table is named like that so
      // fireCourse never picks it up. A flag typed before the order became a takeaway is ignored.
      const flag = orderFlag(order, orderType);
      const label = flag ? flagTicketLabel(flag, ref)
        : customer?.name ? `${walkInTypeLabel(orderType)} · ${customer.name}` : orderType;
      // 5 Nov 2026 (Order details pop up, lib/tillOrderType.js): the guests staff typed are the
      // ticket's covers (dine in only), and Yes to "New customer?" marks the card and the docket.
      const walkInCovers = orderCovers(order, orderType) || 1;
      const newCustomer = orderIsNewCustomer(order);
      const walkInMeta = buildTicketMeta({
        channel: 'till', orderType, isTable: !!flag,
        customerName: customer?.name, orderRef: ref,
        source: thisDeviceName(), staff: staff?.name,
        note: joinNotes(order.orderNote, customer?.notes),
        newCustomer,
        allergy: allergyWords(get().allergens, ALLERGEN_DEFS),   // 5.12.283: selected on the POS when sent
      });
      const newTickets = createKdsTickets(pendingItems, label, staff?.name || 'Server', walkInCovers, wiFiredOnSend, walkInMeta);
      // v4.6.5 Bug 3: walk-in / takeaway / collection / delivery orders must ALSO route
      // print jobs to each production centre. Previously only the table branch did this,
      // so non-table orders only hit the KDS screen and silently skipped every printer.
      const printConfig = getRoutingConfig();
      const getCentrePrinter = (centreId) => {
        const centre = printConfig.centres?.find(c => c.id === centreId);
        return centre?.printer?.name || centre?.name || { pc1:'Hot kitchen', pc2:'Cold section', pc3:'Pizza oven', pc4:'Bar', pc5:'Expo / pass' }[centreId] || 'Kitchen';
      };
      const stickerRunsHere = stickerRuns(newTickets.map(t => t.items), labelCentres(newTickets.map(t => t.centreId)));   // "2 of 3" across the order's LABELS (5.12.280)
      newTickets.forEach((t, ti) => {
        // v4.6.9: print ALL items (see comment at the table branch).
        if (t.items.length) get().routePrintJob({
          centreId: t.centreId,
          printerName: getCentrePrinter(t.centreId),
          tableLabel: t.table,
          server: t.server,
          covers: t.covers,
          course: t.firedCourses?.[0] ?? 1,
          items: t.items,
          type: 'kitchen',
          meta: t.meta, stickerRun: stickerRunsHere[ti],
          newCustomer,
        });
      });
      // Always add walk-in orders to queue so they appear in Orders Hub
      // (ref is taken above, before the KDS tickets, v5.8.66)
      const queueEntry = {
        ref, type: orderType,
        // The flag rides in customer (the jsonb QueueSync persists, as the kiosk's kioskTable
        // does) so Orders shows "Table 30" and a reopened order keeps its flag. With no customer
        // the name was the ticket label; for a flag order that is "Table 30 · #09", which Orders
        // would show as the customer's name and a reopen would attach as a real customer, so a
        // flag order with no customer gets an empty name (Orders then shows the order ref, as an
        // unnamed walk in does).
        customer: { ...(customer ? { ...customer } : { name: flag ? '' : label }), ...(flag ? { tableFlag: flag } : {}), ...(newCustomer ? { newCustomer: true } : {}) },
        // 5 Nov 2026: the guests typed on the pop up, so a reopened order keeps them.
        ...(walkInCovers > 1 ? { covers: walkInCovers } : {}),
        // v4.6.5 follow-up: align with dine-in visual semantics. Table sessions persist
        // the fired+sent mutation on their items until payment, so reopening a table shows
        // them green. Walk-ins had the same mutation applied to walkInOrder but clearWalkIn()
        // wipes it immediately — and the queueEntry (the only persistent record OrdersHub can
        // rehydrate from) was capturing items pre-mutation, so reopens rendered them as
        // pending (not green). Apply the same mutation here so reopens show them sent/green.
        items: order.items.filter(i => !i.voided).map(i =>
          wiFiredOnSend.includes(i.course ?? 1) ? { ...i, fired: true, status: 'sent' } : i
        ),
        total: order.items.reduce((s, i) => s + i.price * i.qty, 0),
        status: 'prep', createdAt: order.createdAt || Date.now(), sentAt: Date.now(),
        collectionTime: customer?.collectionTime, isASAP: customer?.isASAP, staff: staff?.name,
      };
      const alreadyQueued = get().orderQueue.find(o => o.ref === ref);
      if (alreadyQueued) {
        set(s => ({ orderQueue: s.orderQueue.map(o => o.ref === ref ? { ...o, ...queueEntry } : o) }));
      } else {
        addToQueue(queueEntry);
      }
      set(s => ({
        walkInOrder: { ...(s.walkInOrder||{}), ref, sentAt: Date.now(), items: (s.walkInOrder?.items||[]).map(i => wiFiredOnSend.includes(i.course ?? 1) ? {...i, fired:true, status:'sent'} : i) },
        kdsTickets: [...s.kdsTickets, ...newTickets],
      }));
      newTickets.forEach(t => insertKDSTicket(t));
      get().showToast(customer?.name ? `Order sent — ${customer.name}` : 'Sent to kitchen', 'success');
    }
  },

  // v4.6.29: fires a previously-scheduled collection order through the normal
  // sendToKitchen path. Reconstructs walkInOrder/customer/orderType from the
  // stored queue entry, runs sendToKitchen with bypassSchedule=true so it
  // doesn't re-queue as scheduled, then restores the POS context.
  fireScheduledOrder: (ref) => {
    const { orderQueue } = get();
    const entry = orderQueue.find(o => o.ref === ref);
    if (!entry || entry.status !== 'scheduled') return;

    const reconstructed = {
      id: `ORD-scheduled-${Date.now()}`,
      ref: entry.ref,
      items: (entry.items || []).map(i => ({ ...i, status: 'pending', fired: false })),
      subtotal: entry.total || 0,
      total: entry.total || 0,
      createdAt: entry.createdAt || Date.now(),
    };
    const prev = {
      walkInOrder: get().walkInOrder,
      customer:    get().customer,
      orderType:   get().orderType,
    };
    set({
      walkInOrder: reconstructed,
      customer: entry.customer,
      orderType: entry.type || 'collection',
    });
    try {
      // bypassSchedule=true: this order is already at/past its fire time,
      // don't let the scheduler re-defer it.
      get().sendToKitchen({ bypassSchedule: true });
    } finally {
      // Restore prior POS context. orderQueue mutations persist because
      // sendToKitchen matched the ref via alreadyQueued and merged into the
      // existing entry (flipping status scheduled → prep, setting sentAt).
      set(prev);
    }
  },

  // v4.6.29: iterate orderQueue for any scheduled orders whose
  // scheduledFireAt is in the past and fire them. Called on an interval
  // from SyncBridge (every 60s).
  tickScheduledOrders: () => {
    const { orderQueue } = get();
    const now = Date.now();
    // Two guards so a long-offline device never dumps a stale scheduled backlog into the kitchen:
    //  (1) require a real scheduledFireAt > 0. After a reload it is NOT rehydrated (not persisted to
    //      order_queue), so the old `(o.scheduledFireAt || 0) <= now` was ALWAYS TRUE → every
    //      rehydrated scheduled order (even ones due tomorrow) fired on the first boot tick.
    //  (2) skip anything whose fire moment passed more than STALE_ORDER_FLOOR_MS ago — it stays
    //      'scheduled' and visible in the Orders Hub for a staff member to release manually.
    const due = orderQueue.filter(o =>
      o.status === 'scheduled'
      && o.scheduledFireAt > 0
      && o.scheduledFireAt <= now
      && (now - o.scheduledFireAt) <= STALE_ORDER_FLOOR_MS
    );
    if (!due.length) return;
    due.forEach(o => {
      try { get().fireScheduledOrder(o.ref); } catch (err) {
        console.warn('[tickScheduledOrders] failed to fire', o.ref, err);
      }
    });
  },

  // Catering pre-orders are held in the DB (NOT the live in-memory queue) until their event day,
  // then fired to the kitchen at sent_at (the kitchen fire time). This master-only tick queries the
  // DB directly for catering whose fire time has arrived and routes them through routeKioskOrderPrints
  // — which has the atomic kitchen_routed_at claim, so the order fires (prints + KDS) exactly once
  // across all devices. Decoupled from the in-memory queue so it scales to thousands of bookings.
  // Throttled to ~5 min; piggybacks the SyncBridge 60s tick.
  releaseDueCateringOrders: async () => {
    if (!supabase) return;
    // 12 Oct 2026 (Preston): the ONE master rule (lib/masterTill.js). This read the flag in
    // 'rpos-device-config' straight from storage, so a Back Office tab or a bookings screen in
    // a browser that had once been a master till ran this sweep too, for whatever venue it had open.
    if (!isMasterTillHere()) return;
    if (useStore._cateringReleaseRunning) return;   // no overlapping runs
    useStore._cateringReleaseRunning = true;
    const locId = getActiveLocationSync() || await getLocationId().catch(() => null);
    if (!locId || locId === 'loc-demo') { useStore._cateringReleaseRunning = false; return; }
    // 12 Oct 2026: the rule again now the venue is known (a till only ever releases its own
    // venue's orders), and the same menu gate as the live route. It is asked once per tick and
    // the 60 s tick is the retry, so a tick that must wait for the menu reads no row and
    // books no courier.
    const sweepGate = autoRouteGate(useStore.getState(), locId);
    if (sweepGate !== 'route' && sweepGate !== 'route-blind') { useStore._cateringReleaseRunning = false; return; }
    try {
      // Drain all due catering oldest-fire-first; loop while a full page returns so a big
      // same-time batch clears in one tick (not 50/5-min). routeKioskOrderPrints' atomic
      // kitchen_routed_at claim makes each route fire exactly once across devices, and a routed
      // row drops out of the next page's `kitchen_routed_at is null` filter so the loop terminates.
      // Lower bound: don't fetch catering whose fire moment passed more than STALE_ORDER_FLOOR_MS
      // ago — a long-offline master must not auto-dump a stale backlog. Genuinely-due catering is
      // still fired server-side by the catering-release cron; anything older stays visible in the
      // Orders Hub for manual release. (The routeKioskOrderPrints backstop is the belt-and-braces.)
      const floorIso = new Date(Date.now() - STALE_ORDER_FLOOR_MS).toISOString();
      const PAGE = 200;
      for (let i = 0; i < 10; i++) {   // safety cap ≤ 2000/tick
        const { data, error } = await supabase.from('order_queue')
          .select('ref, type, source, total, items, customer, sent_at, collection_time, is_asap')
          // v5.8.16: online pre-orders too. Their fire timer lives only in memory, so a
          // till reload before the fire moment lost it and the order never reached the
          // kitchen. Same due-and-unrouted filter; routeKioskOrderPrints dedups by claim.
          .eq('location_id', locId).in('source', ['catering', 'online'])
          .is('kitchen_routed_at', null)
          // 18 Sep 2026: ezCater orders are catering orders. One ezCater cancelled before it
          // fired, or not yet accepted by ezCater, is never released (lib/ezcaterCatering).
          // Every other row has no hold key and a live status, so it reads exactly as before.
          .not('status', 'in', NOT_RELEASABLE_STATUSES_PG)
          .or(RELEASABLE_OR_FILTER)
          .lte('sent_at', new Date().toISOString())
          .gte('sent_at', floorIso)
          .order('sent_at', { ascending: true })
          .limit(PAGE);
        if (error || !data?.length) break;
        for (const row of data) {
          await get().routeKioskOrderPrints?.({
            ref: row.ref, source: row.source || 'catering',
            type: row.type || null,                          // v5.8.63: production centres by order type
            items: row.items || [], customer: row.customer || null,
            collectionTime: row.collection_time || null, isASAP: !!row.is_asap,
            sentAt: row.sent_at ? new Date(row.sent_at).getTime() : Date.now(),
          }, { trigger: 'catering' });
          // v5.5.653: FIRE-TIME courier dispatch — a catering delivery order set to 'uber' mode
          // dispatches its courier now (event day), not at order time. Master-only (this fn is
          // master-gated) + each row routes once (kitchen_routed_at), so no double dispatch.
          // Self-delivery orders just fire to the kitchen above (no dispatch).
          // Never for an ezCater order: the caterer or ezCater delivers it (mayBookOurCourier).
          if (row.source === 'catering' && row.type === 'delivery' && row.customer?.delivery_mode === 'uber' && mayBookOurCourier(row) && !isTrainingMode()) {
            const quote = { customerFeeMinor: Math.round(Number(row.customer.delivery_fee || 0) * 100), dropoff: row.customer.address || null, currency: 'GBP', dispatchable: true, quoteId: null };
            dispatchDelivery({ opsLocationId: locId, order: { ref: row.ref, items: row.items || [], total: row.total, customer: row.customer }, quote })
              .then((res) => { if (res?.trackingUrl) sendDeliveryTrackingSMS({ opsLocationId: locId, phone: row.customer?.phone, trackingUrl: res.trackingUrl, ref: row.ref }); })
              .catch(() => {});
          }
        }
        if (data.length < PAGE) break;
      }
    } catch (e) { console.warn('[releaseDueCateringOrders]', e?.message); }
    finally { useStore._cateringReleaseRunning = false; }
  },

  fireCourse: (courseNum) => {
    const { activeTableId, tables } = get();
    if (!activeTableId) return;
    const table = tables.find(t => t.id === activeTableId);
    const session = table?.session;
    if (!session) return;

    // Mark course as fired in POS session
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== activeTableId || !t.session) return t;
        const firedCourses = [...new Set([...(t.session.firedCourses||[]), courseNum])];
        const items = t.session.items.map(i => i.course === courseNum ? { ...i, fired:true, status:'sent' } : i);
        return { ...t, session: { ...t.session, items, firedCourses } };
      }),
      // Update in-store kds tickets: mark course items as fired
      kdsTickets: s.kdsTickets.map(ticket => {
        if (ticket.table !== (table?.label || activeTableId)) return ticket;
        if ((ticket.firedCourses||[]).includes(courseNum)) return ticket;
        const firedCourses = [...new Set([...(ticket.firedCourses||[0,1]), courseNum])];
        const items = (ticket.items||[]).map(i => i.course === courseNum ? { ...i, fired:true } : i);
        return { ...ticket, firedCourses, items };
      }),
    }));

    // Update kds_tickets in Supabase so KDS screen reacts via realtime
    import('../lib/supabase.js').then(async ({ supabase, getLocationId, getActiveLocationSync }) => {
      try {
        if (!supabase) return;
        if (isTrainingMode()) return;   // TRAINING MODE: no real kds_tickets fired_courses write
        const locId = getActiveLocationSync() || await getLocationId();
        if (!locId) return;
        const { data: tickets } = await supabase
          .from('kds_tickets')
          .select('id, fired_courses, items')
          .eq('location_id', locId)
          .eq('table_label', table?.label || activeTableId)
          .eq('status', 'pending')
          .order('sent_at', { ascending: false })
          .limit(3);
        if (!tickets?.length) return;
        for (const ticket of tickets) {
          if ((ticket.fired_courses||[]).includes(courseNum)) continue;
          const firedCourses = [...new Set([...(ticket.fired_courses||[0,1]), courseNum])];
          const updatedItems = (ticket.items||[]).map(i => i.course === courseNum ? { ...i, fired:true } : i);
          // Fix round 2 (the zero row blocker): counted, and kept while this till is not linked.
          const r = await mustChangeRow({
            table: 'kds_tickets', type: 'update', payload: { fired_courses: firedCourses, items: updatedItems },
            match: { id: ticket.id }, kind: 'kds_fire', label: `Course ${courseNum} fired`,
          });
          if (r.outcome === 'error') console.warn('fireCourse kds_tickets update failed', r.error?.message || r.error);
        }
      } catch (e) { console.warn('fireCourse Supabase update failed', e); }
    });

    // v4.6.8: print a minimal "FIRE COURSE N" marker docket to each centre that
    // has items in the newly-fired course. Courses 0+1 already printed on initial
    // send, so skip those. Guard against double-fire by checking firedCourses
    // from the PRE-patch session above (already updated in our set() above — we use
    // kdsTickets snapshot to determine which centres to notify).
    if (courseNum > 1) {
      const tableLabel = table?.label || activeTableId;
      const centresInCourse = new Set();
      // Primary: read from in-memory kdsTickets (still populated if KDS hasn't bumped it)
      (get().kdsTickets || []).forEach(tk => {
        if (tk.table !== tableLabel) return;
        if ((tk.items || []).some(i => i.course === courseNum)) centresInCourse.add(tk.centreId);
      });
      // v4.6.58: fallback — derive centres directly from the table session items + routing.
      // kdsTickets gets cleared once dishes are bumped from KDS, so by the time staff hits
      // Fire course on a later course there may be no ticket left to read centres from.
      // The session items are still there and still carry their categories, so we can
      // route them ourselves using the SAME routing config used at send time.
      // Resolve exactly as sendToKitchen's getRoutingConfig does — store first, then
      // localStorage. Reading the snapshot first meant a device whose routing arrived by
      // Push-to-POS but whose snapshot was stale saw centres:[], which resolved no centre
      // for every item AND suppressed the guard below, so the green "fired to kitchen"
      // came back with nothing printed — the exact failure the guard exists to catch.
      const routingConfig = (() => {
        try {
          const stored = useStore.getState().printRouting;
          if (stored?.centres?.length) return stored;
          const snap = JSON.parse(localStorage.getItem('rpos-config-snapshot') || '{}')?.printRouting;
          if (snap?.centres?.length) return snap;
          return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
        } catch { return { centres: [], routing: {} }; }
      })();
      const courseItems = (table?.session?.items || []).filter(i => i.course === courseNum && i.status !== 'voided');
      if (centresInCourse.size === 0) {
        try {
          // v5.5.977: this used to be a LOCAL near-copy of the routing walk, and it was
          // handed a MENU-ITEM parent map where the walk expects a CATEGORY parent map.
          // Different key spaces, so the ancestor step could never fire and every item
          // whose production centre is assigned on a PARENT category resolved to no
          // centre at all — no fire docket, while the toast still said "fired to
          // kitchen". Call the shared module-level helper instead: it is the same one
          // sendToKitchen routed these items with, so the marker lands where the food did.
          const routingCtx = makeRoutingCtx('dine-in');
          courseItems.forEach(item => {
            resolveCentresForItem(item, routingConfig, routingCtx).centreIds.forEach(cid => centresInCourse.add(cid));
          });
          if (centresInCourse.size > 0) {
            console.log('[fireCourse] derived centres from session items:', [...centresInCourse]);
          }
        } catch (err) {
          console.warn('[fireCourse] fallback centre derivation failed:', err?.message || err);
        }
      }
      centresInCourse.forEach(centreId => {
        get().routePrintJob({
          centreId,
          tableLabel,
          course: courseNum,
          type: 'fire-marker',
        });
      });
      // v5.5.977: the course has food and this venue routes to production centres, but
      // nothing resolved — no docket printed and the kitchen has NOT been told. Say so
      // rather than showing the success toast that hid this for so long.
      if (centresInCourse.size === 0 && courseItems.length > 0 && (routingConfig.centres || []).length > 0) {
        get().showToast(
          activeText(`Course ${courseNum} was NOT sent to the kitchen — no production [[centre]] matched these items. Check Print routing, and tell the kitchen directly.`),
          'error',
        );
        return;
      }
    }
    get().showToast('Course ' + courseNum + ' fired to kitchen', 'success');
  },

  // 30 Oct 2026 (v5.11.120): the left bar's Gift item. Peter: the sell gift card button lives
  // under Orders, and is not there at all when the company has gift cards turned off.
  giftSaleRequest: 0,          // a timestamp the POS surface watches: open the amount picker
  giftCardsOn: null,           // null until read; true when gift_brand_config.enabled for the company
  requestGiftSale: () => set({ giftSaleRequest: Date.now() }),
  // 5.12.321: the gift card balance check (components/GiftBalanceModal.jsx, drawn by App.jsx).
  // null when closed, { code } when open ('' to type or scan, a scanned code to look up at once).
  giftBalanceCheck: null,
  openGiftBalance: (code = '') => set({ giftBalanceCheck: { code: String(code || ''), at: Date.now() } }),
  closeGiftBalance: () => set({ giftBalanceCheck: null }),
  loadGiftCardsOn: async () => {
    try {
      const locId = getActiveLocationSync();
      if (!locId || !platformSupabase) { set({ giftCardsOn: false }); return; }
      const { data: pLoc } = await platformSupabase.from('locations').select('company_id').or(`ops_location_id.eq.${locId},id.eq.${locId}`).limit(1).maybeSingle();
      if (!pLoc?.company_id) { set({ giftCardsOn: false }); return; }
      // The same question the public gift page and the Back Office pill ask (gift-branding-public).
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/gift-branding-public`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
        body: JSON.stringify({ company_id: pLoc.company_id }),
      });
      const j = await res.json().catch(() => ({}));
      set({ giftCardsOn: res.ok && j?.enabled === true });
    } catch { set({ giftCardsOn: false }); }   // never show a button for a feature we cannot confirm
  },

  // ── Walk-in order (non-table) ──────────────
  walkInOrder: null,
  // 30 Sep 2026: the next order starts on the profile's default order type (lib/tillOrderType.js),
  // not always dine in. Floor tables still open as dine in (openTable and friends).
  // v5.11.78 round 1: and the delivery quote. A fee an order brought with it (Orders, a catering pay
  // later order) stayed on the till after Clear, and the next delivery sale charged it.
  clearWalkIn: () => set(s => ({ walkInOrder:null, customer:null, orderType:defaultOrderTypeFor(s.deviceConfig), pendingLoyaltyReward:null, deliveryQuote:null, newCheckFor:null })),
  // 30 Sep 2026 (Peter, Coffee Boy): the flag number staff typed for a dine in walk in order
  // (OrderDetailsModal, lib/tillOrderType.js). Lives on the order, so Send and Pay both see it
  // and the prompt never shows twice. Digits only, or cleared.
  setWalkInTableFlag: (flag) => set(s => ({ walkInOrder: { ...(s.walkInOrder || {}), tableFlag: cleanFlagNumber(flag) } })),
  // 5 Nov 2026 (Peter): the answers from the Order details pop up, cleaned by cleanOrderDetails
  // (tableFlag, covers, newCustomer, orderTypeChosen). The order type itself is set by the
  // surface through setOrderType, which may first ask for the customer's details.
  setWalkInOrderDetails: (answers) => set(s => {
    const { orderType: _type, ...rest } = cleanOrderDetails(answers);
    return { walkInOrder: { ...(s.walkInOrder || {}), ...rest } };
  }),

  // activeSessions — map of tableId → session for all tables that have a session
  // Used by Reports, AI assistant, and back office dashboard
  getActiveSessions: () => {
    const tables = get().tables;
    return Object.fromEntries(
      tables.filter(t => t.session).map(t => [t.id, t.session])
    );
  },

  // Get current items/totals for POS (works for both table and walk-in)
  getPOSItems: () => {
    const { activeTableId, tables, walkInOrder } = get();
    if (activeTableId) {
      return tables.find(t=>t.id===activeTableId)?.session?.items || [];
    }
    return walkInOrder?.items || [];
  },

  // v5.9.12: opts.creditDiscounts = the checkout's promo / loyalty credits
  // (taxBasis.creditDiscounts shape). They lower only the TAXED amount here; the
  // checkout still subtracts the credits themselves. Omitted = the plain bill.
  getPOSTotals: (opts = {}) => {
    const { activeTableId, tables, walkInOrder, orderType, deviceConfig } = get();
    let items, checkDiscounts, covers, serviceChargeWaived;
    if (activeTableId) {
      const session = tables.find(t=>t.id===activeTableId)?.session;
      items = session?.items || [];
      checkDiscounts = session?.discounts || [];
      covers = session?.covers || 1;
      serviceChargeWaived = session?.serviceChargeWaived || false;
    } else {
      items = walkInOrder?.items || [];
      checkDiscounts = walkInOrder?.discounts || [];
      covers = 1;
      serviceChargeWaived = walkInOrder?.serviceChargeWaived || false;
    }
    // v5.5.837: the maths itself now lives in lib/payments/checkTotals.js so that
    // SessionSync can stamp the SAME figure onto active_sessions for PaxPay Table
    // Pay. Behaviour is unchanged — this is a move, not a rewrite. Do not
    // reintroduce a second copy of the pricing rules here.
    return computeCheckTotals({
      items, checkDiscounts, covers, serviceChargeWaived,
      orderType, deviceConfig,
      discountRules: get().discountRules,
      timezone: get().locationConfig?.timezone,
      // v5.11.78 round 1: a fee an order brought with it counts only while that order is the one on
      // the till (lib/orderPlacedFrom.js quoteForWalkIn); a till's own quote is passed as it is.
      deliveryQuote: quoteForWalkIn(get().deliveryQuote, activeTableId ? null : walkInOrder),
      // v5.7.31: added-on (exclusive) sales tax now rides the bill. The POS
      // rendered "+ Sales Tax" lines but never charged them — total now carries
      // the exclusive share so screen, charge and record agree. UK inclusive
      // VAT contributes 0: totals unchanged.
      taxRates: get().taxRates,
      // v5.7.34: the unified seam context — profile venues charge the cascade;
      // legacy-equivalent venues route byte-identical calculateOrderTax.
      taxCtx: get().getTaxContext(),
      creditDiscounts: opts?.creditDiscounts || [],
    });
  },

  getPOSOrderNote: () => {
    const { activeTableId, tables, walkInOrder } = get();
    if (activeTableId) return tables.find(t=>t.id===activeTableId)?.session?.orderNote || '';
    return walkInOrder?.orderNote || '';
  },

  // ── Allergens ─────────────────────────────
  // v4.6.67: when allergen filter is set on a customer-attached order, the toast
  // offers Save to profile. This action runs upsertCustomer with the active filter.
  saveAllergensToCustomer: async (customer) => {
    if (!customer?.phone) return null;
    const list = get().allergens || [];
    return await get().upsertCustomer({ ...customer, allergens: list });
  },
  // ── Allergens ─────────────────────────────
  allergens: [],
  toggleAllergen: id => set(s=>({ allergens:s.allergens.includes(id)?s.allergens.filter(a=>a!==id):[...s.allergens,id] })),
  clearAllergens: () => set({ allergens:[] }),
  // Bulk-set the active allergen filter (e.g. from a seated guest's saved allergens). POSSurface's
  // table-customer hydrate calls this; without it, seating a table that carries a customer with
  // allergens (a reservation / waitlist party) threw "setAllergens is not a function".
  setAllergens: (arr) => set({ allergens: Array.isArray(arr) ? [...arr] : [] }),

  // ── Order type / customer ─────────────────
  // 30 Sep 2026 (Peter, Coffee Boy): the till STARTS on the profile's default order type, read
  // from the cached device config at module load the way trainingMode is. setDeviceConfig also
  // applies it, but every boot path is change gated (App.jsx deviceConfigChanged), so on a plain
  // reload prev equals next and it never runs: without this a drive thru only till came up on
  // Dine in after every restart. With no cached config: dine in, as before.
  orderType: (() => {
    try {
      const raw = sessionStorage.getItem('rpos-terminal-config') || localStorage.getItem('rpos-device-config');
      return defaultOrderTypeFor(raw ? JSON.parse(raw) : null);
    } catch { return 'dine-in'; }
  })(),
  // v4.5.6: when order type changes (dine-in / takeaway / collection / delivery),
  // reprice the order the toggle belongs to against the new channel:
  //   - walkInOrder.items (walk-in / takeaway / collection / delivery flow), always
  //   - the ACTIVE table's session.items, only when the new type is dine-in
  // Without this, items added BEFORE the toggle keep their old price (was the bug).
  // It used to reprice EVERY table's items at the new type, so a phone tapping
  // New order, Takeaway put the takeaway price on every dine-in table, and a
  // table tap on the phone (setOrderType('dine-in')) rewrote tables it never
  // opened. Other tables are left exactly as they are.
  // A line's price carries its modifier surcharges (every till and phone add
  // path passes (base + surcharge) * qty and cartUnitPrice stacks the surcharge
  // on the resolved price), so the reprice re-stacks the line's mods on the new
  // unit price instead of wiping them to the bare item price.
  setOrderType: t => set(s => {
    const fn = s.getItemPrice;
    if (!fn) return { orderType:t };
    const menu = (s.menuItems || []).concat(s.SEED_MENU_ITEMS || []);
    const repriceItems = (items) => (items || []).map(it => {
      // 19 Oct 2026 (v5.11.78): a booking's package line keeps the price it was seated at (its
      // package rule: 0.00 on a captured prepay, the override, or the menu price at the booking's
      // time). Repriced from its item it became the counter price on a table tap, and a size the
      // guest picked (itemId is the dish, priced 0 as a size parent) became 0.00 plus its options.
      if (it.fromPreorder) return it;
      // 5.12.123: a Combo pick never takes its product's price here. Part of the set price it stays
      // 0.00 (plus its bump and its options) on every order type; where its step keeps prices it
      // takes the product's price for the new order type, as any line does (lib/comboLines.js).
      // The Combo's own line is an ordinary line: the set price for the new order type.
      if (isComboPick(it)) return repricedPickLine(it, menu.find(m => m && m.id === it.itemId), (row) => fn(row, t, s.activeMenuId));
      const src = menu.find(m => m && m.id === it.itemId);
      if (!src) return it;
      // Same menu the tile and addItem price with, so the reprice keeps the tier.
      const newUnitPrice = fn(src, t, s.activeMenuId);
      if (newUnitPrice == null) return it;
      const modSum = (it.mods || []).reduce((sum, m) => sum + (Number(m?.price) || 0), 0);
      return { ...it, price: newUnitPrice + modSum };
    });
    const activeId = t === 'dine-in' ? s.activeTableId : null;
    const tables = !activeId ? s.tables : (s.tables || []).map(tb => {
      if (tb.id !== activeId || !tb.session?.items) return tb;
      return { ...tb, session: { ...tb.session, items: repriceItems(tb.session.items) } };
    });
    const walkInOrder = s.walkInOrder?.items
      ? { ...s.walkInOrder, items: repriceItems(s.walkInOrder.items) }
      : s.walkInOrder;
    // v5.5.646: leaving delivery clears any held Uber Direct quote so a stale fee can't ride along.
    return { orderType:t, tables, walkInOrder, ...(t !== 'delivery' ? { deliveryQuote: null } : {}) };
  }),
  customer: null,
  // v5.5.894: pulling a customer up RE-ATTACHES their stored allergens — the saved profile
  // allergens now apply to the POS allergen filter automatically, and staff get a loud red
  // warning. Attaching a customer WITHOUT allergens (or clearing) leaves the filter alone.
  setCustomer: c => {
    if (c && Array.isArray(c.allergens) && c.allergens.length) {
      set({ customer: c, allergens: [...c.allergens] });
      const labels = c.allergens.map(a => (ALLERGEN_DEFS.find(x => x.id === a)?.label || a)).join(', ');
      const st = get();
      if (typeof st.showToast === 'function') st.showToast(`ALLERGY — ${c.name || 'Customer'}: ${labels}`, 'error');
    } else {
      set({ customer: c });
    }
  },
  clearCustomer: () => set({ customer:null, pendingLoyaltyReward:null }),

  // 5.12.275: a customer's QR code read by a scanner (or typed): find them and put them on the
  // order. Member code as the app shows it, or the wallet pass (lib/customerScan.js). The lookup
  // is loyalty-member-lookup: staff of the venue or a device bound to it, fenced to the venue's
  // organisation. Returns the customer row, or null (said in a toast unless quiet).
  lookupScannedCustomer: async (raw, { quiet = false } = {}) => {
    const scan = parseCustomerScan(raw);
    if (!scan) return null;
    const say = (m, kind) => { if (!quiet) get().showToast?.(m, kind); };
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) { say('This POS is not linked to a site yet', 'error'); return null; }
      const res = await postLoyaltyWithDeviceLink('loyalty-member-lookup', {
        location_id: locId, channel: 'pos', view: 'identity',   // 5.12.277: who they are and nothing more, so the scan is quick
        ...(scan.memberCode ? { member_code: scan.memberCode } : { customer_id: scan.customerId }),
      });
      if (!res) { say('Could not check that code: this POS is not signed in', 'error'); return null; }
      const j = await res.json().catch(() => ({}));
      if (res.status === 404 || j.found === false) { say('That code is not a customer here', 'error'); return null; }
      if (!res.ok || !j.customer_id) { say(`Could not check that code${j?.error ? `: ${j.error}` : ''}`, 'error'); return null; }
      return {
        id: j.customer_id, name: j.name || '', phone: j.phone || '', email: j.email || '', allergens: Array.isArray(j.allergens) ? j.allergens : [],
        _scan: { points_balance: j.points_balance, points_enabled: j.points_enabled, member_code: j.member_code || null },
      };
    } catch (e) {
      say('Could not check that code. Check the internet and scan again', 'error');
      console.warn('[scanCustomerCode]', e?.message || e);
      return null;
    }
  },
  scanCustomerCode: async (raw) => {
    const scan = parseCustomerScan(raw);
    if (!scan) return false;
    // Never change who the order belongs to while a payment is being taken.
    if (get()._signoutBlock > 0) { get().showToast?.('Finish the current payment first', 'info'); return true; }
    const put = (found, { quiet = false } = {}) => {
      const { _scan, ...customer } = found;
      get().setCustomer(customer);
      // At a table the guest is kept on the table too, or the POS drops them the next time the
      // table list refreshes (POSSurface reads the order's customer back from the table).
      const st = get();
      const tblId = st.activeTableId;
      if (tblId && (st.tables || []).find((x) => x.id === tblId)?.session) st.setSessionCustomer(tblId, customer);
      if (!quiet) get().showToast?.(scanWelcome({ name: customer.name, ..._scan }), 'success');
    };
    // 5.12.279: a customer this POS has scanned since it was opened goes on the order AT ONCE, from
    // memory (regulars are scanned again and again). The server is still asked, in the background,
    // and the order is put right if anything changed. Kept in memory only, never on the device.
    const key = scanKey(scan);
    const remembered = scannedCustomers.get(key);
    if (remembered) {
      put(remembered);
      get().lookupScannedCustomer(raw, { quiet: true }).then((fresh) => {
        if (!fresh) return;
        rememberScanned(key, fresh);
        const cur = get().customer;
        if (cur && String(cur.id) === String(fresh.id) && (cur.name !== fresh.name || cur.phone !== fresh.phone)) put(fresh, { quiet: true });
      }).catch(() => {});
      return true;
    }
    // First time on this POS: say straight away that the scan was read, then find them.
    get().showToast?.('Customer code read. Finding them…', 'info');
    const found = await get().lookupScannedCustomer(raw);
    if (!found) return true;
    rememberScanned(key, found);
    put(found);
    return true;
  },

  // ── Delivery (Uber Direct) — address-based quote + surcharge ───────────────
  // deliveryQuote holds the latest DeliveryQuoteService result for the current
  // walk-in delivery order: { available, customerFeeMinor, trueCostMinor, etaMinutes,
  // quoteId, reason, ... }. getPOSTotals folds customerFeeMinor into the bill when
  // orderType==='delivery' && available. quoteDelivery() refreshes it from the address.
  deliveryQuote: null,
  setDeliveryQuote: (q) => set({ deliveryQuote: q }),
  clearDeliveryQuote: () => set({ deliveryQuote: null }),
  quoteDelivery: async () => {
    const { orderType, customer } = get();
    if (orderType !== 'delivery') { set({ deliveryQuote: null }); return null; }
    const addr = customer?.address;
    const dropoff = typeof addr === 'string' ? { line1: addr } : (addr || {});
    if (!dropoff.postcode && dropoff.lat == null && !dropoff.line1) { set({ deliveryQuote: null }); return null; }
    const opsLocationId = getActiveLocationSync();
    const subtotalMinor = Math.round((get().getPOSTotals().discountedSub || 0) * 100);
    const q = await getDeliveryQuote({ opsLocationId, dropoff, orderSubtotalMinor: subtotalMinor });
    set({ deliveryQuote: q });
    return q;
  },
  // v5.5.349: a loyalty reward the customer chose on the customer display, staged
  // until checkout (points are only deducted when CheckoutModal applies it).
  pendingLoyaltyReward: null,
  setPendingLoyaltyReward: r => set({ pendingLoyaltyReward: r }),

  // v4.4.9: write a customer record onto a specific table's session. Used by
  // TablesSurface (Add/Edit Guest from detail panel + ReservationModal) so that
  // the existing POSSurface hydrate-from-session-on-mount path picks the customer
  // up automatically when staff returns to the table. Persists immutably; if the
  // table has no session yet (rare, but possible during reservation), this is a
  // no-op since reservation flow stores the customer on tbl.reservation, not session.
  setSessionCustomer: (tableId, c) => set(s => ({
    tables: s.tables.map(t =>
      t.id === tableId && t.session
        ? { ...t, session: { ...t.session, customer: c || null } }
        : t
    ),
  })),
  // v4.6.62: customer cache (session). DB-backed via searchCustomersLive + upsertCustomer.
  customerHistory: [],
  _cachedOrgId: null,
  // ── Customers (v4.6.62) ──────────────────────────────────────
  // Phone is the primary identifier (normalised to E.164). DB-backed via Supabase.

  // The one phone match key (29 Sep 2026, supabase/functions/_shared/phoneKey.js) in this venue's
  // region: E.164 when the number can be read ('07931 129015' is '+447931129015'), its digits
  // otherwise, null under 7 digits. The database finds customers by the same key.
  _normalisePhone: (raw) => phoneKeyOfVenue(raw),

  // Synchronous filter against the session cache. Used by CustomerModal alongside the live
  // Supabase search for instant feedback.
  searchCustomers: q => {
    if (!q || q.length < 2) return [];
    const l = String(q).toLowerCase();
    const qd = String(q).replace(/\s/g, '');
    return (get().customerHistory || []).filter(c =>
      (c.name || '').toLowerCase().includes(l) ||
      (c.phone || '').replace(/\s/g, '').includes(qd) ||
      (c.phone_raw || '').replace(/\s/g, '').includes(qd) ||
      (c.email || '').toLowerCase().includes(l)
    ).slice(0, 8);
  },

  // Live Supabase search. CustomerModal calls this with debounce.
  // v5.5.280: raised minimum from 2→3 chars for Supabase queries to reduce
  // load at scale. Phone queries additionally gated to 6+ digits in CustomerModal.
  // 27 Sep 2026: { phoneless: true } is the order chip's "Link to existing member" search
  // (components/LinkMemberModal.jsx): name or email only, ONLY profiles with no phone (a phone is a
  // loyalty login, never moved), no phone fallback, and the till's customer cache is left alone.
  searchCustomersLive: async (q, opts = {}) => {
    const phoneless = opts?.phoneless === true;
    if (!q || q.length < 3) return [];
    // 5.12.275: a customer's code scanned or typed into the search box finds that one person.
    const scanned = !phoneless ? parseCustomerScan(q) : null;
    if (scanned && !isMock && supabase) {
      const found = await get().lookupScannedCustomer(q, { quiet: true });
      if (!found) return [];
      const { _scan, ...row } = found;
      return [row];
    }
    if (isMock || !supabase) return phoneless ? phonelessResults(get().searchCustomers(q)) : get().searchCustomers(q);
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) { console.warn('[searchCustomersLive] no locId'); return []; }
      let orgId = get()._cachedOrgId;
      if (!orgId) {
        const { data: loc, error: locErr } = await supabase.from('locations').select('org_id').eq('id', locId).single();
        if (locErr) console.warn('[searchCustomersLive] locations lookup failed:', locErr.message);
        orgId = loc?.org_id;
        if (orgId) set({ _cachedOrgId: orgId });
      }
      const term = String(q).trim();
      const safe = term.replace(/[,%]/g, '');
      let enriched = [];
      if (orgId && phoneless) {
        enriched = (await searchPhonelessMembers({ db: supabase, orgId, q: term })).rows;
      } else if (orgId) {
        // Primary path: search within the organisation
        const { data, error: searchErr } = await supabase
          .from('customers')
          .select('id, name, phone, phone_raw, email, marketing_opt_in, allergens')
          .eq('org_id', orgId)
          .is('deleted_at', null)
          .or(`name.ilike.%${safe}%,phone.ilike.%${safe}%,phone_raw.ilike.%${safe}%,email.ilike.%${safe}%`)
          .limit(8);
        if (searchErr) console.warn('[searchCustomersLive] query failed:', searchErr.message);
        enriched = data || [];
      }
      // v5.9.62: a DEVICE that is not a till (the bookings host stand is a
      // waitlist_devices row) is refused by the customers rule, silently: no
      // error, no rows. Off Back Office, an empty answer is asked again through
      // customer-search, which checks the device itself and searches for it.
      if (!enriched.length && !isBackOfficeMode()) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.access_token) {
            const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-search`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
              body: JSON.stringify({ location_id: locId, q: term }),
            });
            const j = await resp.json().catch(() => ({}));
            if (resp.ok && Array.isArray(j.rows)) enriched = j.rows;
            else if (!resp.ok) console.warn('[searchCustomersLive] customer-search:', j?.error || resp.status);
          }
        } catch (e) { console.warn('[searchCustomersLive] customer-search threw:', e?.message || e); }
      }
      // 30 Sep 2026 (Barnsley KDS #58): the till never carries a customer RECORD's notes. The
      // selects above leave them out; customer-search still returns them, so they are dropped
      // here too, before the rows reach a form, a reservation or the search cache.
      enriched = (enriched || []).map(withoutRecordNotes).filter(Boolean);
      // 27 Sep 2026: the link search stops here, phoneless rows only (customer-search returns any).
      if (phoneless) return phonelessResults(enriched);
      // v5.5.248: fallback — if org_id lookup failed or query returned nothing,
      // try a direct phone match using normalised phone. Ensures POS devices
      // with anonymous auth can still find customers by phone number.
      // v5.5.279: MUST scope fallback by org_id — the previous version queried
      // the entire customers table, leaking PII across organisations.
      // v5.5.280: raised phone fallback threshold from 3→6 digits to reduce result set at scale
      if (enriched.length === 0 && safe.length >= 6 && orgId) {
        const phoneN = get()._normalisePhone(safe);
        const phoneFilters = [safe];
        // 29 Sep 2026: every shape the number may be stored in (the key, the national form, digits)
        for (const v of phoneVariants(phoneN, safe, activePhoneRegion())) if (!phoneFilters.includes(v)) phoneFilters.push(v);
        const orFilter = phoneFilters.map(p => `phone.eq.${p},phone_raw.eq.${p}`).join(',');
        const { data: fallback } = await supabase
          .from('customers')
          .select('id, name, phone, phone_raw, email, marketing_opt_in, allergens')
          .eq('org_id', orgId)
          .is('deleted_at', null)
          .or(orFilter)
          .limit(8);
        if (fallback?.length) enriched = fallback.map(withoutRecordNotes).filter(Boolean);
      }
      // Merge into customerHistory cache, deduped
      const merged = [...enriched, ...(get().customerHistory || [])];
      const seen = new Set();
      const dedup = merged.filter(c => {
        const key = c.phone || c.email || c.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 50);
      set({ customerHistory: dedup });
      return enriched;
    } catch (err) {
      console.warn('[searchCustomersLive] failed:', err?.message || err);
      return phoneless ? phonelessResults(get().searchCustomers(q)) : get().searchCustomers(q);
    }
  },

  // Entry point from CustomerModal when the operator confirms customer details.
  addToHistory: (c) => {
    const phoneN = get()._normalisePhone(c.phone);
    const cached = {
      ...c,
      id: c.id || `c${Date.now()}`,
      phone: phoneN,
      phone_raw: c.phone,
      visits: (c.visits || 0) + 1,
      lastOrder: 'Just now',
    };
    set(s => ({
      customerHistory: [
        cached,
        ...(s.customerHistory || []).filter(x => x.phone !== phoneN && x.phone_raw !== c.phone),
      ].slice(0, 50),
    }));
    // Async upsert to Supabase (don't block the UI)
    get().upsertCustomer(c).catch(err => console.warn('[addToHistory upsert]', err?.message || err));
    return cached;
  },

  // Persist a customer. Returns the customer's UUID. Phone wins on conflict;
  // if a different operator types a different name, the existing one stands.
  upsertCustomer: async (c) => {
    if (isMock || !supabase) return null;
    if (isTrainingMode()) return null;   // TRAINING MODE: don't create a real CRM customer record
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) {
        console.warn('[upsertCustomer] no locationId resolved — customer not saved');
        return null;
      }
      let orgId = get()._cachedOrgId;
      if (!orgId) {
        const { data: loc, error: locErr } = await supabase.from('locations').select('org_id').eq('id', locId).single();
        if (locErr) {
          console.warn('[upsertCustomer] failed to read locations.org_id for', locId, ':', locErr.message);
        }
        orgId = loc?.org_id;
        if (orgId) set({ _cachedOrgId: orgId });
      }
      if (!orgId) {
        console.warn('[upsertCustomer] no orgId for location', locId, '— customer not saved. The location row may be missing org_id.');
        return null;
      }
      const phoneN = get()._normalisePhone(c.phone);
      if (!phoneN) {
        console.warn('[upsertCustomer] phone normalisation returned null for', c.phone);
        return null;
      }
      // 27 Sep 2026: the row is written by lib/customerAutoJoinRun.js upsertCustomerRow (tested
      // there against the live unique indexes). Still PHONE ONLY: an email another profile holds is
      // left off and the rest saved, never the whole save lost (Ela Stettner's "DB error"). An email
      // never finds a profile here: order close, the Orders Hub and every background save stay
      // phone only. Only the two customer forms join by email (autoJoinCustomerByEmail below).
      return await upsertCustomerRow({ db: supabase, orgId, c, phoneN, region: activePhoneRegion() });
    } catch (err) {
      console.warn('[upsertCustomer] failed:', err?.message || err);
      return null;
    }
  },

  // ── Join by email, by itself (27 Sep 2026) ──────────────────────────────────
  // Peter: "I don't want a merge tool, I want it so when someone signs up it auto merges their
  // records, matches them as long as they use the same email, it knows the record exists and just
  // adds them together." 1,357 imported Coffee Boy members have an email and no phone; staff
  // typing one's phone and email used to make a second profile and a "DB error".
  // ONLY the two interactive customer forms call this (components/CustomerModal.jsx and
  // surfaces/mpos/MCustomerCapture.jsx), with the email the form opened with, so an email that
  // came in on an order or a table (writable with the public key) never joins anything. Order
  // close, the Orders Hub, the customer display and background saves stay phone only
  // (upsertCustomer above). The rules and the words: lib/customerAutoJoin.js; the reads and
  // writes: lib/customerAutoJoinRun.js. Returns { kind: 'none' | 'linked' | 'apart', customer,
  // toast }; never throws, and anything unexpected is 'none' (the phone only save).
  autoJoinCustomerByEmail: async (customer, { openedWithEmail = '' } = {}) => {
    const none = { kind: 'none', customer };
    if (isMock || !supabase) return none;
    if (isTrainingMode()) return none;   // TRAINING MODE: the save writes nothing either
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId || locId === 'loc-demo') return none;
      let orgId = get()._cachedOrgId;
      if (!orgId) {
        const { data: loc, error: locErr } = await supabase.from('locations').select('org_id').eq('id', locId).single();
        if (locErr) console.warn('[customer join] locations lookup failed:', locErr.message);
        orgId = loc?.org_id;
        if (orgId) set({ _cachedOrgId: orgId });
      }
      const phoneN = get()._normalisePhone(customer?.phone);
      if (!orgId || !phoneN) return none;
      return await autoJoinCustomer({
        customer, openedWithEmail, phoneN, db: supabase, orgId, locId, region: activePhoneRegion(),
        postMerge: postCustomerMerge,
        sendNotice: (body) => postJoinNotice({ ...body, location_id: locId }),
      });
    } catch (err) {
      console.warn('[customer join] failed:', err?.message || err);
      return none;
    }
  },

  // ── Link a new customer to an existing member (27 Sep 2026) ─────────────────
  // Peter: "if a customer adds their number and then a staff member can link that to a profile
  // that currently has no number". Coffee Boy Leeds takes takeaway and collection with the
  // customer details setting reduced, so staff never see an email box ("we have details disabled
  // so only the phone number is there for takeaway and collection so nowhere to type those details
  // in") and the email join above never runs there. The order chip's "Link to existing member"
  // (components/LinkMemberModal.jsx) calls this with the member staff tapped: the empty profile
  // the customer display made from the phone is folded into that member by customer-merge (the
  // server's empty shell rule for a till is the authority), or, when no profile has the number
  // yet, the phone goes on the member. Only members with NO phone. BEFORE payment: order history
  // is written at payment (attributeOrderToCustomer), after which the server refuses a till.
  // The rules and the words: lib/customerLink.js; the reads and writes: lib/customerLinkRun.js.
  // Returns { ok: true, customer, toast, loyalty } or { ok: false, code, message }; never throws.
  linkOrderCustomerToMember: async (customer, member) => {
    if (isMock || !supabase) return linkRefused('offline');
    if (isTrainingMode()) return linkRefused('training');   // TRAINING MODE: nothing is written
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId || locId === 'loc-demo') return linkRefused('no_venue');
      let orgId = get()._cachedOrgId;
      if (!orgId) {
        const { data: loc, error: locErr } = await supabase.from('locations').select('org_id').eq('id', locId).single();
        if (locErr) console.warn('[link member] locations lookup failed:', locErr.message);
        orgId = loc?.org_id;
        if (orgId) set({ _cachedOrgId: orgId });
      }
      if (!orgId) return linkRefused('no_venue');
      const phoneN = get()._normalisePhone(customer?.phone);
      return await linkOrderCustomer({
        customer, member, phoneN, db: supabase, orgId, locId, region: activePhoneRegion(),
        postMerge: postCustomerMerge,
        sendNotice: (body) => postJoinNotice({ ...body, location_id: locId }),
        lookup: (phone) => fetchCustomerByPhone(phone, locId),
      });
    } catch (err) {
      console.warn('[link member] failed:', err?.message || err);
      return linkRefused('failed');
    }
  },

  // Attribute a closed check / walk-in to a customer. Increments visit_count + spend
  // on customer_locations and inserts a customer_orders row. Returns customer_id.
  // v5.11.81 round 1: countOrder false = earn and stamp only. A HubRise order was already counted by
  // hubrise-ingest (upsertChannelCustomer) and each QR round by the page (attribute_public_order), so
  // their earns no longer add a second visit, the revenue again and a duplicate customer_orders row.
  attributeOrderToCustomer: async ({ customer, orderRecord, countOrder = true }) => {
    if (isMock || !supabase) return null;
    // TRAINING MODE: never create/update a real CRM customer or earn loyalty points.
    if (isTrainingMode()) return null;
    if (!customer?.phone || !orderRecord) {
      console.warn('[attributeOrderToCustomer] skipped — missing customer.phone or orderRecord');
      return null;
    }
    // New kiosk design with points switched off (decision 9): the number was given only for the
    // ready text, so no CRM customer, no points and no welcome text. Only the new design sets
    // this policy (surfaces/kiosk/kioskApi.js setAttributionPolicy); every other path is unchanged.
    if (orderRecord.source === 'kiosk' && get().kioskV2AttributionPolicy === 'off') {
      console.log('[attributeOrderToCustomer] skipped — new kiosk design, number given for the ready text only');
      return null;
    }
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) {
        console.warn('[attributeOrderToCustomer] skipped — no locationId resolved');
        return null;
      }
      // v5.5.5: explicit step logging so we can see exactly which write failed when
      // a customer doesn't appear in the CRM after an order. Previous version was
      // fire-and-forget with a generic catch-all that hid which step broke.
      const customerId = await get().upsertCustomer(customer);
      if (!customerId) {
        console.warn('[attributeOrderToCustomer] upsertCustomer returned null for', customer.phone, '— check upsertCustomer logs above');
        return null;
      }
      console.log('[attributeOrderToCustomer] step 1/3 — customer upserted:', customerId, 'phone:', customer.phone, 'location:', locId);

      // Step 2: bump visit_count + lifetime_revenue on customer_locations.
      // v5.5.7: removed dependency on the upsert_customer_visit RPC entirely.
      // Two failure modes that the v5.5.5 fallback didn't catch:
      //   (a) RPC returns error:null but writes nothing (broken function body,
      //       missing GRANT, RLS in SECURITY INVOKER mode that hides write).
      //       v5.5.5's fallback only fired on rpcErr — silent success was fatal.
      //   (b) The fallback's onConflict:'customer_id,location_id' upsert
      //       requires that unique constraint to exist on the table. If the
      //       v4.6.62 migration ran without creating it, the upsert errors.
      // New approach: explicit read → INSERT or UPDATE. No RPC. No onConflict.
      // No DB-side requirements beyond the table existing. Race-prone if two
      // devices close orders for the same customer simultaneously, but for
      // restaurant load that's a non-issue, and correctness > theoretical races.
      if (countOrder) {
        let cl_step_status = 'unknown';
        try {
          const { data: existingLoc, error: readErr } = await supabase
            .from('customer_locations')
            .select('visit_count, lifetime_revenue')
            .eq('customer_id', customerId)
            .eq('location_id', locId)
            .maybeSingle();
          if (readErr) {
            console.warn('[attributeOrderToCustomer] customer_locations read failed:', readErr.message, '(may be RLS — check customer_locations SELECT policy)');
          }
          const incRevenue = Number(orderRecord.total) || 0;
          const nowIso = new Date().toISOString();
          if (existingLoc) {
            // UPDATE existing row
            const newCount = (Number(existingLoc.visit_count) || 0) + 1;
            const newRevenue = (Number(existingLoc.lifetime_revenue) || 0) + incRevenue;
            const { error: updErr } = await supabase
              .from('customer_locations')
              .update({
                visit_count: newCount,
                lifetime_revenue: newRevenue,
                last_visit_at: nowIso,
              })
              .eq('customer_id', customerId)
              .eq('location_id', locId);
            if (updErr) {
              console.warn('[attributeOrderToCustomer] customer_locations UPDATE failed:', updErr.message, '(may be RLS — check customer_locations UPDATE policy)');
              cl_step_status = 'update_failed';
            } else {
              console.log('[attributeOrderToCustomer] step 2/3 — customer_locations UPDATE (visit', newCount, ', rev', newRevenue.toFixed(2), ')');
              cl_step_status = 'updated';
            }
          } else {
            // INSERT new row
            const { error: insErr } = await supabase
              .from('customer_locations')
              .insert({
                customer_id: customerId,
                location_id: locId,
                visit_count: 1,
                lifetime_revenue: incRevenue,
                last_visit_at: nowIso,
              });
            if (insErr) {
              // If a concurrent insert beat us, the row exists now — try update.
              if (/duplicate|conflict/i.test(insErr.message)) {
                console.warn('[attributeOrderToCustomer] customer_locations INSERT raced — retrying as UPDATE');
                const { error: retryErr } = await supabase
                  .from('customer_locations')
                  .update({ last_visit_at: nowIso })
                  .eq('customer_id', customerId).eq('location_id', locId);
                if (retryErr) {
                  console.warn('[attributeOrderToCustomer] customer_locations retry-update failed:', retryErr.message);
                  cl_step_status = 'race_retry_failed';
                } else {
                  cl_step_status = 'inserted_via_race_retry';
                }
              } else {
                console.warn('[attributeOrderToCustomer] customer_locations INSERT failed:', insErr.message, '(may be RLS — check customer_locations INSERT policy)');
                cl_step_status = 'insert_failed';
              }
            } else {
              console.log('[attributeOrderToCustomer] step 2/3 — customer_locations INSERT (first visit at this location)');
              cl_step_status = 'inserted';
            }
          }
        } catch (e) {
          console.warn('[attributeOrderToCustomer] customer_locations write threw:', e?.message || e);
          cl_step_status = 'threw';
        }
        void cl_step_status; // keep for breakpoint readability if needed
      }

      if (countOrder) {
        // Step 3: insert customer_orders row.
        const itemSummary = (orderRecord.items || []).map(i => ({
          name: i.name, qty: i.qty, price: i.price,
        }));
        // v5.11.81: the check's own id (refs recycle R1 to R99) and the one earn channel label.
        const { error: ordersErr } = await supabase.from('customer_orders').insert({
          customer_id: customerId,
          location_id: locId,
          closed_check_id: orderRecord.id || orderRecord.ref || null,
          ordered_at: new Date().toISOString(),
          total: Number(orderRecord.total) || 0,
          channel: earnChannelFor(orderRecord),
          item_summary: itemSummary,
        });
        if (ordersErr) {
          console.warn('[attributeOrderToCustomer] customer_orders insert failed:', ordersErr.message);
        } else {
          console.log('[attributeOrderToCustomer] step 3/3 — customer_orders inserted');
        }
      }

      // Stamp customer_id on the closed_check (best-effort, scoped by location_id).
      // v5.11.81: by the check's own id, never by its ref. A ref recycles (R1 to R99 at a venue),
      // so matching on it stamped this customer on every older check that once had the same ref.
      if (orderRecord.id) {
        // Fix round 2 (the zero row blocker): counted, and kept while this device is not linked.
        const stamp = await mustChangeRow({
          table: 'closed_checks', type: 'update', payload: { customer_id: customerId },
          match: { id: orderRecord.id, location_id: locId }, kind: 'customer_stamp', label: `Customer on check ${orderRecord.ref || orderRecord.id}`,
        });
        if (stamp.outcome === 'error') console.warn('[attributeOrderToCustomer] closed_checks customer_id stamp failed:', stamp.error?.message || stamp.error);
      }

      // v5.5.272: Send welcome SMS invite for new customers (pre-register for loyalty).
      // Fire-and-forget — send-welcome has atomic dedup via welcome_sent_at so calling
      // it for existing customers is a harmless no-op. Covers kiosk guest checkout,
      // POS customer capture, and any other surface using attributeOrderToCustomer.
      // (Online ordering already fires this from customerLookup.js; OTP-verified
      // customers get it from loyalty-otp verify. The dedup prevents double sends.)
      (async () => {
        try {
          let companyId = null;
          if (platformSupabase) {
            const { data: pLoc } = await platformSupabase
              .from('locations')
              .select('company_id')
              .or(`ops_location_id.eq.${locId},id.eq.${locId}`)
              .limit(1).maybeSingle();
            companyId = pLoc?.company_id;
          }
          if (companyId) {
            const wToken = await ensureAuthToken();
            fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-welcome`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...(wToken ? { Authorization: `Bearer ${wToken}` } : {}) },
              body: JSON.stringify({
                customer_id: customerId,
                company_id: companyId,
                location_id: locId,
              }),
            }).catch(() => {});
          }
        } catch (e) {
          console.warn('[attributeOrderToCustomer] welcome send failed (non-fatal):', e?.message);
        }
      })();

      // v5.5.315: link any reward redemption to this check so a future refund
      // restores the spent points. The redeem ran in CheckoutModal BEFORE the
      // check existed, so its loyalty_transactions row has closed_check_id=NULL
      // — loyalty-refund (which reverses by closed_check_id) would never find it.
      // Back-patch it to the same unique check id the earn uses. Best-effort: if
      // it no-ops, behaviour is unchanged from before (redeem just won't reverse).
      const redeemKey = orderRecord.loyaltyRedemption?.idempotency_key;
      if (redeemKey && supabase) {
        supabase.from('loyalty_transactions')
          .update({ closed_check_id: orderRecord.id })
          .eq('idempotency_key', redeemKey)
          .is('closed_check_id', null)
          .then(({ error }) => { if (error) console.warn('[attributeOrderToCustomer] redeem link failed:', error.message); });
      }

      // v5.5.218: Loyalty points earn — fire-and-forget after customer is resolved.
      // Same async IIFE pattern as gift card reversal: local mutation already happened
      // so UX stays snappy. If the edge function is unreachable the points aren't
      // earned — acceptable because the customer can contact support, and we log it.
      (async () => {
        try {
          const token = await ensureAuthToken();
          if (!token) { console.warn('[attributeOrderToCustomer] loyalty earn skipped — no auth token'); return; }
          // v5.5.256: resolve parent category for variants so stamp cards can
          // match qualifying categories. Variants (sizes) don't have their own
          // cat field — they inherit from their master product.
          const earnBody = {
            customer_id: customerId,
            location_id: locId,
            // v5.5.311: use the globally-unique closed-check id (chk-<ts>, the
            // closed_checks PK) NOT the display ref. Refs cycle R1–R99 per
            // location and repeat across locations, so an `earn:<ref>`
            // idempotency key collided — a 2nd customer 99 orders later (or in
            // another tenant) was told "already processed" and earned 0 points,
            // or hit the global UNIQUE constraint and silently dropped the
            // ledger row. The chk id is unique, so the key never collides.
            closed_check_id: orderRecord.id || orderRecord.ref,
            // v5.11.81: ONE label per surface (lib/loyaltyEarnItems.js earnChannelFor): every till
            // surface earns as 'pos' (it was the order type), each customer surface as itself.
            channel: earnChannelFor(orderRecord),
            // v5.5.259 rule (a size takes its product's category, comps flagged), moved to
            // lib/loyaltyEarnItems.js unchanged so a part refund counts the stamps the same way.
            items: loyaltyEarnItems(orderRecord.items || [], get().menuItems || []),
            // v5.11.118: a gift card sold on the check is money in, not spend: left out of the basis.
            subtotal: Math.max(0, (Number(orderRecord.total) || 0) - giftLinesTotal(orderRecord.items || [])),
            staff_id: orderRecord.staffId || null,
            // Database fence stage 1: the member signed in at the kiosk proves the earn is theirs
            // even when the kiosk's device link is missing (lib/memberSession, only for THIS
            // customer). A bound till or kiosk needs nothing more.
            ...(memberTokenFor(customerId) ? { member_token: memberTokenFor(customerId) } : {}),
          };
          // Waits for the device link and re-links once on a 403 (postLoyaltyWithDeviceLink).
          // Idempotent server side on earn:<closed_check_id>, so the retry cannot double earn.
          let res;
          try { res = await postLoyaltyWithDeviceLink('loyalty-earn', earnBody); }
          catch (e) {
            // v5.11.81: a transport failure is parked durably and replayed (lib/commitRedemptions parkEarn).
            parkEarn(earnBody, e?.message || 'network error').catch(() => {});
            throw e;
          }
          if (!res) { console.warn('[attributeOrderToCustomer] loyalty earn skipped: no auth token'); parkEarn(earnBody, 'no auth token').catch(() => {}); return; }
          const j = await res.json().catch(() => ({}));
          if (res.ok) {
            console.info('[loyalty-earn] ✓', j.points_earned, 'pts → balance:', j.balance, j.is_new_member ? '(new member)' : '');
            // Show points-earned toast (fire after short delay so payment toast clears first)
            if (j.points_earned > 0) {
              setTimeout(() => {
                get().showToast?.(
                  j.is_new_member
                    ? `Welcome! ${j.points_earned} loyalty points earned`
                    : `${j.points_earned} loyalty points earned (balance: ${j.balance})`,
                  'success'
                );
              }, 1500);
            }
            // Stamp card notifications
            if (j.stamps_awarded && j.stamps_awarded.length > 0) {
              j.stamps_awarded.forEach((sa, idx) => {
                setTimeout(() => {
                  get().showToast?.(
                    sa.completed
                      ? `${sa.program_name} COMPLETE! Reward earned`
                      : `+${sa.stamps} stamp${sa.stamps > 1 ? 's' : ''} on ${sa.program_name} (${sa.new_total} collected)`,
                    sa.completed ? 'success' : 'info'
                  );
                }, 2500 + idx * 1200);
              });
            }
            // Stamp loyalty summary on the closed check in local state for receipt/refund use
            if (j.points_earned > 0 || j.is_new_member) {
              const loyaltySummary = {
                points_earned: j.points_earned,
                balance: j.balance,
                member_code: j.member_code || null,
                is_new_member: !!j.is_new_member,
              };
              set(s => ({
                closedChecks: s.closedChecks.map(chk =>
                  chk.id === orderRecord.id ? { ...chk, loyalty: loyaltySummary } : chk
                ),
              }));
              // Best-effort persist loyalty jsonb to Supabase
              // v5.5.279: location_id guard on closed_checks update
              const loyLocId = getActiveLocationSync();
              // Fix round 2: a sale not sent yet carries it too; the update is counted and kept
              // while this device is not linked (the zero row blocker).
              try { patchPendingCheck(orderRecord.id, { loyalty: loyaltySummary }); } catch { /* best effort */ }
              mustChangeRow({
                table: 'closed_checks', type: 'update', payload: { loyalty: loyaltySummary },
                match: { id: orderRecord.id, location_id: loyLocId }, kind: 'loyalty_stamp', label: `Loyalty on check ${orderRecord.id}`,
              }).then((r) => { if (r.outcome === 'error') console.warn('[loyalty-earn] closed_check update:', r.error?.message || r.error); });
            }
          } else {
            // 404 = loyalty not configured for this company — not an error
            if (res.status !== 404) {
              console.warn('[loyalty-earn] HTTP', res.status, j.error || '');
              // v5.11.81: a refusal that can still succeed (a cold or busy function, a check that had
              // not landed, the device link) is parked and replayed; earn:<check> keeps it to once.
              if (earnReplyRetryable(res.status, j)) parkEarn(earnBody, j.error || `HTTP ${res.status}`).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('[loyalty-earn] failed:', e?.message || e);
        }
      })();

      return customerId;
    } catch (err) {
      console.warn('[attributeOrderToCustomer] failed:', err?.message || err);
      return null;
    }
  },

  // ── Collection queue ──────────────────────
  orderQueue: [],
  // Order screens: venue setting locations.pos_settings.order_screen_keep_paid (Back Office,
  // Order screens). On = a paid till order stays queued (marked paid) until staff tap
  // Collected, so Orders Hub and the order screen can show it. Hydrated in useSupabaseInit;
  // the cache means an offline boot keeps the last known value. Off by default.
  keepPaidTillOrders: (() => { try { return localStorage.getItem('rpos-keep-paid-till-orders') === '1'; } catch { return false; } })(),
  // TRAINING MODE: an entry created while training carries training:true, so QueueSync never
  // publishes it, not even after the device profile switches training off.
  addToQueue: o => set(s => ({ orderQueue: [(o && isTrainingMode()) ? { ...o, training: true } : o, ...s.orderQueue] })),
  updateQueueStatus: (ref, status) => set(s => ({ orderQueue: s.orderQueue.map(o => o.ref===ref ? {...o, status} : o) })),
  updateQueueItem: (ref, patch) => set(s => ({ orderQueue: s.orderQueue.map(o => o.ref===ref ? {...o,...patch} : o) })),
  removeFromQueue: ref => {
    set(s => ({ orderQueue: s.orderQueue.filter(o => o.ref!==ref) }));
    // v5.5.557: also delete the DB row. Previously this only cleared the local screen;
    // the order_queue row lingered (QueueSync only writes/deletes via in-memory tracking
    // that resets on reload), so a finished/collected order RESURRECTED on the next boot
    // (loadQueues re-pulls any row that isn't status 'collected'). Location-scoped because
    // refs (e.g. #1002) collide across locations.
    // 12 Oct 2026: only a named staff action on a till or in Back Office removes the row from the
    // database (lib/queueDeleteRule.js). A kitchen screen, a kiosk or a host stand never does.
    if (!mayRemoveQueueRow(readQueueRole(get().deviceConfig))) return;
    try {
      const locId = getActiveLocationSync();
      if (supabase && locId && ref) {
        // v5.5.971: PostgREST resolves with { error } — the old .catch()-only handler
        // never saw a refusal, which is exactly how the order RESURRECTS at next boot.
        // Fix round 2 (the zero row blocker): a delete that removes nothing while this device is
        // not linked is kept and sent once it is linked again, never counted as done.
        mustChangeRow({ table: 'order_queue', type: 'delete', match: { ref, location_id: locId }, kind: 'queue_delete', label: `Order ${ref} removed` })
          .then((r) => reportSave('order queue delete', r.outcome === 'error' ? r.error : null))
          .catch(e => { reportSave('order queue delete', e); console.warn('[removeFromQueue] db delete:', e?.message); });
      }
    } catch { /* non-fatal */ }
  },

  // ── 86 ────────────────────────────────────
  eightySixIds: [],
  showItemImages: false,
  setShowItemImages: (val) => set({ showItemImages: val }),
  // v5.5.799: how much customer detail the POS asks for on takeaway/collection orders.
  // 'full' = name+phone modal (default) · 'name' = single required name field · 'none' = no prompt.
  // Persisted on ops locations.pos_settings.takeaway_customer_details; loaded at boot in SyncBridge
  // and refreshed via the config-push snapshot. POS-only — online/QR/kiosk flows are untouched.
  takeawayCustomerDetails: 'full',
  setTakeawayCustomerDetails: (val) => set({ takeawayCustomerDetails: ['full','name','none'].includes(val) ? val : 'full' }),
  // v5.7.5 - TIP ON PRINTED RECEIPT (United States signature flow). Venue-wide,
  // read from ops locations.pos_settings.tip_on_receipt at boot (SyncBridge).
  // The POS uses it for the merchant-slip print decision and the History
  // countdown fallback; the SERVER re-reads the setting itself on every job
  // create, so a stale client value can never open or widen a capture window.
  // v5.9.55 - DEFAULT PRODUCT IMAGE. A product with no photo shows the venue's
  // Appearance logo instead. Read from ops locations.pos_settings.default_product_image
  // at boot (SyncBridge); only an https URL is kept (lib/productImage).
  defaultProductImage: null,
  setDefaultProductImage: (url) => set({ defaultProductImage: (typeof url === 'string' && /^https:\/\/\S+$/i.test(url.trim())) ? url.trim() : null }),
  tipOnReceipt: { enabled: false, captureHours: 24 },
  setTipOnReceipt: (val) => {
    const hours = Number(val?.capture_hours ?? val?.captureHours);
    set({ tipOnReceipt: {
      enabled: val?.enabled === true,
      captureHours: Number.isFinite(hours) ? Math.max(1, Math.min(72, hours)) : 24,
    } });
  },
  toggle86: id => {
    const is86 = get().eightySixIds.includes(id);
    set(s => ({ eightySixIds: is86 ? s.eightySixIds.filter(x=>x!==id) : [...s.eightySixIds, id] }));
    // Write to Supabase (no-op in mock mode)
    toggle86DB(id, is86);
    // v5.5.825: un-86ing an item whose daily count is exhausted must ALSO clear the
    // count. POSSurface blocks any item with remaining <= 0 independently of the 86
    // list (the cross-device oversell guard), so on its own the un-86 silently does
    // nothing — staff tap it, the toast says un-86'd, and the item still refuses to
    // add with "out of stock". Clearing returns the item to untracked until someone
    // sets a new count. Only when EXHAUSTED: a count with stock left is still valid,
    // so un-86ing a manually-86'd item must not wipe its remaining quantity.
    if (is86) {
      const dc = get().dailyCounts?.[id];
      if (dc && typeof dc.remaining === 'number' && dc.remaining <= 0) {
        get().clearDailyCount(id);
      }
    }
    // Best-effort: mirror the new 86 state to every delivery app pipe the venue is connected to
    // (instant out-of-stock). The reconcile crons also resync, so a missed push self-heals. !is86 = now 86'd.
    try {
      const locId = getActiveLocationSync();
      if (locId && isDeliveryAppConnected(locId)) deliveryAppPushStock(locId, [{ itemId: id, is86: !is86 }]).catch(() => {});
    } catch { /* non-fatal */ }
    // v5.5.735: record the 86 change on the activity timeline so it shows in the feed AND the AI
    // assistant can answer "when/who marked the donut 86". is86 = state BEFORE the toggle.
    try {
      const locId = getActiveLocationSync();
      const it = get().menuItems.find(i => i.id === id);
      const nm = it?.name || it?.menuName || 'Item';
      if (locId) logActivity(locId, {
        kind: 'stock',
        severity: is86 ? 'info' : 'action',
        title: is86 ? `${nm} back on` : `${nm} marked 86 (sold out)`,
        actorName: get().staff?.name || null,
        refType: 'item', refId: id,
      });
    } catch { /* feed best-effort */ }
  },

  // ── Daily counts / par levels ──────────────────────────────────────────────
  dailyCounts: {},
  setDailyCount: (itemId, count) => {
    const n = parseInt(count);
    if (!n || n <= 0) return;
    const was86 = get().eightySixIds.includes(itemId);
    const prevCount = get().dailyCounts?.[itemId];   // v5.5.971 — for the revert below
    set(s => ({
      dailyCounts: { ...s.dailyCounts, [itemId]: { par: n, remaining: n } },
      eightySixIds: was86 ? s.eightySixIds.filter(x => x !== itemId) : s.eightySixIds,
    }));
    // v5.5.241: persist to stock_levels for cross-device sync.
    // Pass the location from getActiveLocationSync() so we never wait on
    // getLocationId()'s async auth.getUser() call, and log the full response
    // so PostgREST errors are visible (the previous .catch() only caught
    // thrown errors — Supabase returns { data, error } as resolved promises).
    const _loc = getActiveLocationSync();
    // v5.5.971: a rejected stock write used to be console-only — the count sat on
    // screen all service and was gone after refresh. Report + roll the count back.
    // Setting a count also un-86s the item, so the revert has to put the 86 back too —
    // otherwise a refused write leaves the item ORDERABLE on every till with no stock
    // behind it, which is worse than the lost count.
    const restore86 = () => set(s => ({
      eightySixIds: was86 && !s.eightySixIds.includes(itemId) ? [...s.eightySixIds, itemId] : s.eightySixIds,
    }));
    const stockFailed = (err) => {
      reportSave('stock count', err);
      set(s => ({ dailyCounts: { ...s.dailyCounts, [itemId]: prevCount } }));
      restore86();
      get().showToast?.(
        was86
          ? 'Stock count was NOT saved — the item is still 86\'d. Check you\'re signed in, then try again'
          : 'Stock count was NOT saved — check you\'re signed in, then try again',
        'error',
      );
    };
    upsertStockLevel(itemId, n, null, _loc).then(res => {
      if (res?.error) { console.error('[setDailyCount] upsertStockLevel error:', res.error.message, res.error); stockFailed(res.error); }
      else reportSave('stock count', null);
    }).catch(err => { console.error('[setDailyCount] upsertStockLevel threw:', err?.message); stockFailed(err); });
    // Un-86 in DB too if applicable
    if (was86) {
      Promise.resolve(toggle86DB(itemId, true))
        .then(res => {
          reportSave('86 list', res?.error || null);
          // The un-86 was refused but the item already left the 86 list on screen — put it
          // back, or this till sells something every other till still shows as unavailable.
          if (res?.error) { restore86(); get().showToast?.('Could not take the item off the 86 list — it is still marked unavailable', 'error'); }
        })
        .catch(err => {
          reportSave('86 list', err);
          restore86();
          console.warn('[setDailyCount] toggle86DB un-86:', err?.message);
        });
    }
  },
  clearDailyCount: (itemId) => {
    const prevCount = get().dailyCounts?.[itemId];
    set(s => ({
      dailyCounts: { ...s.dailyCounts, [itemId]: undefined },
    }));
    // v5.5.241: remove from stock_levels — pass location directly
    const _loc2 = getActiveLocationSync();
    const clearFailed = (err) => {
      reportSave('stock count clear', err);
      set(s => ({ dailyCounts: { ...s.dailyCounts, [itemId]: prevCount } }));
      get().showToast?.('Stock count was NOT cleared — it will come back on refresh', 'error');
    };
    deleteStockLevel(itemId, _loc2).then(res => {
      if (res?.error) { console.error('[clearDailyCount] deleteStockLevel error:', res.error.message); clearFailed(res.error); }
      else reportSave('stock count clear', null);
    }).catch(err => { console.error('[clearDailyCount] deleteStockLevel threw:', err?.message); clearFailed(err); });
  },
  decrementDailyCount: (itemId, qty = 1) => {
    // v4.6.11: single source of truth for daily-count adjustments.
    // qty > 0: item consumed (remaining goes down, auto-86 when crossing to 0)
    // qty < 0: item returned (remaining goes back up, capped at par — no auto un-86)
    // Propagates to parent menu item if the child's parent also has a count set
    // (supports tracking stock on a variant-parent like "House Wine" when children
    // like "House Wine 175ml" are what actually get ordered).
    if (!itemId || !qty) return;
    const state = get();
    const menuItems = state.menuItems || [];
    const item = menuItems.find(m => m.id === itemId);
    const parentId = (item?.parentId || item?.parent_id) || null;

    const ids = [];
    if (state.dailyCounts[itemId]) ids.push(itemId);
    if (parentId && state.dailyCounts[parentId]) ids.push(parentId);
    if (!ids.length) return;

    // Local optimistic update (instant UI responsiveness)
    set(s => {
      const newCounts = { ...s.dailyCounts };
      const newEightySix = [...s.eightySixIds];
      const soldOutNames = [];

      ids.forEach(id => {
        const cur = newCounts[id];
        if (!cur) return;
        const newRem = Math.max(0, Math.min(cur.par, cur.remaining - qty));
        newCounts[id] = { ...cur, remaining: newRem };

        // Auto-86 on the transition from positive to zero. Repeated decrements at
        // 0 don't re-trigger the toast. Restores (qty<0) never un-86 automatically —
        // that's setDailyCount's job so manual toggle86's aren't clobbered.
        if (cur.remaining > 0 && newRem <= 0) {
          if (!newEightySix.includes(id)) {
            newEightySix.push(id);
            // v5.5.239: auto-86 is now also handled atomically by the
            // decrement_stock RPC, but we keep the local push for instant UI
          }
          soldOutNames.push(menuItems.find(mi => mi.id === id)?.name || id);
        }
      });

      if (soldOutNames.length) {
        setTimeout(() => get().showToast(`${soldOutNames[0]} sold out — auto 86'd`, 'warning'), 0);
      }
      return { dailyCounts: newCounts, eightySixIds: newEightySix };
    });

    // v5.5.241: DB-level atomic decrement — pass location directly.
    const _loc3 = getActiveLocationSync();
    ids.forEach(id => {
      // v5.5.971: no toast on this path — it runs mid-service on every sale — but the
      // saveHealth banner must light up, or stock silently drifts away from the DB.
      if (qty > 0) {
        decrementStockRPC(id, qty, _loc3).then(res => {
          if (res?.error) console.error('[decrementDailyCount] decrement RPC error:', res.error.message);
          reportSave('stock decrement', res?.error || null);
        }).catch(err => { reportSave('stock decrement', err); console.error('[decrementDailyCount] decrement RPC threw:', err?.message); });
      } else {
        restoreStockRPC(id, Math.abs(qty), _loc3).then(res => {
          if (res?.error) console.error('[decrementDailyCount] restore RPC error:', res.error.message);
          reportSave('stock restore', res?.error || null);
        }).catch(err => { reportSave('stock restore', err); console.error('[decrementDailyCount] restore RPC threw:', err?.message); });
      }
    });
  },

  // ── Bar tabs ──────────────────────────────
  tabs: [],
  activeTabId: null,
  openTab: ({ name, seatId=null, tableId=null, preAuth=false, preAuthAmount=50, note='', preAuthPaymentIntentId=null, preAuthStripeAccount=null, preAuthHeldMinor=null, preAuthProcessor=null }) => {
    // v5.5.324: when a real card hold was placed at open, the PaymentIntent +
    // connected-account + held amount ride along on the tab so close can
    // capture it (and void can release it). Null when no reader / hold skipped.
    const tab = { id:`tab-${Date.now()}`, ref:`TAB-${_tabNum++}`, name:name.trim(), seatId, tableId, openedBy:get().staff?.name||'Staff', openedAt:Date.now(), status:'open', preAuth, preAuthAmount, preAuthPaymentIntentId, preAuthStripeAccount, preAuthHeldMinor, preAuthProcessor, rounds:[], note, total:0 };
    set(s=>({ tabs:[tab,...s.tabs], activeTabId:tab.id }));
    // v4.6.26: when a bar tab is linked to a real table, flip that table on
    // the floor plan to 'occupied' so it renders correctly. Only do this if
    // the table is currently 'available' — don't stomp an active dine-in
    // session or a reservation.
    if (tableId) {
      const st = get();
      const tbl = (st.tables||[]).find(t => t.id === tableId);
      if (tbl && tbl.status === 'available') {
        get()._updateTable(tableId, { status: 'occupied' });
      }
    }
    return tab;
  },
  setActiveTab: id => set({ activeTabId:id }),
  addRoundToTab: (tabId, items, note='') => {
    // PRE-AUTH CAP: a card-held tab can only be captured up to the held amount. Block a round that
    // would push the tab over it — otherwise closing/cashing-off errors on the un-capturable overage.
    // (Card holds generally can't be raised, so staff take payment to close + reopen, or take a bigger
    // deposit.) Only enforced for tabs with a real card hold (preAuthPaymentIntentId).
    const _capTab = get().tabs.find(t => t.id === tabId);
    if (_capTab?.preAuthPaymentIntentId) {
      const cap = _capTab.preAuthHeldMinor != null ? _capTab.preAuthHeldMinor / 100 : (_capTab.preAuthAmount || 0);
      const roundSub = (items || []).reduce((s, i) => s + i.price * i.qty, 0);
      if (cap > 0 && (_capTab.total || 0) + roundSub > cap + 0.005) {
        const remaining = Math.max(0, cap - (_capTab.total || 0));
        get().showToast?.(`Card hold is ${money(cap)} — only ${money(remaining)} left on this tab. Take payment to close it (or open a new tab) before adding more.`, 'error');
        return { ok: false, reason: 'preauth_limit', remaining };
      }
    }
    const round = { id:uid(), sentAt:Date.now(), items:items.map(i=>({...i})), subtotal:items.reduce((s,i)=>s+i.price*i.qty,0), note };
    // v4.6.11: bar rounds deplete daily counts too — previously a bar tab could
    // sell an item past its stock with no auto-86 triggered.
    (items || []).forEach(i => {
      const id = i.itemId || i.id;
      if (id) get().decrementDailyCount(id, i.qty || 1);
      // v5.5.189: bar rounds also deplete modifier sub-item counts
      (i.mods || []).forEach(mod => {
        if (mod.itemId) get().decrementDailyCount(mod.itemId, (mod.qty || 1) * (i.qty || 1));
      });
    });
    set(s=>({ tabs:s.tabs.map(t=>{ if(t.id!==tabId)return t; const rounds=[...t.rounds,round]; return{...t,rounds,status:'running',total:rounds.reduce((s,r)=>s+r.subtotal,0)}; }) }));
    // v4.6.5 Bug 5: bar tab rounds never hit production centres. Now mirrors sendToKitchen
    // so each round fires KDS tickets + print jobs for every centre its items touch.
    try {
      const state = get();
      const tab = state.tabs.find(t => t.id === tabId) || { name: 'Bar tab' };
      const staffName = state.staff?.name || 'Server';
      const label = `Bar · ${tab.name || tabId}`;
      const getRoutingConfig = () => {
        try {
          const stored = state.printRouting;
          if (stored?.centres?.length) return stored;
          return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
        } catch { return { centres: [], routing: {} }; }
      };
      const routingConfig = getRoutingConfig();
      const centres = routingConfig.centres || [];
      // v5.8.63: this used to be a third near-copy of the centre walk. It now calls the
      // one shared rule, so bar rounds honour the order type ticks as well.
      // A bar round is routed as EAT IN, hardcoded on purpose: a round carries no order
      // type anywhere in the data, and POSSurface calls addRoundToTab BEFORE
      // setOrderType('dine-in'), so reading get().orderType here would pick up whatever
      // the PREVIOUS order was.
      const byCentre = {};
      const routingCtx = makeRoutingCtx('dine-in');
      let typeFallback = false;
      items.forEach(it => {
        if (it.voided || it.noKitchen) return;   // 5.12.123: a Combo's own line is money, never a ticket
        const { centreIds, usedTypeFallback } = resolveCentresForItem(it, routingConfig, routingCtx);
        if (usedTypeFallback) typeFallback = true;
        centreIds.forEach(cid => {
          if (!byCentre[cid]) byCentre[cid] = [];
          byCentre[cid].push(it);
        });
      });
      // Delayed: POSSurface fires its own success toast straight after this action.
      if (typeFallback) state.showDelayedToast?.(orderTypeFallbackMessage('dine-in'), 'warning');
      const getCentrePrinter = (cid) => {
        const c = centres.find(x => x.id === cid);
        return c?.printer?.name || c?.name || { pc1:'Hot kitchen', pc2:'Cold section', pc3:'Pizza oven', pc4:'Bar', pc5:'Expo / pass' }[cid] || 'Kitchen';
      };
      const newTickets = Object.entries(byCentre).map(([centreId, centreItems]) => ({
        id: `kds-${Date.now()}-${centreId}-${Math.random().toString(36).slice(2,6)}`,
        table: label, server: staffName, covers: 1, centreId,
        sentAt: Date.now(), minutes: 0,
        firedCourses: [0, 1], allCourses: [1],
        // v5.8.66: a bar round is Dine-in by name, the tab name as the headline (Peter).
        meta: buildTicketMeta({ channel: 'bar', customerName: tab.name || null, source: thisDeviceName(), staff: staffName, allergy: allergyWords(get().allergens, ALLERGEN_DEFS) }),
        items: centreItems.map(i => ({
          qty: i.qty,
          name: tillKitchenName(i),
          mods: [
            // v4.6.10: no groupLabel prefix on bar-round tickets either.
            // v5.5.965: one pass in line order — instructions were forced last here too.
            ...(i.mods?.map(m => (m._instruction ? m.label : (m.name || m.label))).filter(Boolean) || []),
            ...(i.notes ? [`📝 ${i.notes}`] : []),
            ...(note ? [`📝 ${note}`] : []),
          ],
          course: i.course ?? 1,
          fired: true,
          centreId, uid: i.uid,
        })),
      }));
      if (newTickets.length) {
        set(s => ({ kdsTickets: [...s.kdsTickets, ...newTickets] }));
        const stickerRunsHere = stickerRuns(newTickets.map(t => t.items), labelCentres(newTickets.map(t => t.centreId)));   // "2 of 3" across the round's LABELS (5.12.280)
        newTickets.forEach((t, ti) => {
          insertKDSTicket(t);
          if (t.items.length) state.routePrintJob?.({
            centreId: t.centreId,
            printerName: getCentrePrinter(t.centreId),
            tableLabel: t.table,
            server: t.server,
            covers: t.covers,
            course: 1,
            items: t.items,
            type: 'kitchen',
            meta: t.meta, stickerRun: stickerRunsHere[ti],
          });
        });
      }
    } catch (e) { console.warn('[addRoundToTab] KDS/print dispatch failed:', e?.message || e); }
    return round;
  },
  updateTabNote: (tabId,note) => set(s=>({ tabs:s.tabs.map(t=>t.id===tabId?{...t,note}:t) })),
  updateTabStatus: (tabId,status) => set(s=>({ tabs:s.tabs.map(t=>t.id===tabId?{...t,status}:t) })),
  // Raise the card-hold ceiling after a successful hold increase (step-up).
  setTabHold: (tabId, heldMinor) => set(s=>({ tabs:s.tabs.map(t=>t.id===tabId?{...t, preAuthHeldMinor: heldMinor, preAuthAmount: heldMinor/100}:t) })),
  // v5.11.81 (channel parity: bar tabs can take a manual discount): the check discounts put on a
  // tab on THIS till (the till's DiscountModal, the same manager rule), kept beside the tab until
  // it is paid. bar_tabs has no discounts column, so another till does not see them; staff apply a
  // discount on the till that takes the payment. Cleared when the tab closes.
  barTabDiscounts: {},
  addTabDiscount: (tabId, discount) => {
    if (!tabId || !discount) return;
    const d = scrubDiscount(discount);
    set(s => ({ barTabDiscounts: { ...s.barTabDiscounts, [tabId]: [...(s.barTabDiscounts[tabId] || []), d] } }));
  },
  removeTabDiscount: (tabId, discountId) => set(s => ({
    barTabDiscounts: { ...s.barTabDiscounts, [tabId]: (s.barTabDiscounts[tabId] || []).filter(d => d.id !== discountId) },
  })),
  closeTab: tabId => {
    const st = get();
    const closing = st.tabs.find(t => t.id === tabId);
    set(s=>{ const { [tabId]: _gone, ...restDisc } = s.barTabDiscounts || {}; void _gone; return { tabs:s.tabs.map(t=>t.id===tabId?{...t,status:'closed'}:t), activeTabId:s.activeTabId===tabId?null:s.activeTabId, barTabDiscounts: restDisc }; });
    // v4.6.26: release the floor-plan table if this was a bar tab linked to
    // one, and no other open bar tab is still on it.
    if (closing && closing.tableId) {
      const remaining = get().tabs.some(t => t.tableId === closing.tableId && t.status !== 'closed' && t.id !== tabId);
      if (!remaining) {
        const tbl = (get().tables||[]).find(t => t.id === closing.tableId);
        if (tbl && tbl.status === 'occupied') {
          get()._updateTable(closing.tableId, { status: 'available' });
        }
      }
    }
  },
  voidTabRound: (tabId,roundId) => set(s=>({ tabs:s.tabs.map(t=>{ if(t.id!==tabId)return t; const rounds=t.rounds.filter(r=>r.id!==roundId); return{...t,rounds,total:rounds.reduce((s,r)=>s+r.subtotal,0)}; }) })),
  seedTabs: () => { if (!isMock) return; set({ tabs:[
    { id:'t-demo1', ref:'TAB-001', name:'Maria G.', seatId:'B1', tableId:null, openedBy:'Maria', openedAt:Date.now()-22*60000, status:'running', preAuth:false, preAuthAmount:0, note:'Birthday drinks', total:29.8,
      rounds:[
        { id:'r1', sentAt:Date.now()-20*60000, subtotal:17.4, note:'', items:[
          {uid:'ri1',name:'Lager — Pint',price:5.8,qty:2,mods:[],notes:''},
          {uid:'ri2',name:'Sparkling water',price:2.8,qty:1,mods:[],notes:'No ice'},
        ]},
        { id:'r2', sentAt:Date.now()-8*60000, subtotal:12.4, note:'', items:[
          {uid:'ri3',name:'Stout — Pint',price:6.2,qty:1,mods:[],notes:''},
          {uid:'ri4',name:'House white 250ml',price:8.5,qty:1,mods:[],notes:'Extra cold'},
        ]},
      ]},
    { id:'t-demo2', ref:'TAB-002', name:'Table 4 bar', seatId:null, tableId:'t4', openedBy:'Tom', openedAt:Date.now()-45*60000, status:'running', preAuth:false, preAuthAmount:0, note:'', total:35.2,
      rounds:[
        { id:'r3', sentAt:Date.now()-40*60000, subtotal:20.7, note:'', items:[
          {uid:'ri5',name:'Lager — Pint',price:5.8,qty:2,mods:[],notes:''},
          {uid:'ri6',name:'House red 175ml',price:6.5,qty:1,mods:[],notes:''},
          {uid:'ri7',name:'Coke',price:3.5,qty:1,mods:[],notes:''},
        ]},
        { id:'r4', sentAt:Date.now()-15*60000, subtotal:14.5, note:'', items:[
          {uid:'ri8',name:'Stout — Pint',price:6.2,qty:1,mods:[],notes:''},
          {uid:'ri9',name:'House white 250ml',price:8.5,qty:1,mods:[],notes:''},
        ]},
      ]},
  ] }); },

  // ── Cash drawers (v4.6.35) ──────────────────────────────────────
  // First-class drawer entities. Each drawer has a printer that ejects it
  // and (optionally) a POS device strictly assigned to it. Persisted in
  // Supabase cash_drawers; hydrated on mount via useSupabaseInit.
  cashDrawers: [],

  loadCashDrawers: async () => {
    if (isMock || !supabase) return;
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) return;
      const { data } = await supabase
        .from('cash_drawers')
        .select('*')
        .eq('location_id', locId)
        .order('created_at', { ascending: true });
      if (Array.isArray(data)) {
        set({ cashDrawers: data.map(r => ({
          id: r.id, name: r.name,
          printerId: r.printer_id, deviceId: r.device_id,
          status: r.status || 'idle',
          currentFloat: Number(r.current_float) || 0,
          openedAt: r.opened_at, openedByStaffId: r.opened_by_staff_id,
        })) });
      }
    } catch (err) {
      console.warn('[loadCashDrawers] failed:', err?.message || err);
    }
  },

  createCashDrawer: async (drawer) => {
    const locId = getActiveLocationSync() || await getLocationId();
    if (!locId) { get().showToast?.('No location selected', 'error'); return null; }
    const row = {
      id: drawer.id || `drw-${Date.now()}`,
      location_id: locId,
      name: drawer.name,
      printer_id: drawer.printerId || null,
      device_id: drawer.deviceId || null,
      status: 'idle',
      current_float: 0,
    };
    // Optimistic local insert
    set(s => ({ cashDrawers: [...(s.cashDrawers||[]), {
      id: row.id, name: row.name, printerId: row.printer_id, deviceId: row.device_id,
      status: 'idle', currentFloat: 0, openedAt: null, openedByStaffId: null,
    }] }));
    if (!isMock && supabase) {
      try {
        const { error } = await supabase.from('cash_drawers').insert(row);
        reportSave('cash drawer', error);
        if (error) throw error;
        get().showToast?.(`Drawer "${row.name}" created`, 'success');
      } catch (err) {
        reportSave('cash drawer', err);
        console.warn('[createCashDrawer] failed:', err?.message || err);
        // v5.5.971: drop the optimistic row — a drawer that only exists on this
        // screen still gets picked in the cash-up UI and books money nowhere.
        set(s => ({ cashDrawers: (s.cashDrawers||[]).filter(d => d.id !== row.id) }));
        get().showToast?.(`Drawer "${row.name}" was NOT created: ${err?.message || 'unknown error'}`, 'error');
        return null;
      }
    }
    return row.id;
  },

  // v5.5.971: returns true/false. Was console.warn-only — an RLS-refused float or
  // status change left the screen showing a drawer state the DB never accepted, so
  // cash-up compared a phantom float against a real count.
  updateCashDrawer: async (id, patch) => {
    const prev = (get().cashDrawers || []).find(d => d.id === id) || null;
    // Optimistic local update
    set(s => ({ cashDrawers: (s.cashDrawers||[]).map(d => d.id === id ? { ...d, ...patch } : d) }));
    if (isMock || !supabase) return true;
    try {
      const row = {};
      if ('name' in patch)          row.name = patch.name;
      if ('printerId' in patch)     row.printer_id = patch.printerId;
      if ('deviceId' in patch)      row.device_id = patch.deviceId;
      if ('status' in patch)        row.status = patch.status;
      if ('currentFloat' in patch)  row.current_float = patch.currentFloat;
      if ('openedAt' in patch)      row.opened_at = patch.openedAt;
      if ('openedByStaffId' in patch) row.opened_by_staff_id = patch.openedByStaffId;
      row.updated_at = new Date().toISOString();
      // v5.5.279: location_id guard on cash drawer updates
      const locId = getActiveLocationSync() || await getLocationId();
      const { data, error } = await supabase.from('cash_drawers')
        .update(row).eq('id', id).eq('location_id', locId).select();
      if (error) throw error;
      // An UPDATE that matches zero rows is a failed write wearing a success mask
      // (RLS silently filtering, or the drawer belongs to another location).
      if (!data || data.length === 0) throw new Error('no matching drawer row — permission denied or wrong location');
      reportSave('cash drawer', null);
      return true;
    } catch (err) {
      reportSave('cash drawer', err);
      console.warn('[updateCashDrawer] failed:', err?.message || err);
      // Roll back only the keys this call touched, so a concurrent update isn't clobbered.
      if (prev) set(s => ({ cashDrawers: (s.cashDrawers||[]).map(d => {
        if (d.id !== id) return d;
        const restored = { ...d };
        Object.keys(patch || {}).forEach(k => { restored[k] = prev[k]; });
        return restored;
      }) }));
      get().showToast?.(`Drawer not saved: ${err?.message || 'unknown error'}`, 'error');
      return false;
    }
  },

  deleteCashDrawer: async (id) => {
    // Capture position as well as the row — a failed delete must put the drawer
    // back exactly where the operator saw it, not at the end of the list.
    const before = get().cashDrawers || [];
    const idx = before.findIndex(d => d.id === id);
    const removed = idx >= 0 ? before[idx] : null;
    set(s => ({ cashDrawers: (s.cashDrawers||[]).filter(d => d.id !== id) }));
    if (isMock || !supabase) return true;
    try {
      // v5.5.279: location_id guard — never delete across tenants
      const locId = getActiveLocationSync() || await getLocationId();
      const { data, error } = await supabase.from('cash_drawers')
        .delete().eq('id', id).eq('location_id', locId).select();
      if (error) throw error;
      if (!data || data.length === 0) throw new Error('no matching drawer row — permission denied or wrong location');
      reportSave('cash drawer delete', null);
      return true;
    } catch (err) {
      reportSave('cash drawer delete', err);
      console.warn('[deleteCashDrawer] failed:', err?.message || err);
      if (removed) set(s => {
        const list = (s.cashDrawers || []).filter(d => d.id !== id);
        list.splice(Math.min(idx < 0 ? list.length : idx, list.length), 0, removed);
        return { cashDrawers: list };
      });
      get().showToast?.(`Drawer not deleted: ${err?.message || 'unknown error'}`, 'error');
      return false;
    }
  },

  // Find the drawer assigned to the current POS device. Returns null if none.
  // Used by openCashDrawer and cash-sale auto-fire to route to the right drawer.
  // v4.6.38: match against the physical device id (from rpos-device.id uuid)
  // NOT the profile id. Profiles are shared templates; drawers bind strictly
  // to individual terminals.
  myDrawer: () => {
    const { cashDrawers } = get();
    let deviceId = null;
    try {
      const dev = JSON.parse(localStorage.getItem('rpos-device') || '{}');
      deviceId = dev?.id || null;
    } catch { deviceId = null; }
    if (!deviceId) return null;
    return (cashDrawers || []).find(d => d.deviceId === deviceId) || null;
  },

  // ── Drawer sessions (v4.6.40) ───────────────────────────────────
  // A drawer session is one cash-in → cash-out cycle. Every cash sale
  // or movement while the drawer is open carries this sessions id, so
  // at cash-up we can compute the expected cash exactly = opening_float
  // + cash_sales − drops − expenses + adjustments within this session.
  currentDrawerSession: null,

  loadCurrentDrawerSession: async () => {
    if (isMock || !supabase) return null;
    try {
      const drw = get().myDrawer?.();
      if (!drw) { set({ currentDrawerSession: null }); return null; }
      const { data } = await supabase
        .from('drawer_sessions')
        .select('*')
        .eq('drawer_id', drw.id)
        .in('status', ['open', 'counting'])
        .order('cash_in_at', { ascending: false })
        .limit(1);
      const row = data?.[0] || null;
      set({ currentDrawerSession: row });
      return row;
    } catch (err) {
      console.warn('[loadCurrentDrawerSession] failed:', err?.message || err);
      return null;
    }
  },

  // Open a drawer for trading. Writes drawer_sessions row, updates
  // cash_drawers.status='open'+opening_float, writes float_in movement.
  cashInDrawer: async (drawerId, { openingFloat, denominations = null, notes = '' } = {}) => {
    if (isMock || !supabase) return null;
    if (isTrainingMode()) return null;   // TRAINING MODE: no real drawer_sessions / cash row
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) { get().showToast?.('No location', 'error'); return null; }
      const staff = get().staff;
      const shiftId = get().currentShift?.id || null;
      const now = new Date().toISOString();
      const row = {
        id: `ds-${Date.now()}`,
        drawer_id: drawerId,
        shift_id: shiftId,
        location_id: locId,
        cash_in_at: now,
        cash_in_by_staff_id: staff?.id || null,
        opening_float: Number(openingFloat) || 0,
        denominations,
        status: 'open',
        notes: notes || null,
      };
      const { data, error } = await supabase.from('drawer_sessions').insert(row).select().single();
      if (error) {
        // Duplicate — drawer already has an open session
        if (error.code === '23505') {
          get().showToast?.('Drawer already has an open session', 'error');
          await get().loadCurrentDrawerSession?.();
          return null;
        }
        throw error;
      }
      // Flip the drawer to open
      const drawerOk = await get().updateCashDrawer?.(drawerId, {
        status: 'open',
        currentFloat: Number(openingFloat) || 0,
        openedAt: now,
        openedByStaffId: staff?.id || null,
      });
      // Float-in movement
      const movementId = await get().insertCashMovement?.({
        type: 'float_in',
        amount: Number(openingFloat) || 0,
        drawerId,
        shiftId,
        sessionId: data.id,
        reason: 'Opening float',
        staffId: staff?.id || null,
        staffName: staff?.name || 'Unknown',
      });
      set({ currentDrawerSession: data });
      // v5.5.971: the session row landed, so the drawer IS open — but without the
      // float_in movement the session's expected cash reads £0 and cash-up reports a
      // fictional surplus. Never claim success when either half didn't write.
      if (!movementId || drawerOk === false) {
        get().showToast?.(
          `Drawer opened but the ${!movementId ? 'opening float was NOT recorded' : 'drawer state did not save'} — expected cash will be wrong at cash-up. Check you're signed in`,
          'error',
        );
        return data;
      }
      get().showToast?.(`Drawer opened with ${money(Number(openingFloat) || 0)}`, 'success');
      return data;
    } catch (err) {
      reportSave('drawer session', err);   // v5.5.971
      console.warn('[cashInDrawer] failed:', err?.message || err);
      get().showToast?.(`Cash in failed: ${err?.message}`, 'error');
      return null;
    }
  },

  // Calculate expected cash for a drawer's current open session.
  // expected = opening_float + sum(cash_sales) − sum(drops) − sum(expenses) + sum(adjustments)
  computeExpectedCash: async (drawerId) => {
    if (isMock || !supabase) return 0;
    try {
      // v5.5.11: look up the OPEN session for THIS specific drawer.
      // The previous version relied on currentDrawerSession (which is the
      // device-bound drawer's session) — when called from the back office
      // where there's no device-bound drawer, that path returned 0 even when
      // the drawer's actual cash_movements summed to £182.85. Resulting
      // discrepancy: Shift card showed £182.85 (read from drawer.currentFloat
      // which is the running total), Cash up modal showed £0 (read from
      // computeExpectedCash → wrong session). Fix: query session by drawer_id
      // directly, same pattern cashOutDrawer already uses.
      const { data: sessions, error: sessErr } = await supabase
        .from('drawer_sessions')
        .select('id, opening_float')
        .eq('drawer_id', drawerId)
        .in('status', ['open', 'counting'])
        .order('cash_in_at', { ascending: false })
        .limit(1);
      if (sessErr) {
        console.warn('[computeExpectedCash] drawer_sessions read failed:', sessErr.message);
        return 0;
      }
      const sess = sessions?.[0];
      if (!sess) {
        console.warn('[computeExpectedCash] no open session for drawer', drawerId, '— returning 0');
        return 0;
      }
      const { data: movements, error: movErr } = await supabase
        .from('cash_movements')
        .select('type, amount')
        .eq('session_id', sess.id);
      if (movErr) {
        console.warn('[computeExpectedCash] cash_movements read failed:', movErr.message);
        return Number(sess.opening_float) || 0;
      }
      const SIGN = { float_in: +1, cash_sale: +1, adjustment: +1, downlift_from_safe: +1, cash_drop: -1, drop: -1, expense: -1, uplift_to_safe: -1, drawer_open: 0 };
      // Note: opening_float is already accounted for in cash_movements as a
      // float_in row at session start, so we don't double-count it.
      const net = (movements || []).reduce((s, m) => s + (SIGN[m.type] || 0) * (Number(m.amount) || 0), 0);
      return net;
    } catch (err) {
      console.warn('[computeExpectedCash] failed:', err?.message || err);
      return 0;
    }
  },

  // Cash out a drawer. Closes the session, logs variance, flips drawer to idle,
  // and if all drawers are now idle, auto-closes the shift.
  cashOutDrawer: async (drawerId, { declaredCash, denominations = null, notes = '' } = {}) => {
    if (isMock || !supabase) return null;
    if (isTrainingMode()) return null;   // TRAINING MODE: no real drawer_sessions cash-out write
    try {
      // Find the open session for this drawer (don't trust currentDrawerSession — might be another device's drawer)
      const { data: sessions } = await supabase
        .from('drawer_sessions')
        .select('*')
        .eq('drawer_id', drawerId)
        .in('status', ['open', 'counting'])
        .order('cash_in_at', { ascending: false })
        .limit(1);
      const sess = sessions?.[0];
      if (!sess) {
        get().showToast?.('No open session for this drawer', 'error');
        return null;
      }
      // Compute expected directly from cash_movements for THIS session (reliable)
      const { data: movs } = await supabase
        .from('cash_movements')
        .select('type, amount')
        .eq('session_id', sess.id);
      const SIGN = { float_in: +1, cash_sale: +1, adjustment: +1, downlift_from_safe: +1, cash_drop: -1, drop: -1, expense: -1, uplift_to_safe: -1, drawer_open: 0 };
      const expected = (movs || []).reduce((s, m) => s + (SIGN[m.type] || 0) * (Number(m.amount) || 0), 0);
      const declared = Number(declaredCash) || 0;
      const variance = declared - expected;
      const now = new Date().toISOString();
      const staff = get().staff;

      // 1. Update the session row to closed
      // v5.5.279: location_id guard via drawer_id's parent location
      const drawerLocId = getActiveLocationSync() || await getLocationId();
      const { error: updErr } = await supabase
        .from('drawer_sessions')
        .update({
          cash_out_at: now,
          cash_out_by_staff_id: staff?.id || null,
          declared_cash: declared,
          expected_cash: expected,
          variance,
          denominations,
          status: 'closed',
          notes: [sess.notes, notes].filter(Boolean).join(' · ') || null,
        })
        .eq('id', sess.id)
        .eq('location_id', drawerLocId);
      if (updErr) throw updErr;

      // 2. Log variance as an adjustment movement (always — even £0.00 for audit)
      let varianceLogged = true;
      if (Math.abs(variance) >= 0.01) {
        const movementId = await get().insertCashMovement?.({
          type: 'adjustment',
          amount: Math.abs(variance),
          drawerId,
          sessionId: sess.id,
          reason: variance > 0 ? 'Cash-up variance (drawer over)' : 'Cash-up variance (drawer short)',
          note: `Declared ${money(declared)} vs expected ${money(expected)}`,
          staffId: staff?.id || null,
          staffName: staff?.name || 'Unknown',
        });
        varianceLogged = !!movementId;
      }

      // 3. Flip drawer to idle, zero float
      const drawerOk = await get().updateCashDrawer?.(drawerId, {
        status: 'idle',
        currentFloat: 0,
        openedAt: null,
        openedByStaffId: null,
      });
      set({ currentDrawerSession: null });

      // v5.5.971: the session closed (step 1 is checked above), so the cash-up stands —
      // but an unlogged variance or a drawer left 'open' in the DB has to be said out
      // loud, not reported as a clean close.
      if (!varianceLogged || drawerOk === false) {
        get().showToast?.(
          !varianceLogged
            ? `Drawer closed but the ${money(Math.abs(variance))} variance was NOT logged to the cash ledger — record it manually`
            : 'Drawer closed but its status did not save — it may still show as open on other devices',
          'error',
        );
      } else {
        get().showToast?.(
          Math.abs(variance) < 0.01 ? 'Drawer closed — balanced' : `Drawer closed — variance ${money(Math.abs(variance))} ${variance > 0 ? 'over' : 'short'}`,
          Math.abs(variance) < 0.01 ? 'success' : 'warning',
        );
      }

      // v4.6.49: removed auto-finalise. Shift stays open after all drawers
      // cash up. Manager must manually run Close day from Back Office, which
      // aggregates totals across the full location. Just refresh drawer state.
      await get().loadCashDrawers?.();

      return { expected, declared, variance };
    } catch (err) {
      reportSave('drawer cash-up', err);   // v5.5.971
      console.warn('[cashOutDrawer] failed:', err?.message || err);
      get().showToast?.(`Cash out failed: ${err?.message}`, 'error');
      return null;
    }
  },

  // Returns true when the POS should block itself because the assigned drawer
  // needs cashing in. Only POSes with a drawer assigned ever see this block.
  needsCashIn: () => {
    const drw = get().myDrawer?.();
    if (!drw) return false;
    return drw.status === 'idle' || !drw.status;
  },

  // ── Shifts (v4.6.37) ────────────────────────────────────────────
  // The shift is the reporting window: opened by a manager (or auto
  // on first boot of the business day), closed when all drawers are
  // cashed up. Every closed_check and cash_movement written while a
  // shift is open stamps its shift_id. At most one shift is open per
  // location (DB-enforced with a partial unique index).
  currentShift: null,
  shiftHistory: [],

  loadCurrentShift: async () => {
    if (isMock || !supabase) return null;
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) return null;
      const { data } = await supabase
        .from('shifts')
        .select('*')
        .eq('location_id', locId)
        .eq('status', 'open')
        .order('opened_at', { ascending: false })
        .limit(1);
      const row = data?.[0] || null;
      if (row) {
        set({ currentShift: {
          id: row.id, locationId: row.location_id,
          openedAt: row.opened_at, openedByStaffId: row.opened_by_staff_id,
          closedAt: row.closed_at, closedByStaffId: row.closed_by_staff_id,
          status: row.status, notes: row.notes, zReport: row.z_report,
        } });
      } else {
        set({ currentShift: null });
      }
      return row;
    } catch (err) {
      console.warn('[loadCurrentShift] failed:', err?.message || err);
      return null;
    }
  },

  loadShiftHistory: async (limit = 30) => {
    if (isMock || !supabase) return;
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) return;
      const { data } = await supabase
        .from('shifts')
        .select('*')
        .eq('location_id', locId)
        .order('opened_at', { ascending: false })
        .limit(limit);
      if (Array.isArray(data)) set({ shiftHistory: data });
    } catch (err) {
      console.warn('[loadShiftHistory] failed:', err?.message || err);
    }
  },

  openShift: async (staffId = null) => {
    // If one is already open, just return it (idempotent).
    if (get().currentShift?.status === 'open') return get().currentShift;
    if (isMock || !supabase) return null;
    // v5.7.57: host stands take no money and the shifts policy does not admit
    // them. Refuse here rather than letting the INSERT bounce off RLS, so a
    // future caller on that surface cannot resurrect the raw-error toast.
    if (!get().canRunShiftLifecycle()) {
      console.info('[openShift] skipped: host stands do not open till shifts');
      return null;
    }
    // TRAINING MODE: open a LOCAL in-memory shift so the POS works normally, but
    // never write a shifts row.
    if (isTrainingMode()) {
      const shift = { id: `shift-training-${Date.now()}`, locationId: getActiveLocationSync() || null, openedAt: new Date().toISOString(), openedByStaffId: staffId || get().staff?.id || null, status: 'open', training: true };
      set({ currentShift: shift });
      return shift;
    }
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) return null;
      const row = {
        id: `shift-${Date.now()}`,
        location_id: locId,
        opened_at: new Date().toISOString(),
        opened_by_staff_id: staffId || get().staff?.id || null,
        status: 'open',
      };
      // The shifts policy needs this device linked to the location (pos_can_access). The link is
      // made by claim_device at boot, and the staff PIN often lands first, so wait for it.
      await whenDeviceClaimed();
      let { data, error } = await supabase.from('shifts').insert(row).select().single();
      if (error?.code === '42501') {
        // Refused by row level security: claim the device again and try once more, rather than
        // telling staff their work is not saving.
        try { await claimPairedDeviceOnBoot(); } catch { /* best effort */ }
        ({ data, error } = await supabase.from('shifts').insert(row).select().single());
      }
      if (error) {
        // Unique constraint means another device beat us — reload and use theirs
        if (error.code === '23505') {
          await get().loadCurrentShift?.();
          return get().currentShift;
        }
        throw error;
      }
      set({ currentShift: {
        id: data.id, locationId: data.location_id,
        openedAt: data.opened_at, openedByStaffId: data.opened_by_staff_id,
        status: 'open',
      } });
      get().showToast?.(`Shift opened`, 'success');
      return get().currentShift;
    } catch (err) {
      // v5.5.971: a failed shift open is silent money damage — every cash movement
      // taken afterwards is written with shift_id null and drops out of the Z report.
      reportSave('shift open', err);
      console.warn('[openShift] failed:', err?.message || err);
      // v5.7.57: say it in words an operator can act on. A permission refusal
      // (Postgres 42501, row-level security) means this device is not registered
      // as a till for this venue, which is a pairing problem, not a database one.
      // Everything else keeps the underlying message, which is usually a network
      // or constraint fault worth reading verbatim.
      const msg = String(err?.message || '');
      const refused = err?.code === '42501' || /row-level security/i.test(msg);
      get().showToast?.(
        refused
          ? 'Shift did not open. This device is not registered as a POS for this venue, so cash takings will not be attributed to a shift. Re-pair it, or open the shift from Back Office.'
          : `Shift did not open: ${msg || 'unknown error'}. Cash takings will not be attributed to a shift.`,
        'error');
      return null;
    }
  },

  // v4.6.43: Location-wide Z-read. Writes the aggregated report to the shifts
  // row and closes the shift. Enforces Manager/Admin role at the call site —
  // the EOD page checks staff.role before calling this, and closeShift also
  // enforces the check below as a second guard.
  finaliseShift: async ({ zReport, notes = '' } = {}) => {
    const current = get().currentShift;
    if (!current || current.status !== 'open') {
      get().showToast?.(activeText('No open shift to [[finalise]]'), 'error');
      return null;
    }
    // Defence in depth: block if any drawer is still non-idle
    const stillOpen = (get().cashDrawers || []).find(d => d.status && d.status !== 'idle');
    if (stillOpen) {
      get().showToast?.(`Can't ${activeWord('finalise')} — ${stillOpen.name} is still ${stillOpen.status}`, 'error');
      return null;
    }
    // Role check — Manager/Admin only
    const { staff } = get();
    const isAdmin = staff?.role === 'Manager' || staff?.role === 'Admin';
    const hasEOD  = Array.isArray(staff?.permissions) && staff.permissions.includes('eod');
    // Back office is already auth-gated via Supabase Auth, so if staff is empty
    // that means this was called from the back office (where the page itself
    // is behind Supabase Auth). Allow that.
    const fromBackOffice = !staff?.id;
    if (!isAdmin && !hasEOD && !fromBackOffice) {
      get().showToast?.('Manager/Admin required to close a shift', 'error');
      return null;
    }
    // closeShift persists z_report on the shifts row
    return await get().closeShift?.({ auto: false, notes, zReport });
  },

  closeShift: async ({ auto = false, notes = '', zReport = null } = {}) => {
    const current = get().currentShift;
    if (!current || current.status !== 'open') {
      get().showToast?.('No open shift to close', 'error');
      return null;
    }
    // Permission gate — manual close requires admin/manager role, cashup/eod
    // perm, OR back-office auth (empty staff = user signed in via Supabase
    // Auth as the business owner, not a POS PIN login).
    if (!auto) {
      const { staff } = get();
      const role = staff?.role;
      const hasPerm = Array.isArray(staff?.permissions) && (staff.permissions.includes('cashup') || staff.permissions.includes('eod'));
      const fromBackOffice = !staff?.id; // v4.6.46: allow when called from BO
      if (role !== 'Manager' && role !== 'Admin' && !hasPerm && !fromBackOffice) {
        get().showToast?.('Only manager/admin can close a shift', 'error');
        return null;
      }
      // Block close if any drawer is still in open/counting state
      const openDrawer = (get().cashDrawers || []).find(d => d.status && d.status !== 'idle');
      if (openDrawer) {
        get().showToast?.(`Cannot close shift — ${openDrawer.name} is still ${openDrawer.status}`, 'error');
        return null;
      }
    }
    if (isMock || !supabase) return null;
    // TRAINING MODE: the open shift is local-only — clear it without a shifts write.
    if (isTrainingMode()) { set({ currentShift: null }); return true; }
    try {
      const patch = {
        status: auto ? 'auto_closed' : 'closed',
        closed_at: new Date().toISOString(),
        closed_by_staff_id: get().staff?.id || null,
        notes: notes || null,
        z_report: zReport || null,
      };
      // v5.5.279: location_id guard on shift close
      const shiftLocId = getActiveLocationSync() || await getLocationId();
      const { error } = await supabase.from('shifts').update(patch).eq('id', current.id).eq('location_id', shiftLocId);
      if (error) throw error;
      set({ currentShift: null });
      await get().loadShiftHistory?.();
      get().showToast?.(auto ? 'Shift auto-closed at business day start' : 'Shift closed', 'success');
      return true;
    } catch (err) {
      reportSave('shift close', err);   // v5.5.971
      console.warn('[closeShift] failed:', err?.message || err);
      get().showToast?.(`Shift close failed: ${err?.message}`, 'error');
      return null;
    }
  },

  // Auto-open/close logic — run on app mount from useSupabaseInit.
  // If no shift is open: open one with opened_at = max(now, businessDayStart).
  // If the current shift's opened_at is older than today's businessDayStart,
  // auto-close the old one and open a fresh one.
  reconcileShiftOnMount: async () => {
    if (isMock) return;
    // A host stand is not a till. See canRunShiftLifecycle below.
    if (!get().canRunShiftLifecycle()) return;
    // Back Office is not a till. It runs this boot hook too (App mounts
    // useSupabaseInit before the Back Office route), and it used to auto open
    // or auto close the venue's till shift with the owner's login. The shifts
    // policy (pos_can_access) often refuses that login for the venue picked in
    // the switcher (company level access, Ops and Platform location id drift),
    // and the refusal lit the red "YOUR CHANGES ARE NOT SAVING" bar on every
    // Back Office load, although nothing the owner edited had failed.
    // So here it only READS the open shift (EOD close and the Shift page use
    // it). The tills open and roll over their own shifts; the Shift page's
    // Open shift button is still there for a manual open.
    if (!get().canAutoRunShiftLifecycle()) {
      await get().loadCurrentShift?.();
      return;
    }
    try {
      await get().loadCurrentShift?.();
      const current = get().currentShift;
      // v5.5.11: use the timezone-aware getBusinessDayStart() helper instead of
      // device-local setHours(). The previous version computed "today's 6am" in
      // the device's local timezone — wrong if the device is in a different
      // timezone than the location. Combined with v5.5.11's fix to
      // getLocationConfig (which previously pulled the wrong location's config
      // in multi-location setups), shift boundaries are now consistently the
      // location's configured business_day_start in the location's timezone.
      const { getLocationConfig: getCfg, getBusinessDayStart } = await import('../lib/locationTime');
      const cfg = await getCfg(); // resolves current location internally
      const businessDayStartMs = getBusinessDayStart(cfg).getTime();

      if (current) {
        const openedMs = new Date(current.openedAt).getTime();
        if (openedMs < businessDayStartMs) {
          // v4.6.45: shift has crossed the business-day boundary. We close the
          // shift itself (so reports roll over) but LEAVE drawers in whatever
          // state they were in — no fabricated close events, no null-variance
          // rows. A POS with a still-open drawer will refuse to start new cash
          // trading until a manager cashes it up from the back office. Open
          // orders carry over untouched.
          await get().loadCashDrawers?.();
          const stillOpen = (get().cashDrawers || []).filter(d => d.status && d.status !== 'idle');
          if (stillOpen.length > 0) {
            console.warn(`[reconcileShiftOnMount] shift auto-closed with ${stillOpen.length} drawer(s) still open — they need manual cash-up before new trading`);
          }
          await get().closeShift?.({ auto: true, notes: stillOpen.length > 0 ? `Auto-closed at business day boundary — ${stillOpen.length} drawer(s) still open, need manual cash-up` : 'Auto-closed at business day boundary' });
          await get().openShift?.();
        }
      } else {
        // No open shift — open one automatically so cash sales can happen
        await get().openShift?.();
      }
    } catch (err) {
      console.warn('[reconcileShiftOnMount] failed:', err?.message || err);
    }
  },

  // Is this browser allowed to run the shift lifecycle at all?
  //
  // v5.7.57: it is not, on a host stand. Tables Ready and Table Bookings pair
  // through waitlist_devices on an anonymous session, so the shifts policy
  // (pos_can_access OR is_super_admin) matches neither branch. The damage was
  // in two steps and both are silent on their own:
  //   1. loadCurrentShift SELECTs shifts. RLS filters the row set to empty
  //      rather than erroring, so the stand concludes "no shift is open" even
  //      when the till has had one open since this morning.
  //   2. reconcileShiftOnMount believes that and calls openShift, whose INSERT
  //      is refused: new row violates row-level security policy for table
  //      "shifts". openShift treats a refusal as money damage (correctly, on a
  //      till) and raises a red toast.
  // The stand had no <Toast> until v5.7.52, so this ran unseen for the whole
  // life of the surface. The first thing the new toast showed the owner was a
  // raw Postgres error in the middle of a seating that had worked perfectly.
  //
  // Nothing on a host stand reads currentShift and nothing on it takes money,
  // so the honest answer is to leave the till tables alone entirely.
  canRunShiftLifecycle: () => !isHostStandMode(),

  // May this browser open or roll over the till shift BY ITSELF at boot?
  // Only a till: ?mode=pos, ?mode=mpos, or a paired device that never picked a
  // mode (it falls through to the POS). Every other surface mounts the same boot
  // hook (Back Office, admin, manager, owner, staff, kiosk, menu board, order
  // screen, customer display, time clock, host stands) and must only READ the
  // shift. A person can still open one from the Back Office Shift page.
  canAutoRunShiftLifecycle: () => {
    if (isHostStandMode() || isBackOfficeMode()) return false;
    const mode = getDeviceMode();
    return mode === '' || mode === 'pos' || mode === 'mpos';
  },

  // ── Petty cash + cash drawer (v4.6.30) ────────
  pettyCashEntries: [],

  // Append a petty cash log entry. Shape:
  //   { id, timestamp, type, amount, reason?, note?, staff?, ref? }
  // type is one of:
  //   'cash_sale'       — auto-logged by recordClosedCheck etc when method==='cash'
  //   'drawer_open'     — manual drawer pulse from POS (no money change)
  //   'float'           — cash float added at start of shift
  //   'drop'            — cash removed to safe / deposit
  //   'expense'         — cash paid out for supplies etc
  //   'adjustment'      — manual reconciliation tweak
  //
  // ⚠ IN-MEMORY ONLY. This writes to the local pettyCashEntries array and NOTHING
  // else — no cash_movements row, so nothing it records reaches drawer variance, EOD
  // close or the Z report. The Back Office petty cash page called it directly for a
  // long time and every float / drop / paid-out / adjustment entered there vanished on
  // refresh. Money-moving callers must use recordCashEntry (or openCashDrawer, which
  // wraps it); this stays public only because recordCashEntry itself calls it.
  addPettyCashEntry: (entry) => {
    const full = {
      id: `pc-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,
      timestamp: Date.now(),
      type: 'drawer_open',
      amount: 0,
      ...entry,
    };
    set(s => ({ pettyCashEntries: [full, ...(s.pettyCashEntries || [])] }));
    return full;
  },

  // Running balance = sum of signed amounts. Positive for sales/floats,
  // negative for drops/expenses.
  getPettyCashBalance: () => {
    const SIGN = { cash_sale: +1, float: +1, adjustment: +1, drop: -1, expense: -1, drawer_open: 0 };
    return (get().pettyCashEntries || []).reduce((s, e) => s + (SIGN[e.type] ?? 0) * (Number(e.amount) || 0), 0);
  },

  // ── The one way money enters the cash ledger (v5.5.977) ───────────────
  // Local pettyCashEntries row + the cash_movements row that drawer variance, EOD
  // close and the Z report are all computed from + the drawer float move. Every cash
  // entry goes through here.
  //
  // Extracted from openCashDrawer, which is now this plus the POS-only bits it owns:
  // the 'openDrawer' permission gate and the physical printer pulse. The Back Office
  // petty cash page calls this directly — it has no POS staff object to gate on and
  // no drawer in front of the operator to pulse. Before the extraction it called
  // addPettyCashEntry on its own, so every manual float / drop / paid-out / adjustment
  // lived in an in-memory array and NOTHING reached cash_movements.
  //
  // Returns { ok, entry, drawer }. ok === false means the cash_movements row did NOT
  // land: an error toast has already been shown, entry is null and the drawer float
  // was deliberately left alone. Callers MUST NOT report success on ok === false.
  recordCashEntry: async ({ type = 'drawer_open', amount = 0, reason = '', note = '', ref = null, drawerId = null } = {}) => {
    // TRAINING MODE: no ledger entry, no cash_movements row, no float move — keeps
    // the cash ledger + EOD reconciliation clean. Not a failure, so ok stays true.
    if (isTrainingMode()) return { ok: true, entry: null, drawer: null, skipped: true };
    const { staff } = get();
    // cash_movements has ONE vocabulary and every reader keys off it: float_in,
    // cash_sale, adjustment, downlift_from_safe, cash_drop, drop, expense,
    // uplift_to_safe, drawer_open (see reports/CashDrawer.jsx + EODClose.jsx). The Back
    // Office petty cash UI has always called a pay-in 'float' in its own local labels,
    // and a row typed 'float' would land in the table and then be counted by nothing —
    // present in the data, absent from variance, EOD and the Z report. Normalise for
    // the DB row; the local pettyCashEntries row keeps the caller's own type so its UI
    // labels and running balance still resolve.
    const dbType = ({ float: 'float_in' })[type] || type;
    // Use ONLY the drawer the caller named — no myDrawer() fallback. myDrawer() reads
    // the paired terminal out of localStorage, and the Back Office runs on the SAME
    // origin as the till, so a fallback here would silently bind an office entry (a
    // safe drop, say) to that terminal's drawer and move its float. openCashDrawer
    // resolves myDrawer() itself and passes the id in.
    const resolvedDrawer = (drawerId
      ? (get().cashDrawers || []).find(d => d.id === drawerId)
      : null) || null;
    const resolvedDrawerId = resolvedDrawer?.id || null;
    // Readers key movements off session_id and DROP rows that have none (see
    // reports/CashDrawer.jsx), and EODClose.jsx additionally fetches by shift_id —
    // insertCashMovement defaults both from THIS device's state, which is empty in the
    // Back Office. Take them from the target drawer's own open session instead.
    let sessionId = null;
    let sessionShiftId = null;
    if (resolvedDrawerId) {
      const cur = get().currentDrawerSession;
      if (cur?.drawer_id === resolvedDrawerId) {
        sessionId = cur.id;
        sessionShiftId = cur.shift_id || null;
      } else if (!isMock && supabase) {
        const { data: sessions } = await supabase
          .from('drawer_sessions')
          .select('id, shift_id')
          .eq('drawer_id', resolvedDrawerId)
          .in('status', ['open', 'counting'])
          .order('cash_in_at', { ascending: false })
          .limit(1);
        sessionId = sessions?.[0]?.id || null;
        sessionShiftId = sessions?.[0]?.shift_id || null;
      }
    }
    // Mirror to cash_movements — AWAITED and CHECKED (v5.5.971). This row is what
    // drawer variance, EOD close and the Z report are computed from; losing it
    // silently is the difference between a balanced till and an unexplained short.
    const movementId = await get().insertCashMovement?.({
      type: dbType, amount,
      drawerId: resolvedDrawerId,
      sessionId, shiftId: sessionShiftId,
      reason, note, ref,
      staffId: staff?.id || null,
      staffName: staff?.name || 'Unknown',
    });
    // insertCashMovement also returns null in mock mode (training already returned above),
    // where no row is expected — only complain when a row really should have landed.
    const movementLost = !isMock && !!supabase && !movementId;
    if (movementLost) {
      get().showToast?.(
        amount > 0
          ? `${money(Number(amount) || 0)} was NOT recorded in the cash ledger — the drawer will not balance. Check you're signed in, then re-enter it`
          : 'Drawer event was NOT recorded in the cash ledger — check you\'re signed in',
        'error',
      );
      // Float deliberately untouched — moving it without its ledger row just
      // manufactures a variance. No local row either: the UI keeps the modal open and
      // asks for a re-entry, so an up-front row would leave a phantom entry (and a
      // wrong running balance) behind every retry.
      return { ok: false, entry: null, drawer: resolvedDrawer };
    }
    // Legacy pettyCashEntries for backwards-compat UI — added only now the movement
    // has landed. Keeps the caller's own type so its labels and running balance resolve.
    const entry = get().addPettyCashEntry({
      type, amount, reason, ref, note,
      staff: staff?.name || 'Unknown',
      staffId: staff?.id || null,
      drawerId: resolvedDrawerId,
    });
    // Update drawer's current_float locally + in DB.
    if (resolvedDrawerId && dbType !== 'drawer_open') {
      const SIGN = { cash_sale: +1, float_in: +1, adjustment: +1, drop: -1, cash_drop: -1, expense: -1, uplift_to_safe: -1, downlift_from_safe: +1 };
      const delta = (SIGN[dbType] || 0) * (Number(amount) || 0);
      if (delta !== 0) {
        // Re-read the float HERE, not from the resolvedDrawer captured at function entry:
        // there is now an awaited cash_movements insert in between, and a concurrent sale
        // on the same drawer during that round-trip would be overwritten by a stale base.
        const current = (get().cashDrawers || []).find(d => d.id === resolvedDrawerId)?.currentFloat
          ?? resolvedDrawer.currentFloat ?? 0;
        await get().updateCashDrawer?.(resolvedDrawerId, { currentFloat: current + delta });
      }
    }
    return { ok: true, entry, drawer: resolvedDrawer };
  },

  // Pulse the cash drawer via the printer (if a cash-drawer-attached printer
  // is configured) AND log to the petty cash ledger. Swallow print failures —
  // the drawer pulse is best-effort and should never block a payment flow.
  // v5.5.971: async so the cash_movements mirror can be AWAITED and checked. The pulse
  // still fires synchronously, so callers that don't await (the cash-sale auto-fire
  // paths) see the drawer open exactly as before; the local ledger entry now appears
  // once the movement lands rather than up front.
  // v5.5.977: the ledger half now lives in recordCashEntry (shared with Back Office
  // petty cash). Return value here is unchanged.
  openCashDrawer: async ({ reason = 'Manual open', amount = 0, type = 'drawer_open', ref = null, note = '', force = false, drawerId = null } = {}) => {
    // TRAINING MODE: don't pulse the physical drawer or write a petty_cash / cash
    // movement row — keeps the cash ledger + EOD reconciliation clean.
    if (isTrainingMode()) return;
    // v4.6.32: permission gate. 'force' is passed by the automatic cash-sale
    // firing path — no permission check needed there (the sale itself was
    // already authorised). Manual opens from the POS must have the 'openDrawer'
    // staff permission.
    // v4.6.36: drawer-aware routing. If drawerId is provided (or myDrawer()
    // resolves one) the pulse fires at that drawer's printer, and the
    // movement row carries drawer_id + shift_id.
    const { staff } = get();
    if (!force) {
      const allowed = Array.isArray(staff?.permissions) && staff.permissions.includes('openDrawer');
      if (!allowed) {
        get().showToast?.('No permission — drawer open requires manager override', 'error');
        return null;
      }
    }
    // Resolve the drawer HERE — this is the POS, so the device-bound drawer is the
    // right default. recordCashEntry never guesses one; it gets the id from us.
    const resolvedDrawer = (drawerId
      ? (get().cashDrawers || []).find(d => d.id === drawerId)
      : get().myDrawer?.()) || null;
    try {
      // printService.openCashDrawer accepts printerId as its first arg.
      // If we have the drawer's printer, use it; else fall back to legacy
      // behaviour (search for cashDrawerAttached flag).
      const pulsePromise = printService?.openCashDrawer?.(resolvedDrawer?.printerId || null);
      pulsePromise?.catch?.(err => {
        console.warn('[openCashDrawer] pulse failed:', err?.message || err);
        get().showToast?.(`Drawer pulse failed: ${err?.message || 'no printer'}`, 'error');
      });
    } catch (err) { console.warn('[openCashDrawer] pulse threw:', err); }
    const res = await get().recordCashEntry({ type, amount, reason, note, ref, drawerId: resolvedDrawer?.id || null });
    // v4.6.39: visible feedback for manual opens. Auto-fire on cash sale
    // skips the toast (the sale already renders a 'paid' toast).
    // v5.5.971: moved BELOW the awaited write and suppressed when it failed — a green
    // toast next to a rejected ledger row is exactly the lie this sweep is removing.
    if (type === 'drawer_open' && !force && res?.ok) {
      const _drawerName = res.drawer?.name;
      get().showToast?.(_drawerName ? `${_drawerName} opened` : 'Drawer opened', 'success');
    }
    return res?.entry ?? null;
  },

  // v4.6.36: persist a movement row to Supabase cash_movements. Dual-writes here:
  // Zustand (via addPettyCashEntry above which still populates pettyCashEntries)
  // and Supabase (this function).
  //
  // v5.5.971: RETURNS THE ROW ID ONLY IF THE ROW LANDED. It used to return row.id
  // after a console.warn even when the insert was rejected, so petty cash, cash
  // drops, paid-outs and cash sales were all counted as booked while the DB held
  // nothing — drawer variance, EOD close and the Z report then disagreed with the
  // physical cash and nobody could see why. null now means NOT SAVED; callers must
  // say so. (null is also returned in mock/training mode, where nothing is expected
  // to persist — callers guard on isMock/isTrainingMode before complaining.)
  insertCashMovement: async ({ type, amount, drawerId = null, shiftId = null, sessionId = null, fromDrawerId = null, toDrawerId = null, reason = '', note = '', ref = null, staffId = null, staffName = '' }) => {
    if (isMock || !supabase) return null;
    if (isTrainingMode()) return null;   // TRAINING MODE: no real cash_movements row
    // v4.6.39: if no shiftId was passed, default to the currently open shift.
    // v4.6.40: also default session_id to the currentDrawerSession when the caller
    // didn't specify. This is what links every cash-sale to the session it occurred in.
    // v5.5.977: only inherit currentDrawerSession when the row belongs to THIS device's
    // drawer (or to no drawer at all). A Back Office row against another drawer that
    // borrowed this session would be counted against the wrong till at cash-up.
    const _curSession = get().currentDrawerSession;
    const resolvedShiftId = shiftId || get().currentShift?.id || null;
    // A row with NO drawer must NOT borrow this device's session either. Back Office
    // petty cash sends drawerId:null on the default 'All' filter, and ?mode=office runs
    // on the same origin as the till — so inheriting here would bucket an office cash
    // drop into that till's drawer session and manufacture a shortage at cash-up.
    const resolvedSessionId = sessionId
      || (drawerId && drawerId === _curSession?.drawer_id ? _curSession?.id || null : null);
    try {
      const locId = getActiveLocationSync() || await getLocationId();
      if (!locId) {
        reportSave('cash movement', new Error('no location resolved — cash movement not saved'));
        return null;
      }
      const row = {
        id: `mov-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,
        location_id: locId,
        timestamp: new Date().toISOString(),
        type, amount: Number(amount) || 0,
        drawer_id: drawerId,
        shift_id: resolvedShiftId,
        from_drawer_id: fromDrawerId,
        to_drawer_id: toDrawerId,
        reason, note, ref,
        staff_id: staffId,
        staff_name: staffName,
        session_id: resolvedSessionId,
      };
      const { error } = await supabase.from('cash_movements').insert(row);
      reportSave('cash movement', error);
      if (error) {
        console.warn('[insertCashMovement] DB error:', error.message);
        return null;
      }
      return row.id;
    } catch (err) {
      reportSave('cash movement', err);
      console.warn('[insertCashMovement] failed:', err?.message || err);
      return null;
    }
  },

  // ── Closed check history ──────────────────
  closedChecks: isMock ? [
    { id:'cc1', ref:'#1042', tableId:'t1', tableLabel:'T1', server:'Sarah', covers:2, orderType:'dine-in', customer:null,
      items:[{uid:'cc1i1',name:'Carbonara pasta',price:14.5,qty:2,mods:[],notes:'',allergens:[]},{uid:'cc1i2',name:'House red wine — 250ml',price:10.5,qty:2,mods:[],notes:'',allergens:[]}],
      discounts:[], subtotal:50, service:6.25, tip:7.50, total:63.75, method:'card',
      closedAt:Date.now()-25*60000, status:'paid', refunds:[] },
    { id:'cc2', ref:'#1041', tableId:'t3', tableLabel:'T3', server:'Tom', covers:4, orderType:'dine-in', customer:null,
      items:[{uid:'cc2i1',name:'Ribeye steak 8oz',price:32,qty:2,mods:[{label:'Cooking: Medium rare',price:0}],notes:'',allergens:[]},{uid:'cc2i2',name:'Chicken supreme',price:22,qty:1,mods:[],notes:'',allergens:[]},{uid:'cc2i3',name:'Tiramisu',price:8.5,qty:2,mods:[],notes:'',allergens:[]}],
      discounts:[], subtotal:103, service:12.88, tip:15, total:130.88, method:'card',
      closedAt:Date.now()-62*60000, status:'partial_refund',
      refunds:[{id:'r1',timestamp:Date.now()-30*60000,manager:'Alex',managerId:'s1',reason:'Quality issue',isFullRefund:false,items:[{uid:'cc2i3',name:'Tiramisu',price:8.5,qty:2,refundQty:1}],amount:8.5}] },
    { id:'cc3', ref:'#1040', tableId:null, tableLabel:null, server:'Alex', covers:1, orderType:'collection',
      customer:{name:'James Wilson',phone:'07700 900123',collectionTime:'6:30 PM'},
      items:[{uid:'cc3i1',name:'Pepperoni pizza',price:14,qty:1,mods:[],notes:'Extra cheese',allergens:[]},{uid:'cc3i2',name:'Garlic bread',price:4.5,qty:1,mods:[],notes:'',allergens:[]}],
      discounts:[], subtotal:18.5, service:0, tip:0, total:18.5, method:'card',
      closedAt:Date.now()-90*60000, status:'paid', refunds:[] },
    // Round 2: made up delivery app sales (Deliveroo, Uber Eats, Just Eat UK; DoorDash, Grubhub US)
    // so the demo reports show delivery apps, in the demo venue's country.
    ...demoDeliveryAppSales({ country: activeCountry(), now: Date.now() }),
  ] : [],

  // v5.5.163 — Challenge 21 (UK alcohol ID-check) state + actions
  //   `challenge21Config` is a snapshot of the platform.locations columns,
  //   refreshed on demand from loadChallenge21Config().
  //   `challenge21Prompt` is the trigger state — when .open=true the POS
  //   surface renders Challenge21Modal.
  challenge21Config: null,
  challenge21Prompt: { open: false, triggerCount: 0 },

  loadChallenge21Config: async () => {
    if (isMock || !platformSupabase) return;
    try {
      const opsId = getActiveLocationSync() || await getLocationId();
      if (!opsId || opsId === 'loc-demo') return;
      const { data, error } = await platformSupabase.from('locations')
        .select('id, ops_location_id, challenge_21_enabled, challenge_21_alcohol_category_ids, challenge_21_trigger_every, challenge_21_counter')
        .eq('ops_location_id', opsId).maybeSingle();
      if (error) {
        if (!/column .* does not exist/i.test(error.message)) console.warn('[challenge21] config load:', error.message);
        return;
      }
      if (!data) return;
      set({
        challenge21Config: {
          locationId:        data.id,
          opsLocationId:     data.ops_location_id || opsId,
          enabled:           !!data.challenge_21_enabled,
          alcoholCategoryIds: Array.isArray(data.challenge_21_alcohol_category_ids) ? data.challenge_21_alcohol_category_ids : [],
          triggerEvery:      Number(data.challenge_21_trigger_every) || 10,
          counter:           Number(data.challenge_21_counter) || 0,
        },
      });
    } catch (e) { console.warn('[challenge21] config load failed:', e?.message); }
  },

  // Called from every recordClosedCheck path. Checks for alcohol-flagged
  // items in the closed record, and if found asks the server to increment the
  // counter and decide whether the ID prompt is due.
  //
  // v5.5.972: the increment used to be a direct platformSupabase UPDATE from the
  // till. That needed anon UPDATE on platform.locations — the same grant that let
  // any holder of the bundled anon key rewrite every column of every venue — and
  // it failed SILENTLY: an RLS-blocked PostgREST UPDATE resolves with 0 rows
  // rather than throwing, so the catch never fired and the licensing prompt
  // simply stopped appearing. It now goes through the challenge21-counter edge
  // function (service_role), the server owns the prompt decision, and a failure
  // raises the save-health banner AND a POS toast. Never let this one go quiet
  // again — a dead Challenge 21 counter is a licensing failure.
  triggerChallenge21Check: async (record) => {
    try {
      if (isMock || !platformSupabase) return;
      if (isTrainingMode()) return;   // TRAINING MODE: don't log to the alcohol audit counter

      let cfg = get().challenge21Config;
      if (!cfg) { await get().loadChallenge21Config(); cfg = get().challenge21Config; }
      if (!cfg?.enabled) return;
      if (!cfg.alcoholCategoryIds?.length) return;
      // 5.12.197: every alcohol sale is checked by scanning the ID when it is added (AgeIdScanModal),
      // so there is no counter to move and no prompt after the sale.
      if (Number(cfg.triggerEvery) === 1) return;
      const items = record?.items || [];
      if (!items.length) return;

      const flagged = new Set(cfg.alcoholCategoryIds);
      const hasAlcohol = items.some(i => {
        if (!i || i.voided) return false;
        if (i.cat && flagged.has(i.cat)) return true;
        if (Array.isArray(i.cats) && i.cats.some(c => flagged.has(c))) return true;
        if (i.parentCat && flagged.has(i.parentCat)) return true;
        return false;
      });
      if (!hasAlcohol) return;

      // The server increments atomically and returns the authoritative counter, so
      // two tills closing alcohol checks at the same moment can no longer lose one
      // (the old read-modify-write wrote the same `next` twice).
      const { data, error } = await bumpChallenge21(cfg.opsLocationId);
      // `ok:false` with no error is the 0-rows case — treat it as a failure, same
      // discipline as the Back Office writers.
      const failure = error || (data?.ok ? null : new Error(data?.reason || data?.error || 'counter bump matched no location'));
      reportSave('Challenge 21 counter', failure);
      if (failure) {
        get().showToast('Challenge ID counter NOT recorded — tell a manager', 'error');
        return;
      }

      const next = Number(data.counter) || 0;
      set({ challenge21Config: { ...cfg, counter: next } });

      // should_prompt is the SERVER's decision against the stored threshold, not
      // local arithmetic against a possibly-stale cfg.triggerEvery. Two tills
      // crossing the threshold together may both prompt — over-prompting is the
      // right way to fail on an age-verification control.
      if (data.should_prompt) {
        set({
          challenge21Prompt: {
            open: true,
            triggerCount: next,
            locationId: cfg.locationId,
            opsLocationId: cfg.opsLocationId,
          },
        });
      }
    } catch (e) {
      // A throw here (no auth session, network down) is still a counter that
      // didn't record — surface it rather than logging it into the void.
      reportSave('Challenge 21 counter', e);
      get().showToast('Challenge ID counter NOT recorded — tell a manager', 'error');
    }
  },

  dismissChallenge21Prompt: (resetCounter = true) => {
    const cfg = get().challenge21Config;
    set({ challenge21Prompt: { open: false, triggerCount: 0 } });
    if (resetCounter && cfg) set({ challenge21Config: { ...cfg, counter: 0 } });
  },

  // Build the closed_check record for a table session. Its only effect is consuming
  // one local order ref; it writes no state. Shared by recordClosedCheck (mints a
  // chk-<ts> id) and closeApprovedTerminalJob (passes idOverride = the terminal job's
  // pre-minted closed_check_id), so both paths produce one identical record shape.
  // v5.5.902: paymentInfo.closedCheckId is CheckoutModal's pre-minted id — the same id
  // the gift-card debit was keyed to, so the refund reversal can find the ledger row.
  buildCloseRecord: (session, table, paymentInfo = {}, { idOverride } = {}) => {
    const { staff, taxRates } = get();

    // Calculate tax breakdown at point of close — v5.7.34 through the unified
    // seam (byte-identical on legacy-equivalent venues; profiles cascade
    // otherwise; taxV2 named-lines record rides inside the same object).
    // orderType stays the 'dine-in' hardcode DELIBERATELY: this record's own
    // orderType field is hardcoded 'dine-in' three lines down, and computing
    // tax under any other type while recording dine-in would let per-order-type
    // taxOverrides (e.g. zero-rated takeaway) split the record from its tax.
    // v5.9.12: through computeCheckTotals, so the tax BOOKED is the tax the
    // bill CHARGED - same discounts (incl. the checkout's promo / loyalty
    // credits), same service charge, same basis. UK inclusive: the same
    // calculateOrderTax object as before, byte for byte.
    // A device that charged its own added-on tax (MPOS) hands it over as
    // paymentInfo.chargedTaxBreakdown: that exact tax is booked.
    let taxBreakdown = chargedTaxOf(paymentInfo);   // 27 Sep 2026: MPOS UK VAT on what it charged too
    if (!taxBreakdown && (taxRates?.length || taxCtxHasConfig(get().getTaxContext()))) {
      try {
        taxBreakdown = computeCheckTotals({
          items: session.items.filter(i => !i.voided),
          checkDiscounts: session.discounts || [],
          covers: session.covers || 1,
          serviceChargeWaived: session.serviceChargeWaived || false,
          orderType: 'dine-in',
          deviceConfig: get().deviceConfig,
          discountRules: get().discountRules,
          timezone: get().locationConfig?.timezone,
          taxRates,
          taxCtx: get().getTaxContext(),
          creditDiscounts: creditDiscountsFromPayment(paymentInfo),
        }).tax;
      } catch (e) {
        // 8 Oct 2026 (VAT audit, Fix 3): never caught into null quietly. The record then meets the
        // save time guard (lib/saleVatGuard.js), which repairs it from its lines or refuses the save.
        console.error('[tax] buildCloseRecord: the VAT could not be worked out:', e?.message || e);
      }
    }
    taxBreakdown = taxForChargedGoods(taxBreakdown, paymentInfo);   // v5.9.97: a 100% comp books no VAT

    // 28 Sep 2026: a sale sent to a card machine froze its ref into the job (CheckoutModal
    // getOrderRef); the checkout's close and the reconciler's both book that one.
    const ref = usableOrderRef(paymentInfo.orderRef) || getNextOrderRefLocal();
    // v5.5.279: stamp locationId on in-memory record so the cross-location
    // merge filter in BOReports can exclude checks from other locations.
    // v5.5.311: fall back to the durable rpos-active-location tag if the sync
    // resolver returns null — a null locationId on the cached check passes the
    // "exclude other locations" filter for EVERY location → report bleed.
    let recLocId = getActiveLocationSync();
    if (!recLocId) { try { recLocId = localStorage.getItem('rpos-active-location') || null; } catch {} }
    const closeFigures = closeMoney(session.items, paymentInfo, session.total);
    return {
      id: idOverride || paymentInfo.closedCheckId || `chk-${Date.now()}`,
      ref,
      tableId: table.id,
      tableLabel: table.label,
      locationId: recLocId,
      server:     session.server || staff?.name || 'Staff',
      staffId:    staff?.id || null,                          // v4.6.19
      covers:     session.covers || 1,
      orderType:  'dine-in',
      items:      session.items.filter(i => !i.voided).map(i => ({ ...i })),
      // Persist applied auto-discounts (re-evaluated at close, location-local) alongside any
      // manual discounts + promo, in the SAME shape — so EOD/sales/tax reports + receipts pick
      // them up unchanged. The charged total already reflects them via getPOSTotals → paymentInfo.grand.
      // 19 Oct 2026 (v5.11.78): a manual percent discount carries what this bill took off, never
      // the figure frozen when it was applied (taxBasis.stampDiscountAmounts), so the receipt adds up.
      discounts:  [...stampDiscountAmounts(session.items.filter(i => !i.voided), session.discounts || []),
                   ...evaluateAutoDiscounts(session.items.filter(i=>!i.voided), get().discountRules, 'pos', buildScheduleCtx(get().locationConfig?.timezone)).map(toAppliedDiscount),
                   ...promoDiscountEntry(paymentInfo.promoRedemption)],
      // 16 Oct 2026: from the lines this record books, never the session's running figure. That
      // figure goes stale (an item added after a void sums the voided line back in, a line void
      // or split can leave it behind), so a check could book shelf sales it never sold.
      subtotal:   closeFigures.subtotal,
      // v5.5.851: service comes from the REAL pricing engine, never a hardcoded rate.
      // The old `subtotal * 0.125` booked a phantom 12.5% service on EVERY dine-in
      // close — including venues/orders with no service charge at all (live repro: a
      // £2.85 walk-through sale grew ~36p of service in history that was never
      // charged). computeCheckTotals -> resolveServiceCharge is the same maths the
      // checkout screen showed the operator, honouring the device profile config,
      // covers threshold and the waived flag. paymentInfo.service (if a caller
      // supplies the figure it actually charged) wins outright.
      service:    paymentInfo.service != null ? Number(paymentInfo.service) : (() => {
        try {
          return computeCheckTotals({
            items: session.items.filter(i => !i.voided),
            checkDiscounts: session.discounts || [],
            covers: session.covers || 1,
            serviceChargeWaived: session.serviceChargeWaived || false,
            orderType: 'dine-in',
            deviceConfig: get().deviceConfig,
            discountRules: get().discountRules,
            timezone: get().locationConfig?.timezone,
          }).service || 0;
        } catch { return 0; }   // fail toward NO phantom fee, never toward one
      })(),
      tip:        paymentInfo.tip || 0,
      // 27 Sep 2026: `??`, not `||`. A 100% comp at a table charges £0, and `0 || session.total`
      // booked the undiscounted bill as taken (phantom cash in the drawer). No grand: as before.
      total:      closeFigures.total,
      // v4.6.19. 8 Oct 2026: rounded once with the one rule (taxRule.roundVat), so the in memory
      // record equals the row closedCheckRow writes; null stays null (never 0).
      taxAmount:  roundVat(taxBreakdown?.totalTax),
      method:     paymentInfo.method || 'card',
      // v5.9.11: what paid the check, per tender (lib/accounting/tenders.js). CheckoutModal
      // hands over the exact list; other callers (MPOS card, a table closed with no payment
      // info, the terminal reconciler's termPay) get it derived from their payment info.
      tenders:    closeFigures.tenders,
      giftCard:   giftRecordFrom(paymentInfo),                   // v5.5.217 refund reversal; v5.5.902 also carries split legs
      stripePaymentIntentId: paymentInfo.stripePaymentIntentId || paymentInfo.paymentIntentId || null,  // v5.5.301: for card refunds
      processor:  paymentInfo.processor || 'adyen',             // which processor took the payment (refund routes by this)
      paymentIntents: attachCaptureToIntents(attachCardToIntents(derivePaymentIntents(paymentInfo), paymentInfo.cardReceipt), paymentInfo.capture),  // v5.5.323 legs + v5.5.719 card block + v5.7.5 tip-on-receipt capture window
      cardReceipt: paymentInfo.cardReceipt || null,              // v5.5.719: card-scheme receipt block (brand/last4/auth/AID/CVM) for the printed receipt
      loyaltyRedemption: paymentInfo.loyaltyRedemption || null,  // v5.5.315: link redeem→check for refund restore
      // v5.7.21 — booking prepay/deposit credit consumed by this check. The
      // durable copy is the tagged legs inside payment_intents (jsonb); this
      // field is the in-memory summary { bookingId, appliedMinor, legs }.
      bookingPayment: paymentInfo.bookingPayment || null,
      closedAt:   Date.now(),
      seatedAt:   session.seatedAt || null,   // Tables Ready: seat→close turn time feeds the waitlist estimator's learning loop
      status:     'paid',
      refunds:    [],
      taxBreakdown,
    };
  },

  recordClosedCheck: (tableId, paymentInfo = {}) => {
    const { tables } = get();
    const table = tables.find(t => t.id === tableId);
    const session = table?.session;
    if (!session) return;
    const record = get().buildCloseRecord(session, table, paymentInfo);
    set(s => ({ closedChecks: capClosedChecks([record, ...s.closedChecks]) }));
    insertClosedCheck(record);
    depleteForSale(record);   // v5.5.565: deplete recipe ingredients from the stock ledger (theoretical COGS); fire-and-forget no-op if no recipe
    // 16 Oct 2026 (bookings audit item 4): cashing off a booked table departs its booking, so the
    // host floor frees the table. Rule in lib/bookings/departOnClose.js (tested); never throws.
    get().departBookingsForClose?.(record, session, { tableIsChild: !!table?.parentId });
    if (paymentInfo.promoRedemption) get().redeemPromoCode?.(paymentInfo.promoRedemption, record, session.customer);
    if (paymentInfo.loyaltyRedemption?.pending_commit) get().redeemLoyaltyAtCommit?.(paymentInfo.loyaltyRedemption, record, session.customer);
    // v5.5.163: Challenge 21 — increment alcohol counter; fire prompt at threshold.
    get().triggerChallenge21Check?.(record);
    // v4.6.65: dine-in customer attribution. Reads session.customer (attached
    // manually via the Add customer button on the order panel — no order-type
    // switch required).
    if (session.customer?.phone) {
      get().attributeOrderToCustomer({
        customer: session.customer, orderRecord: record,
      }).catch(err => console.warn('[recordClosedCheck customer]', err?.message || err));
    }
    // v4.6.30: fire cash drawer + log petty cash entry for cash sales.
    if (record.method === 'cash') {
      // v4.6.32: force=true — cash sale itself is the authorisation.
      get().openCashDrawer({
        type: 'cash_sale',
        amount: Number(record.total) || 0,
        reason: `Cash sale · ${record.tableLabel || record.ref || ''}`.trim(),
        ref: record.ref,
        force: true,
      });
    }
    get().maybeAutoSignout('pay');   // v5.5.731 per-device sign-out-on-payment
    return record;
  },

  // v5.5.846 — close a table that was PAID ON THE PAX terminal (source='pax_table_pay').
  // The terminal charges the card but never closes the table; this is the POS half the
  // server always expected. Driven by TerminalJobReconciler over the terminal-job-status
  // edge fn (the POS has no direct read on terminal_jobs).
  //
  // SINGLE CLOSER, no double-write: record.id === the job's pre-minted closed_check_id,
  // written through upsertClosedCheck (INSERT ... ON CONFLICT DO NOTHING). Exactly one
  // caller's insert lands (created:true) and owns the non-idempotent effects (stock,
  // loyalty); every other device/tab/retry no-ops. The floor-clear + tombstone are
  // idempotent and safe to run everywhere.
  closeApprovedTerminalJob: async (job) => {
    if (isTrainingMode()) return;                                  // training tills never write money
    const d = job.check_draft || {};
    const tableId = d.tableId || null;
    // v5.5.862: tableId is no longer required — a Mode-3 COUNTER sale (walk-in /
    // takeaway) has none, and those are exactly the jobs that used to park in
    // 'approved' forever. closed_check_id stays mandatory: it is the single-closer
    // election key.
    if (!job.closed_check_id) return;

    // Fail closed, INDEPENDENT of the edge fn: only ever close a job the card actually
    // APPROVED, for a real charged amount. Without this, a stale (pre-846) edge fn under
    // deploy skew could return a still-pending job (charge_minor null) → we'd book a £0
    // sale and yank a live mid-payment table off the floor. The money-writer must enforce
    // its own name, not trust a remote filter.
    if (job.status !== 'approved') return;
    if (!(Number(job.charge_minor) > 0)) return;
    // v5.6.68 — a PARTIAL pay-at-table split leg never books a check or clears
    // the table; the FINAL leg (draft.priorLegs) books the whole occupation.
    if (d.partial === true) return;

    // Reader split legs taken before this final one. Each is an approved
    // terminal_jobs row snapshotted into the final leg's draft by the RPC —
    // settled before this leg could exist, so their money is final here.
    const priorLegs = Array.isArray(d.priorLegs)
      ? d.priorLegs.filter(l => l && Number(l.chargeMinor) > 0) : [];
    const priorChargeMinor = priorLegs.reduce((s, l) => s + Number(l.chargeMinor), 0);
    const priorTipMinor = priorLegs.reduce((s, l) => s + (Number(l.tipMinor) || 0), 0);
    // Final leg FIRST: attachCardToIntents stamps the job's own card block on
    // intents[0], which must be this leg's, not a prior leg's.
    // The final leg keeps its slot even with a null transaction_id (an approved
    // settle can carry no pspReference): dropping it would promote a PRIOR leg
    // to intents[0], where attachCardToIntents stamps THIS leg's card — a later
    // refund would then reverse the wrong transaction. A null id is honest; a
    // mislabelled one is not. Priors without an id are still dropped (nothing to
    // refund by), and their card blocks ride along for per-leg receipts.
    const legIntents = priorLegs.length ? [
      { id: job.transaction_id || null, amountMinor: Number(job.charge_minor) },
      ...priorLegs.filter(l => l.transactionId)
        .map(l => ({ id: l.transactionId, amountMinor: Number(l.chargeMinor), card: l.card || null })),
    ] : null;

    const { tables, closedChecks } = get();
    // already closed on this device. 28 Sep 2026 (v5.11.1 review): with the sending till booking its
    // own reader sales, no other device marks the job reconciled any more, so the job would stay
    // 'approved' for ever. Once this device's sale has LANDED (not in the unsent list) and is at
    // least 30 s old, mark it. The RPC only moves approved to reconciled, so repeating is harmless.
    const localClose = closedChecks.find(c => c.id === job.closed_check_id);
    if (localClose) {
      if (!isPendingCheck(job.closed_check_id) && Date.now() - (Number(localClose.closedAt) || 0) > 30000) {
        markJobReconciled(job.id).catch(() => {});
      }
      return { booked: false, alreadyLocal: true };
    }
    const table = tableId ? tables.find(t => t.id === tableId) : null;
    if (table?.session && isSessionClosed(tableId, table.session)) return;

    // Is the party live at this table NOW the SAME occupation the card paid for? The draft
    // froze the paying occupation's identity (sessionId + seatedAt); a re-seat mints a fresh
    // id + seatedAt, so a mismatch means a DIFFERENT party is seated — and must never be
    // closed, dropped, or attributed by this job (that would destroy their live unpaid order,
    // breaching "tables MUST never be lost").
    //
    // v5.5.862 — seatedAt is now REQUIRED for a match, not optional. Session ids are
    // ORD-<counter> and the counter resets on reload, so id-alone can collide with a
    // DIFFERENT party (the same recurrence that false-tripped the paid-table guard).
    // Table-Pay drafts always carry seatedAt (the RPC writes it), so this changes
    // nothing for them; a draft WITHOUT seatedAt (older Mode-3) simply takes the
    // headless path below and leaves any live table untouched — safe by construction.
    const liveIsPayingOccupation = !!table?.session
      && String(table.session.id) === String(d.sessionId)
      && d.seatedAt != null
      && Number(table.session.seatedAt) === Number(d.seatedAt);

    // ── amount drift → NEVER withhold the close (v5.5.866) ─────────────────────
    // The card CAPTURED job.charge_minor and the table MUST close — you can never book a
    // number different from what you actually took. If the live bill drifted from the frozen
    // due (a scheduled price/discount/service-charge rule crossing a time boundary between
    // freeze and reconcile, a second till re-pricing the shared session, or items edited on
    // the table after payment started), we STILL close: booking EXACTLY the charged amount via
    // the frozen-draft (headless) path — never a live session total that differs from the
    // capture — and we surface the delta as a NON-BLOCKING advisory for a manager.
    //
    // The old code called flagJobStale here and RETURNED, leaving the table SEATED with the
    // money already taken. flagJobStale set the blocking needs_human that then hid the job from
    // the reconciler's filter FOREVER — the precise "paid but stuck open, sale stranded"
    // failure. acknowledged_total_minor is still honoured (a manager who already reconciled a
    // mismatch pinned that exact figure), it just no longer gates the close.
    const acknowledged = job.acknowledged_total_minor != null
      && Number(job.live_total_minor) === Number(job.acknowledged_total_minor);
    // v5.6.68 — drift compares the live bill against due + the split legs
    // already taken (a final split leg's due is only the REMAINDER).
    const paidBeforeMinor = Number(d.paidBeforeMinor) || 0;
    // 16 Oct 2026: booking money the draft took off the due is not drift either (a prepaid
    // party's job is due only the balance). 0 on every draft without a booking.
    const bookingCreditMinor = Array.isArray(d.bookingPayment?.legs)
      ? bookingLegsMinor(d.bookingPayment)
      : (Number(d.bookingCreditMinor) || 0);
    // The gift card the till debited before sending the job: the due is net of it too.
    const giftMinor = giftLegsMinor(d.giftCard);
    // 19 Oct 2026 (v5.11.78, channel parity): and the loyalty reward and promo code the checkout
    // took off (CheckoutModal freezes them into the draft): booked as tenders on a gross total and
    // committed once below, exactly as the till's own close does.
    const credits = closerCreditsMinor({ loyaltyRedemption: d.loyaltyRedemption, promoRedemption: d.promoRedemption });
    // 16 Oct 2026: the check is booked GROSS (card legs plus the booking and gift legs it carries
    // as tenders), as CheckoutModal books it, so tenders add up to the total and VAT is against it.
    const closeGrandMinor = closerGrandMinor({ chargeMinor: job.charge_minor ?? 0, priorChargeMinor, bookingPayment: d.bookingPayment, giftCard: d.giftCard, creditMinor: credits.creditMinor });
    const closeMethod = closerMethod({ split: priorLegs.length > 0, bookingPayment: d.bookingPayment });
    // The card legs named with what the card took, so a total carrying booking or gift money never
    // turns into one card leg claiming the whole bill (a refund would aim at money it never took).
    const cardIntents = closerCardIntents({ legIntents, transactionId: job.transaction_id || null, chargeMinor: job.charge_minor, bookingPayment: d.bookingPayment, giftCard: d.giftCard, creditMinor: credits.creditMinor });
    const driftMinor = (!acknowledged && job.live_total_minor != null)
      ? (Number(job.live_total_minor) - (Number(job.due_minor) + paidBeforeMinor + bookingCreditMinor + giftMinor + credits.creditMinor)) : 0;
    const hasDrift = Number.isFinite(driftMinor) && driftMinor !== 0;

    // ── card block from the job (brand/last4/auth for the receipt) ─────────────
    const c = job.card || {};
    const cardReceipt = (job.card || job.auth_code) ? {
      brand: c.brand || c.scheme || null,
      last4: c.last4 || c.last_4 || null,
      auth:  job.auth_code || null,
      aid:   c.aid || null,
      cvm:   c.cvm || null,
      entryMode: c.entry_mode || c.entryMode || null,
    } : null;

    // v5.9.11: every tender the occupation was paid with: this leg and each earlier reader
    // leg (charge includes its tip), the gift card and booking credit taken before dispatch.
    const jobTenders = finishTenders([
      ...bookingTenders(d.bookingPayment),
      ...giftTenders(d.giftCard),
      // 19 Oct 2026 (v5.11.78): the reward and the promo code, as tillTenders books them.
      tender('loyalty', credits.loyaltyMinor / 100, 0, { rewards: rewardsRecord(d.loyaltyRedemption) }),
      tender('promo', credits.promoMinor / 100),
      tender('card', ((job.charge_minor ?? 0) - (job.tip_minor ?? 0)) / 100, (job.tip_minor ?? 0) / 100,
        { pspRef: job.transaction_id, processor: job.processor || 'adyen' }),
      ...priorLegs.map(l => tender('card', (Number(l.chargeMinor) - (Number(l.tipMinor) || 0)) / 100, (Number(l.tipMinor) || 0) / 100,
        { pspRef: l.transactionId, processor: job.processor || 'adyen' })),
    ]);

    // 28 Sep 2026: the ref the till froze into the job when it sent it (null from an older till,
    // or a job no till sent, like Pay at table on the reader: those mint one here, as before).
    const frozenRef = usableOrderRef(d.orderRef);

    // v5.11.81 (round 1 fix): a Pay at table job charged the bill SessionSync stamped with the
    // VENUE's table service rule. Its draft carries no serviceMinor, so the rich record booked the
    // service with THIS till's own profile (none at Huddersfield's master till: 22.50 taken, service
    // 0 booked, 2.50 unexplained). The service is worked out with the stamp's own rule.
    const tablePayService = (d.serviceMinor == null && (d.source === 'pax_table_pay' || d.source === 'adyen_pay_at_table') && table?.session)
      ? sessionServiceMajor(table.session, {
        deviceConfig: withVenueServiceRule(get().deviceConfig, get().venueServiceRule),
        discountRules: get().discountRules,
        timezone: get().locationConfig?.timezone,
      })
      : null;

    const termPay = {
      ...(frozenRef ? { orderRef: frozenRef } : {}),
      tenders: jobTenders,
      // v5.9.12 — promo / loyalty credits that lowered the added-on tax on the
      // charged amount (CheckoutModal froze them into the draft); buildCloseRecord
      // books the tax with them so the record matches the charge.
      ...(Array.isArray(d.taxCredits) && d.taxCredits.length ? { taxCredits: d.taxCredits } : {}),
      // v5.6.68 — reader splits: the final leg books the WHOLE occupation as one
      // 'split' check (full items, every card leg a payment intent), mirroring
      // the POS SplitModal's single-check model so reports/refunds treat both
      // the same.
      method: closeMethod,
      processor: job.processor || 'adyen',
      grand: closeGrandMinor / 100,   // every leg's base + tip, plus the booking money (16 Oct 2026)
      tip:   ((job.tip_minor ?? 0) + priorTipMinor) / 100,
      stripePaymentIntentId: job.transaction_id || null,
      paymentIntents: cardIntents || undefined,
      cardReceipt,
      // v5.5.902: the gift card the POS debited BEFORE dispatching this job (the job's
      // due was already net of it). Recording it here is what makes a refund of a
      // reconciler-closed check restore the balance — this path booked null before, so
      // the money came off the card with nothing on the check to reverse it by.
      giftCard: d.giftCard || null,
      // 19 Oct 2026 (v5.11.78): the staged reward and promo code (committed below) and the
      // service charge the till charged, so the rich record books what the till would.
      ...(d.loyaltyRedemption ? { loyaltyRedemption: d.loyaltyRedemption } : {}),
      ...(d.promoRedemption ? { promoRedemption: d.promoRedemption } : {}),
      ...(d.serviceMinor != null && Number.isFinite(Number(d.serviceMinor)) ? { service: Math.max(0, Number(d.serviceMinor)) / 100 } : {}),
      ...(tablePayService != null ? { service: tablePayService } : {}),
    };

    // Rich path ONLY when the live occupation IS the one that paid → full-fidelity record
    // (fresh tax, customer, ref) off THAT session. Otherwise (no live session, or a
    // DIFFERENT party re-seated here) build headless from the frozen draft — never off a
    // stranger's session.
    let record;
    if (liveIsPayingOccupation && !hasDrift) {
      record = get().buildCloseRecord(table.session, table, termPay, { idOverride: job.closed_check_id });
    } else {
      // Headless whenever there is drift (even for the paying occupation): book the FROZEN
      // draft so the itemisation is internally consistent with the charged amount, rather than
      // a live session whose total no longer matches what the card took.
      const items = Array.isArray(d.items) ? d.items.filter(i => !i?.voided).map(i => ({ ...i })) : [];
      const subtotal = (d.subtotalMinor ?? 0) / 100;
      // 27 Sep 2026 (Peter: "every products tax rate has been removed ... please chase"): this
      // record used to book taxAmount null, so 192 of Leeds' reader sales had no VAT (every reader
      // sale this path closed first). Now the bill's own tax frozen by CheckoutModal, else the
      // same maths buildCloseRecord uses over the frozen items (lib/headlessTax.js). It never
      // throws: anything unexpected books no tax figure, as before.
      let headlessTax = null;
      try {
        headlessTax = headlessTaxBreakdown(d, {
          taxRates: get().taxRates,
          taxCtx: get().getTaxContext(),
          hasTaxConfig: taxCtxHasConfig(get().getTaxContext()),
          deviceConfig: get().deviceConfig,
          discountRules: get().discountRules,
          timezone: get().locationConfig?.timezone,
        });
      } catch (e) {
        // 8 Oct 2026 (VAT audit, Fix 3): never caught into null quietly. The record then meets the
        // save time guard (lib/saleVatGuard.js), which repairs it from the frozen lines or refuses
        // the save by name (the pending copy is kept and sent once the rates load).
        console.error('[tax] reconciler headless record: the VAT could not be worked out:', e?.message || e);
        headlessTax = null;
      }
      // 19 Oct 2026 (v5.11.78, channel parity): the discounts the till's close would record: the
      // frozen manual ones with what the bill took off, the automatic deals (frozen by the till,
      // else worked out over the frozen lines) and the promo code line, as buildCloseRecord does.
      const headlessDiscs = headlessDiscounts(d, { discountRules: get().discountRules, timezone: get().locationConfig?.timezone });
      record = {
        id: job.closed_check_id,
        ref: frozenRef || getNextOrderRefLocal(),
        tableId, tableLabel: d.tableLabel || tableId,
        locationId: d.locationId || null,
        server: d.server || 'Staff', staffId: d.staffId || null,
        covers: d.covers || 1,
        // v5.5.862: honour the draft's own order type — a counter sale is not
        // 'dine-in'. Table-Pay drafts say 'dine-in'; Mode-3 drafts carry the till's.
        orderType: d.orderType || (tableId ? 'dine-in' : 'takeaway'),
        items, discounts: [...stampDiscountAmounts(items, headlessDiscs), ...promoDiscountEntry(d.promoRedemption)],
        // v5.5.851: the frozen draft carries the POS's OWN stamped totals — the delta
        // between total and subtotal IS whatever service was genuinely on the bill
        // (zero when none was). Never a guessed rate (the old `subtotal * 0.125`
        // invented a fee the customer was never charged).
        // 27 Sep 2026: less any sales tax added on top (US), now booked as taxAmount. UK: unchanged.
        subtotal, service: headlessService(d, headlessTax, headlessDiscs),
        tip: ((job.tip_minor ?? 0) + priorTipMinor) / 100,
        total: closeGrandMinor / 100,   // v5.6.68 every split leg; 16 Oct 2026 plus the booking money
        taxAmount: roundVat(headlessTax?.totalTax),   // 8 Oct 2026: rounded once (taxRule.roundVat), as the row; null stays null
        method: closeMethod,
        tenders: jobTenders,            // v5.9.11
        giftCard: d.giftCard || null,   // v5.5.902 — see termPay above
        stripePaymentIntentId: job.transaction_id || null,
        processor: job.processor || 'adyen',
        paymentIntents: cardIntents, cardReceipt,
        loyaltyRedemption: d.loyaltyRedemption || null,   // 19 Oct 2026: the reward this sale used
        closedAt: Date.now(),
        seatedAt: d.seatedAt ? Number(d.seatedAt) : null,
        status: 'paid', refunds: [],
        taxBreakdown: headlessTax,
      };
    }
    // Tag with the job's REAL source so reports distinguish Table Pay from a POS
    // send-to-terminal (both card-on-PAX, different flows).
    record.source = d.source || 'pax_table_pay';

    // ── v5.7.5 TIP ON PRINTED RECEIPT: the reconciler's leg stamp ──────────────
    // A manual-capture sale whose modal died before booking closes HERE - and the
    // check must still show its open tip window, or the auth silently rides to
    // the deadline sweep with staff none the wiser. The job's REAL capture_mode
    // gates the fetch (fetchJobCapture refuses anything but 'manual'): a job row
    // without capture_mode simply gets no chip - never a hardcoded 'manual'
    // that would mint phantom DEMO-CAP chips on ordinary simulated sales.
    // Best-effort by design: a missed stamp is healed by the server's own leg
    // updates (webhook/tip_capture write the flag by psp match).
    try {
      if (get().tipOnReceipt?.enabled && d.source === 'pos_send_to_terminal' && !priorLegs.length) {
        const cap = await fetchJobCapture({
          id: job.id,
          capture_mode: job.capture_mode,
          simulated: job.simulated === true,
          charge_minor: job.charge_minor,
        });
        if (cap) record.paymentIntents = attachCaptureToIntents(record.paymentIntents, cap);
      }
    } catch (e) { console.warn('[closeApprovedTerminalJob] capture stamp skipped:', e?.message || e); }

    // ── v5.7.21: booking prepay/deposit credit the checkout applied ────────────
    // CheckoutModal froze it into the draft (like giftCard): the terminal's due
    // was already net of this credit, so the reconciler-closed check must carry
    // the same tender legs the modal-closed one would — appended AFTER the card
    // legs (slot 0 stays the till's own card leg; these have id:null so
    // cardLegsOf can never route a refund at them).
    if (Array.isArray(d.bookingPayment?.legs) && d.bookingPayment.legs.length) {
      record.bookingPayment = d.bookingPayment;
      record.paymentIntents = withBookingIntents(record.paymentIntents, d.bookingPayment);
    }

    // ── ELECT THE SINGLE CLOSER — the closed_checks PK does the arbitration ────
    const { ok, created } = await upsertClosedCheck(record);

    // ── v5.5.944: a FAILED upsert must leave this device able to retry ─────────
    // The old order prepended the local tombstone and dropped the floor slot even when
    // ok:false. That local tombstone then tripped the "already closed on this device"
    // guard above on every subsequent tick — so the v5.5.851 promise ("job left
    // approved for retry") was a lie on the one till that had already tried, which is
    // usually the ONLY awake till. Live case (29 Jul, B2 £57.55 on the A50): sale in
    // the till's History, closed_checks row nowhere, job stuck 'approved' with zero
    // reconcile attempts, and the local-only floor drop set off the session
    // delete/resurrect tug-of-war that put B2 back on the floor. On failure: touch
    // NOTHING local, flag it once where a human can see it, and let the next tick retry.
    if (!ok) {
      console.warn('[closeApprovedTerminalJob] check write did not land for', job.closed_check_id, '— job left approved for retry');
      // 30 Sep 2026: the caller (TerminalJobReconciler) reads what was booked; nothing was.
      let bookedResult = { booked: false };
      if (!_closeFailFlagged.has(job.id)) {
        _closeFailFlagged.add(job.id);
        logActivity(record.locationId || d.locationId || null, {
          kind: 'system', severity: 'action',
          title: 'Card taken — sale not yet recorded',
          body: `${d.tableLabel || tableId || 'Counter'}: ${activeUsWords() ? '$' : '£'}${((job.charge_minor ?? 0) / 100).toFixed(2)} captured on the terminal but the sale record has not saved yet. Retrying automatically. If this persists, check the POS's connection.`,
          refType: 'terminal_job', refId: job.id,
        }).catch(() => {});
      }
      return bookedResult;
    }

    // Idempotent on every caller: prepend the tombstone.
    set(s => ({ closedChecks: s.closedChecks.some(c => c.id === record.id) ? s.closedChecks : capClosedChecks([record, ...s.closedChecks]) }));
    // Drop the floor slot ONLY if it is empty or still held by the paying occupation —
    // a table re-seated by a NEW party keeps its live order untouched. (Counter sales
    // have no floor slot at all.)
    if (tableId && (!table?.session || liveIsPayingOccupation)) get()._dropTableFromFloor(tableId);

    // Non-idempotent effects fire for EXACTLY the elected closer.
    if (created) {
      depleteForSale(record);
      // 19 Oct 2026 (v5.11.78, channel parity): commit the promo code and the staged reward against
      // this check, as the till's own close does. Both are keyed on the check id, so a till that
      // also commits gets already_processed back, never a second use.
      if (d.promoRedemption) get().redeemPromoCode?.(d.promoRedemption, record, null);
      if (d.loyaltyRedemption?.pending_commit) get().redeemLoyaltyAtCommit?.(d.loyaltyRedemption, record, null);
      get().triggerChallenge21Check?.(record);
      // 16 Oct 2026 (bookings review): a table paid on the reader departs its booking here too,
      // not only by the realtime echo. Only the paying occupation's session; never throws, and the
      // write lands only while the booking is still dining.
      get().departBookingsForClose?.(record, liveIsPayingOccupation ? table.session : null, { tableIsChild: !!table?.parentId });
      // v5.7.21 — stamp the booking's captured rows applied_to_check (server-side
      // idempotent: only un-applied captured rows update, so a retry is a 0-count
      // no-op). Best-effort, never blocks the close.
      // 16 Oct 2026 (bookings audit items 1 and 3): with the amount the check used. The draft's
      // bookingPayment comes from the till's checkout or, for a reader or PAX Table Pay job, from
      // terminal_start_table_payment(_for) itself (migration 20261016b).
      if (record.bookingPayment?.bookingId && supabase && !isMock) {
        applyBookingPayment(supabase.rpc.bind(supabase), {
          bookingId: record.bookingPayment.bookingId,
          checkId: record.id,
          appliedMinor: record.bookingPayment.appliedMinor,
        }).then((r) => {
          if (!r.ok) console.warn('[closeApprovedTerminalJob] apply_booking_payment:', r.error);
          else if (r.fallback) console.warn('[closeApprovedTerminalJob] apply_booking_payment: amount used not stored (migration 20261016b not run yet).');
        }).catch(() => {});
      }
      // Attribute loyalty only to the occupation that actually paid — never a re-seated party.
      if (liveIsPayingOccupation && table?.session?.customer?.phone) {
        get().attributeOrderToCustomer({ customer: table.session.customer, orderRecord: record }).catch(() => {});
      }
    }
    // v5.5.851: ONLY when the check row provably landed server-side. The 846 version
    // marked the job reconciled unconditionally — so a failed/offline-queued upsert
    // (ok:false) pulled the job out of the retry queue with the sale recorded NOWHERE
    // except this device's localStorage safety net (live case: a £2.85 Table-Pay sale
    // vanished from history). ok:false now leaves the job 'approved': the next tick —
    // on any till — retries the idempotent upsert until it lands, then marks done.
    // v5.5.866 — delete the paid occupation's active_sessions row SERVER-SIDE now, so the table
    // closes on EVERY device immediately rather than lingering until an awake device's 10s
    // ghost-sweep fires (the A50 runs no sweep; the table then re-hydrated on the floor). Same
    // occupation gate as the floor drop; the RPC itself also refuses anything but the exact paid
    // occupation (session id + seatedAt) with a booked closed_check. SessionReconciler stays the backstop.
    // (v5.5.944: the ok:false branch returns above, so everything from here runs only
    // once the closed_check row provably landed server-side.)
    if (tableId && (!table?.session || liveIsPayingOccupation)) {
      closeTerminalSession({
        locationId: record.locationId || d.locationId || null,
        tableId,
        sessionId: d.sessionId,
        seatedAt: d.seatedAt,
        closedCheckId: record.id,
      }).catch(() => { /* best-effort — ghost-sweep backstop remains */ });
    }
    if (hasDrift) {
      const sign = activeUsWords() ? '$' : '£';   // 5.12.313: a US venue's note said £
      // NON-BLOCKING advisory (v5.5.866): the sale IS booked at the charged amount; a manager
      // reviews the delta from the activity feed. This replaces the old flagJobStale-and-strand.
      logActivity(record.locationId || d.locationId || null, {
        kind: 'system', severity: 'action',
        title: activeText('Table Pay — [[bill]] differed from amount charged'),
        body: `${d.tableLabel || tableId || 'Counter'}: charged ${sign}${((job.charge_minor ?? 0) / 100).toFixed(2)}, `
          + `live ${activeWord('bill')} ${sign}${(Number(job.live_total_minor) / 100).toFixed(2)} `
          + `(${driftMinor > 0 ? '+' : '−'}${sign}${Math.abs(driftMinor / 100).toFixed(2)}). `
          + `Booked at the charged amount — review.`,
        refType: 'closed_check', refId: record.id,
      }).catch(() => {});
    }
    await markJobReconciled(job.id).catch(() => {});   // housekeeping — insert-first, so a crash here just retries
    // v5.6.68 — the split legs this close consumed retire with it. CAS'd RPC
    // (approved → reconciled, needs_human=false only), so repeats are harmless
    // and a parked leg stays visible in Unresolved payments.
    for (const l of priorLegs) {
      if (l.jobId) await markJobReconciled(l.jobId).catch(() => {});
    }
    // v5.5.862: the sale is durably recorded — release this device's payment-
    // reference handle for the check. A stale handle here is what produced
    // "payment reference has already been used" on the NEXT sale sharing the key.
    if (job.check_key) { try { forgetJob(job.check_key); } catch { /* best-effort */ } }
    // 30 Sep 2026: tell the caller what was booked. TerminalJobReconciler uses it to adopt a sale
    // this till booked after its own checkout closed (clear the matching walk in, sticky banner:
    // lib/payments/terminalJobCloser.js adoptBookedSale). `created` is true for the one elected
    // writer only; a repeat upsert of the same row books nothing new.
    return { booked: true, created: !!created, ref: record.ref || null, closedCheckId: record.id, source: record.source || null };
  },

  /**
   * v5.5.903 — put a terminal job's DISPATCH-TIME gift-card debit back on the card.
   *
   * The PAX / send-to-terminal path debits the gift card as the job is dispatched rather
   * than at close, because the check can be closed from any till by TerminalJobReconciler
   * without the checkout modal (v5.5.902). The cost of that is this: a job that never
   * completes has already taken the balance, and with no check written there is nothing
   * for refundCheck to reverse. This is the undo.
   *
   * CALL ONLY WITH A JOB PROVEN DEAD — a server-confirmed cancel, or a settled
   * declined/cancelled/expired status. A live job may still be paid, and the reconciler
   * would then close it with this exact leg on the check.
   *
   * @param {string} jobId
   * @param {string[]} claimedKeys idempotency keys the check being recorded instead already
   *        claims — those legs are accounted for and must NOT be reversed.
   * @param {string} reason        stamped on the gift-card ledger row.
   */
  _reverseTerminalJobGift: async (jobId, claimedKeys = [], reason) => {
    if (!jobId || !supabase) return;
    if (isTrainingMode()) return;   // TRAINING MODE: nothing real was ever debited
    try {
      // The job row is the record of what was debited — check_draft.giftCard is written
      // at dispatch precisely so a device without the modal can still read (and now
      // reverse) it. The POS has no direct SELECT on terminal_jobs; fetchJob is fenced.
      const job = await fetchJob(jobId).catch(() => null);
      const leg = job?.check_draft?.giftCard || null;
      // No key = the commit failed = nothing was debited (giftCardCheckRecord nulls it),
      // so there is nothing to restore and a reversal would 404.
      if (!leg?.card_id || !leg?.idempotency_key) return;
      if (claimedKeys.includes(leg.idempotency_key)) return;
      const token = await ensureAuthToken();
      if (!token) { console.warn('[reverseTerminalJobGift] skipped — no auth token'); return; }
      const r = await reverseGiftCard(leg, {
        functionsUrl: `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`,
        token,
        locationId: getActiveLocationSync(),
        reason: reason || 'Card machine payment cancelled',
        staffId: get().staff?.id || null,
      });
      if (r.ok && !r.skipped) {
        console.info('[reverseTerminalJobGift] gift card reversed:', r.status, 'restored:', r.restored);
        get().showToast?.(activeText('Gift card balance restored — the card machine payment was [[cancelled]].'), 'info');
      } else if (!r.ok) {
        console.warn('[reverseTerminalJobGift] gift reversal failed:', r.error);
        // Database fence stage 1: gift-reverse-redeem needs a till bound to this venue or a
        // manager. Say what staff can actually do (Back Office cannot put a balance back).
        get().showToast?.(giftReversalFailedMessage(leg, r.error || 'reversal failed', (m) => money(Number(m || 0) / 100)), 'error');
      }
    } catch (e) {
      console.warn('[reverseTerminalJobGift] gift reversal failed:', e?.message || e);
    }
  },

  // Redeem a held promo code / loyalty reward against a recorded check — atomic + race-safe
  // server-side, bound to the check id. Never blocks the sale (the callers don't await), but
  // these no longer FORGET the outcome: lib/commitRedemptions awaits the call, checks
  // transport AND payload, and parks a failure in the durable queue so the deduction is retried.
  // Both used to console.warn only, so a 401/500 left the reward unconsumed and re-redeemable.
  redeemLoyaltyAtCommit: async (loy, record, customer) => {
    if (!loy?.pending_commit || !supabase || !record?.id) return;
    // 30 Sep 2026 (Peter, Coffee Boy: "redeem multiple stamp cards on the same order"): the staged
    // object may hold several rewards (lib/loyaltyMultiRedeem.js combineRedemptions). Each one is
    // committed on its own, ONE AFTER THE OTHER, with its slot number: loyalty-redeem keys a stamp
    // redemption on check + programme, so the second free drink needs slot 2, and two calls for
    // the same programme in the air at once could both pass its availability check and then both
    // roll back (its race guard), leaving a member with two drinks and no card used. In turn,
    // each call sees the row the one before it wrote. One reward staged the old way is a list
    // of one, so nothing changes for it.
    const list = withSlots(redemptionsOf(loy));
    if (!list.length) return;
    if (isTrainingMode()) return;   // TRAINING MODE: never consume real points/stamps
    const { staff } = get();
    let locId = getActiveLocationSync(); if (!locId) { try { locId = localStorage.getItem('rpos-active-location') || null; } catch {} }
    const token = await ensureAuthToken().catch(() => null);
    const results = [];
    for (const one of list) {
      const r = await commitRedemption({
        kind: 'loyalty',
        customerId: one.customer_id || loy.customer_id || customer?.customerId || customer?.id || null,
        locationId: locId,
        stampProgramId: one.stampProgramId || null,
        rewardId: one.reward_id || null,
        slot: one.slot,
        channel: 'pos',
        closedCheckId: record.id,
        staffId: staff?.id || null,
      }, { functionsUrl: `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`, token });
      results.push(r);
      // Queued failures retry themselves; a refusal never will, so say what didn't happen.
      if (!r.ok && !r.queued) {
        const which = list.length > 1 ? `${one.reward_name || 'Reward'}${one.item_name ? ` (${one.item_name})` : ''}: ` : '';
        get().showToast?.(`${which}Reward discount given but NOT deducted (${r.error}). Check the customer's balance in Back Office.`, 'error');
      }
    }
    return results.length === 1 ? results[0] : { ok: results.every((r) => r.ok), queued: results.some((r) => r.queued), error: results.find((r) => r.error)?.error || null, results };
  },

  redeemPromoCode: async (promo, record, customer) => {
    // v5.11.78 round 1: a promo an order brought with it (Orders, lib/orderPlacedFrom.js) was used
    // when the order was placed. It is booked on this check as its promo tender, never used again.
    if (promo?.alreadyRedeemed) return { ok: true, skipped: 'already_redeemed' };
    if (!promo?.code || !supabase || !record?.id) return;
    if (isTrainingMode()) return;   // TRAINING MODE: don't consume a one-time / limited promo code
    const { staff } = get();
    let locId = getActiveLocationSync(); if (!locId) { try { locId = localStorage.getItem('rpos-active-location') || null; } catch {} }
    const token = await ensureAuthToken().catch(() => null);
    const r = await commitRedemption({
      kind: 'promo',
      code: promo.code,
      locationId: locId,
      // 5.12.271: an offer given automatically to a segment is the customer's own code, and the
      // server only records it for that customer (the id the checkout found them by).
      customerId: promo.customerId || customer?.customerId || customer?.id || null,
      staffId: staff?.id || null,
      // 19 Oct 2026 (v5.11.78, channel parity): the basket the code was checked on (promoBasis.js:
      // goods after item, check and automatic discounts, before service, delivery, tip and tax,
      // the server's rule for online and QR). It was record.subtotal (goods BEFORE any discount)
      // while the check had been on the whole bill, so a minimum spend code could validate and then
      // be refused here, left unused and still usable.
      basketValue: promoRedeemBasket(promo, record),
      // v5.11.81: the same lines and delivery fee it was checked with (a category rule, a free item).
      basketLines: Array.isArray(promo.basketLines) ? promo.basketLines : null,
      deliveryFee: Number(promo.basketDeliveryFee) || 0,
      channel: 'pos',
      closedCheckId: record.id,
    }, { functionsUrl: `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`, token });
    if (!r.ok && !r.queued) {
      get().showToast?.(`Promo code ${promo.code} was applied but NOT recorded (${r.error}) — it can still be used again.`, 'error');
    }
    return r;
  },

  // Direct record insertion — used by bar tabs and other ad-hoc payment flows
  // 19 Oct 2026 (v5.11.78, channel parity): `paymentInfo` is what the checkout handed over (the bar
  // tab's CheckoutModal payInfo). Its promo code and any staged reward are committed against this
  // check exactly as recordWalkInClosed and recordClosedCheck do, and the promo is booked as the
  // same discount line. A held card capture hands over none, so nothing changes there.
  recordWalkInClosedCheck: (record, paymentInfo = {}) => {
    const { staff } = get();
    const pay = paymentInfo || {};
    const fullRecord = {
      id: `chk-${Date.now()}`,
      closedAt: Date.now(),
      status: 'paid',
      refunds: [],
      locationId: getActiveLocationSync() || (() => { try { return localStorage.getItem('rpos-active-location') || null; } catch { return null; } })(),  // v5.5.279/311: stamp locationId (durable-tag fallback) for cross-location filter
      staffId: record.staffId || staff?.id || null,   // v4.6.19
      ...record,
      ...(pay.promoRedemption ? { discounts: [...(record.discounts || []), ...promoDiscountEntry(pay.promoRedemption)] } : {}),
      ...(pay.loyaltyRedemption ? { loyaltyRedemption: pay.loyaltyRedemption } : {}),
    };
    // v5.9.11: a caller that did not hand over tenders gets them derived from the record.
    if (!fullRecord.tenders) {
      fullRecord.tenders = tendersFromPaymentInfo({
        method: fullRecord.method, giftCard: fullRecord.giftCard, bookingPayment: fullRecord.bookingPayment,
        stripePaymentIntentId: fullRecord.stripePaymentIntentId, processor: fullRecord.processor,
      }, { total: fullRecord.total || 0, tip: fullRecord.tip || 0 });
    }
    set(s => ({ closedChecks: capClosedChecks([fullRecord, ...s.closedChecks]) }));
    insertClosedCheck(fullRecord).catch(()=>{});
    depleteForSale(fullRecord);   // v5.5.565: recipe → stock ledger depletion (fire-and-forget)
    if (pay.promoRedemption) get().redeemPromoCode?.(pay.promoRedemption, fullRecord, fullRecord.customer);
    if (pay.loyaltyRedemption?.pending_commit) get().redeemLoyaltyAtCommit?.(pay.loyaltyRedemption, fullRecord, fullRecord.customer);
    // v5.5.163: Challenge 21 — alcohol counter + prompt
    get().triggerChallenge21Check?.(fullRecord);
    // v4.6.30: cash drawer auto-fire on cash payment
    // v4.6.62: attribute bar-tab orders to customer DB if customer was set on tab
    if (fullRecord.customer?.phone) {
      get().attributeOrderToCustomer({
        customer: fullRecord.customer, orderRecord: fullRecord,
      }).catch(err => console.warn('[recordWalkInClosedCheck customer]', err?.message || err));
    }
    if (fullRecord.method === 'cash') {
      // v4.6.32: force=true — cash sale itself is the authorisation.
      get().openCashDrawer({
        type: 'cash_sale',
        amount: Number(fullRecord.total) || 0,
        reason: `Cash sale · ${fullRecord.tableLabel || fullRecord.ref || 'Bar tab'}`.trim(),
        ref: fullRecord.ref,
        force: true,
      });
    }
    return fullRecord;
  },

  recordWalkInClosed: (walkInOrder, orderType, customer, paymentInfo = {}) => {
    if (!walkInOrder?.items?.length) return;
    // v5.5.853: a channel (HubRise) order paid at the till books via the SAME money
    // builder as the prepaid "collected" path (lib/channelMoney) — from the QUEUE row's
    // decoded figures, never from the payment cart (see OrdersHub.openOrder: that cart
    // is a display/charge copy with folded mods + negative already-paid lines). This is
    // the only way subtotal/discounts/delivery/VAT/total come out identical whichever
    // path closes the order. Also pushes 'collected' to HubRise, which the old generic
    // path never did (channel showed the order stuck forever after a till payment).
    if (walkInOrder._channelRef) {
      const o = get().orderQueue.find(q => q.ref === walkInOrder._channelRef);
      if (o) {
        const { staff, menuItems, taxRates } = get();
        const f = buildChannelCloseFields(o, { menuItems: menuItems || [], taxRates: taxRates || [], taxCtx: get().getTaxContext() });
        const record = {
          id: channelCheckId(o) || `chk-hr-${o.ref}`,   // deterministic — same id as the prepaid booking path
          ref: o.ref,
          tableId: null,
          tableLabel: `${deliveryAppName(o)} ${o.customer?.collectionCode || o.ref}`,
          locationId: getActiveLocationSync() || null,
          server: staff?.name || deliveryAppName(o),
          staffId: staff?.id || null,
          covers: 1,
          orderType: o._raw?.type || o.type || 'delivery',
          // Payment story on the check: the channel legs + the balance taken at the till.
          customer: {
            ...(o.customer || {}),
            ...(f.deliveryFee > 0 ? { delivery_fee: f.deliveryFee } : {}),
            payments: [...f.payments, { name: `POS ${paymentInfo.method || 'card'}`, ref: null, amount: f.due }],
            paidAmount: f.total, due: 0, paid: true,
          },
          items: f.items,
          discounts: f.discounts,
          subtotal: f.subtotal,
          service: f.service,
          tip: f.tip,
          total: f.total,
          taxAmount: f.taxAmount,
          taxBreakdown: f.taxBreakdown,
          method: paymentInfo.method || 'card',
          // v5.9.11: the platform's payments (paid out by the platform) plus what the till took.
          tenders: finishTenders([
            ...(channelTenders(f.payments, { tip: f.tip, channel: o.customer?.channel || null }) || []),
            ...(tendersFromPaymentInfo(paymentInfo, { total: f.due, tip: 0 }) || []),
          ]),
          giftCard: giftRecordFrom(paymentInfo),
          stripePaymentIntentId: paymentInfo.stripePaymentIntentId || paymentInfo.paymentIntentId || null,
          processor: paymentInfo.processor || 'adyen',
          paymentIntents: attachCardToIntents(derivePaymentIntents(paymentInfo), paymentInfo.cardReceipt),
          cardReceipt: paymentInfo.cardReceipt || null,
          drawerId: get().myDrawer?.()?.id || null,
          shiftId: get().currentShift?.id || null,
          closedAt: Date.now(),
          status: 'paid',
          refunds: [],
          source: isDeliveryAppSource(o.source) ? o.source : 'hubrise',
        };
        set(s => ({ closedChecks: capClosedChecks([record, ...s.closedChecks]) }));
        get().removeFromQueue(o.ref);      // local + DB delete
        insertClosedCheck(record);          // training/mock gated at the leaf
        // v5.11.81: earns for the customer's own phone, never a proxy line (channelEarnCustomer).
        const hrEarner = channelEarnCustomer(o.customer);
        if (hrEarner && !isTrainingMode()) {
          get().attributeOrderToCustomer({ customer: hrEarner, orderRecord: record, countOrder: false })
            .catch((e) => console.warn('[recordWalkInClosed channel] earn:', e?.message || e));
        }
        if (record.method === 'cash') {
          // Drawer opens for the money actually taken at the till (the balance), not
          // the channel's headline total.
          get().openCashDrawer({
            type: 'cash_sale', amount: f.due,
            reason: `Cash sale · ${record.tableLabel}`.trim(), ref: record.ref, force: true,
          });
        }
        if (!isTrainingMode()) {
          // Round 2: our own driver's order sends 'delivered' (Dispatched then Completed), never only Dispatched.
          pushOrderStatus(o, collectedAction(o), { locationId: record.locationId }).catch(() => {});
        }
        get().maybeAutoSignout('pay');
        return record;
      }
      // Queue row already gone (another till closed it) — fall through to the generic
      // path would double-book; just clear the cart state and stop.
      return null;
    }
    // v5.11.81: ONE check id per basket. A basket already booked under its id (a second Complete
    // after the first close threw on a later step, a checkout opened again on the same cart) is
    // never booked again: the first record is handed back, with no second kitchen send, drawer,
    // redeem or stock. Provo R40 was booked twice, 18 s apart, under two ids.
    const oneCheckId = walkInCloseId(walkInOrder, paymentInfo);
    const alreadyBooked = bookedCheck(get().closedChecks, oneCheckId);
    if (alreadyBooked) {
      // v5.11.81 (round 1 fix): a close that carries a DIFFERENT card payment than the booked one
      // is a second charge with no sale behind it. Say so loudly (it was a console line only).
      const secondCard = secondCardOnBooked(alreadyBooked, paymentInfo);
      if (secondCard) {
        const ref = alreadyBooked.ref || oneCheckId;
        const msg = `A second card payment was taken for ${ref}, which is already paid. Check the card machine and refund the second payment.`;
        console.error('[recordWalkInClosed] second card payment on a booked basket', oneCheckId, secondCard);
        try { get().showToast?.(msg, 'error', 20000); } catch { /* toast is best effort */ }
        try {
          logActivity(alreadyBooked.locationId || getActiveLocationSync() || null, {
            kind: 'ops', severity: 'urgent', title: 'Second card payment on a paid order',
            body: `${msg} Card reference ${secondCard}.`, refType: 'closed_check', refId: oneCheckId,
          }).catch(() => {});
        } catch { /* activity is best effort */ }
      } else {
        console.warn('[recordWalkInClosed] this basket is already booked as', oneCheckId, '- not booked again');
      }
      return alreadyBooked;
    }
    // 28 Sep 2026: a sale sent to a card machine froze its ref into the job (CheckoutModal
    // getOrderRef), and any device that books the job books that ref. Give it to the walk in
    // BEFORE the kitchen send below, so the ticket, the receipt and the record all carry it.
    // A walk in that already has a ref (sent earlier, or reopened) froze that same ref.
    const frozenRef = usableOrderRef(paymentInfo.orderRef);
    if (frozenRef && !walkInOrder.ref && walkInOrder === get().walkInOrder) {
      set({ walkInOrder: { ...walkInOrder, ref: frozenRef } });
      walkInOrder = get().walkInOrder;
    }
    // v5.5.792: PAYING MUST GUARANTEE PRODUCTION. Counter/walk-up staff often take
    // payment without ever tapping Send — the check used to close paid with NO KDS
    // ticket and no kitchen print. If any line was never fired (never sent, or
    // sent-but-held course), fire them ALL now in one combined send (course holds
    // ignored — the customer is paying). Already sent+fired lines are excluded, so
    // a normal Send → Pay flow doesn't double-fire. Only runs when the caller is
    // closing the live store walkInOrder (POS + MPOS both do); after the send we
    // re-read it so the record picks up the queue ref + sent flags the send stamped.
    if (walkInOrder === get().walkInOrder &&
        walkInOrder.items.some(i => !i.voided && (i.status === 'pending' || (i.status === 'sent' && !i.fired)))) {
      get().sendToKitchen({ fireAll: true, tableId: null });
      walkInOrder = get().walkInOrder || walkInOrder;
    }
    const { staff, taxRates } = get();
    // 16 Oct 2026: voided lines out. This summed every line, voided ones too, so a walk in with a
    // voided line booked it as a sale in the subtotal (a voided 18 x 1.50 line turned an 11.25 sale
    // into 38.25 of shelf sales). The record's items, tax and charge never included it.
    const closeFigures = closeMoney(walkInOrder.items, paymentInfo, linesGoods(walkInOrder.items));
    const subtotal = closeFigures.subtotal;
    // v4.6.19 — compute tax at close so tax_amount can be stored with the row
    // v5.7.34 — through the unified seam (legacy parity or profiles cascade);
    // taxBreakdown now also carries the taxV2 named-lines record.
    // v5.9.12: through computeCheckTotals (the bill's own discounts, service,
    // delivery fee and the checkout's promo / loyalty credits) so the tax booked
    // is the tax charged. UK inclusive: identical object, byte for byte.
    // MPOS hands over the added-on tax it charged (chargedTaxBreakdown): booked as is.
    let taxBreakdown = chargedTaxOf(paymentInfo);   // 27 Sep 2026: MPOS UK VAT on what it charged too
    if (!taxBreakdown && (taxRates?.length || taxCtxHasConfig(get().getTaxContext()))) {
      try {
        taxBreakdown = computeCheckTotals({
          items: walkInOrder.items.filter(i => !i.voided),
          checkDiscounts: walkInOrder.discounts || [],
          covers: orderCovers(walkInOrder, orderType) || 1,
          serviceChargeWaived: walkInOrder.serviceChargeWaived || false,
          orderType,
          deviceConfig: get().deviceConfig,
          discountRules: get().discountRules,
          timezone: get().locationConfig?.timezone,
          deliveryQuote: quoteForWalkIn(get().deliveryQuote, walkInOrder),   // v5.11.78 round 1: the bill's own
          taxRates,
          taxCtx: get().getTaxContext(),
          creditDiscounts: creditDiscountsFromPayment(paymentInfo),
        }).tax;
      } catch (e) {
        // 8 Oct 2026 (VAT audit, Fix 3): never caught into null quietly. The record then meets the
        // save time guard (lib/saleVatGuard.js), which repairs it from its lines or refuses the save.
        console.error('[tax] recordWalkInClosed: the VAT could not be worked out:', e?.message || e);
      }
    }
    taxBreakdown = taxForChargedGoods(taxBreakdown, paymentInfo);   // v5.9.97: a 100% comp books no VAT
    // If the walk-in was reopened from orderQueue (OrdersHub openOrder) it already
    // has a ref (e.g. '#6720'). Reuse it so the closed check matches what the user
    // sees and so we can remove the stale queue entry below. Only generate a new
    // random ref for genuinely-new walk-ins.
    const existingRef = walkInOrder.ref || null;
    const record = {
      // v5.5.902: adopt CheckoutModal's pre-minted id (see buildCloseRecord).
      // v5.11.81: else the basket's own id (store.ensureWalkInCheckId), so a retry books the same row.
      id: oneCheckId || `chk-${Date.now()}`,
      ref: existingRef || frozenRef || getNextOrderRefLocal(),
      tableId: null,
      // 30 Sep 2026: a dine in order with a flag number books "Table 30" (the receipt prints
      // check.tableLabel, printDoc.js). tableId stays null: it is not a floor table.
      tableLabel: flagTableLabel(orderFlag(walkInOrder, orderType)),
      locationId: getActiveLocationSync() || (() => { try { return localStorage.getItem('rpos-active-location') || null; } catch { return null; } })(),  // v5.5.279/311: stamp locationId (durable-tag fallback) for cross-location filter
      server: staff?.name || 'Staff',
      staffId: staff?.id || null,                                              // v4.6.19
      // 5 Nov 2026: the guests typed on the Order details pop up (dine in only), else 1 as before.
      covers: orderCovers(walkInOrder, orderType) || 1,
      orderType,
      customer,
      items: walkInOrder.items.filter(i => !i.voided).map(i => ({ ...i })),
      // 19 Oct 2026 (v5.11.78): a manual percent discount carries what this bill took off
      // (taxBasis.stampDiscountAmounts), as the table close.
      discounts: [...stampDiscountAmounts(walkInOrder.items.filter(i => !i.voided), walkInOrder.discounts || []),
                  ...evaluateAutoDiscounts(walkInOrder.items.filter(i=>!i.voided), get().discountRules, 'pos', buildScheduleCtx(get().locationConfig?.timezone)).map(toAppliedDiscount),
                  ...promoDiscountEntry(paymentInfo.promoRedemption)],
      subtotal,
      // 19 Oct 2026 (v5.11.78, channel parity): the service charge the checkout CHARGED (CheckoutModal
      // hands it over, and the reader close books the same figure from its draft). It was a hard 0,
      // so a counter eat in sale on a profile with a service charge booked the charge as goods.
      // Never worked out again here: a close that charged none (MPOS, kiosk, Orders) passes none.
      service: (paymentInfo.service != null && Number.isFinite(Number(paymentInfo.service))) ? (roundVat(Number(paymentInfo.service)) ?? 0) : 0,
      tip: paymentInfo.tip || 0,
      // 27 Sep 2026: `??`, not `||`. A 100% comp charges £0, and `0 || subtotal` booked the full
      // price as taken in cash (7 "Custom 100%" checks at Leeds showed £44.90 cash never taken).
      total: closeFigures.total,
      taxAmount: roundVat(taxBreakdown?.totalTax),   // v4.6.19. 8 Oct 2026: rounded once (taxRule.roundVat), as the row; null stays null
      taxBreakdown,                                                                  // v5.5.341: store full breakdown so receipts/reports show VAT lines (walk-in/MPOS)
      method: paymentInfo.method || 'card',
      tenders: closeFigures.tenders,   // v5.9.11 (lib/closeMoney.js)
      giftCard: giftRecordFrom(paymentInfo),                                         // v5.5.217 / v5.5.902
      stripePaymentIntentId: paymentInfo.stripePaymentIntentId || paymentInfo.paymentIntentId || null,              // v5.5.301
      processor: paymentInfo.processor || 'adyen',                                  // refund routes by this
      paymentIntents: attachCaptureToIntents(attachCardToIntents(derivePaymentIntents(paymentInfo), paymentInfo.cardReceipt), paymentInfo.capture),  // v5.5.323 legs + v5.5.719 card block + v5.7.5 tip-on-receipt (counter sales open windows too)
      cardReceipt: paymentInfo.cardReceipt || null,                                  // v5.5.719: card-scheme receipt block
      loyaltyRedemption: paymentInfo.loyaltyRedemption || null,                      // v5.5.315
      drawerId: get().myDrawer?.()?.id || null,                                   // v4.6.37
      shiftId:  get().currentShift?.id || null,                                   // v4.6.37
      closedAt: Date.now(),
      status: 'paid',
      refunds: [],
    };
    // v5.5.646: delivery surcharge — stamp the customer-facing fee onto the record
    // (mirrors catering's customer.delivery_fee) so receipts/reports show it. The
    // grand total already includes it (getPOSTotals folds deliveryFee).
    // v5.11.78 round 1: the quote this bill charged (getPOSTotals reads the same): a fee another
    // order brought with it is no quote here, so it is never stamped, logged or acted on.
    const _dq = quoteForWalkIn(get().deliveryQuote, walkInOrder);
    if (orderType === 'delivery' && _dq?.available) {
      record.customer = { ...(customer || {}), delivery_fee: (_dq.customerFeeMinor || 0) / 100, delivery_mode: _dq.mode || 'self' };
      record.deliveryFee = (_dq.customerFeeMinor || 0) / 100;
    }
    // Single set: append to closedChecks AND, if this came from the queue, drop
    // the stale entry so the order stops showing as open. Previously only the
    // closedCheck was written — queue entry persisted, so 'cash off' left the
    // order visible in Orders and re-cashing produced duplicate closed checks.
    // Order screens (keepPaidTillOrders): with the venue setting on, a paid till order that
    // is still in the kitchen flow stays in the queue marked paid (entry.paid and
    // customer.paid, which QueueSync persists), so isOrderPaid passes on Collected and the
    // order can never be charged twice. Setting off: exactly the old filter.
    // Never in training mode: a kept entry would outlive training and reach the live queue.
    const existingEntry = existingRef ? get().orderQueue.find(o => o.ref === existingRef) : null;
    const keepQueued = !!existingRef && !isTrainingMode()
      && shouldKeepPaidOrderInQueue({ enabled: get().keepPaidTillOrders, orderType, entry: existingEntry });
    set(s => ({
      closedChecks: capClosedChecks([record, ...s.closedChecks]),
      orderQueue: !existingRef ? s.orderQueue
        : keepQueued ? s.orderQueue.map(o => (o.ref === existingRef ? markQueueEntryPaid(o) : o))
        // 28 Sep 2026 (v5.11.1 review): a Collection timed later and paid on the reader without Send
        // is queued 'scheduled' under the frozen ref by the sendToKitchen above; dropping it here lost
        // the order (paid, never fired). A scheduled entry stays, marked paid.
        : s.orderQueue.flatMap(o => (o.ref !== existingRef ? [o] : (o.status === 'scheduled' ? [markQueueEntryPaid(o)] : []))),
    }));
    // v4.6.30: cash drawer auto-fire on cash payment
    // v4.6.62: attribute to customer DB (fire-and-forget)
    if (customer?.phone) {
      get().attributeOrderToCustomer({
        customer, orderRecord: record,
      }).catch(err => console.warn('[recordWalkInClosed customer]', err?.message || err));
    }
    if (record.method === 'cash') {
      // v4.6.32: force=true — cash sale itself is the authorisation.
      get().openCashDrawer({
        type: 'cash_sale',
        amount: Number(record.total) || 0,
        reason: `Cash sale · ${customer?.name || record.ref || orderType}`.trim(),
        ref: record.ref,
        force: true,
      });
    }
    insertClosedCheck(record);
    depleteForSale(record);   // v5.5.565: recipe → stock ledger depletion (fire-and-forget)
    // v5.5.646: log delivery quote + surcharge (margin reporting) + clear the held quote.
    // v5.5.647: also dispatch the courier (edge fn routes by venue dispatch_backend).
    // Both skipped in training (no real surcharge row, no real courier).
    // 19 Oct 2026 (v5.11.78): a fee the order brought with it (fromOrder: a catering pay later
    // order paid at the till) was logged when it was placed, and its courier is dispatched when it
    // fires (catering-release): neither again here.
    if (orderType === 'delivery' && _dq?.available && _dq.fromOrder) {
      set({ deliveryQuote: null });
    } else if (orderType === 'delivery' && _dq?.available && !isTrainingMode()) {
      recordDeliverySurcharge({ opsLocationId: record.locationId, orderRef: record.ref, quote: _dq }).catch(() => {});
      // Only dispatch a courier in 'uber' mode. Self-delivery just fires to the POS/kitchen.
      if (_dq.dispatchable) {
        dispatchDelivery({ opsLocationId: record.locationId, order: record, quote: _dq })
          .then((res) => { if (res?.trackingUrl) sendDeliveryTrackingSMS({ opsLocationId: record.locationId, phone: record.customer?.phone, trackingUrl: res.trackingUrl, ref: record.ref }); })
          .catch(() => {});
      }
      set({ deliveryQuote: null });
    } else if (orderType === 'delivery') {
      set({ deliveryQuote: null });
    }
    if (paymentInfo.promoRedemption) get().redeemPromoCode?.(paymentInfo.promoRedemption, record, customer);
    if (paymentInfo.loyaltyRedemption?.pending_commit) get().redeemLoyaltyAtCommit?.(paymentInfo.loyaltyRedemption, record, customer);
    // v5.5.163: Challenge 21 — alcohol counter + prompt
    get().triggerChallenge21Check?.(record);
    get().maybeAutoSignout('pay');   // v5.5.731 per-device sign-out-on-payment (walk-in path)
    return record;
  },

  // ══ REFUND ═══════════════════════════════════════════════════════════════
  //
  // v5.6.79 (#107 + #108) — this used to be BOOKKEEPING ONLY, and it lied twice.
  //
  //   1. The amount came from ITEMS ALONE and full-vs-partial was decided against
  //      `subtotal`, so a "full" refund never returned the tip or the service
  //      charge. The customer kept paying a gratuity on a meal they did not have.
  //   2. Nothing was ever reversed on ADYEN: the router aimed every check at a
  //      retired processor and landed nowhere — while the screen said "processed".
  //
  // It is now ASYNC and returns a verdict. Callers must await it and report what
  // it says, not what they hoped: `{ ok, amount, cardStatus, legs, message }`.
  //
  // WHAT IS DELIBERATELY UNCHANGED: the local ledger mutation still happens first
  // and immediately. The refund is an operator decision and it is recorded whether
  // or not the processor plays ball; what changed is that a failed reversal is now
  // recorded AS failed, surfaced, and left retryable (`retryRefundReversal`)
  // instead of being swallowed by a fire-and-forget console warning.
  // ── v5.7.5 TIP ON PRINTED RECEIPT - apply the written tip (or close with none) ──
  // Calls adyen-modify action 'tip_capture' (same fetch discipline as
  // cardReversal.js: plain fetch, read the body, and NEVER trust HTTP 200 alone -
  // adyen-modify hands definitive Adyen refusals back as 200 { ok:false }).
  //
  // THE SERVER OWNS THE MONEY. It updates closed_checks (tip, total, leg) inside
  // the action; this store action only MIRRORS the confirmed outcome onto the
  // in-memory copy so History repaints without a reload. It must never bump
  // figures the server did not confirm.
  //
  // tipMinor 0 = "close with no tip" (plain capture at the auth amount).
  tipCapture: async (checkId, { reference, tipMinor }) => {
    if (isTrainingMode()) return { ok: false, error: 'Training mode. No live payment to adjust.' };
    if (!reference) return { ok: false, error: 'This payment has no capture reference on record.' };
    const tm = Math.round(Number(tipMinor));
    if (!Number.isFinite(tm) || tm < 0) return { ok: false, error: 'Enter a tip of zero or more.' };
    const locationId = getActiveLocationSync();
    if (!locationId || locationId === 'loc-demo') return { ok: false, error: 'No location resolved.' };
    const token = await ensureAuthToken().catch(() => null);
    if (!token) return { ok: false, error: 'Not authenticated.' };
    let res, j = {};
    try {
      res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-modify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'tip_capture', location_id: locationId, reference, tip_minor: tm }),
      });
      j = await res.json().catch(() => ({}));
    } catch (e) {
      // A network failure is NOT proof nothing happened - say that, don't guess.
      return { ok: false, error: `Could not reach the payment service: ${e?.message || e}. Check History again before retrying.` };
    }
    if (!res.ok || j.ok === false) {
      return {
        ok: false,
        status: j.status || null,
        error: j.error || `tip capture failed (HTTP ${res.status})`,
        detail: j.detail || null,
      };
    }
    // Confirmed - mirror the server's own closed-check update in memory. The
    // server already wrote tip/total/leg to closed_checks; re-applying the same
    // delta to the LOCAL copy is a mirror, not a second write.
    const legStatus = j.status || 'capturing';
    set(s => ({
      closedChecks: s.closedChecks.map(c => {
        if (c.id !== checkId) return c;
        const legs = Array.isArray(c.paymentIntents) ? c.paymentIntents : [];
        let matched = false;
        const nextLegs = legs.map(leg => {
          if (matched || !leg) return leg;
          const hit = (leg.captureId && (leg.captureId === j.capture_id || leg.captureId === reference))
            || (leg.capturePsp && (leg.capturePsp === j.psp_reference || leg.capturePsp === reference))
            || (legs.length === 1 && leg.capture);
          if (!hit) return leg;
          matched = true;
          const out = { ...leg, capture: legStatus, captureId: leg.captureId || j.capture_id || undefined };
          if (tm > 0 && Number.isFinite(Number(leg.amountMinor))) out.amountMinor = Number(leg.amountMinor) + tm;
          delete out.tipError;
          return out;
        });
        return {
          ...c,
          ...(tm > 0 ? {
            tip: +(((Number(c.tip) || 0) + tm / 100)).toFixed(2),
            total: +(((Number(c.total) || 0) + tm / 100)).toFixed(2),
          } : {}),
          ...(matched ? { paymentIntents: nextLegs } : {}),
        };
      }),
    }));
    return { ok: true, status: legStatus, mode: j.mode || null, capture_id: j.capture_id || null, final_minor: j.final_minor ?? null, note: j.note || null };
  },

  // ── v5.7.8 History capture-window self-heal ────────────────────────────────
  // A check that closed through the background reconciler can hold a live
  // terminal_captures row (the tip window) whose leg stamping never reached the
  // closed check: the card leg sits bare ({id, card, amountMinor}, no capture
  // flag), so History shows no Tip pending chip and no Add tip button. When the
  // operator opens such a check, ask adyen-modify 'capture_status' (read only)
  // for the check's capture rows and re-stamp the in-memory legs so the existing
  // TipWindowCard UI lights up. Silent on every failure - this is a repaint aid,
  // never a money path. Fires at most once per check per session.
  hydrateCaptureStatus: async (checkId) => {
    if (isMock || !checkId || _captureStatusChecked.has(checkId)) return;
    const chk = get().closedChecks.find(c => c.id === checkId);
    if (!chk) return;
    const legs = Array.isArray(chk.paymentIntents) ? chk.paymentIntents : [];
    // Same processor resolution the refund path uses (cardLegsOf): the leg's own
    // processor, else the check's. Only an Adyen-looking card leg WITHOUT a
    // capture flag needs healing - a stamped leg already renders its window.
    const fallbackProcessor = String(chk.processor || '').toLowerCase();
    const isAdyenLeg = (l) => String(l?.processor || fallbackProcessor).toLowerCase() === 'adyen';
    if (!legs.some(l => l && !l.capture && isAdyenLeg(l))) return;
    _captureStatusChecked.add(checkId);
    const locationId = getActiveLocationSync();
    if (!locationId || locationId === 'loc-demo') return;
    const token = await ensureAuthToken().catch(() => null);
    if (!token) return;
    let j = {};
    try {
      // Same fetch discipline as tipCapture / cardReversal.js: plain fetch, read
      // the body, never trust HTTP 200 alone.
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-modify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'capture_status', location_id: locationId, closed_check_id: checkId }),
      });
      j = await res.json().catch(() => ({}));
      if (!res.ok || j.ok !== true) return;
    } catch { return; }
    const rows = Array.isArray(j.captures) ? j.captures : [];
    if (!rows.length) return;
    set(s => ({
      closedChecks: s.closedChecks.map(c => {
        if (c.id !== checkId) return c;
        const cur = Array.isArray(c.paymentIntents) ? c.paymentIntents : [];
        if (!cur.length) return c;
        let next = cur;
        for (const row of rows) {
          // terminal_captures.status uses the leg vocabulary verbatim
          // (pending/adjusting/capturing/captured/failed/expired/cancelled);
          // anything unrecognised is skipped rather than guessed at.
          if (!row || !CAPTURE_LEG_STATES.includes(row.status)) continue;
          // Match the row to its leg by capture ids first, then the leg id
          // against the pspReference; a bare reconciler leg matches the first
          // un-stamped Adyen leg (the incident shape: one leg, one row).
          let idx = next.findIndex(l => l && ((l.captureId && l.captureId === row.id)
            || (l.capturePsp && row.psp_reference && l.capturePsp === row.psp_reference)
            || (row.psp_reference && l.id === row.psp_reference)));
          if (idx < 0) idx = next.findIndex(l => l && !l.capture && isAdyenLeg(l));
          if (idx < 0) continue;
          next = next.map((l, i) => i !== idx ? l : {
            ...l,
            capture: row.status,
            captureId: row.id,
            ...(row.psp_reference ? { capturePsp: row.psp_reference } : {}),
            ...(row.deadline_at ? { captureDeadline: row.deadline_at } : {}),
            ...(Number.isFinite(Number(row.auth_minor)) ? { captureAuthMinor: Number(row.auth_minor) } : {}),
            ...(row.status === 'failed' && row.error ? { tipError: String(row.error) } : {}),
          });
        }
        return next === cur ? c : { ...c, paymentIntents: next };
      }),
    }));
  },

  refundCheck: async (checkId, opts = {}) => {
    const {
      items: refundItems = [], isFullRefund, manager, reason, tenderMethod,
      tipAmount = null, serviceAmount = null, legRefunds = null,
    } = opts;
    const chkFound = get().closedChecks.find(c => c.id === checkId);
    if (!chkFound) {
      console.warn('[refundCheck] no such check', checkId);
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message: 'Check not found' };
    }
    // ezCater collected this money, so it is never refunded through our processors.
    if (!mayTakeOrRefundMoney(chkFound)) {
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message: 'Paid through ezCater: refund it on ezCater' };
    }
    // 5.12.123: a Combo is refunded whole (its price and everything picked in it), from whichever
    // screen asks. The refund screens pick it whole already; this is the one door they all use.
    if (!isFullRefund && !keepsCombosWhole((chkFound.items || []).filter(i => i && !i.voided), (refundItems || []).map(i => i?.uid))) {
      const message = `${COMBO_WORDS.refundWhole} Nothing has been refunded.`;
      get().showToast(message, 'error');
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message };
    }

    // ⚠️ A CASH PAYOUT MUST NOT ALSO REVERSE THE CARD (see the card reversal below).
    const cashPayout = tenderMethod === 'cash';
    // 28 Sep 2026 (Leeds R6404): find the card BEFORE anything is recorded. This till's copy
    // first; when it has no card leg although a card paid (a sale another device booked,
    // known here only from a copy that dropped the card), the closed_checks row itself. If
    // that read fails, refuse: a refund recorded with no card leg can never be sent later.
    const legLookup = await resolveRefundCardLegs(chkFound, {
      cashPayout,
      readRow: isTrainingMode() ? null : () => fetchClosedCheckCardRow(checkId),
    });
    if (legLookup.lookupFailed) {
      console.warn('[refundCheck] card leg lookup failed:', legLookup.error);
      const message = 'Could not find the card payment for this sale. Nothing has been refunded. Check the POS is online and linked (no red banner), then try again.';
      get().showToast(message, 'error');
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message };
    }
    if (legLookup.from === 'database') console.info('[refundCheck] card leg read from the check row:', checkId);
    // The lookup may have waited on the network: take the check as it is NOW, so a refund
    // recorded meanwhile counts and the money below is only what is still left on it. Gone
    // meanwhile (the history cap, a venue switch): stop here, nothing recorded, nothing sent.
    const chkBefore = get().closedChecks.find(c => c.id === checkId);
    if (!chkBefore) {
      const message = 'This sale is no longer on this POS. Open it again from History and retry. Nothing has been refunded.';
      get().showToast(message, 'error');
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message };
    }

    // THE STORE COMPUTES THE MONEY, NOT THE CALLER. `opts.amount` used to decide
    // it, and the three refund screens each derived it differently (two from
    // subtotal, MPOS from total). One breakdown, one set of clamps, three callers.
    const bd = refundBreakdown(chkBefore, {
      items: refundItems, isFullRefund,
      tipOverride: tipAmount, serviceOverride: serviceAmount,
    });
    const amount = bd.amount;
    if (!(amount > 0)) {
      return { ok: false, amount: 0, cardStatus: 'none', legs: [], message: 'Nothing left to refund on this check' };
    }

    const refundId = `ref-${Date.now()}`;
    // v5.11.81: a PART refund gives the gift cards that paid toward the check their share of it
    // (giftCommit.giftPartRefundPlan), and the card legs get the rest. A cash payout hands it all
    // back in cash, so no gift share then. A full refund keeps its own path below.
    // v5.11.81 (round 1 fix): the gift and card split is one pure function (payments/refundSplit),
    // the very code the parity tests run; it also caps the operator's per leg picks at the card share.
    const split = refundMoneySplit({ check: chkBefore, amount, isFullRefund: !!isFullRefund, cashPayout, legs: legLookup.legs, legRefunds });
    const giftPart = split.giftPart;
    // The tax that came back with these items, pro-rata on the check's own stored
    // tax. Recorded so VAT reporting CAN net a refund off (today it cannot — a
    // refund entry carried no tax portion at all, which is why `tax_amount` stayed
    // overstated after every refund).
    // v5.9.12: on a check whose tax is ALL added on (US sales tax), the tax that
    // came back is exactly the breakdown's figure for these items.
    // 27 Sep 2026: inclusive VAT is pro rata against the money that settled the whole
    // bill (tenders less tip, or total when larger), never the card part alone of a
    // reader close paid partly by gift card (refundMath.refundTaxAmount).
    // 19 Oct 2026 (v5.11.78, channel parity): a part refund gives back the VAT of the LINES it
    // returns (their own rates, as the sale booked them); the tip and service charge carry none.
    const taxRefunded = refundTaxAmount(chkBefore, bd, { items: refundItems, taxRates: get().taxRates });

    let nextRefunds = null;
    let nextStatus = null;
    set(s => ({
      closedChecks: s.closedChecks.map(chk => {
        if (chk.id !== checkId) return chk;
        const refund = {
          id: refundId,
          timestamp: Date.now(),
          manager: manager?.name || 'Staff',
          managerId: manager?.id || null,
          reason,
          isFullRefund: !!isFullRefund,
          tenderMethod: tenderMethod || 'card',
          items: refundItems,
          amount,
          // v5.6.79 — the three-way split. Legacy entries have no tipAmount /
          // serviceAmount and are read as items-only, which is exactly what they
          // were, so old checks still total up honestly.
          tipAmount: bd.tip,
          serviceAmount: bd.service,
          taxAmount: taxRefunded,
          // v5.9.12: the added-on sales tax part of `amount` (only when there is one,
          // so inclusive-VAT refund entries keep exactly their old shape).
          ...(bd.tax > 0 ? { addedTaxAmount: bd.tax } : {}),
          // v5.11.81: the gift card share of a part refund, per leg (only when there is one).
          ...(giftPart.totalMinor > 0 ? {
            giftMinor: giftPart.totalMinor,
            giftLegs: giftPart.legs.map((x) => ({ card_id: x.leg.card_id, key: x.leg.idempotency_key, minor: x.amountMinor })),
          } : {}),
          // Filled in below once the processor has actually answered.
          cardStatus: 'pending',
          legs: [],
        };
        const allRefunds = [...(chk.refunds || []), refund];
        const totalRefunded = allRefunds.reduce((s, r) => s + (Number(r.amount) || 0), 0);
        // v5.6.79 — against TOTAL, not subtotal. A tip-inclusive refund could
        // exceed `subtotal` on a partial and prematurely flip the check to
        // 'refunded', which hard-blocks every later refund.
        // v5.11.81 (round 1 fix): against the whole BILL (refundBillOf), not `total`: a kiosk, online
        // or reader row books `total` as the card part only, and flipped to 'refunded' after the
        // first line, hiding the refund button with gift card money still to put back.
        const status = totalRefunded >= refundBillOf(chk) - 0.005 ? 'refunded' : 'partial_refund';
        nextRefunds = allRefunds;
        nextStatus = status;
        return { ...chk, refunds: allRefunds, status };
      }),
    }));
    // TRAINING MODE: the refund shows in-memory but NOTHING external fires — no
    // closed_checks update, no card reversal, no gift/loyalty refund.
    if (isTrainingMode()) {
      // Order screens (keepPaidTillOrders): a fully refunded kept order leaves the local queue.
      const trainingQueueRef = paidQueueRefToClearOnRefund({ queue: get().orderQueue, ref: chkBefore.ref, checkStatus: nextStatus });
      if (trainingQueueRef) set(s => ({ orderQueue: s.orderQueue.filter(o => o.ref !== trainingQueueRef) }));
      return { ok: true, amount, cardStatus: 'none', legs: [], training: true, message: `Training refund of ${money(amount)} recorded` };
    }
    // Persist to Supabase so other POS devices at the location see this refund
    // via the realtime UPDATE listener (lib/realtime.js). Not awaited — the local
    // mutation already happened so UX stays snappy — but the outcome IS read.
    //
    // This intermediate write is deliberate on a money path: it lands the refund
    // as `cardStatus:'pending'` BEFORE the processor is called, so a till that
    // dies mid-reversal leaves a visible unresolved refund rather than nothing at
    // all. The awaited write further down replaces it with the real outcome.
    //
    // ⚠️ This used to be `.catch(err => …)`. updateClosedCheckRefunds catches its
    // own errors and RESOLVES with { ok, error } — it never rejects — so that
    // handler was DEAD CODE and a failed persist logged absolutely nothing.
    if (nextRefunds && nextStatus) {
      updateClosedCheckRefunds(checkId, nextRefunds, nextStatus).then(({ ok: pOk, error: pErr }) => {
        if (!pOk) console.warn('[refundCheck] persist failed:', pErr?.message || pErr);
      });
    }
    // v5.5.217: Gift card balance reversal — restore the debited amount back
    // to the card. Fire-and-forget (same pattern as updateClosedCheckRefunds):
    // the local refund mutation already happened so UX stays responsive.
    // The edge function is idempotent (refund:{original_key}) — safe to retry.
    const check = get().closedChecks.find(c => c.id === checkId);
    // v5.5.565: reverse recipe-ingredient depletion for refunded items (RETURN
    // movements). Keyed by the new refund id so repeated partial refunds each post.
    reverseForSale(check, refundItems, nextRefunds?.[nextRefunds.length - 1]?.id);
    // v5.5.311: gift-reverse-redeem restores the FULL original gift redemption.
    // Only run it on a FULL refund — on a partial refund it would credit the
    // whole gift balance back regardless of the (smaller) refund amount, badly
    // over-refunding. Partial refunds of gift-paid checks need a dedicated
    // amount-aware flow (flagged for follow-up); for now they don't auto-reverse
    // the gift card.
    //
    // v5.5.902: reverse EVERY gift card that paid toward the check, not just one. A split
    // check can carry a leg per portion (giftLegs unwraps both shapes). A leg with a null
    // idempotency_key is one whose commit FAILED — nothing was debited, so there is nothing
    // to restore and reversing would 404 against a transaction that never existed.
    // v5.11.81: a part refund reverses its own share of each gift card (giftPart above), the
    // server claiming it once under this refund's id; a full refund puts back whatever is left.
    const legsToReverse = isFullRefund
      ? giftLegs(check).filter(g => g?.card_id && g.idempotency_key)
      : giftPart.legs.map((x) => ({ ...x.leg, _partMinor: x.amountMinor }));
    if (legsToReverse.length) {
      (async () => {
        try {
          const token = await ensureAuthToken();
          if (!token) { console.warn('[refundCheck] gift reversal skipped — no auth token'); return; }
          for (const legIn of legsToReverse) {
            const { _partMinor, ...leg } = legIn;
            // v5.5.903: one request shape, shared with the PAX cancel path — this used to
            // be the only gift-reverse-redeem caller, and a second hand-rolled copy is
            // exactly how two callers drift apart. reverseGiftCard NEVER throws, so one
            // bad leg still cannot strand the others.
            const r = await reverseGiftCard(leg, {
              functionsUrl: `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`,
              token,
              locationId: getActiveLocationSync(),
              reason: `POS refund: ${reason || 'refund'}`,
              staffId: manager?.id || null,
              ...(_partMinor != null ? { amountMinor: _partMinor, refundId } : {}),
            });
            if (r.ok) console.info('[refundCheck] gift card reversed:', r.status || 'ok', 'restored:', r.restored);
            else {
              console.warn('[refundCheck] gift reversal failed for leg:', r.error);
              // Database fence stage 1: gift-reverse-redeem needs a till bound to this venue or a
              // manager. Say so, and say what staff can actually do (Back Office cannot restore a
              // balance).
              get().showToast?.(giftReversalFailedMessage(leg, r.error || 'reversal failed', (m) => money(Number(m || 0) / 100)), 'error');
            }
          }
        } catch (e) {
          console.warn('[refundCheck] gift reversal failed:', e?.message || e);
        }
      })();
    }
    // v5.5.218: Loyalty points reversal — clawback earned points and restore
    // redeemed points. Fire-and-forget, same pattern as gift card reversal.
    // The edge function is idempotent via refund:{closed_check_id}.
    // 19 Oct 2026 (v5.11.78, channel parity): loyalty is put back when the sale is FULLY refunded
    // (loyalty-refund reverses the whole check: a part refund would give the whole reward back), as
    // the gift card reversal above. The customer is the one the check names (its customer_id, its
    // loyalty summary, or the reward it used); when the till holds none (a stamps only member: the
    // check never carried one, so every refund was skipped), loyalty-refund finds the customer
    // from this check's own ledger rows.
    // v5.11.81: a PART refund takes back what the refunded part earned (points by the share of the
    // goods money returned, stamps by the qualifying lines returned), never the reward used;
    // v5.11.78 took back nothing on a part refund (and before it, the whole check).
    const partLoyalty = nextStatus === 'partial_refund'
      ? partRefundLoyaltyBody({ refundId, bd, chargedGoods: chargedGoodsOf(chkBefore), refundItems, menuItems: get().menuItems || [], checkItems: chkBefore.items || [] })
      : null;
    const loyaltyToReverse = nextStatus === 'refunded' || (partLoyalty && (partLoyalty.share > 0 || partLoyalty.items.length > 0));
    if (loyaltyToReverse && (check?.customer?.phone || check?.customer_id || check?.loyalty || check?.loyaltyRedemption)) {
      (async () => {
        try {
          const token = await ensureAuthToken();
          if (!token) { console.warn('[refundCheck] loyalty reversal skipped — no auth token'); return; }
          const customerId = check.customer_id || check.loyalty?.customer_id || check.loyaltyRedemption?.customer_id || null;
          // Waits for the device link and re-links once on a 403 (database fence stage 1).
          // Idempotent server side on refund:<closed_check_id>, so the retry cannot reverse twice.
          const res = await postLoyaltyWithDeviceLink('loyalty-refund', {
            ...(customerId ? { customer_id: customerId } : {}),
            location_id: getActiveLocationSync(),
            // v5.5.311: must match the unique id used at earn time (chk-<ts>)
            // so loyalty-refund finds the right earn rows. Was check.ref
            // which cycles R1 to R99 and could reverse the WRONG order's points.
            closed_check_id: check.id || check.ref,
            reason: reason || 'refund',
            staff_id: manager?.id || null,
            ...(partLoyalty || {}),
          });
          if (!res) { console.warn('[refundCheck] loyalty reversal skipped: no auth token'); return; }
          const j = await res.json().catch(() => ({}));
          if (res.ok) {
            console.info('[refundCheck] loyalty reversed:', j.status, 'points:', j.points_reversed);
          } else if (res.status !== 404) {
            // 404 = no loyalty transactions for this check — not an error
            console.warn('[refundCheck] loyalty reversal HTTP', res.status, j.error || '');
          }
        } catch (e) {
          console.warn('[refundCheck] loyalty reversal failed:', e?.message || e);
        }
      })();
    }
    // ── CARD REVERSAL — actually give the money back (v5.6.79, #107) ──────────
    //
    // Every card leg, routed by ITS OWN processor. Three things changed here:
    //
    //   1. ROUTING. The router aimed every check at a retired processor, so an ADYEN
    //      check landed nowhere. A leg now carries its own
    //      processor (inheriting the check's), and an UNKNOWN processor fails
    //      loudly instead of defaulting into the wrong one.
    //   2. AWAITED. This was fire-and-forget behind a success toast, so a refusal
    //      only ever reached the console. The caller now gets the verdict.
    //   3. CAPPED PER LEG. A leg is never asked for more than it captured (minus
    //      what earlier refunds already took off it), so one card can't be
    //      refunded with another card's money — and a full refund of a part-gift
    //      -paid check no longer asks the card for the gift's share.
    // 28 Sep 2026: resolved above, before the refund was recorded (resolveRefundCardLegs).
    const legs = legLookup.legs;
    // ⚠️ A CASH PAYOUT MUST NOT ALSO REVERSE THE CARD (`cashPayout`, set above).
    //
    // The refund screen offers "Cash payout" — money handed back from the drawer.
    // Reversing the card as well would refund the customer TWICE, once in notes
    // and once to their account. The old code never made this distinction; it got
    // away with it on Adyen only because the reversal silently did nothing. Now
    // that reversals actually work on all three processors, the gate is load-
    // bearing rather than theoretical.
    // Each leg capped at what it took less earlier refunds (BEFORE this refund's own entry). Only the card's share goes to the card. The rest of a refund (a gift-card or
    // loyalty-funded portion) is reversed by the paths above, which own it.
    // v5.11.81: less the gift cards' share of a part refund (giftPart), which goes back to them.
    // v5.11.81 (round 1 fix, double refund on split card checks): the operator's per leg picks
    // never add up to more than the card's share, or a part refund sent the gift share back to the
    // gift card AND to the cards (legs 5.00 + 5.00 plus a 10.00 gift card: 15.00 out for 10.00).
    // All of it in refundMoneySplit (split, above).
    const { allocations } = split;

    let legOutcomes = [];
    if (allocations.length) {
      const token = await ensureAuthToken();
      const functionsUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
      const locationId = getActiveLocationSync();
      for (const leg of allocations) {
        // Sequential on purpose: these are money calls against one check, and a
        // burst of parallel refunds is how you discover a processor's rate limit
        // in the worst possible place.
        const verdict = await reverseCardLeg({
          processor: leg.processor,
          legId: leg.id,
          amountMinor: leg.refundMinor,
          locationId,
          checkId: check.ref || check.id,
          refundId,
          staffId: manager?.id || null,
          currency: 'GBP',
          functionsUrl,
          token,
        });
        legOutcomes.push({
          id: leg.id,
          processor: leg.processor,
          amountMinor: leg.refundMinor,
          brand: leg.brand || null,
          last4: leg.last4 || null,
          status: verdict.status,
          ref: verdict.ref || null,
          error: verdict.error || null,
          at: Date.now(),
        });
      }
    }

    const cardStatus = rollUpLegStatus(legOutcomes);

    // ── Write the outcome back onto the refund entry ──────────────────────────
    // Which leg, how much, the processor's reference, and whether it actually
    // worked. A failed reversal is recorded AS failed — never as a completed
    // refund — and stays retryable.
    let persistRefunds = null;
    set(s => ({
      closedChecks: s.closedChecks.map(chk => {
        if (chk.id !== checkId) return chk;
        const updated = (chk.refunds || []).map(r =>
          r.id === refundId ? { ...r, cardStatus, legs: legOutcomes } : r);
        persistRefunds = updated;
        return { ...chk, refunds: updated };
      }),
    }));
    if (persistRefunds) {
      const { ok: persisted, error: persistErr } = await updateClosedCheckRefunds(checkId, persistRefunds, nextStatus);
      // supabase-js RESOLVES with { error } — destructure and log it. A `.then(ok, err)`
      // handler here would be DEAD CODE and a failing write would say nothing at all.
      if (!persisted) console.warn('[refundCheck] outcome persist failed:', persistErr?.message || persistErr);
    }

    // ── Tell the truth ────────────────────────────────────────────────────────
    const cardInMethod = String(check?.method || '').includes('card') || /(^|\+)split$/.test(String(check?.method || ''));   // 'booking+split' too (16 Oct 2026)
    let ok = true;
    let message;
    if (cashPayout) {
      // Deliberately no card reversal — see the gate above.
      message = `Refund of ${money(amount)} handed back in cash`;
    } else if (!legs.length) {
      // Paid by card but nothing to refund against: legacy checks predating the
      // column, or a simulated/no-reader payment. Never claim it was processed.
      ok = !cardInMethod;
      message = cardInMethod
        ? `Refund of ${money(amount)} recorded — issue the card refund manually (no linked card payment found)`
        : `Refund of ${money(amount)} recorded via ${tenderMethod || 'cash'}`;
    } else if (cardStatus === 'none') {
      // 28 Sep 2026: card legs exist but nothing was sent (every leg already fully refunded,
      // or no card amount chosen in the picker). It used to fall through to "returned to the card".
      message = `Refund of ${money(amount)} recorded. Nothing was sent to the card: its payment is already fully refunded, or no card amount was chosen.`;
    } else if (cardStatus === 'failed') {
      ok = false;
      message = `Refund of ${money(amount)} recorded but the card reversal FAILED — no money has been returned. Retry it from the refund history.`;
    } else if (cardStatus === 'partial') {
      ok = false;
      const bad = legOutcomes.filter(l => l.status === 'failed').length;
      message = `Refund of ${money(amount)} recorded but ${bad} of ${legOutcomes.length} cards were NOT reversed. Retry those from the refund history.`;
    } else if (cardStatus === 'accepted') {
      message = `Refund of ${money(amount)} accepted by the card processor — it settles shortly.`;
    } else {
      message = `Refund of ${money(amount)} returned to the card`;
    }
    // v5.11.81: say how much of a part refund goes back on the gift card.
    if (giftPart.totalMinor > 0) message += ` (${money(giftPart.totalMinor / 100)} of it back on the gift card)`;
    // v5.11.81: a FULL refund gives the order's promo codes back (a part refund keeps them used).
    if (nextStatus === 'refunded') {
      releasePromoCodes({ orderIds: promoReleaseOrderIds(check || chkBefore), locationId: chkBefore.locationId || getActiveLocationSync(), reason: `refund: ${reason || 'refund'}` });
    }
    // Order screens (keepPaidTillOrders): a paid till order kept in the queue that is now
    // FULLY refunded leaves it, or it stays on the TV and in Orders Hub as paid. Only once the
    // money is really going back: a failed or partly failed card reversal keeps the order,
    // because the customer may still be waiting for it. A refund that matches no queue entry,
    // or a partial refund, changes nothing here.
    if (cashPayout || !legs.length || (cardStatus !== 'failed' && cardStatus !== 'partial')) {
      const refundedQueueRef = paidQueueRefToClearOnRefund({ queue: get().orderQueue, ref: chkBefore.ref, checkStatus: nextStatus });
      if (refundedQueueRef) get().removeFromQueue(refundedQueueRef);
    }
    get().showToast(message, ok ? 'success' : 'error');
    return { ok, amount, cardStatus, legs: legOutcomes, refundId, message };
  },

  /**
   * Retry the card legs of an ALREADY RECORDED refund whose reversal failed.
   *
   * A failed reversal must never look like a completed refund, and it must never
   * force the operator to record a SECOND refund to get the money out — that
   * would double the bookkeeping for one decision. So the ledger entry stays as
   * it is and only the failed legs are re-attempted.
   *
   * Safe to press twice: the idempotency key is derived from the refund id and
   * the leg id, so a leg that actually succeeded the first time (and whose answer
   * we lost) replays its original outcome instead of moving money again.
   */
  retryRefundReversal: async (checkId, refundId) => {
    const check = get().closedChecks.find(c => c.id === checkId);
    const refund = (check?.refunds || []).find(r => r.id === refundId);
    if (!check || !refund) return { ok: false, message: 'Refund not found' };
    if (isTrainingMode()) return { ok: false, message: 'Training mode — nothing to reverse' };

    const todo = retryableLegs(refund);
    if (!todo.length) return { ok: false, message: 'Nothing to retry on this refund' };

    const token = await ensureAuthToken();
    const functionsUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
    const locationId = getActiveLocationSync();
    const results = new Map();
    for (const leg of todo) {
      const verdict = await reverseCardLeg({
        processor: leg.processor,
        legId: leg.id,
        amountMinor: leg.amountMinor,
        locationId,
        checkId: check.ref || check.id,
        refundId,
        staffId: refund.managerId || null,
        currency: 'GBP',
        functionsUrl,
        token,
      });
      results.set(leg.id, verdict);
    }

    let mergedLegs = [];
    let persistRefunds = null;
    set(s => ({
      closedChecks: s.closedChecks.map(chk => {
        if (chk.id !== checkId) return chk;
        const updated = (chk.refunds || []).map(r => {
          if (r.id !== refundId) return r;
          mergedLegs = (r.legs || []).map(l => {
            const v = results.get(l.id);
            return v ? { ...l, status: v.status, ref: v.ref || l.ref, error: v.error || null, at: Date.now() } : l;
          });
          return { ...r, legs: mergedLegs, cardStatus: rollUpLegStatus(mergedLegs) };
        });
        persistRefunds = updated;
        return { ...chk, refunds: updated };
      }),
    }));
    const cardStatus = rollUpLegStatus(mergedLegs);
    if (persistRefunds) {
      const { ok: persisted, error: persistErr } = await updateClosedCheckRefunds(checkId, persistRefunds, check.status);
      if (!persisted) console.warn('[retryRefundReversal] persist failed:', persistErr?.message || persistErr);
    }
    const ok = cardStatus === 'succeeded' || cardStatus === 'accepted';
    const message = ok
      ? (cardStatus === 'accepted' ? 'Card reversal accepted by the processor' : 'Card reversal completed')
      : 'Card reversal failed again — no money has moved. Refund this card in the processor dashboard.';
    get().showToast(message, ok ? 'success' : 'error');
    return { ok, cardStatus, legs: mergedLegs, message };
  },

  // ── Void log ──────────────────────────────
  voidLog: [],

  // 30 Sep 2026 (Peter, Coffee Boy: "Can't void anything other than table orders"): the KDS now
  // learns about a void. Before this a void only changed the till's own copy; the kitchen ticket
  // stayed exactly as sent and the cook made the food. This flags the voided lines on every
  // pending kitchen ticket that carries them (the ticket keeps the line's uid, createKdsTickets),
  // in memory and on kds_tickets, and prints a "** VOID **" docket to each production centre
  // that had them. Tables and walk ins both come through here.
  //   label   the ticket's table_label (a table label, or the walk in label sendToKitchen used)
  //   lines   the order lines being voided (their uids are matched)
  voidKitchenLines: ({ label, lines, reason, manager }) => {
    const uids = lineUids(lines);
    if (!uids.size) return;
    const centres = new Map();   // centreId -> voided ticket items (for the docket)
    const noteCentre = (centreId, items) => {
      if (!centreId) return;
      const have = centres.get(centreId) || [];
      centres.set(centreId, [...have, ...items.filter(i => uids.has(i.uid))]);
    };
    // The till's own copy first (also what a KDS in the same browser reads).
    set(s => ({
      kdsTickets: (s.kdsTickets || []).map(t => {
        if (!ticketHasLines(t.items, uids)) return t;
        const r = voidTicketItems(t.items, uids);
        if (!r.changed) return t;
        noteCentre(t.centreId, t.items);
        return { ...t, items: r.items };
      }),
    }));
    const printDockets = () => {
      const printConfig = (() => {
        try {
          const stored = get().printRouting;
          if (stored?.centres?.length) return stored;
          return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
        } catch { return { centres: [], routing: {} }; }
      })();
      centres.forEach((items, centreId) => {
        if (!items.length) return;
        const centre = printConfig.centres?.find(c => c.id === centreId);
        get().routePrintJob({
          centreId,
          printerName: centre?.printer?.name || centre?.name || 'Kitchen',
          tableLabel: label || '',
          server: manager?.name || get().staff?.name || '',
          covers: 0, course: 0,
          items: items.map(i => ({ qty: i.qty, name: i.name, mods: [] })),
          type: 'kitchen',
          itemLabel: `** VOID ** ${reason || ''}`.trim(),
        });
      });
    };
    // TRAINING MODE: no real kds_tickets write and no docket.
    if (isTrainingMode() || !supabase) return;
    (async () => {
      try {
        const locId = getActiveLocationSync() || await getLocationId();
        if (!locId) { printDockets(); return; }
        // Matched by the lines' uids, not the label: a walk in label ("takeaway") is shared by
        // every unnamed takeaway of the day. Pending tickets at a venue are a few dozen at most.
        const { data: tickets } = await supabase
          .from('kds_tickets')
          .select('id, centre_id, items')
          .eq('location_id', locId)
          .in('status', ['pending', 'held'])
          .order('sent_at', { ascending: false })
          .limit(200);
        for (const t of tickets || []) {
          if (!ticketHasLines(t.items, uids)) continue;
          const r = voidTicketItems(t.items, uids);
          if (!r.changed) continue;
          if (!centres.has(t.centre_id)) noteCentre(t.centre_id, t.items);
          // Fix round 2 (the zero row blocker): counted, and kept while this till is not linked.
          const w = await mustChangeRow({
            table: 'kds_tickets', type: 'update', payload: { items: r.items },
            match: { id: t.id }, kind: 'kds_void', label: `Void on kitchen ticket ${label || ''}`.trim(),
          });
          if (w.outcome === 'error') console.warn('[voidKitchenLines] kds_tickets update failed', w.error?.message || w.error);
        }
      } catch (e) { console.warn('[voidKitchenLines] failed:', e?.message || e); }
      printDockets();
    })();
  },

  // The activity feed row for a void (Back Office bell + panel). Fire and forget.
  _logVoidActivity: ({ label, lines, reason, manager, ref }) => {
    try {
      const locId = getActiveLocationSync();
      if (!locId) return;
      logActivity(locId, {
        kind: 'order', severity: 'info',
        title: `Void: ${label}`,
        body: [voidLinesText(lines), reason].filter(Boolean).join(' · '),
        refType: 'order', refId: ref || null, actorName: manager?.name || null,
      }).catch(() => {});
    } catch { /* the feed is a log, never a blocker */ }
  },

  // v4.6.11 / v5.5.189: a voided line is not being consumed, so its daily count (and its
  // modifier sub items) go back. One helper for every void path (till line, till check, Orders
  // screen); decrementDailyCount itself ignores an item with no count set, so a kiosk or online
  // line that was never counted is a no op here.
  _restoreDailyCounts: (lines) => {
    (Array.isArray(lines) ? lines : []).forEach(i => {
      if (!i?.itemId || i.voided) return;
      get().decrementDailyCount(i.itemId, -(i.qty || 1));
      (i.mods || []).forEach(mod => {
        if (mod.itemId) get().decrementDailyCount(mod.itemId, -((mod.qty || 1) * (i.qty || 1)));
      });
    });
  },

  // A void of one line. tableId null = the walk in order (takeaway, collection, delivery, drive
  // thru, dine in without a table). Same modal, same log, same kitchen notice as a table.
  voidItem: (tableId, itemUid, { manager, reason }) => {
    const { tables, showToast } = get();
    if (!tableId) {
      const order = get().walkInOrder;
      const item = order?.items?.find(i => i.uid === itemUid);
      if (!item || item.voided) return;
      // A HubRise order opened for payment is a display copy of the channel's order (its lines
      // carry hrpay uids the queue row does not have): a line void here would show one total and
      // charge another. The channel is told from the Orders screen instead.
      if (order?._channelRef) { showToast('This is a delivery app order. Reject it on the Orders screen.', 'error'); return; }
      // 5.12.123: a line of a Combo voids the whole Combo, never a pick on its own (voidGroup).
      const { lines, gone, name } = voidGroup(order.items, item);
      get()._restoreDailyCounts(lines);
      const label = orderVoidLabel({ orderType: get().orderType, customer: get().customer, ref: order.ref });
      const markVoided = (items) => (items || []).map(i => gone.has(i.uid) ? { ...i, status: 'voided', voided: true } : i);
      set(s => {
        const items = markVoided(s.walkInOrder?.items);
        const subtotal = items.filter(i => !i.voided).reduce((sum, i) => sum + i.price * i.qty, 0);
        return {
          walkInOrder: { ...s.walkInOrder, items, subtotal, total: subtotal },
          // The queue copy (Orders screen, other tills) shows the line struck through too.
          orderQueue: order.ref ? s.orderQueue.map(o => o.ref === order.ref
            ? { ...o, items: markVoided(o.items), total: markVoided(o.items).filter(i => !i.voided).reduce((sum, i) => sum + i.price * i.qty, 0) }
            : o) : s.orderQueue,
          voidLog: [voidLogEntry({ type: 'item', label, items: lines, reason, manager, ref: order.ref }), ...s.voidLog],
        };
      });
      get().voidKitchenLines({ label, lines, reason, manager });
      get()._logVoidActivity({ label, lines, reason, manager, ref: order.ref });
      showToast(`${name} voided. ${reason}`, 'warning');
      return;
    }
    const table = tables.find(t => t.id === tableId);
    const item  = table?.session?.items?.find(i => i.uid === itemUid);
    if (!item) return;
    // 5.12.123: a line of a Combo voids the whole Combo (its own line and every pick still live).
    const { lines, gone, name } = voidGroup(table.session.items, item);
    if (!lines.length) return;

    get()._restoreDailyCounts(lines);

    // Mark item as voided (keep visible with strikethrough)
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        const items = t.session.items.map(i => gone.has(i.uid) ? { ...i, status:'voided', voided:true } : i);
        const subtotal = items.filter(i=>!i.voided).reduce((s,i)=>s+i.price*i.qty,0);
        return { ...t, session:{ ...t.session, items, subtotal, total:subtotal*1.125 } };
      }),
      voidLog: [voidLogEntry({ type: 'item', tableId, label: table.label, items: lines, reason, manager }), ...s.voidLog],
    }));
    // 30 Sep 2026: the kitchen learns about it (it never did before).
    get().voidKitchenLines({ label: table.label, lines, reason, manager });
    get()._logVoidActivity({ label: table.label, lines, reason, manager, ref: null });
    showToast(`${name} voided. ${reason}`, 'warning');
  },

  // A void of the whole order. tableId null = the walk in order: same records as a table void
  // (void log, closed_checks tombstone flagged voided with no money on it, kitchen notice,
  // activity feed) and the queue row goes, so no Orders screen keeps serving it.
  voidCheck: (tableId, { manager, reason }) => {
    const { tables, showToast } = get();
    if (!tableId) {
      const order = get().walkInOrder;
      const lines = voidableLines(order?.items);
      if (!lines.length) return;
      // A HubRise order opened for payment is a channel's order: it is rejected from the
      // Orders screen (the channel is told), never voided here.
      if (order._channelRef) { showToast('This is a delivery app order. Reject it on the Orders screen.', 'error'); return; }
      const { orderType, customer, staff } = get();
      get()._restoreDailyCounts(lines);
      const label = orderVoidLabel({ orderType, customer, ref: order.ref });
      const tomb = buildVoidTombstone({
        order, orderType, customer, staff, manager, reason,
        locationId: getActiveLocationSync() || null, source: 'pos',
      });
      set(s => ({
        voidLog: [voidLogEntry({ type: 'check', label, items: lines, reason, manager, ref: order.ref }), ...s.voidLog],
        closedChecks: capClosedChecks([tomb, ...(s.closedChecks || [])]),
        deliveryQuote: null,
      }));
      try { insertClosedCheck(tomb); } catch (e) { console.warn('[voidCheck] tombstone not written:', e?.message || e); }
      // Only the lines the kitchen has: an unsent line was never on a ticket.
      get().voidKitchenLines({ label, lines: lines.filter(i => i.status === 'sent'), reason, manager });
      get()._logVoidActivity({ label, lines, reason, manager, ref: order.ref });
      if (order.ref) get().removeFromQueue(order.ref);   // local + DB delete, like a HubRise reject
      get().clearWalkIn();
      showToast(`${label} voided by ${manager.name}. ${reason}`, 'error');
      return;
    }
    const table  = tables.find(t => t.id === tableId);
    const session = table?.session;
    if (!session) return;

    get()._restoreDailyCounts(session.items);

    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        return { ...t, status:'available', session:null };
      }),
      voidLog: [voidLogEntry({ type: 'check', tableId, label: table.label, items: session.items, reason, manager }), ...s.voidLog],
      activeTableId: s.activeTableId === tableId ? null : s.activeTableId,
    }));
    // v5.9.72 TOMBSTONE (Leeds, 26 Sep 2026: "this order is being voided but still coming back").
    // A void left no trace, so any other device holding the same table (a KDS that booted with
    // it) saw the row vanish and put it back (SessionReconciler self heal). A payment close
    // writes a closed check that every device treats as the occupation's tombstone
    // (sync/sessionClosure.js, matched on seatedAt); a void now writes the same, flagged voided
    // with nothing on it, so the table stays closed everywhere and no report counts money.
    // 30 Sep 2026: status 'voided', not 'void'. Every report (Exceptions, Z, Shifts, Servers)
    // looks for 'voided', so the 'void' tombstones never showed as voids anywhere. Old rows are
    // read as 'voided' too (lib/voidRules.js normaliseCheckStatus, applied in db.js).
    try {
      const record = get().buildCloseRecord(session, table, { method: 'void' }) || {};
      const tomb = {
        ...record,
        id: `void-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        voided: true, status: 'voided', method: 'void',
        // v5.9.81: the occupation key; openedAt when there is no seatedAt (a QR floor session), so
        // the void closes it on every device (lib/rowWriteFence.js checkClosesOccupation).
        seatedAt: voidOccupationKey(session),
        // v5.11.77: tombstoneLine keeps sent (status was 'sent') so the database never books
        // waste for a line voided before it reached the kitchen (a course 0 drink is fired at add)
        items: (session.items || []).map(tombstoneLine),
        discounts: [], subtotal: 0, service: 0, tip: 0, total: 0, taxAmount: 0, tenders: [],
        voidReason: reason || null, voidedBy: manager?.name || null,
      };
      set(s => ({ closedChecks: [tomb, ...(s.closedChecks || [])] }));
      insertClosedCheck(tomb);
    } catch (e) { console.warn('[voidCheck] tombstone not written:', e?.message || e); }
    // 30 Sep 2026: the kitchen learns about it (it never did before).
    const sentLines = (session.items || []).filter(i => !i.voided && i.status === 'sent');
    get().voidKitchenLines({ label: table.label, lines: sentLines, reason, manager });
    get()._logVoidActivity({ label: table.label, lines: session.items, reason, manager, ref: null });
    showToast(`Check voided by ${manager.name}. ${reason}`, 'error');
  },

  // 30 Sep 2026: a void from the Orders screen (kiosk, online, QR, a till order in the queue).
  // Same modal and reasons as the till, same records (void log, tombstone, kitchen notice,
  // activity feed). The row is marked cancelled first (the customer's order tracker polls it
  // and reads a missing row as "keep the last state", so a plain delete left "Being prepared"
  // on their phone for good), then removed like a HubRise reject once the tracker has had time
  // to see it, so every Orders screen stops serving it. Money already taken (a prepaid kiosk or
  // online order) is NOT touched here: that sale stays booked and is refunded from Back Office,
  // Transactions, the same as any other refund. The toast says so.
  voidQueueOrder: (ref, { manager, reason, _upAsked = false }) => {
    const o = (get().orderQueue || []).find(x => x.ref === ref);
    if (!o) return null;
    // Round 3 (review): a training POS never voids a real delivery app order (HubRise too).
    if (isDeliveryAppSource(o.source) && isTrainingMode()) { get().showToast?.(TRAINING_DELIVERY_WORDS, 'info', 5000); return null; }
    // Round 3 (guide 10): an UrbanPiper order is asked about first. When the platform will not take
    // the cancel (it answers `blocked`, the sentence is shown by the blocked handler), the order
    // STAYS here: it is still live on the app. Any other answer, or no answer, voids it as before.
    if (isUrbanpiperOrder(o) && !_upAsked) {
      const action = o.status === 'received' ? 'reject' : 'cancel';
      const goOn = () => get().voidQueueOrder(ref, { manager, reason, _upAsked: true });
      Promise.resolve(pushOrderStatus(o, action, { locationId: getActiveLocationSync(), reason: `Voided: ${reason}` }))
        .then((r) => { if (voidMayGoOn(r)) goOn(); }, goOn);   // Round 4: already finished on the app: void here too
      return null;
    }
    const lines = voidableLines(o.items);
    get()._restoreDailyCounts(lines);
    const label = orderVoidLabel({ orderType: o.type, customer: o.customer, ref: o.ref });
    const tomb = buildVoidTombstone({
      order: o, orderType: o.type, customer: o.customer, staff: get().staff, manager, reason,
      locationId: getActiveLocationSync() || null, source: o.source || 'pos',
    });
    set(s => ({
      voidLog: [voidLogEntry({ type: 'check', label, items: lines, reason, manager, ref: o.ref }), ...s.voidLog],
      closedChecks: capClosedChecks([tomb, ...(s.closedChecks || [])]),
    }));
    try { insertClosedCheck(tomb); } catch (e) { console.warn('[voidQueueOrder] tombstone not written:', e?.message || e); }
    get().voidKitchenLines({ label, lines, reason, manager });
    get()._logVoidActivity({ label, lines, reason, manager, ref: o.ref });
    if (isDeliveryAppSource(o.source)) {
      // 'reject' is a refusal before acceptance; an order the venue already accepted is
      // cancelled (hubrise-map.ts maps both), or the channel treats it as a late refusal.
      const action = o.status === 'received' ? 'reject' : 'cancel';
      if (!_upAsked) pushOrderStatus(o, action, { locationId: getActiveLocationSync(), reason: `Voided: ${reason}` }).catch(() => {});
    }
    get().updateQueueStatus(o.ref, 'cancelled');   // hidden on every Orders screen (DONE_STATUSES)
    if (supabase && !isTrainingMode()) {
      const locId = getActiveLocationSync();
      if (locId) {
        mustChangeRow({ table: 'order_queue', type: 'update', payload: { status: 'cancelled' }, match: { ref: o.ref, location_id: locId }, kind: 'queue_status', label: `Order ${o.ref} voided` })
          .catch(e => console.warn('[voidQueueOrder] status write:', e?.message || e));
      }
    }
    // The tracker polls every 5 s; the row goes once it has had time to read the cancel.
    setTimeout(() => get().removeFromQueue(o.ref), VOID_QUEUE_ROW_LINGER_MS);
    // The same order may be open on this till (Orders screen, Open): the walk in slot goes
    // too, or Pay would book a sale for an order that is already voided.
    if (get().walkInOrder?.ref === o.ref) get().clearWalkIn();
    const paid = !!(o.paid || o.customer?.paid || ['online', 'kiosk'].includes(o.source));
    // v5.11.81: an order placed with a promo code and voided before it was paid (a catering pay
    // later order) gives its code back; it was used up at placing and burnt with no sale. A paid
    // order's code goes back when the sale is fully refunded (refundCheck).
    if (!paid && o.customer?.promo_code) {
      releasePromoCodes({ orderIds: o.customer.check_id ? [String(o.customer.check_id)] : [], orderRef: o.ref, locationId: getActiveLocationSync(), reason: `void: ${reason || 'voided'}` });
    }
    get().showToast(paid
      ? `${label} voided. It was already paid: refund it in Back Office, Transactions.`
      : `${label} voided by ${manager.name}. ${reason}`, 'error');
    return tomb;
  },

  // ── Discounts ──────────────────────────────
  // Check-level discounts stored on the session.
  // v5.10.0: every add* scrubs the approving manager to { id, name, role } (lib/discountApprover.js).
  // The session is published to active_sessions and closed into closed_checks, so a staff record
  // here put the manager's PIN on both.
  addCheckDiscount: (tableId, discount) => {
    discount = scrubDiscount(discount);
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        const discounts = [...(t.session.discounts||[]), discount];
        return { ...t, session:{ ...t.session, discounts } };
      }),
    }));
  },

  removeCheckDiscount: (tableId, discountId) => {
    set(s => ({
      tables: s.tables.map(t => {
        if (t.id !== tableId || !t.session) return t;
        const discounts = (t.session.discounts||[]).filter(d => d.id !== discountId);
        return { ...t, session:{ ...t.session, discounts } };
      }),
    }));
  },

  addWalkInDiscount: (discount) => set(s => ({
    walkInOrder: { ...s.walkInOrder, discounts:[...(s.walkInOrder?.discounts||[]), scrubDiscount(discount)] },
  })),

  removeWalkInDiscount: (discountId) => set(s => ({
    walkInOrder: { ...s.walkInOrder, discounts:(s.walkInOrder?.discounts||[]).filter(d=>d.id!==discountId) },
  })),

  // Item-level discount
  addItemDiscount: (tableId, itemUid, discount) => {
    discount = scrubDiscount(discount);
    // v5.11.118: a gift card sold at the till is never discounted (giftCardLine.isNoDiscountLine).
    const target = (tableId
      ? (get().tables.find(t => t.id === tableId)?.session?.items || [])
      : (get().walkInOrder?.items || [])).find(i => i.uid === itemUid);
    if (target && isNoDiscountLine(target)) return;
    // 5.12.123: a discount on any line of a Combo is a discount on the Combo (lib/combo.js comboDiscount).
    const put = (items) => (isComboLine(target) ? comboDiscount(items, target, discount) : (items || []).map(i => i.uid===itemUid ? {...i, discount} : i));
    if (tableId) {
      set(s => ({ tables:s.tables.map(t => {
        if (t.id!==tableId||!t.session) return t;
        const items = put(t.session.items);
        const subtotal = items.filter(i=>!i.voided).reduce((s,i)=>s+(i.discount?i.price*(1-i.discount.value/100)*i.qty:i.price*i.qty),0);
        return {...t, session:{...t.session, items, subtotal, total:subtotal*1.125}};
      })}));
    } else {
      set(s => ({ walkInOrder:{ ...s.walkInOrder, items:put(s.walkInOrder?.items) } }));
    }
  },

  removeItemDiscount: (tableId, itemUid) => {
    // 5.12.123: off any line of a Combo is off the whole Combo.
    const clear = (items) => { const off = new Set(comboUids(items, itemUid)); if (!off.size) off.add(itemUid); return (items || []).map(i => off.has(i.uid) ? { ...i, discount: null } : i); };
    if (tableId) {
      set(s => ({ tables:s.tables.map(t => {
        if(t.id!==tableId||!t.session) return t;
        const items=clear(t.session.items);
        return {...t,session:{...t.session,items}};
      })}));
    } else {
      set(s=>({walkInOrder:{...s.walkInOrder,items:clear(s.walkInOrder?.items)}}));
    }
  },

  // ── KDS ───────────────────────────────────
  kdsTickets: isMock ? INITIAL_KDS : [],
  bumpTicket: id => {
    set(s => ({ kdsTickets: s.kdsTickets.filter(t => t.id !== id) }));
    import('../lib/db.js').then(({ bumpKDSTicket }) => bumpKDSTicket(id));
  },

  // ── Print job routing ─────────────────────────────────────────────────────
  // Dispatches a kitchen/bar/pass ticket to the printer assigned to the centre.
  // Retries 3x with exponential backoff on transient failures.
  // When fully offline (navigator.onLine === false AND no native bridge), the
  // job is persisted to Supabase print_jobs as 'pending' via _submitJob → the
  // existing OfflineQueue + Node agent pick it up when connectivity returns.
  printJobs: [],
  routePrintJob: async (job) => {
    // TRAINING MODE: no real kitchen tickets / fire markers / transfer dockets — and
    // no print_jobs row. Suppresses physical prints so the kitchen isn't confused.
    if (isTrainingMode()) return;
    // job shape: { centreId, printerName, tableLabel, items, type, server, covers, course }
    //
    // v4.3.0 — DURABLE-FIRST dispatch.
    // printService._submitJob inserts a print_jobs row before attempting any
    // dispatch. That row is the durable source of truth. This function just
    // does ONE immediate attempt; the master-side PrintRetrier handles retries.
    const jobId = `pj-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    const basePrintJob = { ...job, id: jobId, sentAt: Date.now() };

    // Look up the printer configured for this centre
    const routingConfig = (() => {
      try {
        const stored = useStore.getState().printRouting;
        if (stored?.centres?.length) return stored;
        return JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres: [], routing: {} };
      } catch { return { centres: [], routing: {} }; }
    })();

    const centre = routingConfig.centres?.find(c => c.id === job.centreId);
    const printerId = centre?.printer?.id || null;

    // No printer mapped → still creates KDS ticket, warns staff
    // v5.11.52 (the quiet till): not when the caller marks the centre as a kitchen screen with
    // no printer by choice (job.kdsOnly, set only by routeKioskOrderPrints, from the saved
    // routing). Until v5.11.52 the "routed" toast replaced this warning the moment it was
    // raised; with that toast gone it would have shown on every QR, online and kiosk order at a
    // venue that runs screens only. The 'no-printer' marker is kept; only the words are left off.
    if (!printerId) {
      set(s => ({ printJobs: [{ ...basePrintJob, status: 'no-printer' }, ...s.printJobs.slice(0, 49)] }));
      if (!job.kdsOnly) get().showToast(`No printer mapped for ${centre?.name || job.centreId} — ticket shown on KDS only`, 'warn');
      return;
    }

    // v4.6.8: Fire-marker jobs take a dedicated idempotency key and a different
    // ticket builder — otherwise treated identically by the rest of this function
    // (status tracking, retries, health updates, error handling all reuse the same path).
    const isFireMarker = job.type === 'fire-marker';
    // v4.6.28: transfer-notice — kitchen alert fired when a table moves/combines.
    const isTransferNotice = job.type === 'transfer-notice';
    const idempotencyKey = isFireMarker
      ? `fire-${job.tableLabel || 'walkin'}-${job.centreId}-${job.course || 0}-${basePrintJob.sentAt}`
      : isTransferNotice
        ? `transfer-${job.fromTable || '?'}-${job.tableLabel || '?'}-${job.centreId}-${basePrintJob.sentAt}`
        : `kitchen-${job.tableLabel || 'walkin'}-${job.centreId}-${job.course || 0}-${basePrintJob.sentAt}`;

    // Local UI job marker — reflects Supabase-side state via realtime subs
    set(s => ({ printJobs: [{ ...basePrintJob, status: 'sending', printerId, attempts: 0 }, ...s.printJobs.slice(0, 49)] }));

    try {
      // v4.6.7: strip allergen mod lines from printed docket unless the centre
      // has opted in via printAllergens=true. KDS still shows the full mods list
      // (see createKdsTickets) so kitchen staff retain the safety info on-screen.
      // Allergen lines are stamped with a leading '⚠' in createKdsTickets; filter on that.
      const printItems = centre?.printAllergens
        ? (job.items || [])
        : (job.items || []).map(it => ({
            ...it,
            mods: Array.isArray(it.mods) ? it.mods.filter(m => {
              const text = typeof m === 'string' ? m : (m?.label || '');
              return !text.startsWith('⚠');
            }) : it.mods,
          }));

      // Coffee-shop "sticker" mode: when this centre is set to split each item onto its own
      // ticket, dispatch one kitchen ticket per item UNIT (qty-expanded), each labelled
      // "ITEM X OF Y" with a unique idempotency key. Skips the single combined ticket below.
      // 30 Sep 2026: a labelled notice (the "** VOID **" docket) never splits. Split stickers
      // ignore itemLabel and read "ITEM 1 OF 2", so a sticker centre made the voided lattes again.
      if (!isFireMarker && !isTransferNotice && centre?.splitPerItem && !job.itemLabel) {
        // 18 Nov 2026 (Peter, from a Day Break label): each sticker is built by buildItemStickerDoc
        // (the channel and order type, "2 of 3", the customer's name big, the item, the time, date
        // and order number) and "2 of 3" counts across the WHOLE order: the caller passes
        // job.stickerRun ({ offset, total } from lib/itemSticker.js stickerRuns), so two centres'
        // stickers still gather one order. A job with no run counts its own units, as before.
        const units = [];
        printItems.filter(it => !it?.noKitchen).forEach(it => { const q = Math.max(1, Math.round(it.qty || 1)); for (let n = 0; n < q; n++) units.push({ ...it, qty: 1 }); });
        const run = job.stickerRun && Number(job.stickerRun.total) >= units.length ? job.stickerRun : { offset: 0, total: units.length };
        const total = Math.max(1, Number(run.total) || units.length || 1);
        const offset = Math.max(0, Number(run.offset) || 0);
        let allOk = true; let lastJobId = null;
        for (let i = 0; i < units.length; i++) {
          const r = await printService.printItemSticker({
            meta: job.meta || null, table: job.tableLabel || '', centreName: centre?.name || job.printerName || 'Kitchen',
            item: units[i], index: offset + i + 1, total, sentAt: basePrintJob.sentAt, delivery: job.delivery || null,
            allergy: job.meta?.allergy || null,   // 5.12.283
            reprint: !!job.reprint, newCustomer: job.newCustomer === true,
          }, printerId, { idempotencyKey: `${idempotencyKey}-i${i}` });
          if (!r?.ok) allOk = false; else lastJobId = r.jobId;
        }
        set(s => ({ printJobs: s.printJobs.map(pj => pj.id === jobId ? { ...pj, status: allOk ? 'printed' : 'retry-pending', supabaseJobId: lastJobId, splitCount: total } : pj) }));
        if (allOk) printService.recordPrinterHealth(printerId, 'online');
        return;
      }

      const result = isFireMarker
        ? await printService.printFireCourseTicket({
            table: job.tableLabel || '',
            courseNum: job.course,
            centreName: centre?.name || job.printerName || 'Kitchen',
            sentAt: basePrintJob.sentAt,
          }, printerId, { idempotencyKey })
        : isTransferNotice
        ? await printService.printTransferNoticeTicket({
            fromTable: job.fromTable || '',
            toTable:   job.tableLabel || '',
            centreName: centre?.name || job.printerName || 'Kitchen',
            items: printItems,
            server: job.server,
            sentAt: basePrintJob.sentAt,
          }, printerId, { idempotencyKey })
        : await printService.printKitchenTicket({
            table: job.tableLabel || '',
            server: job.server || '',
            covers: job.covers || 0,
            course: job.course || null,
            centreName: centre?.name || job.printerName || 'Kitchen',
            items: printItems,
            sentAt: basePrintJob.sentAt,
            delivery: job.delivery || null,   // HubRise/delivery context block (null for all other tickets)
            reprint: !!job.reprint,           // v5.7.72: duplicate docket — banner, never a new order
            itemLabel: job.itemLabel || undefined,   // 30 Sep 2026: "** VOID **" on a void docket
            newCustomer: job.newCustomer === true,   // 5 Nov 2026: "** NEW CUSTOMER **" (Order details pop up)
            allergy: job.meta?.allergy || null,      // 5.12.283: "ALLERGY: ..." selected on the POS
          }, printerId, { idempotencyKey });

      // Any outcome here is "first attempt done". PrintRetrier handles persistent retries.
      if (result?.ok) {
        set(s => ({
          printJobs: s.printJobs.map(pj =>
            pj.id === jobId ? { ...pj, status: result.transport === 'queued' ? 'queued' : 'printed', transport: result.transport, supabaseJobId: result.jobId } : pj
          ),
        }));
        if (result.transport !== 'queued') printService.recordPrinterHealth(printerId, 'online');
      } else {
        // Native bridge failed — durable row is in place, PrintRetrier will pick it up.
        // Update local UI to show pending retry instead of hard failure.
        set(s => ({
          printJobs: s.printJobs.map(pj =>
            pj.id === jobId ? { ...pj, status: 'retry-pending', error: result.error, supabaseJobId: result.jobId, attempts: 1 } : pj
          ),
        }));
        // Don't toast yet — retrier may still succeed. Only toast on permanent failure (handled elsewhere).
      }
    } catch (err) {
      // Shouldn't normally happen — _submitJob catches its own errors
      set(s => ({
        printJobs: s.printJobs.map(pj =>
          pj.id === jobId ? { ...pj, status: 'failed', error: err.message } : pj
        ),
      }));
      printService.recordPrinterHealth(printerId, 'offline', err.message);
      get().showToast(`Print failed: ${err.message}. Check the status drawer.`, 'error');
    }
  },

  // v5.5.57: route kiosk-originated orders through production centres.
  // Buckets items by centre using the same routing config the POS uses,
  // creates per-centre kds_tickets, and calls routePrintJob per centre.
  // Idempotent via a conditional UPDATE on kitchen_routed_at — only the
  // first claimer (typically master POS) does the work.
  // v5.8.18: opts.force re-sends an order that was already routed (ticket lost,
  // printer offline). Skips the once-only memo and the DB claim gate; the claim
  // UPDATE still runs so a never-routed row gets stamped.
  routeKioskOrderPrints: async (order, opts = {}) => {
    if (!order?.ref || !Array.isArray(order.items) || !order.items.length) return;
    if (!supabase) return;
    // Round 2 (UrbanPiper scheduled orders): an order for later goes to the kitchen at its time
    // minus the prep minutes, not on arrival. It rides the existing pre order rule below (sentAt in
    // the future arms one timer and claims nothing), for the live route, the catch up scan and a
    // person's Accept alike. A forced re-send still goes now.
    if (!opts?.force && isDeliveryAppSource(order.source)) {
      const fireAt = scheduledFireAt(order, getUrbanpiperDefaultPrep(getActiveLocationSync()));
      if (fireAt != null && fireAt > (Number(order.sentAt) || 0)) order = { ...order, sentAt: fireAt };
    }
    // v5.5.131: surface routing PROBLEMS as on-screen toasts on the master
    // device — DevTools isn't accessible on Sunmi/Android-APK installs.
    // v5.11.52 (the quiet till): problems only. An order that is routed with nothing wrong
    // shows NOTHING on the till. Peter, 12 Oct 2026: "we dont want it to show on the POS a
    // routing message, whats the point, it just needs to do it".
    const showToast = useStore.getState().showToast;
    // NB: a `const srcLabel` is declared later INSIDE the try block (SRC_LABEL[...]). Nothing
    // above that line may use the name. v5.5.861 did, in a toast, which threw a silent
    // ReferenceError (temporal dead zone) AFTER the kitchen_routed_at claim but BEFORE the
    // KDS/print writes, so channel orders were claimed and never printed (fixed v5.5.867 with a
    // second const, srcUpper, which went with its "Routing" toast in v5.11.52).
    console.log('[routeKioskOrderPrints] ENTRY', order.ref, 'source:', order.source,
      'items:', order.items.map(i => ({
        id: i.id || i.itemId, name: i.name, cat: i.cat, cats: i.cats,
        parentId: i.parentId || i.parent_id,
      })));
    try {
      // v5.5.126: scheduled-order deferral. order_queue.sent_at is the
      // kitchen-fire moment (collection_time − online_collection_lead_min).
      // For ASAP orders sent_at ≈ now and we route immediately. For a
      // scheduled order whose sent_at is in the future we set a timer to
      // re-call ourselves at that moment. We DON'T claim the row yet —
      // claiming gates against duplicate routing once the timer fires;
      // claiming early would block other devices from picking it up if
      // this device disconnects before the timer pops.
      const sentAtMs = order.sentAt || Date.now();
      const waitMs = sentAtMs - Date.now();
      // v5.8.20: a FORCED re-send (Orders Hub 'Send to kitchen again') must route
      // NOW. Before this it re-armed the timer for tomorrow and returned, so the
      // button did nothing on any advance order.
      if (waitMs > 60_000 && !opts?.force) {
        // Cap at 24h so a scheduled-for-tomorrow order doesn't keep a
        // setTimeout pinned forever. Master-boot backfill picks it up
        // closer to the time. setTimeout's max safe delay is ~24.8 days.
        const cappedWait = Math.min(waitMs, 24 * 60 * 60_000);
        console.log('[routeKioskOrderPrints] deferring', order.ref,
          'until', new Date(sentAtMs).toISOString(),
          `(in ${Math.round(cappedWait/60000)} min)`);
        // 12 Oct 2026: opts ride along, so the ticket still says what triggered it when the timer fires.
        setTimeout(() => useStore.getState().routeKioskOrderPrints?.(order, opts), cappedWait);
        return;
      }
      // STALENESS BACKSTOP — universal guard for every routing path (catering release, master
      // backfill, late realtime event). A device offline for a long time can find a backlog of
      // overdue orders; never auto-dump them into the live kitchen. If the fire moment passed more
      // than STALE_ORDER_FLOOR_MS ago, skip routing WITHOUT claiming the row — it keeps
      // kitchen_routed_at NULL and stays in the Orders Hub for staff to release manually. Nothing
      // is lost. (order.sentAt defaults to now() for ASAP rows with no sent_at, so they're never
      // mistaken for stale.)
      if (!order.manualRelease && !opts?.force && Date.now() - sentAtMs > STALE_ORDER_FLOOR_MS) {
        console.warn('[routeKioskOrderPrints] HELD stale order', order.ref, 'fire moment',
          new Date(sentAtMs).toISOString(), `(${Math.round((Date.now() - sentAtMs) / 60000)} min ago)`);
        const lastToast = useStore._staleHeldToastAt || 0;
        if (Date.now() - lastToast > 60_000) {
          useStore._staleHeldToastAt = Date.now();
          showToast?.('Some overdue orders were held — release them manually in Orders', 'info', 6000);
        }
        return;
      }
      // v5.5.138/143: atomic claim with graceful fallback when the
      // kitchen_routed_at column is missing on the venue's DB (migration
      // v5.5.57 not applied). When the column exists, IS NULL → NOW gives
      // us cross-device dedup. When missing, in-memory _routedRefs Set
      // gives best-effort same-device dedup so the same realtime event
      // doesn't produce duplicate KDS tickets if it fires twice locally.
      const COL_MISSING = (err) => err?.message?.includes('kitchen_routed_at')
        && err?.message?.includes('schema cache');
      // v5.5.860: DURABLE per-device dedup. The in-memory _routedRefs fallback dies on
      // every page refresh — live repro tonight: a claim error on one device left
      // kitchen_routed_at NULL, so EVERY Back-Office refresh re-ran the master backfill
      // and printed the same channel order again. This device never re-prints a ref it
      // already dispatched, claim or no claim (localStorage, bounded, offline-cache
      // category — cross-device dedup is still the DB claim).
      const ROUTED_LS = 'rpos-routed-refs';
      const routedBefore = (ref) => { try { return JSON.parse(localStorage.getItem(ROUTED_LS) || '[]').includes(ref); } catch { return false; } };
      const markRouted = (ref) => { try { const a = JSON.parse(localStorage.getItem(ROUTED_LS) || '[]'); if (!a.includes(ref)) { a.push(ref); while (a.length > 300) a.shift(); localStorage.setItem(ROUTED_LS, JSON.stringify(a)); } } catch {} };
      // 12 Oct 2026: force rides in opts (Orders, "Send to kitchen again"). This line read it off
      // the order, where it never is, so the button did nothing on the till that had first
      // routed the order, which at a one till venue is the only till.
      if (!opts?.force && routedBefore(order.ref)) {
        console.log('[routeKioskOrderPrints] already printed on this device — skipping', order.ref);
        return;
      }
      // v5.5.279: CRITICAL — add location_id guard. `ref` is a short sequential
      // number (#1042) that WILL collide across locations; without this guard,
      // routing at Location A could claim Location B's order_queue row.
      const locId = getActiveLocationSync() || await getLocationId();
      const r = await supabase
        .from('order_queue')
        .update({ kitchen_routed_at: new Date().toISOString() })
        .eq('ref', order.ref)
        .eq('location_id', locId)
        .is('kitchen_routed_at', null)
        // 18 Sep 2026: a cancel (an ezCater order cancelled on ezCater), or staff marking the
        // order collected, that lands between the release's read and this claim must not reach
        // the kitchen: the same statuses the release read excludes (NOT_RELEASABLE_STATUSES_PG).
        // A row with no status still claims, as before. A forced re-send (Orders Hub) goes on
        // without the claim, exactly as before.
        .or(`status.is.null,status.not.in.${NOT_RELEASABLE_STATUSES_PG}`)
        // v5.8.63: `type` comes back with the claim so the order type rule works even when
        // a caller passed no type. Free, and it covers any future caller too.
        .select('ref, type');
      if (r.error && COL_MISSING(r.error)) {
        console.warn('[routeKioskOrderPrints] kitchen_routed_at column missing — proceeding without idempotency claim. Run: alter table order_queue add column kitchen_routed_at timestamptz;');
        // v5.5.159: surface a loud, visible toast — silent console warnings
        // were missed for weeks while every venue with N master devices
        // got N duplicate kitchen tickets per round. The ONE-LINE SQL fix
        // is right there in the toast.
        try {
          if (!useStore._colWarningShown) {
            useStore._colWarningShown = true;
            useStore.getState().showToast?.(
              'Duplicate prints risk: order_queue.kitchen_routed_at column missing. Run: alter table order_queue add column if not exists kitchen_routed_at timestamptz; (one-time, on Supabase SQL editor)',
              'error', 15000
            );
          }
        } catch {}
        if (!useStore._routedRefs) useStore._routedRefs = new Set();
        if (!opts?.force && useStore._routedRefs.has(order.ref)) return;
        useStore._routedRefs.add(order.ref);
        markRouted(order.ref);   // v5.5.860: survives refresh — the in-memory set doesn't
      } else {
        if (r.error) { console.warn('[routeKioskOrderPrints] claim failed', r.error); return; }
        if (!r.data?.length && !opts?.force) return; // Another device already routed
        markRouted(order.ref);   // v5.5.860: claim won — remember locally too, so a later claim-reset can never re-print here
      }
      const claimedRow = r.data?.[0] || null;
      // Round 3: a scheduled UrbanPiper order reaches here at its kitchen time (the deferral above);
      // its dispatch receipt prints now, not on arrival. manual: the age gate must not stop it.
      if (!opts?.force && receiptAtKitchenTime(order) && isDeliveryAutoReceipt(order, locId)) {
        // Round 4: the route order has no total: the queue copy (or the lines) gives it, so it never prints 0.00.
        get().printHubriseReceipt?.(receiptOrder(order, (get().orderQueue || []).find((q) => q.ref === order.ref)), { manual: true });
      }
      // v5.11.52 (the quiet till): we are now COMMITTED to sending this order on this device,
      // and from here on the till speaks only when something needs attention. The "Routing"
      // message that was raised at this point for every order is gone.

      // Routing config + cat parent map (mirror getCentresForItem from sendToKitchen).
      // v5.5.868: load the routing config FRESH from the DB. The device that routes a channel
      // order is the MASTER, which is not necessarily a POS till that has printRouting loaded in
      // memory — and even a loaded copy can be STALE (config edited after that device booted, as
      // happened here: routing saved at 19:04:08, order at 19:04:11, master never reloaded). A
      // stale/empty copy matches no centre → nothing prints. The print_routing table is the source
      // of truth; fall back to the in-memory / localStorage copy only if the fetch fails.
      let routingConfig = null;
      try {
        const { data: prCfg } = await supabase
          .from('print_routing').select('centres, routing').eq('location_id', locId).maybeSingle();
        if (prCfg?.centres?.length) routingConfig = { centres: prCfg.centres, routing: prCfg.routing || {} };
      } catch (e) { console.warn('[routeKioskOrderPrints] print_routing DB fetch failed:', e?.message || e); }
      if (!routingConfig?.centres?.length) {
        routingConfig = useStore.getState().printRouting;
        if (!routingConfig?.centres?.length) {
          try { routingConfig = JSON.parse(localStorage.getItem('rpos-print-routing') || 'null') || { centres:[], routing:{} }; }
          catch { routingConfig = { centres:[], routing:{} }; }
        }
      }
      // v5.8.63: this was the third near-copy of the centre walk. It now calls the one
      // shared rule in src/lib/productionRouting.js, so a kiosk, online, QR, HubRise or
      // catering order honours the order type ticks exactly like a till order does.
      // The type comes from order_queue.type (order.type, else the claimed row). The raw
      // channel value customer.serviceType is only a fallback inside resolveOrderTypeKey,
      // because ezCater sends serviceType 'TAKEOUT' on a 'collection' order.
      const typeKey = resolveOrderTypeKey(order) || resolveOrderTypeKey(claimedRow) || null;
      const allMenuItems = useStore.getState().menuItems || [];   // unknown-SKU check below

      // Bucket items by centre. One routing context for the whole order, never one per
      // line: building it parses the pushed config snapshot out of localStorage.
      const byCentre = {};
      const routingCtx = makeRoutingCtx(typeKey);
      let typeFallback = false;
      order.items.forEach(item => {
        // 5.12.123: a line the kitchen never sees (a Combo's own line) is in no centre and, below,
        // never falls to the fallback centre either. A POS order sent again from Orders comes here.
        if (item?.noKitchen) return;
        const { centreIds, usedTypeFallback } = resolveCentresForItem(item, routingConfig, routingCtx);
        if (usedTypeFallback) typeFallback = true;
        centreIds.forEach(cid => {
          if (!byCentre[cid]) byCentre[cid] = [];
          byCentre[cid].push(item);
        });
      });
      // The fallback warning is raised at the END of this action (see below), because the
      // did-not-print toast further down would overwrite it: showToast is one slot.

      // v5.5.850 (supersedes v5.5.555's whole-order-only fallback): PER-ITEM fallback — any
      // item that matched no centre (e.g. a HubRise sku_ref that isn't in our catalog) still
      // prints at a default centre (first with a printer, else first centre) instead of
      // silently dropping off a MIXED order's tickets (HubRise rule: handle unknown items
      // gracefully). Identity check is safe — same object refs from order.items.
      // 30 Sep 2026: which centre that is lives in channelFallbackCentre, so the Back Office
      // Production centres screen can name it ("... send anything no center takes to KDS drinks").
      const unrouted = order.items.filter(it => !it?.noKitchen && !Object.values(byCentre).some(arr => arr.includes(it)));
      if (unrouted.length && routingConfig.centres?.length) {
        const fb = channelFallbackCentre(routingConfig);
        if (fb) byCentre[fb.id] = [...(byCentre[fb.id] || []), ...unrouted];
      }

      // 12 Oct 2026 (Preston, D5 + D6): who routed this and with what, and which lines had no screen.
      // At Preston a Latte fell to the first centre (Food) in silence, and nothing on the ticket
      // said which app had sent it or that it held no category tree. This sits AFTER the claim,
      // so it has its own try and both values start as null: if anything here fails, the ticket
      // goes exactly as before with the stamp and the notice left off. It never leaves this
      // action early, and it never uses the channel label const declared just below it (see
      // the note at the top of this action).
      let routeStamp = null;
      let routeWords = null;
      try {
        const st = useStore.getState();
        const who = routerIdentity();
        const menu = venueHoldsMenu({ venueId: locId, categories: st.menuCategories, bootLocationId: st.bootLocationId, catsReadLocationId: st._catsReadLocationId });
        const fbCentre = unrouted.length ? channelFallbackCentre(routingConfig) : null;
        routeStamp = buildRouteStamp({
          deviceId: who.deviceId, deviceName: who.deviceName, mode: who.mode, version: VERSION,
          trigger: opts?.trigger, categoryCount: (st.menuCategories || []).length,
          parentLinks: countParentLinks(routingCtx.catParents), menuHeld: menu.ready,
          fallbackNames: unrouted.map(i => i?.name), at: Date.now(),
        });
        routeWords = fallbackNotice({
          ref: order.ref,
          names: fbCentre ? noticeLines({ unrouted, source: order.source, menuItems: allMenuItems }).map(i => i?.name) : [],
          centreName: fbCentre?.name || null, menuHeld: menu.ready,
        });
      } catch (e) { console.warn('[routeKioskOrderPrints] route stamp failed:', e?.message || e); }

      // v5.5.126: source-correct labels so the kitchen ticket / KDS card says
      // "Online OL-XXX" or "QR T5" instead of always "Kiosk". Falls back to
      // the previous "Kiosk" wording when source is unknown.
      const SRC_LABEL = { kiosk: 'Kiosk', online: 'Online', qr: 'QR', hubrise: 'HubRise', delivery_app: 'Delivery app', catering: 'Catering' };
      const srcLabel = SRC_LABEL[order.source] || 'Kiosk';
      // Kiosk orders: the table the customer picked (closed_checks.kiosk_table_number, the only
      // place a kiosk table is stored) and CHECK ID when the order has alcohol (the Challenge 21
      // categories, only while Challenge 21 is switched on). Both best effort and capped at 3s
      // each, so a slow read can never hold a claimed ticket: a failed or slow read just leaves
      // the table and CHECK ID off. Every other channel's labels are exactly as before
      // (lib/kioskStaffFlags.js).
      let kioskTable = null;
      let idCheck = false;
      if (order.source === 'kiosk') {
        const [kc, c21] = await Promise.all([
          kioskFlagRead(
            supabase.from('closed_checks').select('kiosk_table_number')
              .eq('location_id', locId).eq('ref', order.ref).eq('source', 'kiosk')
              .order('closed_at', { ascending: false }).limit(1).maybeSingle(),
            KIOSK_FLAG_READ_MS, null,
          ),
          (async () => {
            const stale = !get().challenge21Config || Date.now() - _kioskC21LoadedAt > KIOSK_C21_MAX_AGE_MS;
            if (stale && get().loadChallenge21Config) {
              const before = get().challenge21Config;
              await kioskFlagRead(get().loadChallenge21Config(), KIOSK_FLAG_READ_MS, null);
              // Stamped only when the read really replaced the config (loadChallenge21Config
              // returns without setting it on an error, a timeout or no location), so a failed
              // read is tried again on the next kiosk order instead of trusting an old copy.
              if (get().challenge21Config !== before) _kioskC21LoadedAt = Date.now();
            }
            return get().challenge21Config || null;
          })().catch(() => null),
        ]);
        // Eat in only: today's kiosk can save a table on a take away order (a table typed
        // before the customer went Back and picked Take away), which must never reach staff.
        kioskTable = kioskTableForTicket(kc?.data?.kiosk_table_number, typeKey);
        try {
          if (c21?.enabled) {
            idCheck = orderHasAlcohol(
              order.items,
              alcoholCategorySet(c21.alcoholCategoryIds || [], get().menuCategories || []),
              new Map(allMenuItems.map(m => [m.id, m])),
            );
          }
        } catch (e) { console.warn('[routeKioskOrderPrints] alcohol check failed:', e?.message || e); }
      }
      // ONE label rule for the kitchen screen, its rows without meta and the paper ticket
      // (lib/kioskStaffFlags.js kioskTicketLabels): a kiosk ticket carries its short number,
      // never a name in place of it (decision 8), its table as a table ticket, and CHECK ID.
      // Every other channel gets exactly today's labels and today's paper.
      const { tableLabel, serverName, printTableLabel, printServerName, isTable: ticketIsTable, flagNote } = kioskTicketLabels({
        source: order.source, ref: order.ref, srcLabel, qrTableLabel: order.tableLabel,
        kioskTable, orderType: typeKey, customerName: order.customer?.name, idCheck,
      });

      // v5.5.850: operator signal for unknown channel refs — the item still prints (per-item
      // fallback above) but the master till is told the published catalog is out of sync.
      if (isDeliveryAppSource(order.source)) {
        const unknown = order.items.filter(i => !allMenuItems.find(m => m.id === (i.itemId || i.id)));
        if (unknown.length) {
          showToast?.(`${srcLabel} ${order.ref}: ${unknown.length} item(s) not in our menu (${unknown.map(i => i.name).join(', ')}), sent to the default ${activeWord('centre')}. ${order.source === 'hubrise' ? 'Re-push the HubRise catalog.' : 'Send the menu again from the Back Office.'}`, 'warning');
        }
      }
      const sentAt = order.sentAt || Date.now();

      // Delivery / collection context printed on each centre's kitchen ticket.
      // v5.5.657: build this for ALL delivery/collection orders (online, kiosk, QR,
      // catering, HubRise) — previously only HubRise, so online/catering delivery
      // tickets printed with no customer, address, or fee. Address is passed as the
      // {line1,postcode,...} object the kitchen-ticket builder expects.
      const _svcType = order.customer?.serviceType || order.type;
      // Drive thru (16 Sep 2026) joins so the customer name reaches the ticket.
      const _isDeliveryish = _svcType === 'delivery' || _svcType === 'collection' || _svcType === 'drive-thru' || isDeliveryAppSource(order.source);
      const deliveryBlock = _isDeliveryish ? {
        channel: isEzcaterOrder(order) ? 'ezCater'
          : (order.customer?.channel || (order.source && !isDeliveryAppSource(order.source) ? srcLabel : null)),
        serviceType: _svcType,
        paid: (order.customer?.payment_state === 'checking' || order.customer?.payment_unverified === true) && order.paid !== true
          ? false
          : order.customer?.paid != null ? order.customer.paid : !isDeliveryAppSource(order.source),  // online/kiosk/catering are pre-paid
        // Fence S3 (fix round): the server could not prove the payment yet. The ticket says so,
        // never "UNPAID, COLLECT" (which would invite a second charge at the pass).
        paymentChecking: (order.customer?.payment_state === 'checking' || order.customer?.payment_unverified === true) && order.paid !== true,
        // Fence S5 (fix round 2): the server priced the order above what was paid. Still never
        // charged in full at the pass: staff take only the difference, then a manager confirms.
        paymentShort: order.customer?.payment_state === 'short' && order.paid !== true,
        // v5.5.850: partial channel payments — printed as PART-PAID £x / COLLECT £y (printer.js)
        paidAmount: order.customer?.paidAmount ?? null,
        due: order.customer?.due ?? null,
        collectionCode: order.customer?.collectionCode || (isEzcaterOrder(order) ? ezcaterOrderNumber(order) : null) || null,
        name: order.customer?.name,
        phone: order.customer?.phone,
        address: order.customer?.address,
        notes: order.customer?.notes,
        deliveryFee: order.customer?.delivery_fee != null ? Number(order.customer.delivery_fee) : null,
        // v5.5.847: channel charges (delivery/bag/service fees) + order-level discounts,
        // decoded off the HubRise order — printed on the ticket so the packer sees the
        // same breakdown the customer saw. Absent for non-channel orders.
        charges:   Array.isArray(order.customer?.charges)   && order.customer.charges.length   ? order.customer.charges   : null,
        discounts: Array.isArray(order.customer?.discounts) && order.customer.discounts.length ? order.customer.discounts : null,
        // v5.8.16: day-aware ("Tomorrow 12:45") in venue time, from the stored instant.
        expected: order.isASAP ? 'ASAP' : (orderCollectionLabel(order, get().locationConfig?.timezone) || null),
        // Round 2: the UrbanPiper lines for the docket (printDoc prints them in the delivery block).
        appLines: deliveryInfoLines(order, { forKitchen: true, timeOf: (t) => localeTimeString(new Date(t), { hour: '2-digit', minute: '2-digit' }) })
          .filter((l) => l.key !== 'replacedBy').map((l) => l.text),
      } : null;

      // Per-centre KDS tickets. v5.5.132: status MUST be 'pending' — that's
      // what the KDS surface filters on (OtherSurfaces.jsx:420 — `status
      // IN (pending, held)`). We were writing 'fired' and KDS never showed
      // anything. Bumped via the existing bumpKDSTicket() flow → 'bumped'.
      // Same shape insertKDSTicket builds for the dine-in / walk-in path.
      const ticketLocationId = useStore.getState().locationConfig?.id
        || getActiveLocationSync()
        || (await getLocationId().catch(() => null));
      // v5.8.66: the redesigned KDS reads type, name, number and source from meta. The
      // POS name is the CHANNEL (Kiosk, Online, QR, Deliveroo), never this device's name:
      // this runs on the master till, not on the kiosk or phone that took the order.
      // A delivery app order shows the app's own code (#8455) when it has one (Peter).
      // isTable is QR at a table for every channel but kiosk (the same test as before), and a
      // kiosk order with a table (its label, "Table 12 · #47", is then the headline). A kiosk
      // CHECK ID leads the note; with no flag the note is the order's own notes, as before.
      const _kdsMeta = buildTicketMeta({
        channel: order.source || 'kiosk',
        orderType: typeKey,
        isTable: ticketIsTable,
        customerName: order.customer?.name,
        orderRef: order.ref,
        // An ezCater order is a catering order marked by customer.channel: the KDS shows
        // "ezCater" and ezCater's own order number, as it does for a delivery app.
        appCode: isDeliveryAppSource(order.source) ? order.customer?.collectionCode
          : (isEzcaterOrder(order) ? ezcaterOrderNumber(order) : null),
        source: isDeliveryAppSource(order.source) ? (order.customer?.channel || srcLabel)
          : (isEzcaterOrder(order) ? 'ezCater' : srcLabel),
        note: flagNote ? joinNotes(flagNote, order.customer?.notes) : order.customer?.notes,
      });
      // Round 2: an UrbanPiper order's delivery lines (who delivers, rider, access code, cutlery,
      // scheduled time, the order it replaces) lead the kitchen note. Other orders as before.
      const _upKitchenNote = deliveryKitchenNote(order, { timeOf: (t) => localeTimeString(new Date(t), { hour: '2-digit', minute: '2-digit' }) });
      if (_upKitchenNote) _kdsMeta.note = joinNotes(_upKitchenNote, _kdsMeta.note);
      const tickets = Object.entries(byCentre).map(([centreId, items]) => ({
        id: `kds-${sentAt}-${centreId}-${Math.random().toString(36).slice(2,6)}`,
        location_id: ticketLocationId,
        centre_id: centreId,
        // 12 Oct 2026 (D5): the same meta plus who routed it, under one key no reader takes.
        meta: withRouteStamp(_kdsMeta, routeStamp),
        course: 1,
        all_courses: [1],
        fired_courses: [1],
        items: items.map(i => ({
          qty: i.qty,
          // 2 Oct 2026: kitchenLineName, so a size line stored with only the size as its kitchen
          // name ("Big Boy") still reaches the kitchen as "Mont Blanc — Big Boy" (lib/itemDisplay.js).
          name: kitchenLineName(i),
          mods: Array.isArray(i.mods) ? i.mods.map(m => m?.name || m?.label || m).filter(Boolean) : [],
          course: 1, fired: true, status: 'sent', centreId,
        })),
        status: 'pending',                                                   // ← was 'fired'
        sent_at: new Date(sentAt).toISOString(),
        table_id: null,
        table_label: tableLabel,
        server: serverName,
        covers: 1,
      }));
      // v5.11.52: true when the kitchen screen refused the ticket. Read once, by the outcome this
      // action hands back at its very end (see there). It changes nothing that is sent.
      let kitchenScreenRefused = false;
      if (tickets.length) {
        let { error: kdsErr } = await supabase.from('kds_tickets').insert(tickets);
        // 12 Oct 2026 (D5): the stamp must never cost a ticket. A refused insert is tried once
        // more with the meta exactly as it was before the stamp existed. The SAME rows and ids,
        // so a retry after a lost reply cannot double a ticket: a duplicate key answer means the
        // first try did land. The missing column retry below then runs as before.
        if (kdsErr && routeStamp && !isMissingColumnError(kdsErr, 'meta')) {
          console.warn('[routeKioskOrderPrints] kds insert refused, once more without the route stamp:', kdsErr?.message || kdsErr);
          const again = await supabase.from('kds_tickets').insert(tickets.map(t => ({ ...t, meta: _kdsMeta })));
          kdsErr = again.error && again.error.code !== '23505' ? again.error : null;   // 23505: the first try did land
        }
        // v5.8.66: until the kds_tickets.meta migration is run the column is missing and
        // PostgREST rejects the whole insert. Retry without it so the kitchen never loses
        // the order; the KDS reads these rows from table_label exactly as before.
        if (kdsErr && isMissingColumnError(kdsErr, 'meta')) {
          ({ error: kdsErr } = await supabase.from('kds_tickets').insert(tickets.map(t => { const { meta: _meta, ...rest } = t; return rest; })));
        }
        // v5.5.971: a rejected ticket insert means the kitchen never sees the order.
        reportSave('kitchen ticket', kdsErr);
        if (kdsErr) {
          kitchenScreenRefused = true;
          console.warn('[routeKioskOrderPrints] kds insert', kdsErr);
          useStore.getState().showToast?.(`${order.ref} did NOT reach the kitchen screen — ${kdsErr.message}`, 'error');
        }
      }
      // v5.5.128: log routing outcome so silent failures (no centres / no
      // matching cats / printer not mapped) surface clearly in DevTools.
      console.log('[routeKioskOrderPrints]', order.ref, 'centres matched:', Object.keys(byCentre).length, 'items routed:', Object.values(byCentre).flat().length);

      // Print jobs per centre
      const getCentrePrinter = (centreId) => {
        const c = routingConfig.centres?.find(c => c.id === centreId);
        return c?.printer?.name || c?.name || 'Kitchen';
      };
      // 18 Nov 2026: "2 of 3" across the whole order, one run per centre in the order they print.
      const runsInOrder = stickerRuns(Object.values(byCentre), labelCentres(Object.keys(byCentre)));
      const centreRuns = new Map(Object.keys(byCentre).map((id, i) => [id, runsInOrder[i]]));
      Object.entries(byCentre).forEach(([centreId, items]) => {
        if (!items.length) return;
        // v5.5.129: log per-centre so we can see exactly where the path
        // breaks down — centre matched but no printer? Centre matched and
        // printer mapped? Surfaces the root cause when "didn't print".
        const centre = routingConfig.centres?.find(c => c.id === centreId);
        const printerId = centre?.printer?.id || null;
        console.log('[routeKioskOrderPrints]', order.ref, 'centre:', centre?.name || centreId,
          'printer:', printerId ? `${centre.printer.name} (${printerId})` : 'NONE — KDS only, no paper',
          'items:', items.length);
        get().routePrintJob({
          centreId,
          printerName: getCentrePrinter(centreId),
          // Paper is read by people only: a kiosk ticket shows the short number (and CHECK ID).
          // For every other channel these are the same strings as the kds_tickets row.
          tableLabel: printTableLabel,
          server: printServerName,
          covers: 1,
          course: 1,
          items: items.map(i => ({
            qty: i.qty,
            kitchenName: kitchenLineName(i),
            name: i.name,
            mods: i.mods,
            ...(i.noKitchen ? { noKitchen: true } : {}),   // 18 Nov 2026: the sticker count and the docket drop the same lines
          })),
          type: 'kitchen',
          // Paper only (the sticker's words); the kds_tickets row above carries the stamped copy.
          meta: _kdsMeta || null, stickerRun: centreRuns.get(centreId),
          delivery: deliveryBlock,
          // v5.11.52 (the quiet till): the saved routing says this centre is a kitchen screen
          // with no printer. That is a chosen setup, so routePrintJob keeps its "No printer
          // mapped" warning to itself. Words only: the job is handed over exactly as before.
          kdsOnly: !printerId,
        });
      });

      console.log('[routeKioskOrderPrints] routed', order.ref, 'to', Object.keys(byCentre).length, 'centres');

      // Order screens (OrdersHub) read the kiosk table and CHECK ID from order_queue.customer.
      // Written AFTER the ticket and print jobs, fire and forget, so it can never delay or block
      // them. The row's customer is read again just before the write and only kioskTable and
      // idCheck are added, so a change staff made meanwhile (tab closed, paid) is kept. Named
      // kioskTable and idCheck, never tableLabel (QR flows read that). Status is untouched, so
      // no trigger fires.
      if (order.source === 'kiosk' && (kioskTable || idCheck)) {
        (async () => {
          try {
            const cur = await kioskFlagRead(
              supabase.from('order_queue').select('customer').eq('ref', order.ref).eq('location_id', locId).maybeSingle(),
              KIOSK_FLAG_READ_MS, null,
            );
            if (!cur || cur.error || !cur.data) return;
            const base = cur.data.customer && typeof cur.data.customer === 'object' && !Array.isArray(cur.data.customer) ? cur.data.customer : {};
            if ((!kioskTable || base.kioskTable === kioskTable) && (!idCheck || base.idCheck === true)) return;
            // Fix round 2: rows counted (the zero row blocker). Never kept for later: it rewrites
            // the customer block read a moment ago, and a late copy would put back an old one
            // over a change staff made since (paid, tab closed). The banner still shows.
            const kq = await mustChangeRow({
              table: 'order_queue', type: 'update', parkable: false,
              payload: { customer: { ...base, ...(kioskTable ? { kioskTable } : {}), ...(idCheck ? { idCheck: true } : {}) } },
              match: { ref: order.ref, location_id: locId },
            });
            if (kq.outcome === 'error' || kq.outcome === 'unlinked') console.warn('[routeKioskOrderPrints] kiosk flags update failed:', kq.error?.message || kq.outcome);
          } catch (e) { console.warn('[routeKioskOrderPrints] kiosk flags update failed:', e?.message || e); }
        })();
      }
      // v5.5.129: when zero centres matched, log WHY so the operator can
      // see what's mis-configured (no centres at all? no cats on items?
      // routing config not loaded yet?). One of these is almost always
      // the cause when "didn't print".
      if (Object.keys(byCentre).length === 0) {
        const dump = {
          centres: routingConfig.centres?.length || 0,
          routingKeys: Object.keys(routingConfig.routing || {}).length,
          allCats: order.items?.map(i => i.cat || i.cats?.[0] || null),
          orderType: typeKey,   // v5.8.63: which order type we tried to route
        };
        console.warn('[routeKioskOrderPrints] NOTHING ROUTED for', order.ref, '— diagnostic dump:', dump);
        // v5.5.131: on-screen diagnostic toast for Sunmi (no DevTools).
        // Tells the operator EXACTLY which side is broken.
        let reason;
        if (!dump.centres) reason = activeText('no production [[centres]] configured');
        else if (!dump.routingKeys) reason = activeText('[[centres]] exist but no category routing rules');
        else if (dump.allCats?.every(c => !c)) reason = 'order items have no `cat` field — try refreshing customer browser';
        // v5.8.63: name the order type too. A centre can be narrowed to certain order
        // types now, and the per-item fallback means the CATEGORY is what failed here.
        else reason = `item cats (${dump.allCats?.join(', ')}) don\'t match any ${activeWord('centre')} that takes ${orderTypeLabelOf(typeKey) || 'this order type'}`;
        showToast?.(`${srcLabel} ${order.ref} did not print: ${reason}`, 'error');
      }
      // v5.11.52 (the quiet till): an order that was routed with nothing wrong shows NOTHING on
      // the till. The "routed" tick and the "no printer mapped (KDS only)" warning that were
      // raised here are gone. A kitchen screen with no printer is a chosen setup, not a fault,
      // and at a venue that runs screens only that warning showed on every single order.
      // The console lines above stay as they are.
      //
      // The two warnings below used to queue behind the routed toast. Now they wait only when a
      // message really is on the till at this moment (did not print, did NOT reach the kitchen
      // screen, an item not in our menu): the toast is one slot and a new one replaces it. With
      // nothing on the till they are shown at once.
      const toastOnScreen = !!useStore.getState().toast;
      // v5.8.63: the order type fallback warning, behind that message when there is one, so the
      // operator actually reads both.
      if (typeFallback) useStore.getState().showDelayedToast?.(orderTypeFallbackMessage(typeKey), 'warning', toastOnScreen ? 3000 : 0);

      // v5.5.128: AFTER prints have fired (or we tried — the print path is
      // durable so the row was at minimum queued), flip status from
      // 'received' → 'prep' so the customer's tracker and the operator's
      // queue both reflect "kitchen has it". Conditional on the row still
      // being 'received' so we never clobber an operator who's already
      // advanced it. Skipped entirely if zero centres matched — in that
      // case nothing was routed, the order genuinely is still just queued.
      if (Object.keys(byCentre).length > 0) {
        try {
          // v5.5.279: location_id guard — refs collide across locations
          // Fix round 2 (the zero row blocker): counted, and kept while this till is not linked.
          // The status condition rides with it, so a late copy only moves an order that is STILL
          // received (never over a status staff set since).
          const pr = await mustChangeRow({
            table: 'order_queue', type: 'update', payload: { status: 'prep' },
            match: { ref: order.ref, location_id: locId, status: 'received' }, kind: 'queue_status', label: `Order ${order.ref} to the kitchen`,
          });
          if (pr.outcome === 'error') console.warn('[routeKioskOrderPrints] status→prep update failed:', pr.error?.message || pr.error);
        } catch (e) {
          console.warn('[routeKioskOrderPrints] status→prep update failed:', e?.message);
        }
      }
      // 12 Oct 2026 (Preston, D4 + D6): never silent. When a line had no kitchen screen, or this
      // till sent the order before it held its menu, the till says so and one activity feed
      // event records it. Raised LAST, after the status write, in its own try, and the event is
      // not waited for, so it can never delay or stop the route. The toast is one slot, so this
      // one waits behind a message that was on the till (3200 ms) and behind the order type
      // warning (3000 ms more). v5.11.52: with neither it is shown at once, because the routed
      // toast it used to wait for is gone.
      // Severity info: action and urgent chime on every till of the venue.
      try {
        if (routeWords && Object.keys(byCentre).length > 0) {
          setTimeout(() => useStore.getState().showToast?.(routeWords.toast, 'warning', 9000), (toastOnScreen ? 3200 : 0) + (typeFallback ? 3000 : 0));
          logActivity(locId, { kind: 'ops', severity: 'info', title: routeWords.title, body: routeWords.body, refType: 'kitchen_route', refId: order.ref, actorName: routeStamp?.deviceName || null }).catch(() => {});
        }
      } catch (e) { console.warn('[routeKioskOrderPrints] route notice failed:', e?.message || e); }
      // v5.11.52: what happened, for a person's press (Orders, "Send to kitchen again"). The
      // action itself stays quiet. That button now says "Sent to the kitchen again" in its own
      // words, because the "Routing" and "routed" messages were the only sign it had worked.
      // sent is true only here, at the very end, when at least one centre took the order and
      // the kitchen screen did not refuse the ticket. Every early return above, and the catch
      // below, hand back nothing, which the button reads as not sent. The automatic callers
      // (sync/ChannelAutoRouter.js, the catering sweep, Accept) do not read it.
      return { sent: Object.keys(byCentre).length > 0 && !kitchenScreenRefused };
    } catch (e) {
      console.warn('[routeKioskOrderPrints] failed:', e?.message);
    }
  },

  // Print a customer/dispatch receipt for a HubRise delivery order — order number +
  // channel + customer/address details + itemised totals + PAID. Triggered on Accept
  // (or auto-accept) when the venue's "auto-print receipt" setting is on.
  // opts.manual = a person asked for this print; the age gate below is skipped.
  printHubriseReceipt: async (order, opts = {}) => {
    try {
      if (!order) return;
      // Automatic path only. A stale order reaching this function means a screen was
      // opened/re-read, not that a customer is waiting at the counter.
      if (!opts.manual && tooOldToAutoPrint(order, 'hubrise')) return;
      const c = order.customer || {};
      const items = (order.items || []).map(i => ({ ...i, voided: false }));
      const subtotal = items.reduce((s, it) => s + (Number(it.qty) || 1) * ((Number(it.price) || 0) + (it.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0)), 0);
      const total = Number(order.total) || 0;
      const a = c.address || {};
      const addr = [a.line1, a.line2, [a.city, a.postcode].filter(Boolean).join(' '), a.country].filter(Boolean);
      const check = {
        ref: c.collectionCode || order.ref,
        server: c.channel || (order.source === 'delivery_app' ? 'Delivery app' : 'HubRise'),
        orderType: c.serviceType === 'delivery' ? 'Delivery' : c.serviceType === 'collection' ? 'Collection' : c.serviceType === 'drive-thru' ? 'Drive thru' : 'Order',
        method: c.paid ? 'card' : null,
        delivery: {
          channel: c.channel, serviceType: c.serviceType, paid: !!c.paid,
          paidAmount: c.paidAmount ?? null, due: c.due ?? null,   // v5.5.850 partial payments
          name: c.name, phone: c.phone, address: addr, notes: c.notes,
          expected: order.isASAP ? 'ASAP' : (orderCollectionLabel(order, get().locationConfig?.timezone) || null),
        },
      };
      const totals = { subtotal, service: Math.max(0, +(total - subtotal).toFixed(2)), tip: 0, grand: total };
      // v5.5.867: print on the device handling this order — its own receipt printer — falling
      // back to the venue default if it has none (was venue-default-only). If nothing is set
      // anywhere it prints nothing and warns rather than guessing.
      const result = await printService.printReceipt({ check, items, totals }, null);
      if (!result?.ok) get().showToast?.(`Receipt not printed: ${result?.error || 'no receipt printer set'}`, 'error');
    } catch (e) { console.warn('[hubrise] receipt print failed:', e?.message); }
  },

  // v5.5.670: on-request customer-receipt reprint for ANY queue order (online / kiosk / QR /
  // catering / HubRise / walk-in). Same builder as printHubriseReceipt but source-neutral and
  // training-gated. Used by the Orders Hub "Print receipt" button so staff can print on demand
  // even when the order profile is set to not auto-print.
  reprintOrderReceipt: async (order) => {
    if (isTrainingMode()) { get().showToast?.('Training mode — receipt not printed.', 'info'); return { ok: true, transport: 'training' }; }
    try {
      if (!order) return { ok: false, error: 'no order' };
      const c = order.customer || {};
      const items = (order.items || []).map(i => ({ ...i, voided: false }));
      const subtotal = items.reduce((s, it) => s + (Number(it.qty) || 1) * ((Number(it.price) || 0) + (it.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0)), 0);
      const total = Number(order.total) || subtotal;
      const a = c.address || {};
      const addr = typeof a === 'string' ? [a] : [a.line1, a.line2, [a.city, a.postcode].filter(Boolean).join(' '), a.country].filter(Boolean);
      const SRC = { online: 'Online', kiosk: 'Kiosk', qr: 'QR', catering: 'Catering', hubrise: c.channel || 'HubRise', delivery_app: c.channel || 'Delivery app' };
      const svcType = c.serviceType || order.type;
      const deliveryFee = c.delivery_fee != null ? Number(c.delivery_fee) : 0;
      const tip = Number(c.tip) || 0;
      const check = {
        ref: c.collectionCode || order.ref,
        server: c.channel || SRC[order.source] || 'Order',
        orderType: svcType === 'delivery' ? 'Delivery' : svcType === 'collection' ? 'Collection' : svcType === 'drive-thru' ? 'Drive thru' : 'Order',
        method: (c.paid || order.paid) ? (order.paymentMethod || 'card') : null,
        deliveryFee: deliveryFee || 0,   // so the receipt builder prints a Delivery line (printer.js)
        delivery: (svcType === 'delivery' || svcType === 'collection' || c.delivery_fee != null) ? {
          channel: c.channel || SRC[order.source] || null, serviceType: svcType, paid: !!(c.paid || order.paid),
          paidAmount: c.paidAmount ?? null, due: c.due ?? null,   // v5.5.850 partial payments
          name: c.name, phone: c.phone, address: addr, notes: c.notes, deliveryFee: deliveryFee || 0,
          expected: order.isASAP ? 'ASAP' : (orderCollectionLabel(order, get().locationConfig?.timezone) || null),
        } : null,
      };
      // service = whatever's left after subtotal + delivery + tip (keeps a catering tip out of the
      // service line). Pennies-safe + never negative.
      const totals = { subtotal, service: Math.max(0, +((total - subtotal - deliveryFee - tip).toFixed(2))), delivery: deliveryFee || 0, tip, grand: total };
      // v5.5.867: print to THIS till's own receipt printer — the device the operator pressed
      // "Print receipt" on — falling back to the venue default only if this till has none. No
      // separate venue-default is required: a till connected to a printer just prints.
      const result = await printService.printReceipt({ check, items, totals }, null);
      get().showToast?.(result?.ok ? 'Receipt sent to printer' : `Receipt print failed${result?.error ? ': ' + result.error : ''}`, result?.ok ? 'success' : 'error');
      return result || { ok: false };
    } catch (e) {
      get().showToast?.(`Receipt print failed: ${e?.message || e}`, 'error');
      return { ok: false, error: String(e?.message || e) };
    }
  },

  // Print a customer receipt (called from close-check flow, ReceiptModal, etc.)
  // Safe to call even if no receipt printer is configured — falls back to browser print.
  printCustomerReceipt: async ({ location, check, items, totals }, printerId = null) => {
    // TRAINING MODE: don't print a physical customer receipt.
    if (isTrainingMode()) return { ok: true, transport: 'training' };
    try {
      const result = await printService.printReceipt({ location, check, items, totals }, printerId);
      if (result?.ok && result.transport !== 'browser' && printerId) {
        printService.recordPrinterHealth(printerId, 'online');
      }
      return result;
    } catch (err) {
      get().showToast(`Receipt print failed: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  },

  // v4.6.34: legacy openCashDrawer removed — it was overriding the permission-
  // gated + petty-cash-logging version defined earlier in the object. Two
  // actions with the same key collapse to the last declared one in JS object
  // literals, which is what caused 'No printer with cash drawer configured'
  // even when the flag was correctly set.

  // Manually reprint a failed or pending print_jobs row (called from StatusDrawer)
  // Uses the job's stored payload rather than rebuilding — exact reprint.
  reprintJob: async (supabaseRow) => {
    try {
      if (!supabase) throw new Error('No Supabase connection');
      // Reset the job to pending so the agent / native path picks it up again
      // v5.5.279: location_id guard on print job reprint
      const locId = getActiveLocationSync() || await getLocationId();
      // Fix round 2 (the zero row blocker): counted, and kept while this till is not linked.
      const r = await mustChangeRow({
        table: 'print_jobs', type: 'update', payload: { status: 'pending', error: null, attempts: 0 },
        match: { id: supabaseRow.id, location_id: locId }, kind: 'print_job', label: 'Reprint requested',
      });
      if (r.outcome === 'error') throw r.error;
      if (r.outcome === 'gone') throw new Error('that print job is no longer there');
      get().showToast((r.outcome === 'parked' || r.outcome === 'queued') ? 'Reprint kept on this POS, sent once it is linked again' : 'Job requeued for printing', 'info');
      return { ok: true };
    } catch (err) {
      get().showToast(`Reprint failed: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  },

  // ── Shift ─────────────────────────────────
  // Shift stats — computed live from closed checks
  get shift() {
    const allChecks = useStore.getState().closedChecks;
    const config    = useStore.getState().locationConfig;
    const seed = SHIFT;

    // Use business day start from location config, fallback to midnight
    const sod = new Date(); sod.setHours(0, 0, 0, 0);
    const checks = allChecks.filter(c => c.closedAt && new Date(c.closedAt) >= sod);

    if (!checks.length) return isMock ? seed : {
      name: 'Current shift', opened: localeTimeString(new Date(), { hour:'2-digit', minute:'2-digit' }),
      covers: 0, sales: 0, avgCheck: 0, cashSales: 0, cardSales: 0, tips: 0, voids: 0, voidValue: 0,
    };
    const revenue  = checks.reduce((s,c) => s + c.total, 0);
    const covers   = checks.reduce((s,c) => s + (c.covers || 1), 0);
    const tips     = checks.reduce((s,c) => s + (c.tip || 0), 0);
    const voids    = checks.reduce((s,c) => s + c.voids?.length || 0, 0);
    const card     = checks.filter(c => c.method !== 'cash').reduce((s,c) => s + c.total, 0);
    const cash     = checks.filter(c => c.method === 'cash').reduce((s,c) => s + c.total, 0);
    return {
      name: isMock ? seed.name : 'Current shift',
      opened: isMock ? seed.opened : localeTimeString(new Date(), { hour:'2-digit', minute:'2-digit' }),
      covers, sales: revenue, avgCheck: covers > 0 ? revenue / covers : 0,
      cashSales: cash, cardSales: card, tips, voids, voidValue: 0,
    };
  },

  // ── Toast ─────────────────────────────────
  toast: null,
  // 30 Sep 2026: STICKY banner for a card sale this till booked after its checkout was closed mid
  // tender (TerminalJobReconciler + lib/payments/terminalJobCloser.js adoptBookedSale). Not a toast:
  // it stays until staff dismiss it, because the next thing they were about to do was ring the same
  // order again (Huddersfield R5737/R5739). { text, jobId, ref, at }.
  cardAdoptedBanner: null,
  showCardAdoptedBanner: (b) => set({ cardAdoptedBanner: b ? { ...b, at: b.at || Date.now() } : null }),
  dismissCardAdoptedBanner: () => set({ cardAdoptedBanner: null }),
  // 30 Sep 2026: "Open R5737" on the checkout's possible repeat warning. POSSurface switches its
  // right pane to History and CheckHistory searches for the ref, then clears this. { ref, at }.
  checkHistoryFocus: null,
  openCheckHistoryFor: (ref) => set({ checkHistoryFocus: ref ? { ref: String(ref), at: Date.now() } : null }),
  // 30 Sep 2026: the checkout froze an order ref into the card machine job (getOrderRef); give it to
  // the walk in NOW, at the first send, not only at close (recordWalkInClosed does the same stamp
  // there). The kitchen send reuses an existing ref (order.ref || getNextOrderRefLocal), so the
  // ticket shows the same number, and a sale booked after the checkout closed can be matched to the
  // cart on screen by this ref. Only ever fills an EMPTY ref; a walk in that already went to the
  // kitchen keeps the number its ticket shows.
  freezeWalkInRef: (ref) => {
    const r = usableOrderRef(ref);
    const w = get().walkInOrder;
    if (!r || !w || w.ref) return;
    set({ walkInOrder: { ...w, ref: r } });
  },
  // v5.11.81: ONE closed check id per counter basket (lib/walkInCheckId.js). Minted the first time
  // a checkout or a retry asks, kept on the basket, so a second checkout or a retry of the same
  // basket books under the same id and recordWalkInClosed never books it twice. A new basket
  // (walkInOrder replaced or cleared) starts without one.
  ensureWalkInCheckId: () => {
    const w = get().walkInOrder;
    if (!w) return null;
    if (usableCheckId(w.checkId)) return w.checkId;
    const id = mintCheckId();
    set({ walkInOrder: { ...w, checkId: id } });
    return id;
  },
  // A gift card reversal retires the id (CheckoutModal: a re-apply must be a new redemption).
  // Nothing was booked under it (the job died), so the basket takes a fresh one.
  rotateWalkInCheckId: () => {
    const w = get().walkInOrder;
    if (!w) return null;
    const id = mintCheckId();
    set({ walkInOrder: { ...w, checkId: id } });
    return id;
  },
  theme: localStorage.getItem('rpos-theme') || 'dark',
  setTheme: (t) => {
    localStorage.setItem('rpos-theme', t);
    document.documentElement.setAttribute('data-theme', t);
    set({ theme: t });
  },
  // 27 Sep 2026: an optional time on screen (a long "changed in another window" refusal needs
  // longer than 2.8 s to read), and a toast only ever clears ITSELF, never a newer one.
  showToast: (msg,type='info',ms=2800) => {
    const key = Date.now() + Math.random();
    set({ toast:{ msg,type,key } });
    setTimeout(()=>{ if (get().toast?.key === key) set({toast:null}); }, ms || 2800);
  },
  // v5.8.63: a toast raised BEHIND the one a caller is about to show.
  // `toast` is a single slot and showToast's own 2800ms timer clears whatever is in it,
  // so a warning raised inside sendToKitchen / addRoundToTab / routeKioskOrderPrints was
  // overwritten by the success toast the caller fires microseconds later and never
  // painted. The delay clears the success toast first, then shows this one on its own.
  // For warnings the operator must actually read, never the happy path.
  showDelayedToast: (msg,type='info',delayMs=3000) => { setTimeout(()=>get().showToast(msg,type), delayMs); },

  // ── Change due (v5.5.943) ─────────────────
  // A cash sale's change used to flash past on the tender screen and die with the
  // modal. This holds it for the full-screen ChangeDueOverlay (App.jsx), which stays
  // up until staff tap — no timer, counting change out of a drawer takes as long as
  // it takes. Global (not POSSurface) state because a table cash-off immediately
  // switches surface to the floor plan.
  changeDue: null,
  showChangeDue: (amount) => {
    const a = Math.round(Number(amount) * 100) / 100;
    if (a >= 0.01) set({ changeDue: { amount: a, key: Date.now() } });
  },
  clearChangeDue: () => set({ changeDue: null }),

  // ── Order alert (big top-of-screen banner for new customer orders) ─────
  // Set by realtime.js when a new kiosk / online / QR order arrives.
  // Shape: { source: 'kiosk'|'online'|'qr', who: 'name or table label', ref, total, key }
  // Stays on screen until the operator dismisses it (× button or swipe up).
  // No auto-dismiss — missing a new-order alert because you blinked is worse
  // than a slightly cluttered screen.
  orderAlert: null,
  showOrderAlert: (alert) => {
    set({ orderAlert: { ...alert, key: Date.now() } });
  },
  dismissOrderAlert: () => set({ orderAlert: null }),

  // ── Kiosk card problem alerts ─────────────
  // Waiting kiosk_payment activity events, oldest first (lib/kioskStaffAlertView.js shape).
  // Fed ONLY by lib/kioskStaffAlerts.js (realtime insert/update + the restore on till start);
  // components/KioskStaffAlert.jsx shows the first one over any till surface until staff tap
  // OK, which acknowledges it for every till.
  kioskStaffAlerts: [],
  // True while a till screen faces the customer (MPOS tip pass, card and receipt screens). The
  // kiosk alert waits while it is true.
  tillCustomerFacing: false,

  // v5.5.561: Accept / Reject an incoming order by ref, from anywhere (the new-order
  // popup or the Orders Hub). Looks the order up in the live queue so callers only
  // need the ref. Mirrors OrdersHub's acceptHubrise/rejectHubrise so the logic lives
  // in one place.
  //   Accept → print + KDS tickets + flip to 'prep'; HubRise orders also confirm a
  //            prep time back to the channel (+ optional dispatch receipt).
  //   Reject → tell the channel (HubRise) and drop the order from the queue.
  // v5.5.849: shared accept body (find-order + print + status flip + toast) for both the
  // plain Accept and Accept-with-delay paths. delayMinutes only applies to HubRise orders:
  // it rides to the edge fn as { delay_minutes }, which then sends
  // confirmed_time = now + delay in store-local time. Plain accept (delayMinutes null)
  // sends NO confirmed_time — per HubRise's sign-off review, a plain accept implicitly
  // confirms the requested/ASAP time; a confirmed time is ONLY for a kitchen delay.
  _acceptOrderCore: (ref, delayMinutes) => {
    const o = (get().orderQueue || []).find(x => x.ref === ref);
    if (!o) return;
    const locId = getActiveLocationSync();
    get().routeKioskOrderPrints?.({
      ref: o.ref, source: o.source || 'hubrise',
      type: o.type || o._raw?.type || null,                  // v5.8.63: production centres by order type
      items: o.items || [],
      customer: o.customer || null,
      collectionTime: o.collectionTime || null,
      isASAP: !!o.isASAP,
      sentAt: Date.now(),
    }, { trigger: 'manual' });   // 12 Oct 2026: a person pressed Accept. It routes now, on any till, with no master question.
    if (isDeliveryAppSource(o.source)) {
      // manual: staff pressed Accept. Accepting a channel order placed days ahead is a
      // deliberate act, so its receipt is not subject to the auto-print age gate.
      // Round 3: a scheduled order's dispatch receipt prints at its kitchen time (routeKioskOrderPrints).
      if (isDeliveryAutoReceipt(o, locId) && !receiptAtKitchenTime(o)) get().printHubriseReceipt?.(o, { manual: true });
      get().updateQueueStatus(o.ref, 'prep');
      pushOrderStatus(o, 'accept', { locationId: locId, ...(delayMinutes ? { delay_minutes: delayMinutes } : {}) }).catch(() => {});
      // v5.5.854: a FULLY-PAID channel order is revenue the moment the venue accepts
      // it — book it now so sales/order reports see it immediately, not only after
      // someone remembers to tap "collected". Unpaid/part-paid orders book when the
      // balance is taken (recordWalkInClosed intercept). A later channel cancellation
      // voids the booked check server-side (hubrise-ingest).
      if (o.customer?.paid) get().bookChannelSale(o);
    } else {
      get().updateQueueStatus(o.ref, 'prep');
    }
    const who = o.customer?.channel || o.customer?.name || 'order';
    get().showToast?.(
      delayMinutes
        ? (isDeliveryAppSource(o.source) ? `Accepted, kitchen running ${delayMinutes} min late. The delivery app has been told.` : `Accepted ${who} ${o.ref}, kitchen running ${delayMinutes} min late`)
        : `Accepted ${who} ${o.ref}`,
      'success',
    );
  },
  acceptOrderByRef: (ref) => get()._acceptOrderCore(ref, null),
  // Accept but tell the channel the kitchen is running behind by <minutes>.
  acceptOrderByRefWithDelay: (ref, minutes) => get()._acceptOrderCore(ref, Number(minutes) || null),

  // v5.5.854: book a channel (HubRise) sale into closed_checks — THE single writer for
  // prepaid channel revenue. Idempotent: the deterministic id means a duplicate insert
  // just errors and is swallowed, so accept-time booking and the 'collected' safety-net
  // call can never double-book. Money fields come from lib/channelMoney (the same
  // builder the till balance-collection path uses). Gated: training tills and mock mode
  // book nothing.
  bookChannelSale: async (o) => {
    if (!o || !isDeliveryAppSource(o.source) || !supabase || isTrainingMode()) return;
    try {
      // 8 Oct 2026 (review): Accept is not a tender, so no card gate stood in the way of booking a
      // prepaid channel sale on a till that holds no tax rates yet (a failed or empty read the store
      // keeps retrying). The same gate every tender asks: while it is shut the order is left in the
      // queue, staff are told, and the 'collected' safety net books it once the rates have loaded.
      const gate = get().vatGate();
      if (gate) {
        get().showToast?.(`Delivery app order ${o.ref} is not booked to sales yet. ${gate.message}`, 'error', 8000);
        return;
      }
      const locId = getActiveLocationSync();
      const { menuItems = [], taxRates = [] } = get();
      const f = buildChannelCloseFields(o, { menuItems, taxRates, taxCtx: get().getTaxContext() });
      const { error } = await writeClosedCheckRow(supabase, {
        id: channelCheckId(o), ref: o.ref, location_id: locId,
        server: deliveryAppName(o), staff_id: null, covers: 1,
        order_type: o._raw?.type || o.type || 'delivery',
        customer: { ...(o.customer || {}), ...(f.deliveryFee > 0 ? { delivery_fee: f.deliveryFee } : {}) },
        items: f.items,
        discounts: f.discounts, subtotal: f.subtotal,
        service: f.service, tip: f.tip,
        tax_amount: f.taxAmount, tax_breakdown: f.taxBreakdown, total: f.total,
        method: f.channelPaid ? 'card' : 'cash',
        // v5.9.11: prepaid = the platform's payments (the platform pays them out); unpaid = cash.
        tenders: f.channelPaid
          ? channelTenders(f.payments, { tip: f.tip, channel: o.customer?.channel || null })
          : finishTenders([tender('cash', f.total - f.tip, f.tip)]),
        closed_at: new Date().toISOString(), status: 'paid', refunds: [], table_id: null,
        table_label: `${deliveryAppName(o)} ${o.customer?.collectionCode || o.ref}`,
        source: o.source,
      }, { tag: 'bookChannelSale' });
      // v5.5.971: PostgREST RESOLVES with { error }, so the old bare try/catch caught
      // nothing at all — a duplicate AND an RLS refusal looked identical (silence), and
      // an unbooked channel sale is revenue missing from every report. Only 23505
      // (deterministic id already booked) is the expected, harmless outcome.
      if (error && error.code !== '23505') {
        // A refusal by the save time guard (no VAT the till could book) is not a database fault:
        // the guard has told staff; the order stays in the queue for the next accept or 'collected'.
        if (!isSaleVatError(error)) reportSave('channel sale', error);
        get().showToast?.(`Delivery app order ${o.ref} was not booked to sales: ${error.message}`, 'error');
      } else if (!error) {
        reportSave('channel sale', null);
        // v5.11.81: a delivery partner order earns like a till sale when it carries the customer's
        // own phone (never a proxy line: lib/loyaltyEarnItems.js channelEarnCustomer), by its own id.
        const earner = channelEarnCustomer(o.customer);
        if (earner) {
          get().attributeOrderToCustomer({ customer: earner, orderRecord: { id: channelCheckId(o), ref: o.ref, items: f.items, total: f.total, source: o.source }, countOrder: false })
            .catch((e) => console.warn('[bookChannelSale] earn:', e?.message || e));
        }
      }
    } catch (err) {
      reportSave('channel sale', err);
      console.warn('[bookChannelSale] failed:', err?.message || err);
    }
  },
  // Round 2: reasonCode is one of UP_CANCEL_REASONS (the picker on Reject); UrbanPiper passes it on.
  // A training POS pushes nothing (lib/deliveryAppPush), so the push resolves null and the order goes.
  rejectOrderByRef: (ref, reasonCode = null) => {
    const o = (get().orderQueue || []).find(x => x.ref === ref);
    if (!o) return;
    // Round 3 (review): a training POS never removes a real delivery app order (HubRise too).
    if (isDeliveryAppSource(o.source) && isTrainingMode()) { get().showToast?.(TRAINING_DELIVERY_WORDS, 'info', 5000); return; }
    const locId = getActiveLocationSync();
    const drop = () => { get().removeFromQueue(o.ref); get().showToast?.(`Rejected ${o.ref}`, 'info'); };
    if (isDeliveryAppSource(o.source)) {
      const push = pushOrderStatus(o, 'reject', { locationId: locId, reason: 'Rejected by store', ...(reasonCode ? { reason_code: reasonCode } : {}) });
      // Stage 4 (UrbanPiper): a platform that takes no reject from the POS answers `blocked`
      // ("Cancel the order on the Deliveroo tablet."). The sentence is shown (the blocked handler
      // below) and the order STAYS, so it is never lost while it is still live on the platform.
      if (deliveryProvider(o) === 'urbanpiper') {
        Promise.resolve(push).then((r) => { if (!blockedSentence(r)) drop(); }, drop);
        return;
      }
      Promise.resolve(push).catch(() => {});
    }
    drop();
  },

  // ── Allergen pending ──────────────────────
  pendingItem: null,
  setPendingItem: item => set({ pendingItem:item }),
  clearPendingItem: () => set({ pendingItem:null }),
}));
// NOTE: these are appended but the store is defined above — we patch via the create callback

// 8 Oct 2026 (VAT audit, Fix 3): the save time guard (lib/saleVatGuard.js) runs inside
// writeClosedCheckRow for EVERY closed_checks write. Writers with no venue context of their own
// (DataSafe's replay of a pending sale, the offline queue's MPOS recovery row, db.js) are judged
// with this till's rates through the source registered here. The kiosk hands its own.
setVenueTaxSource(() => venueTaxFromStore(useStore.getState()));

// Stage 4 (UrbanPiper): a status the platform cannot take from the POS comes back as one plain
// sentence ("Cancel the order on the Deliveroo tablet."). Staff always see it, never silence.
setDeliveryAppBlockedHandler((sentence) => {
  useStore.getState().showToast?.(sentence, 'error', 9000);
});
// Every repair and every refusal is told to staff (toast) and kept in the activity feed, so a sale
// whose VAT had to be filled in, or that is waiting for the rates, is never silent.
onSaleVatEvent((ev) => {
  const st = useStore.getState();
  const who = ev.ref || ev.checkId || 'a sale';
  if (ev.kind === 'refused') st.showToast?.(`${who}: ${ev.message}`, 'error', 12000);
  else st.showToast?.(`${who}: ${ev.message}`, 'info', 6000);
  const locationId = getActiveLocationSync();
  if (!locationId) return;
  logActivity(locationId, {
    kind: 'ops',
    severity: ev.kind === 'refused' ? 'urgent' : 'action',
    title: activeTaxText(ev.kind === 'refused' ? `Sale ${who} not saved: no VAT` : `Sale ${who}: VAT filled in from the item rules`),
    body: `${ev.message} (${ev.reason || ev.kind}, ${ev.tag || 'closed_checks'})`,
    refType: 'closed_check', refId: ev.checkId || ev.ref || null,
  }).catch(() => {});
});

// Mock-mode-only debug handle so local preview sessions can drive store state the
// mock DB can't reach (e.g. bind a cash drawer to test the cash flow). Never set
// on a real till: isMock is false everywhere Supabase keys exist.
if (typeof window !== 'undefined' && isMock) window.__rposStore = useStore;
