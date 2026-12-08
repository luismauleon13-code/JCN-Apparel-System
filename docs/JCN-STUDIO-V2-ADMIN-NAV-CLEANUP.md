# JCN Studio V2 Admin legacy navigation cleanup

**PASS.** The legacy Admin Manage Orders page no longer displays the retired Products or Manage Products links. Inventory Staff product management remains at `/Inventory/html/inventory-product.html`.

The work used the isolated `jcn-studio-v2-main-integration` workspace on `feature/personal-fit-studio-v2-main-integration`, based on `85e27fa174114f9c105bf0841f32001ad56d3576`. The original main refs and original feature-worktree status matched their pre-cleanup values.

[Navigation role review](JCN-STUDIO-V2-NAV-ROLE-REVIEW.md) · [Asset parity baseline](JCN-STUDIO-V2-ASSET-PARITY.md)

## Changed files

| File | Change |
| --- | --- |
| `scripts/legacy-public/admin/html/manage-order.html` | Removed the top bar **Products** link and the sidebar **Manage Products** link. Four lines were removed. The rest of the page retained its bytes. |
| `public/admin/html/manage-order.html` | Regenerated from the updated input using the existing public build. It matches the input byte for byte. |
| `docs/JCN-STUDIO-V2-ADMIN-NAV-CLEANUP.md` | Recorded the change and verification. |

## Verification

| Check | Result |
| --- | --- |
| Retired Admin product page | **PASS** — the page is absent and the application scan found zero stale references. Historical Markdown reports retain the original audit evidence. |
| Admin and Inventory navigation | **PASS** — all 120 local link and asset destinations resolved across 13 Admin, Inventory, and staff-login pages. The preserved pages include Orders, Dashboard, Customers, Staff, Reports, Settings, and Announcements. All four Inventory product links resolve. |
| Clean public build | **PASS** — `npm.cmd run build` in a temporary source copy produced all 165 expected public files. Of these, 164 match the previous bytes and the one approved Manage Orders mirror matches its edited source. |
| Studio V2 | **PASS** — all 38 Studio V2 mirrors matched their canonical inputs, and all 32 local destinations on the Studio entry resolved. |
| Existing offline suite | **PASS** — `node --test` passed 70 tests, with 0 failures and 0 skips. `git diff --check HEAD` passed. |
| Existing order behavior | **PASS** for source preservation. The Orders page's scripts and order logic match their pre-cleanup bytes. Authenticated order workflows were **NOT TESTED**. |

The build ran without overwriting the existing `public/` tree. Only the verified Manage Orders mirror was copied back from the temporary output. Hash verification matched all 373 other pre-cleanup files. The changes remain uncommitted in the isolated integration workspace.
