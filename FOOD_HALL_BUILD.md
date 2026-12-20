# Food hall release 1: build notes (19 Dec 2026)

Plan agreed with Peter (Google Doc 1nSj0shab21Ez1jPgMF-myK94oic4Kx5MsyEx4j_8Wvc, v3). Release 1 = admin switch,
hall set up, one QR menu and basket for all venues, each kitchen gets its own items.

## Design
- The HALL is a location of the company (its own slug, Adyen store). Venues are other locations of the same org.
- DB (Ops, new migration `2026122xa_OPS_food_hall.sql` + ROLLBACK), copying the Multi site menu switch pattern
  (`msm_company`, `msm_admin_set_enabled`, `msm__require_servos()`, `20261017_OPS_multi_site_menu.sql`):
  - `food_hall_company(org_id PK, enabled, hall_location_id, enabled_by, enabled_at)`: NOT a column on organisations (owners can update that).
  - `food_hall_venues(org_id, location_id, sort, active)`.
  - `food_hall_admin_set(p_org, p_on, p_hall uuid, p_venues uuid[])`: super admin + second step only.
  - `food_hall_public(p_hall_location uuid)`: anon read; returns venues only when enabled.
  - `place_food_hall_order(p_hall_location_id, p_orders jsonb, p_proof_ids uuid[])`: SECURITY DEFINER. Checks hall enabled and every venue in it; locks the hall's card proof (unused, fresh, location = hall); values each venue order with `_public_order_value`; sum must equal the proof amount; for each venue inserts a child proof (processor 'food_hall', payment_ref = hall_ref||':'||venue, location = venue, amount = venue total, meta bound like `_public_order_proof_bound` needs) and calls `place_public_order(venue, order, check, [child])` in the same transaction; marks the hall proof used. All or nothing. Shared `hall_ref` on every venue order.
  - READ `_public_order_proof_bound` and the LIVE `place_public_order` text first (live may differ from repo; patch live text, never a repo copy).
