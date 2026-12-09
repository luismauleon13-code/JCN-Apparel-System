# Unified orders and Studio V2 migration audit

Audit date: 2026-12-09 (Asia/Manila). Branch: `integration/studio-v2-unified-orders`.

## Scope and evidence

This is a source-code audit, not confirmation of the deployed database schema. No environment values were read and no remote database, payment provider, email service, or deployment was invoked. Existing untracked SQL, scripts, GLB backups and test results belong to the prior workspace and are preserved.

Inspected: `server.js`; `package.json`; `scripts/prepare-public.js`; the customer cart, checkout, orders, customization and Studio V2 HTML/JS; designer dashboard and routes; inventory routes and preparation UI; cashier dashboard; admin order/report surfaces; shipping and notification services; Studio pricing, review, artwork, snapshot and atomic-store modules; existing SQL candidates and local fixtures; existing tests and integration documentation. `public/` contains served copies, including some files absent from source folders. A blanket build can overwrite public-only improvements.

## Dependency map

```text
Shop -> customerCart_<customerId> (localStorage)
     -> checkoutSession_<customerId> (sessionStorage)
     -> shared checkout -> customer JWT middleware
     -> calculateVerifiedOrder -> products + createShippingQuote (address/weight/size stock)
        COD    -> jcn_inventory_create_order
        PayPal -> jcn_paypal_checkout_once -> PayPal create/capture -> orders
     -> orders.inventory_items / shared status / payment_status
        -> Customer My Orders + Admin Manage Orders + reports
        -> jcn_cashier_order_action -> inventory preparation RPCs
        -> J&T tracking registration -> AfterShip tracking synchronization
        -> centralized notification service

Studio V2 -> existing garment catalog / GLB model mapping / editor / On Avatar
          -> owner-scoped local draft + assets -> snapshot/review payload
          -> quote endpoint (estimate only)
          -> staging artwork manifest + review repository (NOT mounted)
          -> graphic_design_requests (existing designer queue)
          -X-> approved immutable production snapshot + shared cart/checkout

Legacy customization -> custom submit/design-requests endpoints
                     -> graphic_design_requests + browser cart metadata
                     -> link-order endpoint (post-order binding; non-atomic)
```

## Existing records and behavior

- Cart rows carry product ID, size, color, quantity and browser prices; custom rows additionally use `custom_design_request_id` and `is_customized`. The browser is not a price or approval authority.
- Orders use `inventory_items` JSON, customer/address/shipping fields, `total_amount`, shared `status`, `payment_method`, `payment_status`, PayPal order/capture IDs, cashier verification/release timestamps and inventory preparation fields. Full deployed constraints and function bodies are absent from the repository.
- Designer requests use `Submitted`, `In Review`, `Revision Requested`, `Finalized`, optimistic `revision`, designer notes and preview paths. These are not sufficient proof of an approved price or exact production snapshot. Desired customer labels can map Submitted/In Review to Pending Review and Revision Requested to Revision Required. Finalized must NOT imply purchase approval without a separately verified snapshot and price.
- Cashier verification currently accepts COD or fully Paid PayPal. Release additionally requires verification, completed inventory preparation, items and Paid status. These checks must remain; a deposit cannot be called Paid or silently unlock verification/release.
- Inventory uses shared order RPCs. Shipping uses existing order IDs and `inventory_items`; tracking requires preparation and payment checks. No second order table is needed.

## Integration gaps (before implementation)

1. Shared pricing rejects custom markers, but its marker list omits `custom_design_request_id` and newer Studio reference fields. Regular items spread arbitrary client properties into the persisted payload.
2. PayPal checkout overwrites verified total with PHP 1 and create-order explicitly requires PHP 1. Frontend displays this test amount. The API uses the live provider host. This cannot ship as real checkout.
3. COD has no visible request-key idempotency wrapper. Existing PayPal create/capture keys are deterministic, but no shared transaction for deposit ledger/balance exists in source.
4. No approved Studio cart endpoint, immutable approval-price binding, or mixed-cart atomic order adapter exists. Legacy link-order updates designs after order creation and cannot provide that guarantee.
5. Review route/repository/upload/snapshot validators exist separately. The server mounts the quote route only. Snapshot candidate SQL is explicitly restricted to a local test database; it must not be silently applied to Supabase staging.
6. Review repository persists garment/variant/print metadata but not the full editable snapshot or model assignment. Existing snapshot normalization drops model ID. Reviewer UI does not display the complete V2 production record.
7. Existing designer update accepts `design_data` from reviewer input. Finalized designs are locked, but no purchase authorization record binds that state to snapshot hash, final price and revision.
8. No verified bulk policy, deposit ledger, remaining-balance collection, refund accounting or webhook reconciliation schema is available. Mixed-cart deposit basis requires a business decision. Reject COD for deposit-requiring orders; do not reinterpret it as a deposit.
9. Legacy HTML entry points and navigation still exist in both source and public copies. Legacy JS/assets may be shared by V2. Preserve them until dependency closure and historical access are verified.
10. Baseline: 272 offline tests, 270 passed, 2 failed in draft feedback VM fixtures because the fake `window` lacks `location`. No browser, real DB, provider or fulfillment test has run in this audit.

## Controlled implementation plan

1. Preserve editor/GLB files and environment configuration. Work only on the integration branch; document and hash preserved assets.
2. Correct shared payment pricing and close custom-marker bypasses, with offline route tests. Keep legacy regular statuses and cashier conditions.
3. Add owner-authorized review status and submission UI, using existing snapshot/artwork contracts and notification service. Explicitly report unavailable staging persistence; never show a fabricated submission or approval.
4. Define and test approved snapshot/cart validation and integer-cent deposit policy. Gate purchasing on durable approval and an atomic database adapter. Do not enable an incomplete transaction path.
5. Obtain schema-only definitions for `orders`, products/stock, designer requests, payment records, and the existing order/cashier/inventory RPCs. Prepare and rehearse reversible staging migrations against those definitions, including locks, uniqueness, ledger and release constraints. This is a prerequisite for enabling mixed checkout/deposits.
6. Route customer customization entry points to V2 while preserving legacy code/history. Verify source and served parity only for edited files.
7. Run offline regression tests after each phase; use isolated fixtures for UI checks. Real sandbox PayPal, staging concurrency, full fulfillment and mobile/GLB/On Avatar acceptance remain deployment gates.

## Required transaction contract before commerce activation

The same database transaction must re-read and lock the approved review version and quote, verify customer ownership and stock aggregated across mixed rows, bind immutable production metadata into `orders.inventory_items`, consume a customer-scoped checkout request key, and invoke existing stock/order behavior. Payment capture requires a unique provider capture ID, exact amount/currency/order/purpose matching, append-only payment history and an atomic balance update. Release must check zero balance in addition to all existing cashier/inventory conditions. Existing shared RPC definitions are required to implement this without guessing their behavior.

## External reference

Reviewed current [Supabase RPC documentation](https://supabase.com/docs/reference/javascript/rpc) and [database function security](https://supabase.com/docs/guides/database/functions). New service-only functions must revoke PUBLIC/anon/authenticated execution and preserve ownership checks; source review does not prove deployed grants.
