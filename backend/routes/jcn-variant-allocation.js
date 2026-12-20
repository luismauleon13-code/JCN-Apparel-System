
const {productionCatalogToolsEnabled} = require("../services/jcn-variant-inventory");

module.exports = function registerVariantAllocation({
    app, supabase, verifyStaffToken, allowRoles
}) {

    const path =
        "/api/inventory/products/:id/variant-allocation";

    function stagingOnly(req, res, next) {

        res.set("Cache-Control","no-store");
        if (productionCatalogToolsEnabled(process.env)) return next();

        // B7.10C: MAIN-local draft allocation only. No inventory activation.
        const env = process.env;
        const localDraftEnabled = (() => {
            try {
                return env.JCN_MAIN_VARIANT_DRAFT_ENABLED === "true" &&
                    env.NODE_ENV === "development" &&
                    !env.VERCEL && !env.VERCEL_ENV &&
                    env.JCN_STAGING_LOCAL_ONLY !== "true" &&
                    new URL(env.SUPABASE_URL).origin ===
                        "https://wxnhqntrydzzwzwrqghk.supabase.co";
            } catch { return false; }
        })();

        if (localDraftEnabled) {
            const host = String(req.headers?.host || "").toLowerCase();
            const remote = req.socket?.remoteAddress;
            if (!["localhost:5500", "127.0.0.1:5500", "localhost:5000", "127.0.0.1:5000", "[::1]:5500", "[::1]:5000"].includes(host) ||
                !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) {
                return res.status(403).json({success:false,message:"Local inventory draft access only."});
            }
            // Existing verifyStaffToken and allowRoles still execute next.
            return next();
        }


        let origin = "";

        try {
            origin = new URL(process.env.SUPABASE_URL).origin;
        } catch {}

        if (
            origin !== "https://zyjjnskkwiittzrjlode.supabase.co" ||
            process.env.JCN_STAGING_LOCAL_ONLY !== "true"
        ) {
            return res.status(503).json({
                success:false,
                message:"Variant allocation is disabled in this environment."
            });
        }

        next();
    }

    async function handle(req, res) {

        try {
            const productId = req.params.id;
            const actorId = req.staff?.id;

            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId)) {
                return res.status(400).json({
                    success:false,
                    message:"Invalid product ID."
                });
            }

            if (!actorId) {
                return res.status(401).json({
                    success:false,
                    message:"Unauthorized."
                });
            }

            const writing = req.method === "PUT";
            if (writing && require("../services/jcn-variant-matrix").enabled()) {
                return res.status(409).json({success:false,message:"Reopen Edit Product to reconcile the current allocation."});
            }

            const body = req.body || {};

            if (writing && (
                !Array.isArray(body.rows) ||
                !body.rows.length ||
                body.rows.length > 500 ||
                !Number.isSafeInteger(body.revision) ||
                body.revision < 0 ||
                !body.snapshot ||
                typeof body.snapshot !== "object"
            )) {
                return res.status(400).json({
                    success:false,
                    message:"Invalid allocation request."
                });
            }

            const {data,error} = await supabase.rpc(
                "jcn_variant_allocation_draft_v1",
                {
                    p_product_id:productId,
                    p_actor_id:actorId,
                    p_expected:writing ? body.snapshot : null,
                    p_revision:writing ? body.revision : null,
                    p_rows:writing ? body.rows : null
                }
            );

            if (error) {

                const messages = {
                    "40001":[409,"Stock changed. Reopen the matrix and reconcile again."],
                    "42501":[403,"Unauthorized inventory actor."],
                    "P0002":[404,"Product not found."],
                    "22023":[400,"Invalid allocation or stock reconciliation."]
                };

                const result = messages[error.code] ||
                    [500,"Unable to process variant allocation."];

                return res.status(result[0]).json({
                    success:false,
                    message:result[1]
                });
            }

            if (!data || data.mode !== "legacy") {
                return res.status(409).json({
                    success:false,
                    message:"Unsupported inventory mode."
                });
            }

            return res.json({
                success:true,
                allocation:data
            });

        } catch {
            return res.status(500).json({
                success:false,
                message:"Variant allocation unavailable."
            });
        }
    }

    app.get(
        path,
        stagingOnly,
        verifyStaffToken,
        allowRoles("inventory_staff","admin"),
        handle
    );

    app.put(
        path,
        stagingOnly,
        verifyStaffToken,
        allowRoles("inventory_staff","admin"),
        handle
    );
};
