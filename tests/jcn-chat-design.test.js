
const test=require("node:test");
const assert=require("node:assert/strict");

const helper=require(
    "../customer/js/jcn-chat-design"
);

const concept={
    title:"Minimal Typography",
    text:"CREATE",
    description:"Clean typography.",
    placement:"front"
};

function storage(){

    const data=new Map();

    return {
        getItem:key=>data.get(key)||null,
        setItem:(key,value)=>data.set(key,value),
        removeItem:key=>data.delete(key)
    };
}

test("valid front typography accepted",()=>{

    assert.deepEqual(
        helper.validate(concept),concept
    );
});

test("unsupported print placement rejected",()=>{

    assert.throws(()=>helper.validate({
        ...concept,
        placement:"left sleeve"
    }));
});

test("invalid markup and URLs rejected",()=>{

    for(const text of [
        "<script>",
        "https://example.com",
        "javascript:alert(1)",
        "x".repeat(41)
    ]){

        assert.throws(()=>helper.validate({
            ...concept,text
        }));
    }
});

test("only supported design fields retained",()=>{

    const result=helper.validate({
        ...concept,
        price:1,
        locked:true,
        product_id:"other-product"
    });

    assert.deepEqual(result,concept);
});

test("pending concept transferred to same customer",()=>{

    const session=storage();

    helper.save(session,"customer-a",concept,1000);

    assert.deepEqual(
        helper.load(session,"customer-a",2000),
        concept
    );
});

test("another customer cannot retrieve pending design",()=>{

    const session=storage();

    helper.save(session,"customer-a",concept,1000);

    assert.equal(
        helper.load(session,"customer-b",2000),
        null
    );
});

test("expired transfer removed",()=>{

    const session=storage();

    helper.save(session,"customer-a",concept,1000);

    assert.equal(
        helper.load(session,"customer-a",601000),
        null
    );
});

test("transfer cleared after application",()=>{

    const session=storage();

    helper.save(session,"customer-a",concept,1000);

    helper.clear(session);

    assert.equal(
        helper.load(session,"customer-a",2000),
        null
    );
});

test("validated Design step permits application",()=>{

    assert.equal(helper.canApply({
        step:"design",
        productId:"product",
        model:{id:"garment"},
        validated:true
    }),true);
});

test("unvalidated or unsupported garment blocks application",()=>{

    const context={
        step:"design",
        productId:"product",
        model:{id:"garment"},
        validated:true
    };

    assert.equal(
        helper.canApply({...context,validated:false}),
        false
    );

    assert.equal(
        helper.canApply({...context,model:null}),
        false
    );

    assert.equal(
        helper.canApply({...context,step:"review"}),
        false
    );

    assert.equal(
        helper.canApply({...context,step:"shirt"}),
        false
    );
});

test("contrasting starter text color selected",()=>{

    assert.equal(
        helper.textColor("Black"),"#f1d38a"
    );

    assert.equal(
        helper.textColor("White"),"#202020"
    );
});
