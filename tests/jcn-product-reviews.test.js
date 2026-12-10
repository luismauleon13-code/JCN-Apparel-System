
const test=require("node:test");
const assert=require("node:assert/strict");
const {PNG}=require("pngjs");

const {
    stagingEnabled,
    normalizePhoto,
    validateSubmission,
    reviewableProducts
}=require("../backend/services/jcn-product-reviews");

const register=require(
    "../backend/routes/jcn-product-reviews"
);

const customer="00000000-0000-4000-8000-000000000001";
const order="00000000-0000-4000-8000-000000000002";
const product="00000000-0000-4000-8000-000000000003";

const env={
    SUPABASE_URL:
        "https://zyjjnskkwiittzrjlode.supabase.co",
    JCN_STAGING_LOCAL_ONLY:"true"
};

function body(overrides={}){
    return {
        order_id:order,
        product_id:product,
        rating:5,
        comment:"Good quality",
        photos:[],
        ...overrides
    };
}

function photo(){

    const png=new PNG({width:2,height:2});

    png.data.fill(255);

    return {
        mime:"image/png",
        base64:PNG.sync.write(png).toString("base64")
    };
}

test("staging guard is enabled only for isolated staging",()=>{

    assert.equal(stagingEnabled(env),true);
    assert.equal(stagingEnabled({}),false);

    assert.equal(stagingEnabled({
        ...env,NODE_ENV:"production"
    }),false);

    assert.equal(stagingEnabled({
        ...env,VERCEL:"1"
    }),false);
});

test("valid rating without photos",()=>{

    assert.equal(validateSubmission(body()).rating,5);
});

test("invalid rating rejected",()=>{

    for(const rating of [0,6,1.5,"5",null]){

        assert.throws(
            ()=>validateSubmission(body({rating}))
        );
    }
});

test("comment length enforced",()=>{

    assert.throws(
        ()=>validateSubmission(body({
            comment:"x".repeat(2001)
        }))
    );
});

test("maximum five photos",()=>{

    assert.throws(
        ()=>validateSubmission(body({
            photos:Array(6).fill(photo())
        }))
    );
});

test("valid PNG decoded and re-encoded",()=>{

    const output=normalizePhoto(photo());

    const png=PNG.sync.read(
        Buffer.from(output.base64,"base64")
    );

    assert.equal(png.width,2);
    assert.equal(png.height,2);
});

test("malformed image rejected",()=>{

    assert.throws(()=>normalizePhoto({
        mime:"image/png",
        base64:"YWJjZA=="
    }));
});

test("incorrect photo media type rejected",()=>{

    assert.throws(
        ()=>normalizePhoto({
            ...photo(),mime:"image/svg+xml"
        })
    );
});

test("oversized dimensions rejected",()=>{

    const input=Buffer.from(photo().base64,"base64");

    input.writeUInt32BE(100000,16);

    assert.throws(
        ()=>normalizePhoto({
            mime:"image/png",
            base64:input.toString("base64")
        })
    );
});

test("trailing image payload rejected",()=>{

    const input=Buffer.concat([
        Buffer.from(photo().base64,"base64"),
        Buffer.from("unexpected")
    ]);

    assert.throws(
        ()=>normalizePhoto({
            mime:"image/png",
            base64:input.toString("base64")
        })
    );
});

test("unpaid or incomplete orders not eligible",()=>{

    assert.deepEqual(
        reviewableProducts({
            status:"Pending",
            payment_status:"Pending"
        }),[]
    );

    assert.deepEqual(
        reviewableProducts({
            status:"Completed",
            payment_status:"Unpaid"
        }),[]
    );
});

test("purchased variants combine into one product review",()=>{

    const result=reviewableProducts({
        status:"Completed",
        payment_status:"Paid",
        inventory_items:[
            {product_id:product,quantity:2},
            {product_id:product,quantity:3}
        ]
    },[{product_id:product}]);

    assert.equal(result.length,1);
    assert.equal(result[0].quantity,5);
    assert.equal(result[0].already_reviewed,true);
});

function harness(supabase){

    const routes=new Map();
    const auth=()=>{};

    register({
        app:{
            get:(path,...handlers)=>
                routes.set("GET "+path,handlers),

            post:(path,...handlers)=>
                routes.set("POST "+path,handlers)
        },
        supabase,
        verifyCustomerToken:auth,
        env
    });

    for(const handlers of routes.values()){
        assert.equal(handlers[1],auth);
    }

    return routes;
}

function response(){

    return {
        code:200,
        set(){},
        status(code){
            this.code=code;
            return this;
        },
        json(data){
            this.data=data;
            return this;
        }
    };
}

test("both routes enforce customer authentication",()=>{

    assert.equal(harness({}).size,2);
});

test("submission uses authenticated customer identity",async()=>{

    let args;

    const routes=harness({
        rpc:async(name,input)=>{

            assert.equal(
                name,"jcn_submit_product_review_v1"
            );

            args=input;

            return {
                data:{id:product,rating:5},
                error:null
            };
        }
    });

    const res=response();

    await routes.get(
        "POST /api/customer/product-reviews"
    ).at(-1)({
        customer:{id:customer},
        body:body({customer_id:product})
    },res);

    assert.equal(res.code,201);
    assert.equal(args.p_customer_id,customer);
});

test("duplicate review maps to conflict response",async()=>{

    const routes=harness({
        rpc:async()=>({
            error:{code:"23505"}
        })
    });

    const res=response();

    await routes.get(
        "POST /api/customer/product-reviews"
    ).at(-1)({
        customer:{id:customer},
        body:body()
    },res);

    assert.equal(res.code,409);
});
