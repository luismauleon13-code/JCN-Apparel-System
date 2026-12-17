
const {
    stagingEnabled,
    mainLocalExactEnabled,
    productionCatalogToolsEnabled,
    loadActiveCatalog
} = require("../services/jcn-variant-inventory");

module.exports = function registerVariantInventory({
    app,
    supabase,
    verifyStaffToken,
    allowRoles,
    env=process.env
}){

    const uuid = value =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(String(value||""));

    function guard(req,res,next){

        res.set("Cache-Control","no-store");

        if(require('../services/jcn-production-origin.cjs').production(env) && env.JCN_MAIN_VARIANT_EXACT_ENABLED==='true') {
            return require('../services/jcn-production-origin.cjs').hostedRequest(req,env) ? next() : res.status(403).json({success:false,message:"Unauthorized production inventory origin."});
        }
        if(mainLocalExactEnabled(env)){
            const host = String(req.headers?.host || "").toLowerCase();
            const remote = req.socket?.remoteAddress;
            if(!["localhost:5500","127.0.0.1:5500","localhost:5000","127.0.0.1:5000","[::1]:5500","[::1]:5000"].includes(host) ||
               !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(remote)){
                return res.status(403).json({success:false,message:"Local exact inventory access only."});
            }
            return next();
        }

        if(!stagingEnabled(env)){
            return res.status(503).json({
                success:false,
                message:"Exact variant inventory is disabled in this environment."
            });
        }

        next();
    }

    function historyGuard(req,res,next){
        res.set("Cache-Control","no-store");
        if(productionCatalogToolsEnabled(env)) return next();
        return guard(req,res,next);
    }

    const roles = allowRoles(
        "inventory_staff","admin"
    );

    function failure(res,error){

        const codes = {
            "40001":[409,"Stock changed. Reload and try again."],
            "42501":[403,"Unauthorized inventory action."],
            "P0002":[404,"Product not found."],
            "22023":[400,"Invalid adjustment or stock reconciliation required."]
        };

        const result = codes[error?.code] ||
            [500,"Variant inventory request failed."];

        return res.status(result[0]).json({
            success:false,
            message:result[1]
        });
    }

    app.get(
        "/api/inventory/variant-stock/:id",
        guard,
        verifyStaffToken,
        roles,
        async(req,res)=>{

            try{

                if(!uuid(req.params.id)){
                    return res.status(400).json({
                        success:false,
                        message:"Invalid product ID."
                    });
                }

                const records = await loadActiveCatalog(
                    supabase,env
                );

                const record = records.find(
                    item=>item.product_id===req.params.id
                );

                return res.json({
                    success:true,
                    inventory_mode:record
                        ? "variant" : "legacy",
                    inventory:record || null
                });

            }catch(error){
                return failure(res,error);
            }
        }
    );

    app.post(
        "/api/inventory/variant-stock/:id/adjust",
        guard,
        verifyStaffToken,
        roles,
        async(req,res)=>{

            try{

                const body = req.body || {};

                if(!uuid(req.params.id) ||
                    !uuid(req.staff?.id) ||
                    !["add","remove","set"].includes(body.mode) ||
                    typeof body.size!=="string" ||
                    !body.size.trim() ||
                    body.size.length>16 ||
                    typeof body.color!=="string" ||
                    !body.color.trim() ||
                    body.color.length>100 ||
                    !Number.isSafeInteger(body.amount) ||
                    body.amount<0 ||
                    body.amount>1000000 ||
                    (body.mode!=="set"&&body.amount===0) ||
                    !Number.isSafeInteger(body.revision) ||
                    body.revision<0 ||
                    !Number.isSafeInteger(body.expected) ||
                    body.expected<0 ||
                    body.expected>2147483647 ||
                    typeof body.reason!=="string" ||
                    !body.reason.trim() ||
                    body.reason.trim().length>300){

                    return res.status(400).json({
                        success:false,
                        message:"Invalid variant adjustment."
                    });
                }

                const {data,error} = await supabase.rpc(
                    "jcn_variant_adjust_v1",
                    {
                        p_product_id:req.params.id,
                        p_actor_id:req.staff.id,
                        p_size:body.size,
                        p_color:body.color,
                        p_mode:body.mode,
                        p_amount:body.amount,
                        p_revision:body.revision,
                        p_expected:body.expected,
                        p_reason:body.reason.trim()
                    }
                );

                if(error){
                    return failure(res,error);
                }

                if(!data?.success){
                    return failure(res);
                }

                return res.json({
                    success:true,
                    adjustment:data
                });

            }catch(error){
                return failure(res,error);
            }
        }
    );

    app.get(
        "/api/inventory/variant-history",
        historyGuard,
        verifyStaffToken,
        roles,
        async(req,res)=>{

            try{

                const page = Number(req.query.page || 1);
                const limit = Number(req.query.limit || 50);

                if(!Number.isSafeInteger(page) ||
                    page<1 || page>10000 ||
                    !Number.isSafeInteger(limit) ||
                    limit<1 || limit>100 ||
                    (req.query.product_id &&
                        !uuid(req.query.product_id))){

                    return res.status(400).json({
                        success:false,
                        message:"Invalid history filters."
                    });
                }

                let query = supabase
                    .from("jcn_variant_stock_history")
                    .select(
                        "id,product_id,product_title,size,color,"+
                        "quantity_before,quantity_after,quantity_change,"+
                        "reason,actor,transaction_ref,created_at",
                        {count:"exact"}
                    )
                    .order("created_at",{ascending:false})
                    .order("id",{ascending:false});

                if(req.query.product_id){
                    query = query.eq(
                        "product_id",
                        req.query.product_id
                    );
                }

                const {data,error,count} = await query.range(
                    (page-1)*limit,
                    page*limit-1
                );

                if(error){
                    return failure(res,error);
                }

                return res.json({
                    success:true,
                    history:data || [],
                    page,
                    limit,
                    total:Number(count||0),
                    totalPages:Math.max(
                        1,
                        Math.ceil(Number(count||0)/limit)
                    )
                });

            }catch(error){
                return failure(res,error);
            }
        }
    );
};
