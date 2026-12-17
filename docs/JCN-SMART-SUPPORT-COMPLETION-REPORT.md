# JCN Smart Support completion report

Date: 2026-12-15 (Asia/Manila). Repository: original JCN-Apparel-System. Branch: `main`. HEAD: `b1a338a7018d8713c80fa8516cd501d60243070d`.

Application changes are implemented and the automated regression suite passes. **Production is not ready to enable:** explicit human requests require the review-only database change below, which has not been applied or executed against a database. Vercel configuration and live acceptance also remain approval gates. The main Supabase master switch remains **false**, mode **hybrid**.

## Delivered behavior

| Area | Result |
| --- | --- |
| Inventory | Fresh database reads for garment and contextual size/color questions. Shared-size quantities are explicitly labeled as shared across colors. Exact quantities use the existing active variant catalog RPC and require a complete, reconciled matrix. Draft allocations are never reported as live exact stock. Missing, malformed, or inconsistent records produce an unverified response, not invented zero stock. |
| Prices | Current catalog prices, applicable catalog sale pricing, budget filtering and bounded quantity subtotals. Missing prices are not treated as free. Printing, shipping and bulk pricing are not invented. |
| Personal inquiries | Orders are filtered by the verified conversation customer's `user_id`, including explicit order IDs/references and payment follow-ups. Replies show recorded status, payment status/method, total, tracking number/courier and tracking timestamp when present. They do not call a payment provider, modify an order, promise an ETA, or describe stored tracking as a fresh courier scan. |
| Human requests | English/Filipino request recognition and a customer “Request staff” button use the persisted message flow and retry key. The new atomic RPC validates ownership and the master switch, queues a request, cancels an obsolete AI claim, supports requests before the first AI answer, and records an honest queue notice. AI-only rejects handover through a truthful system notice. These database transitions remain blocked until migration approval. |
| Staff live chat | Existing persisted replies, assignment by acceptance, transfer to a verified live staff account, return to AI, resolution, availability and presence checks were retained and regression tested. The draft inbox/lifecycle changes allow staff to see and accept explicit requests before an AI answer. Transfer continues to use a staff account ID. |
| Administration | Existing version-checked settings and four modes remain. Added an authenticated Admin operational endpoint and settings-page control showing aggregate conversation counts and last worker outcome/timestamps. Active Admin presence is revalidated through the existing settings RPC. No lease tokens, message content or customer identities are returned. |
| Response/UI improvements | Dedicated deterministic Smart Support response handler; context follows customer messages and resets at order/staff/design topic changes. Design-creation requests link users conceptually to Customization. Added a wrapping customer toolbar and truthful request control. Protected AI Customization, BodyFit and 3D design implementation files were not changed. |
| Vercel scheduling | Added an awaited GET worker endpoint and one-minute cron definition. Requires a strong bearer secret, production environment, the main project, API/runtime/cron flags and enabled database setting. Uses the existing database lease for concurrency. Partial, failed, lost-lease and unknown outcomes fail closed. No background timer was added for hosted execution. |

The inventory results are snapshots at reply time, not reservations or a push subscription. Catalog replies show up to six products and ask for a product name to narrow larger results. Order summaries show up to three recent records. The worker currently processes four conversations per invocation with concurrency two; one-minute scheduling therefore introduces queue delay and requires a capacity review before larger traffic.

## Baseline and verification

The exact historical “Step 3.9B / 121/121” command or artifact was not present in the inspected repository and was not supplied during this run. It cannot be independently identified. All available tests were run before implementation, preserving the existing tests and uncommitted work.

| Check | Result |
| --- | --- |
| Full pre-change baseline | 1,449 tests: 1,437 passed, 11 failed, 1 skipped |
| Smart Support pre-change baseline | 607 tests: 606 passed, 0 failed, 1 skipped |
| Final full regression | 1,486 tests: **1,485 passed, 0 failed, 1 skipped** |
| Final focused Smart Support regression | 644 tests: **643 passed, 0 failed, 1 skipped** |
| Added completion tests | 36 tests covering inventory truthfulness, contextual inquiry, price calculations, ownership isolation, unknown references, staff request routing, missing migration behavior, worker authentication/environment gates, master-switch behavior, Admin authorization and stale sessions |
| Customer UI | Added staff-button dispatch/state test; existing composer, polling, rendering and session tests retained |
| Main Supabase read-only smoke | Stock read, price read and customer-owned order projection passed; synthetic all-zero customer ID returned no records; master false before and after; no writes |
| Main Supabase security metadata | RLS enabled on all five Support tables; no `PUBLIC`, `anon` or `authenticated` Support table grants or Support RPC execution grants |
| Syntax/patch hygiene | Server and new services pass `node --check`; `git diff --check` passes |

