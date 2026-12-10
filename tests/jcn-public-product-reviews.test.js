
const test=require("node:test");
const assert=require("node:assert/strict");
const {PNG}=require("pngjs");

const register=require(
    "../backend/routes/jcn-public-product-reviews"
);

const {
    summarize,
    publicReview,
    decodePhoto
}=register;

test("empty reviews never receive fabricated ratings",()=>{

    assert.equal(summarize([0,0,0,0,0]).average,null);
    assert.equal(summarize([0,0,0,0,0]).total,0);
});

test("rating average uses all visible review counts",()=>{

    const result=summarize([1,0,1,0,2]);

    assert.equal(result.total,4);
    assert.equal(result.average,3.5);
});

test("invalid rating distribution rejected",()=>{

    assert.throws(()=>summarize([0,-1,0,0,1]));
});

test("public response excludes sensitive identities",()=>{

    const review=publicReview({
        id:"review",
        rating:5,
        comment:"Good product",
        customer_id:"private",
        order_id:"private",
        email:"private",
        jcn_product_review_photos:[
            {position:2,image_bytes:"private"},
            {position:1}
        ]
    });

    assert.equal(review.customer_id,undefined);
    assert.equal(review.order_id,undefined);
    assert.equal(review.email,undefined);
    assert.equal(review.verified_purchase,true);
    assert.deepEqual(review.photos,[1,2]);
});

test("stored PNG bytes decoded correctly",()=>{

    const original=PNG.sync.write(
        new PNG({width:2,height:2})
    );

    const bytes=decodePhoto({
        mime_type:"image/png",
        image_bytes:"\\x"+original.toString("hex")
    });

    assert.deepEqual(bytes,original);
});

test("unsafe stored photo rejected",()=>{

    assert.throws(()=>decodePhoto({
        mime_type:"image/svg+xml",
        image_bytes:"\\x1234"
    }));

    assert.throws(()=>decodePhoto({
        mime_type:"image/png",
        image_bytes:"\\x1234"
    }));
});

test("public routes disabled outside staging",()=>{

    const routes=[];

    register({
        app:{
            get:(path,...handlers)=>routes.push(handlers)
        },
        supabase:{},
        env:{}
    });

    assert.equal(routes.length,2);

    for(const handlers of routes){

        const res={
            set(){},
            status(code){
                this.code=code;
                return this;
            },
            json(){}
        };

        handlers[0]({},res,()=>{
            throw Error("Unexpected access");
        });

        assert.equal(res.code,503);
    }
});
