
const {
    validId,
    stagingEnabled
}=require("../services/jcn-product-reviews");

const {
    decodePhoto
}=require("./jcn-public-product-reviews");

function validateAction(body){

    const states=["visible","hidden"];

    if(!states.includes(body?.expected) ||
        !states.includes(body?.visibility) ||
        body.expected===body.visibility ||
        typeof body.reason!=="string" ||
        !body.reason.trim() ||
        Array.from(body.reason.trim()).length>500){

        const error=new Error("Invalid moderation action.");
        error.code="22023";
        throw error;
    }

    return {
        expected:body.expected,
        visibility:body.visibility,
        reason:body.reason.trim()
    };
}

function register({
    app,supabase,verifyStaffToken,allowRoles,
    env=process.env
}){

    function guard(req,res,next){

        res.set("Cache-Control","no-store");

        if(!stagingEnabled(env)){
            return res.status(503).json({
                success:false,
                message:"Review moderation unavailable."
            });
        }

        next();
    }

    const adminOnly=allowRoles("admin");

    function fail(res,error){

        const codes={
            "22023":[400,"Invalid moderation action."],
            "42501":[403,"Admin access required."],
            "40001":[409,"Review changed. Refresh and try again."],
            "P0002":[404,"Review not found."]
        };

        const result=codes[error?.code]||
            [500,"Review moderation request failed."];

        return res.status(result[0]).json({
            success:false,
            message:result[1]
        });
    }

    app.get(
        "/api/admin/product-reviews",
        guard,verifyStaffToken,adminOnly,
        async(req,res)=>{

            try{

                const page=Number(req.query.page??1);
                const filter=req.query.visibility??"all";

                if(!Number.isInteger(page) ||
                    page<1 || page>10000 ||
                    !["all","visible","hidden"].includes(filter)){

                    return res.status(400).json({
                        success:false,
                        message:"Invalid review filter."
                    });
                }

                let query=supabase
                    .from("jcn_product_reviews")
                    .select(
                        "id,product_id,rating,comment,visibility,created_at,"+
                        "products(title),"+
                        "jcn_product_review_photos(position)",
                        {count:"exact"}
                    )
                    .order("created_at",{ascending:false})
                    .order("id",{ascending:false});

                if(filter!=="all"){
                    query=query.eq("visibility",filter);
                }

                const {data,error,count}=await query.range(
                    (page-1)*10,page*10-1
                );

                if(error) throw error;

                return res.json({
                    success:true,
                    reviews:data||[],
                    total:count||0,
                    page,
                    totalPages:Math.max(1,Math.ceil((count||0)/10))
                });

            }catch(error){
                return fail(res,error);
            }
        }
    );

    app.patch(
        "/api/admin/product-reviews/:id/visibility",
        guard,verifyStaffToken,adminOnly,
        async(req,res)=>{

            try{

                if(!validId(req.params.id) ||
                    !validId(req.staff?.id)){
                    return res.status(400).json({
                        success:false,
                        message:"Invalid review or admin session."
                    });
                }

                const action=validateAction(req.body);

                const {data,error}=await supabase.rpc(
                    "jcn_moderate_product_review_v1",{
                        p_actor_id:req.staff.id,
                        p_review_id:req.params.id,
                        p_expected:action.expected,
                        p_visibility:action.visibility,
                        p_reason:action.reason
                    }
                );

                if(error) throw error;

                if(data?.id!==req.params.id ||
                    data.visibility!==action.visibility){
                    throw Error("Invalid moderation response.");
                }

                return res.json({
                    success:true,
                    review:data
                });

            }catch(error){
                return fail(res,error);
            }
        }
    );

    app.get(
        "/api/admin/product-reviews/:id/history",
        guard,verifyStaffToken,adminOnly,
        async(req,res)=>{

            try{

                if(!validId(req.params.id)){
                    return res.status(400).json({
                        success:false,
                        message:"Invalid review."
                    });
                }

                const {data,error}=await supabase
                    .from("jcn_review_moderation_history")
                    .select(
                        "previous_visibility,new_visibility,"+
                        "reason,actor_id,created_at"
                    )
                    .eq("review_id",req.params.id)
                    .order("created_at",{ascending:false})
                    .limit(100);

                if(error) throw error;

                return res.json({
                    success:true,
                    history:data||[]
                });

            }catch(error){
                return fail(res,error);
            }
        }
    );

    app.get(
        "/api/admin/product-reviews/:id/photos/:position",
        guard,verifyStaffToken,adminOnly,
        async(req,res)=>{

            try{

                const position=Number(req.params.position);

                if(!validId(req.params.id) ||
                    !Number.isInteger(position) ||
                    position<1 || position>5){

                    return res.status(400).end();
                }

                const {data,error}=await supabase
                    .from("jcn_product_review_photos")
                    .select("mime_type,image_bytes")
                    .eq("review_id",req.params.id)
                    .eq("position",position)
                    .maybeSingle();

                if(error) throw error;
                if(!data) return res.status(404).end();

                const bytes=decodePhoto(data);

                res.set("X-Content-Type-Options","nosniff");

                return res.type("image/png").send(bytes);

            }catch{
                return res.status(500).end();
            }
        }
    );
}

module.exports=register;
module.exports.validateAction=validateAction;
