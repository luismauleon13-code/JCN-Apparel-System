# JCN Studio V2 legacy asset parity

**Legacy public parity PASS. Studio V2 asset parity PASS.** A clean build reproduced all 165 expected public files byte for byte. The isolated integration branch is `feature/personal-fit-studio-v2-main-integration` at `85e27fa174114f9c105bf0841f32001ad56d3576`.

[Studio V2 merge audit](../../docs/JCN-STUDIO-V2-TO-MAIN-MERGE-AUDIT.md) · [Local integration report](JCN-STUDIO-V2-LOCAL-INTEGRATION.md)

## Cause and resolution

`scripts/prepare-public.js` recursively copied the canonical frontend directories into `public/`. A clean output had no input files for the five legacy public-only paths. For the two Inventory mirrors, the same recursive copy selected the different canonical scripts. The current Express static root serves `public/`, and all seven existing public files match the pinned main Git blobs.

The build now takes these seven paths from an explicit set of preserved inputs under `scripts/legacy-public/`. It validates the inputs before copying, skips those paths in the canonical copy, and checks that they exist in the output. Each added input uses the exact bytes of its verified public counterpart.

| Public path | Previous clean-build result | Pinned main Git blob |
| --- | --- | --- |
| `public/admin/css/manage-order.css` | Missing canonical input | `8dfd35f2e6064eb483056e55bc4aa867c054a9eb` |
| `public/admin/html/manage-order.html` | Missing canonical input | `2741d28ad342214af242c9b08b360a3ca7831105` |
| `public/Inventory/css/stock-management.css` | Missing canonical input | `ba2f9c1ad02485cf025e68b7d9988eea2da1d431` |
| `public/Inventory/html/stock-management.html` | Missing canonical input | `9c9ccca4d569ab482e63b9f25e88a4a2e84639a5` |
| `public/Inventory/js/stock-management.js` | Missing canonical input | `36bb3071b7186c0d4138cd99d982a8949d09824b` |
| `public/Inventory/js/order-preparation.js` | Different canonical source | `111a26b7e24ee2ab8c33b70f51083c903807cefb` |
| `public/Inventory/js/stock-history.js` | Different canonical source | `26ee0fda6fdf3eea77c6c2838adf8ea233455197` |

The canonical Inventory variants route to the Admin login and integrate staff presence on logout. They also contain other behavior differences, including stock-history search, export, and session handling. The build preserves the existing public variant of each script. Selecting a single implementation for a future release requires a separate review of those differences and authorized runtime verification.

## Verification

| Check | Result |
| --- | --- |
| Legacy public asset parity | **PASS** — 127 of 127 expected legacy files matched byte for byte, including all seven identified paths. |
| Studio V2 asset parity | **PASS** — 38 of 38 integrated mirrors matched. The Studio page's 32 local references resolve and the build validates both garments, BodyFit runtime files, and the avatar. |
| Clean build | **PASS** — `npm.cmd run build` in a disposable source copy inside the integration workspace produced 165 files, with zero missing, extra, or differing files. The builder retained its existing skip messages for the absent optional `assets` and `assets_models` directories. |
| Missing input handling | **PASS** — withholding the stock-history input inside the disposable copy stopped the build before copying, even with stale output present. |
| Offline regression and syntax | **PASS** — 70 tests passed, zero failed or skipped. Four JavaScript syntax checks passed. |
| Inventory Stock Management local links | **PASS** — all six local references resolve. |
| Admin Manage Order local links | **FAIL** — `admin/html/manage-product.html` is an existing broken navigation target in the pinned public baseline. The page, stylesheet, and its other ten local references are present. Repair requires confirming the intended Admin destination. |
| Admin, Inventory, Cashier, Customer, and Staff runtime workflows | **NOT TESTED** — this pass verifies the served asset bytes and build only. |

## Changed files and preservation

- Updated `scripts/prepare-public.js` and added the seven build inputs listed above, using the same relative paths under `scripts/legacy-public/`.
- Added `docs/JCN-STUDIO-V2-ASSET-PARITY.md`.
- SHA-256 verification matched the other 365 pre-repair files, including the full existing `public/` tree, both canonical Inventory scripts, and `server.js`. The original local main refs and the 172-entry feature-worktree status fingerprint matched the previous verification. All task changes remain uncommitted in the isolated integration workspace.
