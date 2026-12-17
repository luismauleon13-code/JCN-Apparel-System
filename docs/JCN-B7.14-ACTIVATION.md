# B7.13H / B7.14 activation and actual browser verification

Implementation is prepared locally. MAIN migrations and activation have **not** been applied. No payment, shipment registration, push or deployment was performed.

The pre-edit source backup is `C:\Users\user\AppData\Local\Temp\JCN-B7.13H-B7.14-before-20261217-100206` (796 tracked/untracked files plus the working-tree patch). Existing uncommitted work was retained. No `.env` file was changed.

## Install on MAIN, with Express stopped

1. Stop the existing Express process using Ctrl+C in its terminal. Stop Go Live before changing its proxy settings. Do not terminate an unrelated process occupying a port.
2. In [MAIN SQL Editor](https://supabase.com/dashboard/project/wxnhqntrydzzwzwrqghk/sql/new), run the **entire** `sql/JCN-B7.13H-B7.14-Commercial-Integration.sql` file once. It requires B7.13G and disabled commercial flags. It preserves the legacy write guard, ledger/refund/reservation guards and dedicated gateway ownership. If it errors, the transaction rolls back; keep Express stopped and retain the full error.
3. Run `sql/JCN-B7.14-Verify-Commercial.sql`. The activation flags must still be false. Both checkout plan INSERT policies must contain `bulk-one-peso-full-v1`. The logistics gateway owner must be `jcn_bulk_staff_executor_v1`; summary/readiness gateway owners must be `jcn_bulk_checkout_executor_v1`.

The install adds a private durable shipment claim and a narrowly scoped staff gateway. Only the first claim can submit a registration. Retries look up the existing provider tracking; they do not blindly POST again. Courier ID, order ID, number and `jtexpress-ph` must match before binding. Existing duplicate tracking records are left untouched; new conflicting assignments are rejected.

## Local readiness commands

Run in the existing repository's PowerShell terminal:

```powershell
Set-Location -LiteralPath 'C:\Users\user\OneDrive\Desktop\JCN Clothing system\JCN-Apparel-System'
npm run check:commercial
node --test tests/jcn-commercial-final.test.cjs
```

Use the existing B7.13G dedicated-role secrets. They are absent from the current `.env` and this agent's process environment. If your existing launch terminal already has them, keep using that terminal. Otherwise, these commands enter them only into this PowerShell process and its Node children; they do not save them to source or print them:

```powershell
function Set-JcnSessionSecret([string]$Name) {
    $secure = Read-Host "Existing $Name" -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        [Environment]::SetEnvironmentVariable($Name, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer), 'Process')
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}
Set-JcnSessionSecret 'JCN_BULK_DB_PASSWORD'
Set-JcnSessionSecret 'JCN_BULK_CHECKOUT_DB_PASSWORD'
Set-JcnSessionSecret 'JCN_BULK_STAFF_DB_PASSWORD'
$env:JCN_BULK_DB_CA_PATH = Read-Host 'Existing absolute Supabase CA certificate path'
if (-not (Test-Path -LiteralPath $env:JCN_BULK_DB_CA_PATH -PathType Leaf)) { throw 'CA certificate not found' }
node scripts/jcn-commercial-local.cjs --check
if ($LASTEXITCODE -ne 0) { throw 'Disabled readiness failed; do not activate yet' }
```

If an existing dotenv file already contains the complete approved configuration, set `$env:JCN_ENV_FILE` to that existing file instead. Do not use the readonly/staging configuration. The launcher uses the existing regular PayPal merchant ID when the bulk merchant ID is absent, since both use the same Live application. A separate configured bulk merchant ID is preserved and checked on every provider response. No credential is generated or rotated.

Disabled readiness uses TLS certificate verification and read-only transactions for the three dedicated logins. It checks scoped function permissions and confirms MAIN's three release flags are off. It does not create orders, call PayPal/AfterShip, or prove an actual payment succeeded.

## Final activation

After disabled readiness passes, run **all of** `sql/JCN-B7.14-Activate-Commercial.sql` in MAIN SQL Editor. Expected result:

| Field | Value |
|---|---|
| activation_enabled | true |
| commercial_promotion_enabled | true |
| commercial_full_payment_enabled | true |
| prepayment_enabled | true |
| authorized_test_order_id | null |

Then, in the same PowerShell terminal with the existing secrets:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 5000,5500 -ErrorAction SilentlyContinue |
    Select-Object LocalAddress,LocalPort,OwningProcess
node scripts/jcn-commercial-local.cjs --enable-commercial --check
if ($LASTEXITCODE -ne 0) { throw 'Active readiness failed; do not start checkout' }
npm run start:commercial
```

The launcher overrides the old `.env` port only in its process: Express binds `127.0.0.1:5000`. It enables the existing bulk payment, staff, refund and logistics release flags together, rejects a nonempty obsolete test-order restriction, and checks database flags before loading Express. It does not modify `.env` or activate the database.

Click **Go Live** in VS Code. The checked-in workspace settings bind Go Live to `127.0.0.1:5500` and proxy `/api` to `http://127.0.0.1:5000/api`, preserving the original Host header. Open **http://localhost:5500**, not the `127.0.0.1` browser URL, to preserve the PayPal callback/localStorage origin. Static files remain on Go Live. Do not run another Express process on 5500.

In a second PowerShell terminal, confirm the proxy reaches authenticated Express routes:

```powershell
curl.exe -i http://localhost:5500/api/customer/studio-v2/bulk-integration/status
curl.exe -i http://localhost:5500/api/paypal/regular/capabilities
```

Both requests should return **401 JSON** without a customer token. HTML, a static 404 or connection failure means Go Live/proxy/startup must be corrected before checkout. These commands cannot initiate a payment.

## Actual browser verification

Use existing accounts, approved designs and actual orders. No demo account or dummy order is needed. You perform and approve actual PayPal checkout yourself.

1. **Checkout:** for 10–30 customized pieces, confirm the original merchandise subtotal and shipping fee. Confirm the 50% downpayment display is half the merchandise subtotal plus all shipping; Full Payment displays the original total. Exact size/color stock must be available. An unavailable variant must block reservation/payment rather than use another variant.
2. **Initial downpayment:** select Downpayment and proceed directly to PayPal. Confirm the actual charge is PHP 1.00 before approving. On return, My Orders must verify server-side and show `Partially Paid`, PHP 1.00 actually captured and PHP 1.00 scheduled remainder. Original amounts and promotion remain separate.
3. **Preparation:** cashier verifies the order, then Inventory starts preparation. Ready to Ship and cashier release must remain blocked until final settlement.
4. **Remaining payment:** pay the remaining PHP 1.00 from My Orders. Return verification must produce `Paid`, two distinct verified captures, PHP 2.00 collected and zero scheduled remainder. Reopening the return URL must not create another capture.
5. **Full Payment:** when an actual approved order requires full payment, select Full Payment. One verified PHP 1.00 capture must settle it. There must be no balance payment action or second capture.
6. **Logistics:** Inventory marks the fully settled order Ready to Ship. Enter the real J&T airway-bill number. Repeating the same registration must reuse it; another order must not claim the same number. A different courier/order response must not bind. Customer tracking should show real AfterShip checkpoints.
7. **Handover:** cashier confirms release only after actual physical handover. A provider scan before handover must keep the order at To Ship and leave release available. After handover, refresh tracking: a moving/delivered parcel becomes To Receive. Customer receipt confirmation requires a fresh Delivered provider response and saved cashier release.
8. **Accounting:** compare My Orders, cashier ledger, receipt and Admin Reports. Preserve original order value and configured promotional discount; full payment has PHP 1.00 actual collection, downpayment plus remaining payment has PHP 2.00. Admin reports additionally show actual captures and refunds separately, with net collection in totals. Report periods continue to group orders by their existing order creation date.
9. **Regular orders:** confirm an existing regular order still uses the regular PayPal proof and J&T path. Bulk orders must not fall back to legacy updates if their dedicated workflow fails.

Do not submit another payment following an uncertain response. Reopen My Orders and verify the existing payment. A tracking claim with no discoverable AfterShip record remains held for reconciliation; it is deliberately not retried with another POST. Inspect AfterShip using the same tracking number/order ID before changing anything. No automated claim deletion/reset is provided.

## Checks completed and limits

- Source syntax checks pass; the modified customer source/public copies are identical. The report display change was applied separately to source/public to retain existing public-directory edits.
- 16 focused offline tests pass for promotional payment stages, merchant/amount validation, replay, uncertain capture outcome, logistics authorization, duplicate claims, provider binding and reporting.
- Full suite: **1,467 passed, 70 failed, 1 skipped**. The untouched backup has **1,451 passed, the same 70 failed, 1 skipped**; there are no newly failing test names. The old failures remain unresolved and must not be represented as a clean suite.
- Read-only MAIN inspection confirmed the B7.13G guards/owners, disabled activation, full-payment RLS blocker and one existing duplicate tracking-number group. No historical records were changed.
- A temporary run of the actual Express source on 5000, with payment gates and both background schedulers disabled, returned the expected 401 for customer/regular-payment capabilities, 400 for an incomplete PayPal return, and 404 for a foreign origin. Static My Orders returned 200. The smoke process was stopped afterward. The existing VS Code Go Live instance on 5500 still returned a static API 404 because it had not reloaded the new proxy settings; **stop and restart Go Live** before final browser verification. The existing VS Code process was not stopped by the agent.
- SQL has been reviewed against the live catalog but has **not been installed or executed**. Database compilation, the new gateway's permissions and actual lifecycle behavior must be verified after you run it. Local dedicated-login readiness is currently blocked by the missing three passwords and CA path. Live PayPal, AfterShip and Go Live browser behavior remain for your actual verification.

Provider references used during review: [AfterShip create tracking](https://www.aftership.com/docs/tracking/sxafu5cay1usl-create-a-tracking), [AfterShip 2026-07 migration](https://www.aftership.com/docs/tracking/2026-07/migration-guide), [PayPal Orders v2](https://developer.paypal.com/api/orders/v2), [Supabase function permissions](https://supabase.com/docs/guides/database/functions).

## Disable if necessary

Stop Express, then run `sql/JCN-B7.14-Disable-Commercial.sql` on MAIN. Restart with `node scripts/jcn-commercial-local.cjs` for disabled payment/logistics gates. This preserves ledger history, stock reservations, refund holds and shipment claims. An uncertain in-flight payment still needs reconciliation; disabling flags does not refund or cancel it.