The 11 baseline failures were repaired without changing Studio behavior: seven Admin test mocks lacked the document event API used by existing Support presence code; three Studio registration tests lacked the existing Support imports/app locals; one generated-Admin-view comparison was stale. Regenerating Admin views added only the two-line Support portal integration to three pages. No existing assertions were removed or weakened.

Commands:

```text
node --test --test-reporter=tap tests/*.test.js tests/*.test.cjs
node --test --test-reporter=tap tests/jcn-support*.test.js tests/jcn-smart-support*.test.js
node scripts/jcn-support-readonly-smoke.cjs
```

Evidence is in `test-results/smart-support-baseline.tap`, `smart-support-focused-baseline.tap`, `smart-support-final.tap`, and `smart-support-focused-final.tap`. These local result files are ignored by Git. The read-only smoke required network permission after the sandboxed network attempt failed; the approved run passed without printing credentials or records.

The single skipped test is the isolated PostgreSQL HTTP/runtime acceptance test. Its temporary database environment is not configured. The new SQL has been reviewed but not applied, compiled or exercised in PostgreSQL. Automated HTTP/UI tests use synthetic fixtures. Browser acceptance with real staff/customer sessions and production cron execution have not been performed; do not interpret passing mocks as those live acceptances.

## Database requirements and approval boundary

Review `sql/jcn_smart_support_human_request_REVIEW_ONLY.sql` before any installation. It adds:

1. `jcn_support_conversations.human_requested` and a trigger clearing it when leaving the waiting state.
2. `jcn_support_request_human_v1(text, uuid, uuid, text)`, using the existing append operation and retry identity within one transaction.
3. Request-aware replacements of dispatch, lifecycle acceptance and staff inbox functions, prepared from the current main database definitions. Existing security and session checks remain.
4. Explicit revocation of public execution on the new functions, with execution granted to `service_role` only.

No table, function, migration, setting, conversation, order, stock or payment record was changed on main Supabase. The inventory/order/operational reads use existing schema and do not require a migration. Explicit human requests deliberately fail closed if their RPC is absent; do not enable the completed application against the old schema.

Before approval, recompare the three replaced functions with current database definitions to avoid overwriting later database work. Validate the draft SQL and concurrency/timeout behavior in an explicitly approved isolated PostgreSQL fixture, then obtain approval for the main migration. Keep the master switch disabled. Test queued request visibility, first-request acceptance, simultaneous acceptance, in-flight AI cancellation, retry deduplication, unavailable staff, timeout, transfer, return to AI and all four modes before enabling production.

## Production configuration and remaining blockers

`vercel.json` defines `GET /api/internal/support/worker` every minute. Vercel sends `Authorization: Bearer <CRON_SECRET>` for cron calls. Configure a random 32–256 character printable secret in Production environment variables; never place it in source or a browser bundle. See [Vercel cron authentication](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs).

Required flags are `JCN_SMART_SUPPORT_API_ENABLED=true`, `JCN_SMART_SUPPORT_RUNTIME_ENABLED=true`, and `JCN_SMART_SUPPORT_CRON_ENABLED=true`. The endpoint also requires `VERCEL=1`, `VERCEL_ENV=production`, `NODE_ENV=production`, the main Supabase project, and an enabled database setting. Leave the database setting false until acceptance is approved. Local scheduler flags are not a production scheduler.

