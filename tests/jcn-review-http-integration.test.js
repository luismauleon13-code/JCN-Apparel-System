
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const {PNG}=require("pngjs");

const registerCustomer=require(
    "../backend/routes/jcn-product-reviews"
);

const registerPublic=require(
    "../backend/routes/jcn-public-product-reviews"
);

const registerAdmin=require(
    "../backend/routes/jcn-admin-product-reviews"
);

test("complete review HTTP lifecycle with isolated database adapter",async()=>{

    const customer="00000000-0000-4000-8000-000000000001";
    const admin="00000000-0000-4000-8000-000000000002";
    const product="00000000-0000-4000-8000-000000000003";
    const order="00000000-0000-4000-8000-000000000004";
    const reviewId="00000000-0000-4000-8000-000000000005";

    const env={
        SUPABASE_URL:
            "https://zyjjnskkwiittzrjlode.supabase.co",
        JCN_STAGING_LOCAL_ONLY:"true"
    };

    const reviews=[];
    const photos=[];
    const history=[];

    const tables={
        products:[{id:product,title:"Synthetic test product"}],
        orders:[{
            id:order,
            user_id:customer,
            status:"Completed",
            payment_status:"Paid",
            inventory_items:[{
                product_id:product,
                title:"Synthetic test product",
                quantity:1
            }]
        }],
        jcn_product_reviews:reviews,
        jcn_product_review_photos:photos,
        jcn_review_moderation_history:history
    };

    function query(table){

        let filters=[];
        let fields="";
        let options={};
        let first=0;
        let last=Infinity;
        let single=false;

        const api={
            select(value,opts={}){
                fields=value;
                options=opts;
                return api;
            },
            eq(key,value){
                filters.push(row=>{
                    if(key==="jcn_product_reviews.visibility"){
                        return reviews.find(
                            r=>r.id===row.review_id
                        )?.visibility===value;
                    }

                    return row[key]===value;
                });

                return api;
            },
            in(key,values){
                filters.push(
                    row=>values.includes(row[key])
                );
                return api;
            },
            order(){return api;},
            range(a,b){
                first=a;
                last=b+1;
                return api;
            },
            limit(n){
                last=n;
                return api;
            },
            maybeSingle(){
                single=true;
                return api;
            },
            then(resolve,reject){

                try{

                    let rows=tables[table]
                        .filter(row=>
                            filters.every(fn=>fn(row))
                        );

                    const count=rows.length;

                    rows=rows.slice(first,last).map(row=>{

                        const result={...row};

                        if(fields.includes(
                            "jcn_product_review_photos(position)"
                        )){

                            result.jcn_product_review_photos=
                                photos.filter(
                                    p=>p.review_id===row.id
                                ).map(p=>({
                                    position:p.position
                                }));
                        }

                        if(fields.includes("products(title)")){
                            result.products={
                                title:"Synthetic test product"
                            };
                        }

                        return result;
                    });

                    return Promise.resolve({
                        data:options.head?null:
                            single?rows[0]||null:rows,
                        count,
                        error:null
                    }).then(resolve,reject);

                }catch(error){

                    return Promise.reject(error)
                        .then(resolve,reject);
                }
            }
        };

        return api;
    }

    const supabase={
        from:query,

        async rpc(name,args){

            if(name==="jcn_submit_product_review_v1"){

                if(reviews.length){
                    return {error:{code:"23505"}};
                }

                assert.equal(args.p_customer_id,customer);

                const review={
                    id:reviewId,
                    customer_id:customer,
                    order_id:args.p_order_id,
                    product_id:args.p_product_id,
                    rating:args.p_rating,
                    comment:args.p_comment,
                    visibility:"visible",
                    created_at:new Date().toISOString()
                };

                reviews.push(review);

                args.p_photos.forEach((photo,index)=>{

                    photos.push({
                        review_id:reviewId,
                        position:index+1,
                        mime_type:photo.mime,
                        image_bytes:"\\x"+
                            Buffer.from(
                                photo.base64,"base64"
                            ).toString("hex")
                    });
                });

                return {
                    data:{id:reviewId,rating:review.rating},
                    error:null
                };
            }

            if(name==="jcn_moderate_product_review_v1"){

                assert.equal(args.p_actor_id,admin);

                const review=reviews.find(
                    r=>r.id===args.p_review_id
                );

                if(review.visibility!==args.p_expected){
                    return {error:{code:"40001"}};
                }

                history.push({
                    review_id:review.id,
                    actor_id:admin,
                    previous_visibility:review.visibility,
                    new_visibility:args.p_visibility,
                    reason:args.p_reason,
                    created_at:new Date().toISOString()
                });

                review.visibility=args.p_visibility;

                return {
                    data:{
                        id:review.id,
                        visibility:review.visibility
                    },
                    error:null
                };
            }

            throw Error("Unexpected RPC: "+name);
        }
    };

    const app=express();

    app.use(express.json({limit:"8mb"}));

    function customerAuth(req,res,next){

        if(req.headers.authorization!=="Bearer customer"){
            return res.status(401).json({success:false});
        }

        req.customer={id:customer};
        next();
    }

    function staffAuth(req,res,next){

        const token=req.headers.authorization;

        if(!["Bearer admin","Bearer staff"].includes(token)){
            return res.status(401).json({success:false});
        }

        req.staff={
            id:admin,
            role:token==="Bearer admin"
                ?"admin":"inventory_staff"
        };

        next();
    }

    registerCustomer({
        app,supabase,env,
        verifyCustomerToken:customerAuth
    });

    registerPublic({app,supabase,env});

    registerAdmin({
        app,supabase,env,
        verifyStaffToken:staffAuth,
        allowRoles:(...roles)=>(req,res,next)=>{

            if(!roles.includes(req.staff.role)){
                return res.status(403).json({success:false});
            }

            next();
        }
    });

    const server=await new Promise(resolve=>{

        const listener=app.listen(
            0,"127.0.0.1",()=>resolve(listener)
        );
    });

    try{

        const base="http://127.0.0.1:"+
            server.address().port;

        async function request(
            path,expected,token=null,body=null,method="GET"
        ){

            const response=await fetch(base+path,{
                method,
                headers:{
                    "Content-Type":"application/json",
                    ...(token?{
                        Authorization:"Bearer "+token
                    }:{})
                },
                ...(body?{
                    body:JSON.stringify(body)
                }:{}),
                signal:AbortSignal.timeout(10000)
            });

            assert.equal(
                response.status,expected,
                path+" returned "+response.status
            );

            return response;
        }

        const customerPath="/api/customer/product-reviews";
        const publicPath="/api/products/"+product+"/reviews";
        const adminPath="/api/admin/product-reviews";
        const photoPath="/api/product-reviews/"+
            reviewId+"/photos/1";

        await request(customerPath,401,null,{},"POST");

        let result=await request(
            customerPath+"/eligible?order_id="+order,
            200,"customer"
        );

        assert.equal(
            (await result.json()).products[0].already_reviewed,
            false
        );

        const png=new PNG({width:2,height:2});
        png.data.fill(255);

        const body={
            order_id:order,
            product_id:product,
            rating:2,
            comment:"Synthetic test comment",
            photos:[{
                mime:"image/png",
                base64:PNG.sync.write(png).toString("base64")
            }]
        };

        await request(customerPath,201,"customer",body,"POST");
        await request(customerPath,409,"customer",body,"POST");

        result=await request(publicPath,200);

        let data=await result.json();

        assert.equal(data.total,1);
        assert.equal(data.average,2);
        assert.equal(data.distribution["2"],1);
        assert.equal(data.reviews[0].customer_id,undefined);
        assert.equal(data.reviews[0].order_id,undefined);
        assert.deepEqual(data.reviews[0].photos,[1]);

        result=await request(photoPath,200);

        assert.match(
            result.headers.get("content-type"),/^image\/png/
        );

        const decoded=PNG.sync.read(
            Buffer.from(await result.arrayBuffer())
        );

        assert.equal(decoded.width,2);
        assert.equal(decoded.height,2);

        await request(adminPath,401);
        await request(adminPath,403,"staff");

        const moderationPath=adminPath+
            "/"+reviewId+"/visibility";

        const hide={
            expected:"visible",
            visibility:"hidden",
            reason:"Synthetic policy test"
        };

        await request(
            moderationPath,403,"staff",hide,"PATCH"
        );

        await request(
            moderationPath,200,"admin",hide,"PATCH"
        );

        result=await request(publicPath,200);
        data=await result.json();

        assert.equal(data.total,0);
        assert.equal(data.average,null);
        assert.deepEqual(data.reviews,[]);

        await request(photoPath,404);

        await request(
            adminPath+"/"+reviewId+"/photos/1",
            200,"admin"
        );

        await request(
            moderationPath,409,"admin",hide,"PATCH"
        );

        await request(
            moderationPath,200,"admin",{
                expected:"hidden",
                visibility:"visible",
                reason:"Synthetic restore test"
            },"PATCH"
        );

        result=await request(publicPath,200);

        data=await result.json();

        assert.equal(data.total,1);
        assert.equal(data.average,2);
        assert.equal(
            data.reviews[0].comment,
            "Synthetic test comment"
        );

        result=await request(
            adminPath+"/"+reviewId+"/history",
            200,"admin"
        );

        assert.equal((await result.json()).history.length,2);

        console.log(
            "PASS: Isolated review submission-to-moderation HTTP lifecycle."
        );

    }finally{

        await new Promise(resolve=>server.close(resolve));
    }
});
