# Studio V2 integration: staging handoff

This branch is **not ready for deployment**. No production database operations, provider calls, pushes, merges, deployment, or legacy file deletion were performed.

## Confirmed checkout policy

On 2026-12-09 the customer confirmed: bulk begins at **10 customized pieces in the cart**; collect **50% of the approved customized merchandise**, plus **100% of regular merchandise and shipping** at checkout. Round the deposit up to the nearest centavo; the remaining balance is the exact difference. COD is unavailable for deposit-requiring orders. Example: customized merchandise PHP 1,100 + regular merchandise PHP 200 + shipping PHP 85 means PHP 835 due now and PHP 550 remaining. The amount paid stays zero until a verified payment is committed. A deposit must never set `payment_status = Paid`.

## What to do next

1. Manually run `sql/inspect_shared_orders_READ_ONLY.sql` in the existing Supabase SQL Editor. It uses a read-only transaction and only catalog metadata. It does not query customer/order/payment rows or execute application functions. Export the single `schema_inspection` JSON result. Review function bodies, default expressions and function settings for hardcoded secrets before sharing it. Do not provide credentials, `.env`, database URLs containing passwords, or a production data dump.
2. Review the returned schema against the dependencies below. Dynamic SQL may call functions not listed by PostgreSQL dependencies; collect those additional definitions as needed. The local Studio fixtures are **not** an authoritative shared application schema.
3. Provision a separate staging project with the same PostgreSQL extensions and reviewed schema definitions, RLS policies, privileges, triggers and functions. This is an isolated copy of existing business logic, not a replacement schema. Disable live email, production webhooks and live payment credentials there.
4. Only after isolation is independently verified, review/rehearse the existing artwork/review migration against that staging schema. Some supplied snapshot SQL is hard-restricted to `jcn_studio_v2_test`; do not remove its guard or run it in the live project. No new transactional migration is supplied here because the actual shared function definitions remain unknown.
5. Wire mixed checkout to the existing order/stock transaction after inspecting its implementation. Add approved snapshot validation and the deposit ledger within that transaction. Test rollback before enabling purchasing.

## Exact shared schema required

| Area | Source-proven dependencies and information needed |
|---|---|
| Orders | `orders`, any related order/item/request-key tables, complete columns/defaults/check constraints/enums/FKs/indexes/triggers/RLS/grants; `jcn_inventory_create_order(p_payload)` and all functions it calls. Confirm JSON item metadata retention, totals, stock reservation/decrement timing, rollback and returned row shape. |
| PayPal | `jcn_paypal_checkout_once(p_request_id,p_payload)` and its request-key storage and ownership/payload conflict rules; order PayPal columns and uniqueness constraints; any existing capture/webhook/refund ledger and functions. Confirm whether the RPC also hardcodes PHP 1. |
| Inventory | `products` size stock representation, stock movement/history tables; `jcn_inventory_adjust(p_product_id,p_size,p_mode,p_amount,p_expected,p_reason,p_actor)`; `jcn_inventory_prepare(p_order_id,p_action,p_revision,p_checked,p_actor)`; their locks and order transition triggers. |
| Cashier | `jcn_cashier_order_action(p_order_id,p_actor_id,p_action,p_revision,p_key)`, action-key storage, `cashier_payments`, verification/release revisions and audit fields. Confirm payment recording, COD collection, full-payment release condition and who can execute each function. |
| Designer | `graphic_design_requests`, status/revision constraints and permissions; `jcn_studio_v2_review_keys` including `payload_snapshot`; artwork manifests and the three existing manifest/read/review RPCs. Confirm immutable snapshots and protected service-only grants. |
| Identity | Customer/staff table structure, custom JWT account lookup and role/status behavior; related FKs. Use synthetic accounts only. Do not copy password hashes or production JWTs. |
| Notifications | `jcn_notifications`, `jcn_email_queue`, dedupe indexes, triggers and email worker behavior. Use a sink/inbox in staging; no real recipients. |
| Logistics/reports | Existing tracking columns/triggers and AfterShip synchronization logic; order status constraints consumed by My Orders, inventory, cashier and reports. Keep shared statuses; production milestones are additional fields. |
| Storage | Private `jcn-design-previews` bucket configuration, `storage.objects` RLS and service permissions. Synthetic PNGs only. Verify no customer overwrite/delete of committed production assets. |

## Sanitized fixtures required

- Two active customers with different IDs, one inactive customer; one active graphic designer, one inventory user, one cashier and one admin. Use staging-only JWTs and synthetic addresses/phone numbers valid for the existing shipping validator.
- One regular shop product and the two existing mapped Studio T-shirt product IDs with their existing model assignments; at least two sizes and two colors. Include ample stock, one low-stock size and one unavailable size. Use synthetic prices, sale expiry and valid weights.
- Draft/review fixtures: pending, revision required, rejected and approved; exact immutable snapshot/hash and private front/back PNG proofs; cross-customer ownership and stale-revision cases.
- Existing order fixtures generated through the real copied order functions: unpaid COD, pending PayPal, fully paid, cancelled, prepared/unprepared, cashier verified/unverified and released. Add a historical PHP 1 test order for reconciliation testing; do not rewrite historical totals.
- PayPal sandbox references from a sandbox account only: completed capture, repeated callback, uncertain timeout, currency/amount/reference mismatch, cancellation and refund. No live account identifiers or transactions.
- Deposit/mixed order fixtures only after the approved migration exists: quantity 9 vs 10, mixed sizes/colors/products, odd centavo total, initial payment, remaining balance, duplicate capture and simultaneous checkout attempts on the last available size.
- Synthetic tracking IDs and mock/sandbox AfterShip responses for pending, transit and delivery; no live shipment registration.

