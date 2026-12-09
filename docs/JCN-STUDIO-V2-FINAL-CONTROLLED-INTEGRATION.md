# Studio V2 controlled integration handoff

Local verification: 9 December 2026. Work remains on the existing local branch. This report distinguishes mocked verification from live verification; it is not production approval.

Latest continuation: the dedicated, disabled-workflow offline MAIN preflight now **passes** (exit 0). Existing production/staging environment files and secret values were not changed. The full offline suite is now **362 passed / 363 total**, with the same unrelated layout failure. No live connection or server startup was performed. The dedicated configuration is for the offline preflight only, not for launching the application.

## Completed integration

- Studio V2 designer list/detail responses use explicit field allowlists. The dashboard receives `design_data.review_decision` and `studio_review.model_id`, `variants`, `prints`, `quote`, and `proofs`. Raw production snapshots, approval signatures, customer email/user ID, and standalone private object paths are omitted.
- Detail quotations are calculated by the existing server pricing service. Missing/invalid pricing produces `quote: null`; a displayed quote never authorizes checkout.
- Front/back proofs are signed by the server for 300 seconds, after checking the customer/draft/revision object namespace. Returned URLs must match the configured HTTPS Supabase origin and exact bucket/object, with a token. Database/client-supplied URLs are not trusted. List responses do not sign objects. Responses use `Cache-Control: no-store`.
- Existing staff authentication, database account checks, role checks, pagination, status filtering, and legacy response/preview behavior remain in place. Both existing dashboard renderer implementations were exercised with the sanitized response using a mocked DOM.
- Customer submission and designer review notifications are tested below the outer guard with mocked successful persistence, proving that main-local suppression is independent of the request block. Staging-mode comparisons prove the mocks would observe notification calls. Legacy submission also has main-local notification suppression.
- Main-local middleware was not changed by this task. Only the two existing customer GET endpoints remain allowed. Designer GET/PATCH/preview, customer submission, checkout, orders, cashier, inventory, administrative, provider and email queue endpoints remain blocked.

## Files added or changed in this task

Pre-existing working-copy edits outside this list were preserved.

| Area | Files |
| --- | --- |
| Response and routes | `backend/services/jcn-studio-v2-designer-response.js`, `backend/services/jcn-studio-v2-designer-read-model.js`, `backend/routes/graphic-designer-routes.js` |
| Offline preflight | `scripts/jcn-studio-v2-main-preflight.cjs`, `tests/jcn-studio-v2-main-preflight.test.js` |
| Test discovery safety | `package.json`, `scripts/jcn-studio-v2-staging-artwork-test.cjs`, `scripts/jcn-studio-v2-staging-manifest-test.cjs` |
| Route/authentication/UI compatibility tests | `tests/helpers/studio-route-harness.cjs`, `tests/jcn-studio-v2-designer-get.test.js` |
| Response and isolation tests | `tests/jcn-studio-v2-designer-response.test.js`, `tests/jcn-studio-v2-designer-read-model.test.js`, `tests/jcn-studio-v2-notification-isolation.test.js` |
| Existing fixture repairs | `tests/unified-studio-workflow.test.js`, `tests/unified-studio-review-ui.test.js` |
| Handoff | This document |

The read-only preflight continuation changed only `scripts/jcn-studio-v2-main-preflight.cjs`, its corresponding test file, and this handoff, and added the Git-ignored `.env.studio-v2-main-readonly.local`. The local configuration has seven nonsecret settings and no credentials. No authentication, notification, server safety middleware, layout implementation or layout assertions were changed in this continuation.

The workflow fixture now matches the existing staging project pin but still injects entirely mocked storage/database clients. The UI fixture models the current review mount and confirmation text; unsaved-edit, failed-response, pending-state and disabled-cart checks remain. No runtime customer layout code was changed in this task.

## Automated results

Run from the repository root:

```powershell
npm.cmd test
```

The test script explicitly selects `tests/*.test.js` and `tests/*.test.cjs`. It must not discover executable integration scripts under `scripts/`. Both manual artwork/manifest scripts now also refuse `NODE_TEST_CONTEXT` before reading credentials or reaching any network operation.

Latest result: **363 tests, 362 passed, 1 failed, none skipped**. Output is saved locally in `test-results/main-readonly-preflight-tests.txt`. The earlier integration run (358 tests / 357 passed) remains in `test-results/final-controlled-tests.txt`.

The remaining failure is pre-existing: `tests/jcn-studio-v2-focus-layout.test.js:127`, “Design hides the creation summary and Review reuses it inline.” It expects the summary hidden in Design and nested inside the Review panel. The existing working-copy layout instead retains the drawer in Design and places the summary in the left workspace during Review. This unrelated UI behavior and its original failing test were preserved for an explicit layout decision.

