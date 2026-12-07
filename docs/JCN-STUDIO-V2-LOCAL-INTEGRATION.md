# JCN Apparel Personal Fit Studio V2 local integration

**Local integration PASS. Merge and deployment NO-GO.** The isolated branch passes its offline tests and public build checks. Live catalogue configuration, browser rehearsals, and shared workflow verification remain open.

| Item | Evidence |
| --- | --- |
| Integration workspace | `C:\Users\Adrian\JCN-Integration-D5.25\studio-d5.28\working-copy\jcn-studio-v2-main-integration` |
| Local branch | `feature/personal-fit-studio-v2-main-integration` |
| Base | `85e27fa174114f9c105bf0841f32001ad56d3576` from the clean `luismauleon13-code/JCN-Apparel-System/main` comparison checkout |
| Studio source | `d5.42d1-stage-b-offline-candidate` in the parent workspace. The previously verified candidate supplied the allowlisted V2 application files. |
| Original feature branch | `feature/personal-fit-studio-v2` at `64566dc48fd99a54e37ff20e520315b252b80859`. All 172 tracked and untracked status entries match the pre-integration snapshot. |
| Isolation | The new repository owns its `.git` directory and object copy. It has no configured remote or staged changes. HEAD remains at the audited base commit. |

[Pinned main commit](https://github.com/luismauleon13-code/JCN-Apparel-System/commit/85e27fa174114f9c105bf0841f32001ad56d3576) · [Prior file-by-file audit](../../docs/JCN-STUDIO-V2-TO-MAIN-MERGE-AUDIT.md)

## Integrated scope

- `customer/html/jcn-customize-v2-phase1.html` opens the local-first Studio. It includes the desktop Split View, mobile views, artwork tools, fit guidance, and browser-local My Designs. The V2 viewer has its own path. The original `customer-customize.html` entry and legacy viewer remain available, including a dedicated legacy link from Dashboard and Studio.
- Shop loads the Studio catalog independently of its ordinary product feed. Its Customize link requires a valid model assignment and available sizing and color information, then passes the encoded product ID to Studio. Failed or delayed Studio catalog requests leave normal purchase controls usable. Studio also filters its chooser to in-stock products with resolved models.
- Local logout flushes the draft queue before clearing only the two customer session markers. The guard compares the session markers again after saving so a session changed elsewhere is preserved.
- `GET /api/customer/studio/catalog` adds `studio_model_id` to the existing public projection. Legacy consumers still receive eligible rows with no model. `POST /api/customer/studio/selection-preview` revalidates the mapped product, variants, and shared size stock. It returns a garment-only subtotal with `stock_reserved:false` and `checkout_ready:false`. `GET /api/customer/studio/session` reuses main's existing active-account guard and returns only the current account ID to scope local drafts. The two new endpoints refuse requests in Vercel Preview before reading inventory or accounts.
- V2 checkout and production export controls are disabled. This slice has no V2 order or payment handoff, hosted draft or proof mount, or production exporter. Print selection remains available with Quotation Pending where an authoritative quote is unavailable. No rates, calibration values, or garment mappings were invented.
- Main's legacy cart, shipping, COD, PayPal, inventory, Staff, Designer, notifications, and customer authentication handlers remain in place. The only `server.js` integration is the new Studio route registration. No migration, provider dependency, Vercel configuration, or environment file was added.

## File inventory

The integration contains 91 source, generated, and test changes, plus this report.

| Action | Canonical paths |
| --- | --- |
| Add V2 page | `customer/html/jcn-customize-v2-phase1.html` |
| Add styles | `customer/css/jcn-studio-v2-phase1.css`, `jcn-studio-v2-focus-layout.css`, `jcn-studio-v2-tools.css`, `jcn-studio-v3-experience.css`, `jcn-bodyfit-camera.css` |
| Add Studio modules | `customer/js/jcn-studio-v2-3d-viewer.js`, `jcn-studio-v2-artwork.js`, `jcn-studio-v2-draft-store.js`, `jcn-studio-v2-drafts.js`, `jcn-studio-v2-dtf-editor.js`, `jcn-studio-v2-dtf.js`, `jcn-studio-v2-editor.js`, `jcn-studio-v2-focus-layout.js`, `jcn-studio-v2-garments.js`, `jcn-studio-v2-phase1-base.js`, `jcn-studio-v2-phase1.js`, `jcn-studio-v2-print-spec.js`, `jcn-studio-v2-sizing.js`, `jcn-studio-v2-tools.js`, `jcn-studio-v3-experience.js`, `jcn-bodyfit-camera.js`, `jcn-bodyfit-measurements.js` |
| Add assets | `customer/assets/studio-shirt-placeholder.svg`, `customer/assets/mediapipe/pose_landmarker_lite_float16_v1.task`, `customer/assets/models/studio/jcn-classic-regular-tshirt-look-drape.glb`, `jcn-classic-regular-tshirt-outline.png`, `jcn-oversized-tshirt-look-drape.glb`, `jcn-oversized-tshirt-outline.png` |
| Edit portal navigation | `customer/html/dashboard.html`, `customer-shop.html`, `customer-cart.html`, `customer-checkout.html`, `customer-orders.html`, `customer-profile.html`, `customer-notifications.html` |
| Edit storefront | `customer/js/customer-shop.js`, `customer/css/customer-shop.css` |
| Add read-only selection | `backend/routes/jcn-studio-selection-preview.js` |
| Edit backend and build | `backend/routes/jcn-studio-catalog.js`, `server.js`, `scripts/prepare-public.js`, `package.json` |
| Generate public mirrors | 38 exact `public/customer/` counterparts of the customer files above, generated from canonical source. The five tracked public-only files and both unrelated Inventory mirrors were preserved. |
| Add offline tests | `tests/jcn-studio-bodyfit.test.js`, `jcn-studio-selection-preview.test.js`, `jcn-studio-v2-artwork.test.js`, `jcn-studio-v2-draft-store.test.js`, `jcn-studio-v2-focus-layout.test.js`, `jcn-studio-v2-garments.test.js`, `jcn-studio-v2-integration.test.js`, `jcn-studio-v2-phase1-ui.test.js`, `jcn-studio-v2-print-spec.test.js`, `jcn-studio-v2-sizing.test.js` |

Unqualified names in each row share the directory in that row. Main supplies the existing logo, bundled avatar, legacy models, and uncompressed MediaPipe JavaScript/WASM runtime. The Studio V2 viewer file matches the verified D5.42D1 viewer bytes. The two authorized garment assets retain their embedded textures and UVs for both print sides.

## Offline verification

| Check | Result |
| --- | --- |
| `npm.cmd test` | 70 passed, 0 failed, 0 skipped. The suite covers model assignments, shared stock, three Studio route mounts, account-state and Preview gates, artwork geometry, draft state, sizing, BodyFit, the Studio UI, and the two active GLBs. Provider modules and the server listener were mocked when checking route registration. |
| Storefront VM checks | Mapped and in-stock eligibility, encoded product links, links updating independently of card rendering, and ordinary Buy Now and Add to Cart controls on catalog failure. |
| JavaScript syntax and whitespace | 32 changed non-mirror JavaScript files passed syntax checks, including the two browser modules in ES module mode. `git diff --check` passed. |
| `npm.cmd run build` | A clean disposable frontend copy produced 160 files. The 32 unique local references in the V2 page resolved. The two optional folders `assets` and `assets_models` were absent in the pinned source, resulting in the existing skip warnings. |
| Build failure coverage | Missing garment, raw WASM, or viewer sources each failed the validation even with stale public outputs in the disposable copy. |
| Generated mirrors | All 38 selected mirrors matched the final source and clean-build bytes. The other 127 baseline `public/` files matched their previous hashes. The integration workspace retains 165 public files. |

## Remaining conflicts and release gates

1. Verify the intended environment's customizable flags or approved allowlist, `JCN_STUDIO_GARMENT_MODELS` assignments, and stock and size-chart data. This workspace uses fixtures for checks. Without valid live assignments, V2 offers no eligible product rather than falling back to an unrelated model.
2. Rehearse both Studio entries and legacy commerce in a disconnected browser fixture on desktop and mobile. Verify WebGL fallback, direct touch and 3D edits, IndexedDB across tab/account transitions, and BodyFit capture on real hardware under a separate validation plan. The offline suite does not establish physical camera measurement accuracy, deployed catalogue behavior, or browser rendering outcomes.
3. Review main's generic order-listing authorization and run a separate commerce and staff regression rehearsal before release. Legacy customized orders share fields with the earlier Studio prototype. Any future V2 payment connection needs its own approved quote and proof contract and targeted guard, with existing order and PayPal paths tested.
4. Reviewed migrations, private Storage, restricted worker access, exact-version proof approval, physical print calibration, approved DPI, and production rendering remain prerequisites for enabling hosted V2 features. No hosted configuration was evaluated in this task.

For rollback, leave the new workspace parked at its current local branch. The clean pinned comparison checkout, the original feature worktree, and D5.42D1 remain available independently. No commits, pushes, deployments, live sign-ins, payments, or database operations were performed.
