
const {
    validId,
    stagingEnabled
}=require("../services/jcn-product-reviews");

function summarize(counts){

    if(!Array.isArray(counts) ||
        counts.length!==5 ||
        counts.some(n=>!Number.isSafeInteger(n)||n<0)){
        throw Error("Invalid rating counts.");
    }

    const total=counts.reduce((sum,n)=>sum+n,0);

    const weighted=counts.reduce(
        (sum,n,i)=>sum+n*(i+1),0
    );

    return {
        total,
        average:total
            ? Math.round(weighted/total*10)/10
            : null,
        distribution:Object.fromEntries(
            counts.map((n,i)=>[i+1,n])
        )
    };
}

function publicReview(row){

    return {
        id:row.id,
        rating:row.rating,
        comment:row.comment,
        created_at:row.created_at,
        reviewer:"Verified Buyer",
        verified_purchase:true,
        photos:(row.jcn_product_review_photos||[])
            .map(photo=>Number(photo.position))
            .filter(n=>Number.isInteger(n)&&n>=1&&n<=5)
            .sort((a,b)=>a-b)
    };
}

function decodePhoto(row){

    if(row?.mime_type!=="image/png" ||
        typeof row.image_bytes!=="string" ||
        !/^\\x(?:[0-9a-f]{2})+$/i.test(row.image_bytes)){
        throw Error("Invalid stored image.");
    }

    if(row.image_bytes.length>1048578){
        throw Error("Stored image exceeds limit.");
    }

    const bytes=Buffer.from(
        row.image_bytes.slice(2),"hex"
    );

    if(bytes.subarray(0,8).toString("hex")!==
        "89504e470d0a1a0a"){
        throw Error("Invalid PNG signature.");
    }

    return bytes;
}

function register({
    app,
    supabase,
    env=process.env
}){

    function guard(req,res,next){

        res.set("Cache-Control","no-store");

        if(!stagingEnabled(env)){
            return res.status(503).json({
                success:false,
                message:"Product reviews unavailable."
            });
        }

        next();
    }

    app.get(
        "/api/products/:id/reviews",
        guard,
        async(req,res)=>{

            try{

                const id=req.params.id;
                const page=Number(req.query.page??1);
                const limit=5;

                if(!validId(id) ||
                    !Number.isInteger(page) ||
                    page<1 || page>10000){

                    return res.status(400).json({
                        success:false,
                        message:"Invalid review request."
                    });
                }

                const product=await supabase
                    .from("products")
                    .select("id")
                    .eq("id",id)
                    .maybeSingle();

                if(product.error) throw product.error;

                if(!product.data){

                    return res.status(404).json({
                        success:false,
                        message:"Product not found."
                    });
                }

                const result=await Promise.all(
                    [1,2,3,4,5].map(rating=>
                        supabase
                            .from("jcn_product_reviews")
                            .select("id",{
                                count:"exact",
                                head:true
                            })
                            .eq("product_id",id)
                            .eq("visibility","visible")
                            .eq("rating",rating)
                    )
                );

                if(result.some(item=>item.error)){
                    throw Error("Unable to count ratings.");
                }

                const summary=summarize(
                    result.map(item=>item.count)
                );

                const reviews=await supabase
                    .from("jcn_product_reviews")
                    .select(
                        "id,rating,comment,created_at,"+
                        "jcn_product_review_photos(position)"
                    )
                    .eq("product_id",id)
                    .eq("visibility","visible")
                    .order("created_at",{ascending:false})
                    .order("id",{ascending:false})
                    .range((page-1)*limit,page*limit-1);

                if(reviews.error) throw reviews.error;

                return res.json({
                    success:true,
                    ...summary,
                    page,
                    totalPages:Math.max(
                        1,Math.ceil(summary.total/limit)
                    ),
                    reviews:(reviews.data||[])
                        .map(publicReview)
                });

            }catch(error){

                return res.status(500).json({
                    success:false,
                    message:"Unable to load product reviews."
                });
            }
        }
    );

    app.get(
        "/api/product-reviews/:id/photos/:position",
        guard,
        async(req,res)=>{

            try{

                const id=req.params.id;
                const position=Number(req.params.position);

                if(!validId(id) ||
                    !Number.isInteger(position) ||
                    position<1 || position>5){

                    return res.status(400).end();
                }

                const {data,error}=await supabase
                    .from("jcn_product_review_photos")
                    .select(
                        "mime_type,image_bytes,"+
                        "jcn_product_reviews!inner(visibility)"
                    )
                    .eq("review_id",id)
                    .eq("position",position)
                    .eq(
                        "jcn_product_reviews.visibility",
                        "visible"
                    )
                    .maybeSingle();

                if(error) throw error;

                if(!data){
                    return res.status(404).end();
                }

                const bytes=decodePhoto(data);

                res.set(
                    "X-Content-Type-Options",
                    "nosniff"
                );

                return res.type("image/png").send(bytes);

            }catch(error){

                return res.status(500).end();
            }
        }
    );
}

module.exports=register;
module.exports.summarize=summarize;
module.exports.publicReview=publicReview;
module.exports.decodePhoto=decodePhoto;
