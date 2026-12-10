
const {
    validId,
    stagingEnabled,
    validateSubmission,
    reviewableProducts
}=require("../services/jcn-product-reviews");

module.exports=function registerProductReviews({
    app,
    supabase,
    verifyCustomerToken,
    env=process.env
}){

    function guard(req,res,next){

        res.set("Cache-Control","no-store");

        if(!stagingEnabled(env)){

            return res.status(503).json({
                success:false,
                message:"Product reviews are not enabled here."
            });
        }

        next();
    }

    function failure(res,error){

        const codes={
            "22023":[400,"Invalid review or photo."],
            "42501":[403,"A completed paid purchase is required."],
            "23505":[409,"You have already reviewed this product."],
            "23503":[409,"The referenced purchase is unavailable."]
        };

        const result=codes[error?.code] ||
            [500,"Unable to process product review."];

        return res.status(result[0]).json({
            success:false,
            message:result[1]
        });
    }

    app.get(
        "/api/customer/product-reviews/eligible",
        guard,
        verifyCustomerToken,
        async(req,res)=>{

            try{

                const orderId=req.query.order_id;
                const customerId=req.customer?.id;

                if(!validId(orderId) ||
                    !validId(customerId)){

                    return res.status(400).json({
                        success:false,
                        message:"Invalid order."
                    });
                }

                const {data:order,error}=await supabase
                    .from("orders")
                    .select(
                        "id,status,payment_status,inventory_items"
                    )
                    .eq("id",orderId)
                    .eq("user_id",customerId)
                    .maybeSingle();

                if(error) throw error;

                if(!order){

                    return res.status(404).json({
                        success:false,
                        message:"Order not found."
                    });
                }

                const candidates=reviewableProducts(order);

                if(!candidates.length){

                    return res.json({
                        success:true,
                        products:[]
                    });
                }

                const ids=candidates.map(
                    item=>item.product_id
                );

                const {data:previous,error:reviewError}=
                    await supabase
                        .from("jcn_product_reviews")
                        .select("product_id")
                        .eq("customer_id",customerId)
                        .in("product_id",ids);

                if(reviewError) throw reviewError;

                return res.json({
                    success:true,
                    products:reviewableProducts(
                        order,previous||[]
                    )
                });

            }catch(error){
                return failure(res,error);
            }
        }
    );

    app.post(
        "/api/customer/product-reviews",
        guard,
        verifyCustomerToken,
        async(req,res)=>{

            try{

                const customerId=req.customer?.id;

                if(!validId(customerId)){

                    return res.status(401).json({
                        success:false,
                        message:"Customer session required."
                    });
                }

                const body=validateSubmission(req.body);

                const {data,error}=await supabase.rpc(
                    "jcn_submit_product_review_v1",
                    {
                        p_customer_id:customerId,
                        p_order_id:body.order_id,
                        p_product_id:body.product_id,
                        p_rating:body.rating,
                        p_comment:body.comment,
                        p_photos:body.photos
                    }
                );

                if(error) throw error;

                if(!data?.id){
                    throw new Error("Invalid review response.");
                }

                return res.status(201).json({
                    success:true,
                    review:data
                });

            }catch(error){
                return failure(res,error);
            }
        }
    );
};