Artwork upload/verification, atomic persistence, review wiring, designer response/read model, designer review routes, notification isolation, main-local safety, and the new GET/authentication/preflight tests pass. Authentication tests execute the actual extracted server middleware with signed synthetic JWTs and mocked account reads; the server module itself is never imported. The route harness verifies absent/expired/invalid credentials, wrong roles, inactive accounts, account lookup failure, ownership filters, invalid IDs/statuses, foreign artwork, bad signer URLs, and legacy behavior. Database/storage write attempts in GET tests are forbidden by the harness.

At baseline, unrestricted Node test discovery attempted to run the two existing manual integration scripts. Both stopped at their environment checks before network calls. Discovery has been restricted and the independent script guard is tested. No live upload, database mutation, notification or payment operation was performed.

## Offline MAIN preflight and effective configuration

```powershell
node scripts/jcn-studio-v2-main-preflight.cjs --env-file .env.studio-v2-main-readonly.local --credentials-file .env
```

The original check of `.env` stopped with `WORKFLOW_MUST_BE_EXPLICITLY_DISABLED`. That file remains unchanged. The command above now succeeds with exit code 0 using the separate local configuration. File hashes checked before and after execution confirmed existing `.env*` files were unchanged; no hashes or credential values were printed.

Required settings in `.env.studio-v2-main-readonly.local`:

| Variable | Exact required value |
| --- | --- |
| `NODE_ENV` | `development` |
| `JCN_STUDIO_V2_REVIEW_ENV` | `main-local` |
| `JCN_STUDIO_V2_MAIN_LOCAL_ENABLED` | `true` |
| `JCN_STUDIO_V2_ATOMIC_STORE_ENABLED` | `true` |
| `JCN_STUDIO_V2_WORKFLOW_ENABLED` | `false` |
| `SUPABASE_URL` | `https://wxnhqntrydzzwzwrqghk.supabase.co` |
| `JCN_STUDIO_V2_MAIN_SUPABASE_URL` | `https://wxnhqntrydzzwzwrqghk.supabase.co` |

`SUPABASE_SERVICE_ROLE_KEY` and `JWT_SECRET` must be nonempty in the explicitly selected credential source. Only those two values are imported into the effective configuration in memory; they are never copied to the local file or printed. The source's `SUPABASE_URL` must match the local project pin. Its workflow flags and PayPal, AfterShip and email credentials are not imported. Atomic-store `true` satisfies the existing environment validator; workflow `false` and the unchanged main-local guard still block mutation routes.

Additional fail-closed conditions:

- The dedicated settings file may contain only the seven listed keys, with no secrets or unrelated provider settings.
- Conflicting inherited values for any of those settings or the two credentials produce `INHERITED_ENVIRONMENT_CONFLICT`. Missing file values are not filled from the parent environment. Identical inherited values are accepted. This intentionally replaces the old preflight's silent inherited-variable precedence; application dotenv behavior itself is unchanged.
- `JCN_ENV_FILE`, if present, must resolve to the selected settings file. `DOTENV_CONFIG_*` overrides are rejected. Nonempty `VERCEL`, `VERCEL_ENV`, or `VERCEL_TARGET_ENV` are rejected; an inherited hosted context cannot be hidden by the file.
- The credential source and dedicated settings must be separate files. All paths are explicit; there is no automatic fallback to `.env` and no call to `dotenv.config()`.
- The existing guard must occur exactly once, precede API routes, allow only the two customer GETs, and block the probed mutation/provider paths. The main-local bind address must evaluate to `127.0.0.1`.

The actual safe report shows `configuration_passed`, `main_project_pin_matches`, `guard_probe_passed`, `loopback_binding_verified`, and `inherited_conflicts_rejected` true; `workflow_enabled`, `server_started`, `process_environment_modified`, and `designer_get_enabled_in_main_local` false; `network_calls: 0`. It includes only the nonsecret effective settings above. Focused preflight/safety/notification tests: **35 passed, 0 failed**.

This preflight only parses the selected files and server source. It does not import/start the server or a Supabase client, execute SQL, inspect remote tables, sign/upload files, or contact providers. The local settings file is Git-ignored by the existing `.env.*` rule and deliberately lacks credentials, so it is not a standalone server configuration. Do not point a server launcher at it or assume that a successful preflight has disabled the workflow in the parent shell or existing `.env`.

Passing the preflight does **not** verify credential authenticity/project membership, live schema/RPC installation, RLS, Storage policies, transactional behavior, or browser rendering. Those report fields deliberately remain false. MAIN schema/RPC installation is user-reported, not independently verified during this task.

