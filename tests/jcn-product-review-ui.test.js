
const test=require("node:test");
const assert=require("node:assert/strict");
const {PNG}=require("pngjs");

const ui=require(
    "../customer/js/jcn-product-review-ui"
);

test("completed paid order can show review button",()=>{

    assert.equal(ui.eligible({
        status:"Completed",
        payment_status:"Paid"
    }),true);
});

test("pending and cancelled orders are excluded",()=>{

    for(const status of ["Pending","Cancelled","Processing"]){

        assert.equal(ui.eligible({
            status,
            payment_status:"Paid"
        }),false);
    }
});

test("unpaid completed order excluded",()=>{

    assert.equal(ui.eligible({
        status:"Completed",
        payment_status:"Pending"
    }),false);
});

test("rating is required",()=>{

    for(const rating of [0,6,1.5,"5"]){

        assert.throws(
            ()=>ui.validateReview(rating,"",[])
        );
    }
});

test("comment and photos are optional",()=>{

    assert.doesNotThrow(
        ()=>ui.validateReview(5,"",[])
    );
});

test("comment limit enforced",()=>{

    assert.throws(
        ()=>ui.validateReview(5,"x".repeat(2001),[])
    );
});

test("five photo limit enforced",()=>{

    assert.throws(
        ()=>ui.validateReview(5,"",Array(6).fill({}))
    );
});

test("valid PNG survives metadata stripping",()=>{

    const png=new PNG({
        width:2,height:2
    });

    png.data.fill(255);

    const bytes=ui.cleanPng(PNG.sync.write(png));

    const output=PNG.sync.read(Buffer.from(bytes));

    assert.equal(output.width,2);
    assert.equal(output.height,2);
});

test("non-image data rejected",()=>{

    assert.throws(
        ()=>ui.cleanPng(new Uint8Array(40))
    );
});

test("truncated PNG rejected",()=>{

    const png=new PNG({width:2,height:2});

    assert.throws(
        ()=>ui.cleanPng(
            PNG.sync.write(png).subarray(0,40)
        )
    );
});
