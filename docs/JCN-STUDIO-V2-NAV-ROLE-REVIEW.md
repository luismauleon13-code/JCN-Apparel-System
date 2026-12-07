# JCN Studio V2 Admin navigation role review

**Role assignment verified. Two stale Admin links remain in the legacy Manage Orders page.** The confirmed project decision assigns product management to Inventory Staff and retires the Admin Manage Product page. The source and pinned `main` at `85e27fa174114f9c105bf0841f32001ad56d3576` both reflect the page removal. This review covers the isolated `feature/personal-fit-studio-v2-main-integration` branch.

## Findings

| Navigation category | Result | Evidence |
| --- | --- | --- |
| Intentionally retired Admin destination | **PASS** | `/admin/html/manage-product.html` is absent from canonical source, build inputs, public output, and the pinned tree. The owner confirmed its intentional removal. |
| Stale Admin links | **FAIL** | The Manage Orders top bar **Products** control and sidebar **Manage Products** control both target `manage-product.html`. These are the only two visible occurrences. They are duplicated in the build input and its public mirror. |
| Other Admin destinations | **PASS** | The local link scan found no unresolved targets for Orders (`manage-order.html`), customers (`manage-user.html`), staff (`manage-staff.html`), reports, dashboard, settings, login, or announcements. The legacy Orders page remains present at its existing URL. |
| Inventory product management | **PASS** | Inventory's Manage Products links resolve to `/Inventory/html/inventory-product.html`. Both management and staff login routing select that page for `inventory_staff`. |
| Authenticated behavior | **NOT TESTED** | This was a static review of page targets and source routing. The existing Inventory client and backend also recognize `admin` for authorized access. That compatibility remains separate from navigation ownership. |

The review scanned local `href` and `src` destinations across 13 served HTML pages covering Admin, Inventory, and staff login. The only unresolved target was the retired Admin URL. The previous report correctly identified the URL, and the confirmed decision changes the classification of its absence from a missing-page defect to expected removal. The two rendered controls still fail navigation validation. Current automated build checks validate the Studio page's local references and the presence of the legacy Admin file. The earlier Admin finding came from a separate static scan.

[Previous parity finding](JCN-STUDIO-V2-ASSET-PARITY.md#verification) · [Inventory login routing](../staff/js/staff-login.js#L7) · [Management login routing](../admin/js/management-login.js#L16) · [Inventory role compatibility](../backend/routes/inventory.js#L28)

## Exact locations and proposed cleanup

| File | References | Proposed action after separate approval |
| --- | --- | --- |
| `scripts/legacy-public/admin/html/manage-order.html` | Line 38 in the top bar and lines 62–64 in the sidebar | Remove the two obsolete product controls from the legacy build input. Preserve the Orders page and its other menu items and behavior. |
| `public/admin/html/manage-order.html` | The same locations in the byte-identical public mirror | Regenerate this mirror from the corrected build input and reverify parity for all other files. |

The prior parity document also names `manage-product.html` as historical evidence. Validation should require the retired page to remain absent, flag any visible links to it, and continue checking that the active Admin and Inventory destinations resolve. The Inventory product links already point to the approved destination. The proposed fix is limited to the two Admin controls and their generated mirror.

[Legacy build input](../scripts/legacy-public/admin/html/manage-order.html#L38) · [Public mirror](../public/admin/html/manage-order.html#L38) · [Studio build validation](../scripts/prepare-public.js#L106)

This report is the only workspace change from the review. Application files, Studio V2 assets, original main refs, and the original feature worktree matched their pre-review state.