## Manual gates before any live-main integration

1. Review the local diff and resolve the existing layout/test discrepancy separately. Run `npm.cmd test` again after any further changes. Do not push, merge or deploy as part of this handoff.
2. Use the dedicated local configuration and explicit credential-source command above. Do not edit the existing `.env`, staging configuration or secret values. If a conflict error occurs, resolve it in a dedicated child process or shell; do not silently overwrite global settings. Keep the workflow `false` throughout.
3. Rerun the command above immediately before any proposed connection test. Require exit code 0, `configuration_passed`, `guard_probe_passed`, and `loopback_binding_verified` true. This command does not start an integration session.
4. Before authorizing network access, independently confirm the selected credentials belong to MAIN and review schema-only evidence for the existing tables/RPCs, ownership/RLS policies, private preview bucket and signing permissions. No SQL or schema modification is authorized by this handoff. Reconcile that evidence with the atomic-store and artwork verifier contracts.
5. Approve a narrowly scoped read-only session with existing synthetic test records and authenticated test accounts. Review application startup behavior before manually launching anything. The current guard permits only customer `GET /api/customer/studio/session` and `GET /api/customer/studio-v2/reviews`; verify owner filtering with existing tokens. Login POSTs and all mutations remain blocked. Do not bypass the guard to obtain tokens or seed data.
6. Designer GET integration remains blocked in main-local by design. Testing it against MAIN requires a separately reviewed, explicitly authorized read-only allowlist change and review of private proof signing, TTL expiry and account authorization. That change is **not** included here. Validate both front/back views, pricing and legacy requests before considering any mutation phase.
7. Customer submission/designer PATCH and any transactional tests require separate authorization, an approved fixture/cleanup plan and verified database contracts. Prefer an isolated database populated with the existing schema and sanitized fixtures; do not invent replacement RPCs. Relevant fixtures include active customer/designer/legacy accounts, mapped products/pricing/stock, owner-scoped proof manifests, review/version/idempotency records and both valid/conflicting review revisions. Verify atomic rollback, concurrency, idempotency, ownership, and approval invalidation there before proposing MAIN writes. Keep live PayPal/AfterShip, email and notification delivery disconnected throughout that phase.

## Exact next authorized connection test (not executed)

The next bounded check can be a standalone connection probe, without starting the application. It is distinct from customer/designer route testing in steps 5-6 above.

1. Obtain explicit authorization for **one read-only HTTPS GET** to the pinned MAIN project, using the existing server credential in memory. The proposed target is `/rest/v1/graphic_design_requests?select=id&limit=0`. No customer rows should be returned. Confirm the source credential belongs to MAIN privately before using it; matching the URL alone does not establish this.
2. Prepare/review a standalone runner that calls this same offline preflight and uses its explicit-source resolver, with a fixed HTTPS origin/path, redirects forbidden, a short timeout, no retries, and no caller-supplied URL/query. Allow only GET. Do not import `server.js`, application routers, notification/payment services, or the application Supabase singleton. Do not inherit provider credentials. The runner has **not** been added or executed by this continuation.
3. Review the exact request and server-side authentication headers appropriate to the existing key format before execution. Keep headers/keys out of stdout, exception dumps, shell command arguments, browser code and stored reports. Do not create accounts, tokens or fixtures for this check.
4. Once explicitly authorized, run only that standalone probe. Require HTTP 200 and the expected empty JSON array; record only status, pass/fail and timestamp. Any redirect, timeout, unexpected content or permission error ends the check. Do not automatically retry, change permissions, call RPCs, query additional tables or fall back to another project/key.
5. A passing result verifies only reachability and credential/table-read access for that request. It does not prove customer ownership/RLS (a service credential can bypass RLS), schema completeness, atomic RPC correctness, private Storage behavior, or readiness for writes. Review schema-only evidence and request separate approval for any additional reads. Keep the application stopped and workflow disabled until the separate route-testing plan is approved.

## Remaining security limits

- Signed proof URLs are temporary bearer capabilities and necessarily contain an encoded object location. No independent raw object path or source artwork is returned. Authorized viewers can still copy/download a proof while its URL is valid; do not log URLs or tokens.
- Legacy response behavior is intentionally preserved, including its existing fields and preview TTL. This task does not claim to sanitize every legacy record or audit the full application.
- Mocked tests do not prove live RLS/RPC behavior, service-key validity, storage policy enforcement, or transactional integration with orders/payments/inventory/logistics.
- Current disposition: the isolated offline configuration preflight passes; no live connection has been attempted or authorized by this continuation. Live credential/schema evidence and explicit authorization gates remain. Production readiness is not established.