The one-minute cron configuration requires a plan supporting that frequency: Vercel documents once-per-day scheduling on Hobby and once-per-minute on Pro/Enterprise. The actual project plan and function-duration configuration were not inspected or changed. Verify an execution budget sufficient for the existing bounded worker and its database lease before deployment. See [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) and [Express on Vercel](https://vercel.com/docs/frameworks/backend/express).

Outstanding gates: SQL validation and migration approval; Vercel plan/environment/duration verification; approved deployment; live multi-session acceptance; explicit master-switch enablement. **No Git push or Vercel deployment was performed.**

## Files changed in this completion batch

- `backend/services/jcn-support-inquiries.js` — new verified response handler.
- `backend/services/jcn-support-cron.js` — new protected hosted worker handler.
- `backend/services/jcn-support-customer.js` — explicit-request RPC selection.
- `backend/services/jcn-support-chatbot-provider.js` — passes cancellation signal to handler.
- `backend/routes/jcn-smart-support-settings.js` — Admin operational summary.
- `server.js` — dedicated Support handler and guarded cron registration; existing uncommitted inquiry/price integration retained.
- `customer/js/jcn-smart-support-ui.js`, `customer/css/jcn-smart-support.css` — request button and toolbar wrapping.
- `shared/js/jcn-smart-support-settings.js` — operational status client and control.
- `admin/html/admin-operations-cashier.html`, `admin-operations-products.html`, `admin-operations-design.html` — generated Support portal hooks only.
- Corresponding six files under `public/` synchronized after comparing their existing contents.
- `sql/jcn_smart_support_human_request_REVIEW_ONLY.sql` — unapplied database change.
- `vercel.json` — cron schedule, not deployed.
- `scripts/jcn-support-readonly-smoke.cjs` — reusable read-only main validation, excluded from default synthetic tests.
- `tests/jcn-support-completion.test.js`, `tests/jcn-support-ui.test.js`, `tests/jcn-support-runtime.test.js` — new acceptance coverage and runtime fixture update.
- `tests/jcn-admin-operations.test.js`, `tests/jcn-studio-v2-integration.test.js` — baseline test-environment repairs only.
- `tests/jcn-support-http-runtime-local.test.js`, `tests/jcn-support-http-runtime-fixture-local.sql` — allow the new request RPC and include its draft SQL in the guarded disposable fixture for approved database acceptance; not executed in this run.
- This completion report.

The previously uncommitted price/context services, public Support assets, Admin presence/navigation changes and other dirty files remain. Nothing was staged, committed, reset, stashed or pushed. The branch and HEAD are unchanged. The complete final worktree status is recorded below.

## Final Git status

```text
 M admin/html/admin-operations-cashier.html
 M admin/html/admin-operations-design.html
 M admin/html/admin-operations-products.html
 M backend/routes/jcn-smart-support-settings.js
 M backend/services/jcn-support-chatbot-provider.js
 M backend/services/jcn-support-customer.js
 M customer/css/jcn-smart-support.css
 M customer/js/jcn-smart-support-ui.js
 M public/Cashier/html/cashier-dashboard.html
 M public/Inventory/html/inventory-product.html
 M public/admin/html/admin-dashboard.html
 M public/admin/html/admin-operations-cashier.html
 M public/admin/html/admin-operations-design.html
 M public/admin/html/admin-operations-products.html
 M public/admin/html/announcement.html
 M public/admin/html/manage-staff.html
 M public/admin/html/manage-user.html
 M public/admin/html/reports.html
 M public/admin/html/settings.html
 M public/admin/js/admin-operations-session.js
 M public/admin/js/announcement.js
 M public/admin/js/manage-staff.js
 M public/admin/js/manage-user.js
 M public/admin/js/reports.js
 M public/admin/js/script.js
 M public/admin/js/settings.js
 M public/customer/js/chatbot.js
 M public/graphic-designer/html/designer-dashboard.html
 M server.js
 M shared/js/jcn-smart-support-settings.js
 M tests/jcn-admin-operations.test.js
 M tests/jcn-studio-v2-integration.test.js
 M tests/jcn-support-http-runtime-fixture-local.sql
 M tests/jcn-support-http-runtime-local.test.js
 M tests/jcn-support-runtime.test.js
 M tests/jcn-support-ui.test.js
?? backend/services/jcn-support-cron.js
?? backend/services/jcn-support-inquiries.js
?? backend/services/jcn-support-inquiry-context.js
?? backend/services/jcn-support-price-help.js
?? docs/JCN-SMART-SUPPORT-COMPLETION-REPORT.md
?? public/admin/js/jcn-admin-support-presence.js
?? public/customer/css/jcn-smart-support.css
?? public/customer/js/jcn-smart-support-client.js
?? public/customer/js/jcn-smart-support-ui.js
?? public/shared/jcn-smart-support-settings.html
?? public/shared/jcn-smart-support-staff.css
?? public/shared/jcn-smart-support-staff.html
?? public/shared/js/jcn-smart-support-page-presence.js
?? public/shared/js/jcn-smart-support-portal.js
?? public/shared/js/jcn-smart-support-settings.js
?? public/shared/js/jcn-smart-support-staff.js
?? scripts/jcn-support-readonly-smoke.cjs
?? sql/jcn_smart_support_human_request_REVIEW_ONLY.sql
?? tests/jcn-support-completion.test.js
?? tests/jcn-support-inquiry-context.test.js
?? tests/jcn-support-price-help.test.js
?? vercel.json
```
