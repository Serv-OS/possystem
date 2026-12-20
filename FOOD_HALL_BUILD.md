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