## Code prepared in this branch

- `server.js` uses the verified total for regular PayPal checkout instead of PHP 1. Checkout must acknowledge the current total. Legacy inconsistent amounts are refused for reconciliation; they are not silently rewritten. Existing deterministic PayPal request IDs and capture read-back remain.
- The regular-item path rejects all recognized customization references and persists an allowlist of commerce fields. Customized orders remain blocked there.
- A server release precheck rejects nonzero/malformed balances even if the row says Paid. Existing cashier RPC checks remain. This extra precheck is **not** a substitute for a balance constraint under the database transaction's row lock.
- `GET /api/customer/studio-v2/reviews` scopes reads to the authenticated owner and draft. `POST` reuses existing review/artwork persistence, stores normalized layers, model ID and checksummed production proofs, then confirms the persisted status and invokes existing notifications.
- Review writes and designer decisions require the **new**, default-off `JCN_STUDIO_V2_WORKFLOW_ENABLED=true` flag **plus** existing staging guards and the pinned isolated Supabase origin. No `.env` values were changed. Do not enable this in the current unverified project.
- Designer review preserves submitted production data, shows front/back proofs and current pricing, supports revisions/rejection, and binds approval to the immutable submission, reviewer, version, snapshot hash and server-calculated price. The signature uses the existing server JWT secret with a distinct approval purpose. Secret rotation invalidates signatures and will need an explicit reapproval/reconciliation policy before launch.
- The UI uses existing draft and artwork-renderer APIs. It shows quote components, variants, print placements, a bulk preview, submit/status controls and invalidates displayed review status on edits. No garment editor, GLB assignment, On Avatar code or source asset was changed.
- `buildApprovedItems` prepares per-variant shared-cart items from a verified approval; `paymentPlan` implements the confirmed deposit arithmetic. They are **not connected to order creation**, because atomic stock/approval/payment behavior is not verified. `checkout_ready` remains false.

## Remaining integration work — do not mistake offline passes for completion

1. Shared order RPC integration, immutable item metadata persistence, approval consumption/revalidation and COD idempotency remain blocked on schema definitions.
2. Payment history, atomic deposit capture, remaining-balance collection, refunds and webhook reconciliation are not implemented. No new webhook endpoint was invented. Existing PayPal callback replay tests cover the existing full-payment path only.
3. Cashier currently requires fully paid PayPal for verification. Decide explicitly whether production may start after deposit and modify only the reviewed existing transaction if authorized; release must still require full settlement plus all prior conditions.
4. Admin, My Orders, reports, inventory and tracking still use shared order records, but new deposit/custom order display and subordinate production milestones need schema-backed integration and regression tests.
5. Legacy HTML/JS/routes/navigation remain intact pending integration and historical-draft verification. V2 is not yet the sole customer-facing entry point. Do not delete `jcn-studio-v3-experience`, shared artwork, bodyfit or model files merely because their filenames look old: V2 imports them.
6. Current reviewed path inherits the existing T-shirt/front-back editor and 30-piece quote/draft limit. Sleeves are explicitly refused for submission until a verified sleeve proof renderer exists. Review upload supports six original images plus two proofs within a 7 MB JSON request. These constraints need product acceptance before launch.
7. No separate design-fee configuration was found; the prepared quote/approval records zero additional design charge. Confirm that pricing assumption before activating approval.
8. Browser connection was unavailable. Mobile, real browser draft export, GLB appearance and On Avatar were not visually tested. Existing offline renderer/model/draft tests pass, but they do not replace browser QA.

## Transactional test matrix after staging exists

Run regular COD/PayPal first, then approved custom and mixed orders. For each, verify a single shared order ID, stock aggregation across lines and sizes, correct shipping weight/address/rate, correct item metadata, notifications and report totals. Race identical request keys and competing stock claims. Retry after provider timeouts and after capture succeeds but database acknowledgment is lost. Verify no duplicate stock movement, order, capture or ledger entry. Underpayments and stale approvals must not unlock production/release. Verify final balance settlement, refunds/cancellation, inventory preparation and actual J&T/AfterShip staging tracking. Test old orders and saved drafts unchanged. Rehearse migration rollback while retaining historical orders and snapshots.

## Rollback of this unshipped code

Keep the new workflow flag unset. Review/revert only the files listed in the implementation report on the integration branch if needed. Do not reset or delete the pre-existing untracked SQL, scripts, GLB backups or test results. No database rollback is needed for this session: no migration was applied.