- Customer: `CustomerBoot` loads the slug's location; if it is an enabled hall's `hall_location_id`, render new `FoodHallSurface` (venue picker, each venue's menu, ONE basket with lines tagged by venue, one checkout).
  Reuse OnlineSurface menu pieces where possible; checkout pays the TOTAL at the hall location's store (Adyen, like QR), then calls `place_food_hall_order`.
- Admin portal: new `src/admin/sections/AdminFoodHall.jsx` card in `CompanyAdminApp.jsx` (next to AdminMultiSiteMenu, line ~858): switch, pick hall location, tick venues.
- Kitchens: nothing new; each venue order goes into its own order_queue, so its own KDS/printers.

## Release 1 limits (tell Peter)
- Money: the whole payment lands in the HALL's Adyen account. Release 2 adds the split to each venue.
- Refunds of a hall order: done from the hall until release 2.
- Switch stays OFF for every real company until release 2; tested on two test companies (UK + US).

## Checks before "launch"
- node tests for the rules (basket split by venue, totals), SQL compiled on a scratch PG, npm build + full tests, independent review, two test companies, Peter runs the SQL file.

## Findings (live DB, 19 Dec 2026)
- `payment_proofs(id, processor, payment_ref, kind, location_id text, amount_minor, currency, verified_at, verified_by, used_by_ref, used_at, meta)`; UNIQUE (processor, payment_ref, kind).
- LIVE `_public_order_proof_bound(p_loc, p_ref, p_check_id, p_kind, p_payment_ref, p_meta, p_since)`: if `meta->>'order_ref'` is set it simply returns `meta->>'order_ref' = p_ref`. So a CHILD proof with meta {order_ref: <venue order ref>} binds cleanly.
- LIVE `place_public_order` (md5 aefd9d45161e19be9617af8b41daf339, 26,626 chars; repo copy is 20261020a_OPS_channel_parity_2.sql): reads `p_order->>'ref'`, `source`, `type`, `items`, `total`, `menu_id`, `customer`; proofs must have location_id = venue, kind card/gift, unused, verified in last 24 h, bound. It RETURNS {ok:false, reason, message} on failure (does not raise).
- So `place_food_hall_order`: lock hall proof (location = hall, kind card, unused, < 24 h, meta.order_ref = hall ref if set); for each venue insert child proof (processor 'food_hall', payment_ref = <hall payment_ref>||':'||<venue>, kind 'card', location_id venue, amount_minor venue total, currency, verified_at now(), verified_by 'food_hall', meta {order_ref: venue ref, hall_proof_id, hall_ref}); call place_public_order; if any result ok=false raise inside a BEGIN..EXCEPTION block (rolls back all venues and child proofs) and return {ok:false, venue, message}; else mark hall proof used_by_ref = hall||':'||hall_ref. Sum of venue totals (minor) must equal the hall proof amount.
- NEXT: find how QrCheckout/OnlineCheckout gets proof ids (edge function that verifies the Adyen payment and inserts payment_proofs) so the hall page can get the hall proof the same way.
- `supabase/functions/payment-proof/index.ts` (149 lines): body {ops_location_id, processor:'adyen', kind:'card', payment_ref}; checks adyen_payments row belongs to that venue's platform ids (adyenProof venuePlatformIds), sets meta.order_ref from the merchant reference, upserts payment_proofs with location_id = ops id. So the hall page pays at the HALL location and asks payment-proof with ops_location_id = hall; no change needed there. The Adyen merchant reference = the hall order ref, so meta.order_ref = hall ref: place_food_hall_order must check the hall proof with `_public_order_proof_bound(hall, hall_ref, null, 'card', payment_ref, meta)`.
- Client: copy how `OnlineCheckout.jsx` (around lines 1400-1510) pays by card, gets `proof`, then calls place_public_order with proofIds. The hall checkout does the same but calls `place_food_hall_order`.

## Progress
- [x] DB file written: `supabase/migrations/20261220a_OPS_food_hall.sql` + ROLLBACK (commit "Food hall R1: database file").
- [x] (DONE 19 Dec: 11 tests pass incl. all-or-nothing, rerun safe; live constraints checked: kind check allows 'card', no triggers, locations has id/org_id/name) Compile it on a scratch PG (see memory reference_plpgsql_if_case_trap) with stubs for organisations, locations, payment_proofs, is_super_admin, is_anon_session, _fence_num, _public_order_proof_bound, place_public_order. Test: all-or-nothing rollback when 2nd venue refuses; sum mismatch; used proof.
- [x] (DONE: src/lib/foodHall/foodHallAdmin.js + test, AdminFoodHall.jsx mounted after AdminMultiSiteMenu) Admin card `src/admin/sections/AdminFoodHall.jsx` in `CompanyAdminApp.jsx` near AdminMultiSiteMenu.
- [ ] Customer `FoodHallSurface` from `CustomerBoot` (call food_hall_public with the ops location id).
- [ ] Version 5.12.327 + changelog, tests, build, review, two test companies, Peter runs SQL.

- Scratch PG test files: scratchpad/fh_stubs.sql + fh_test.sql; server: /opt/homebrew/opt/postgresql@17/bin, socket /tmp/fhsock port 55441, data scratchpad/fhpg.

## Customer page design (decided 19 Dec, after reading OnlineSurface/OnlineCheckout)
- OnlineSurface(location, counter) holds `cart` (line ~203), `addToCart` (~817), shows OnlineCart (~1488) then OnlineCheckout (~1513). OnlineCheckout builds `orderShape` (~451: ref `OL-xxxxx`, checkId, customer, items), takes the card, `requestPaymentProof` (~1384), builds `closedCheck`, then `placePublicOrder({opsLocationId, order:{...queueRow, menu_id, discounts}, check: closedCheck, proofIds, ...})` (~1493) from `src/lib/publicOrderClient.js`.
- PLAN: (1) new `src/surfaces/foodhall/FoodHallSurface.jsx`: venue tabs, mounts `OnlineSurface` per venue (lazy, kept mounted) with new prop `hall`; (2) OnlineSurface with `hall`: report cart + pricing ctx up (`hall.report(venueId, {cart, location, menuId, taxRates, taxCtx, items, categories, orderType})`), Checkout button calls `hall.onCheckout()`, no OnlineCheckout; (3) new `FoodHallCheckout.jsx`: one form, pays the TOTAL at the hall location (same Adyen pay component as OnlineCheckout, merchant ref = hall ref `FH-xxxxx`), `requestPaymentProof` at the hall, then builds each venue's order + closed check with a builder EXTRACTED from OnlineCheckout (pure, shared, so OnlineCheckout output stays byte-identical: add a test), and calls rpc `place_food_hall_order`. No gift, loyalty, promo, tips or delivery in release 1 (counter collect only).
- Card path rule: do not change OnlineCheckout behaviour; extraction must be proven identical by tests.
- Card path in OnlineCheckout: `onPaymentSuccess` (~1343) builds `queueRow` {ref, location_id, type, status:'prep', source:'online', items, customer{...collection_at}, total: chargedTotal(), paid:true, payment_method:'card', sent_at, collection_time, is_asap} and `closedCheck` {id: checkId, ref, location_id, server:'Online', order_type, customer, items(voided:false), discounts: autoDiscounts, subtotal, service:0, tip, ...publicCheckTaxFields(chargedTaxBreakdown,{hasTaxConfig, goods: subtotal}), total, method:'card', tenders: finishTenders([tender('card', amt, 0, {pspRef, processor})]), stripe_payment_intent_id: payId, payment_intents, processor, closed_at, status:'paid', table_label:`Online ${ref}`, source:'online'}. Pay form: `<AdyenPaymentForm locationId={platformLocationId} amountMinor currency reference merchantName customerEmail onSuccess onError/>` (~1642).
- NEXT: find where `items` (orderShape ~520), `subtotal`, `autoDiscounts`, `chargedTaxBreakdown`, `hasTaxConfig` come from (lib functions?) and extract a pure `buildVenueOrder({cart, taxRates, taxCtx, orderType, menuId, ...})` in `src/lib/foodHall/` used by BOTH (or only by hall if extraction is risky; then prove hall output matches OnlineCheckout for a sample basket in a test).
- OnlineCheckout maths (lines 262-392): subtotal = sum((price + mods) * qty); autoDiscounts = evaluateAutoDiscounts(linesWithoutPicks(cart)→items, autoRules from fetchActiveDiscountRules(opsLocationId), 'online', buildScheduleCtx(tz)).map(toAppliedDiscount); onlineTaxLines (uid, price, qty, itemId, cat, cats, taxProfileId, taxRateId, taxOverrides); taxBreakdown = computeOrderTaxUnified(lines, taxCtx||{taxRates}, orderType); discountedTaxBreakdown = offerTaxForOnline(...) when discounts; basisTaxBreakdown = computeOrderTaxUnified(..., {discounts:[...autoDiscounts], deliveryFee:0}); chargedTaxBreakdown = basis if (checkBasisApplied || chargesAddedOnRate(basis)) else discounted; hasTaxConfig = taxCtxHasConfig(...); exclusiveTaxMinor; remainingMinor = max(0, discountedSubtotalMinor + exclusiveTaxMinor). Check `declaredDiscounts()` (~1097) for the order's `discounts` field.
- PLAN for builder `src/lib/foodHall/hallOrder.js` `buildHallVenueOrder({cart, venueOpsId, orderType:'dine-in', menuId, taxCtx, taxRates, autoRules, tz, hallRef, index, customer, payId, processor:'adyen'})` → {totalMinor, order:{...queueRow, menu_id, discounts}, check: closedCheck}. Import the SAME lib functions OnlineCheckout imports (copy its import lines). customer gets counter_collect:true, paid:true. Test: for a sample cart, totals equal what OnlineCheckout's formulas give (UK inclusive + US added-on tax).

- [x] Builder DONE: `src/lib/foodHall/hallOrder.js` (hallVenueMoney, buildHallVenueOrder, newHallRef) + test, 6 tests pass.
- [ ] NEXT: OnlineSurface `hall` prop (report cart/ctx up, checkout button → hall.onCheckout), FoodHallSurface + FoodHallCheckout (AdyenPaymentForm at hall platform location id with reference = hall ref; then requestPaymentProof({opsLocationId: hall ops id, processor:'adyen', kind:'card', paymentRef: payId}); fetchActiveDiscountRules per venue; then supabase.rpc('place_food_hall_order', {p_hall_location_id, p_hall_ref, p_orders:[{location_id, order, check}], p_proof_ids:[proofId]})), route in CustomerBoot: counter/qr mode at a hall location → FoodHallSurface (check via rpc food_hall_public with loc.ops_location_id).
- [x] Customer page DONE: OnlineSurface `hall` prop; `src/surfaces/foodhall/FoodHallSurface.jsx` + `FoodHallCheckout.jsx`; `src/lib/foodHall/hallBasket.js`, `foodHallPublic.js`; CustomerBoot routes online/qr/counter at an enabled hall. Version 5.12.327 + changelog.
- [x] npm test 12,274 pass 0 fail; build OK (19 Dec).
- [ ] Independent review (2 lenses max), fix, then two test companies, then PR + Peter runs SQL.
