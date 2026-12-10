
const test=require("node:test");
const assert=require("node:assert/strict");

const {
    price,
    parseIntent,
    recommend,
    buildReply
}=require(
    "../backend/services/jcn-chatbot-recommendations"
);

const product={
    id:"test-product",
    title:"Regular T-Shirt",
    category:"T-Shirt",
    price:249,
    quantity:8,
    colors:["Black","White"],
    sizes:[
        {size:"M",qty:4,width:20,length:26},
        {size:"L",qty:4,width:22,length:28}
    ],
    inventory_mode:"variant",
    variant_stock:[
        {size:"M",color:"Black",quantity:3},
        {size:"M",color:"White",quantity:1},
        {size:"L",color:"Black",quantity:0},
        {size:"L",color:"White",quantity:4}
    ]
};

test("ordinary support remains with existing FAQ",()=>{

    assert.equal(
        parseIntent("How can I track my order?"),
        null
    );
});

test("budget and category extracted",()=>{

    const result=parseIntent(
        "Recommend a black shirt under PHP 500"
    );

    assert.equal(result.budget,500);
    assert.equal(result.category,"T-Shirt");
});

test("products outside budget rejected",()=>{

    assert.deepEqual(
        recommend([product],parseIntent(
            "Recommend a shirt under PHP 100"
        )),[]
    );
});

test("exact black availability excludes empty size",()=>{

    const result=recommend([product],parseIntent(
        "Recommend a black shirt under 500"
    ));

    assert.equal(result.length,1);

    assert.deepEqual(result[0].variants,[
        {size:"M",color:"Black",quantity:3}
    ]);
});

test("explicit unavailable size is not substituted",()=>{

    assert.deepEqual(
        recommend([product],parseIntent(
            "Available black shirt size L"
        )),[]
    );
});

test("chest recommendation respects unavailable color",()=>{

    assert.deepEqual(
        recommend([product],parseIntent(
            "Recommend black shirt chest 96 cm"
        )),[]
    );

    const available=recommend(
        [product],
        parseIntent("Recommend white shirt chest 96 cm")
    );

    assert.equal(available[0].variants[0].size,"L");
});

test("missing or invalid prices are not fabricated",()=>{

    assert.equal(price({price:null}),null);
    assert.equal(price({price:-1}),null);
});

test("active and expired discounts handled",()=>{

    const now=new Date("2026-12-10T00:00:00Z");

    assert.equal(price({
        price:200,
        sale_percent:10,
        sale_end:"2026-12-11"
    },now),180);

    assert.equal(price({
        price:200,
        sale_percent:10,
        sale_end:"2026-12-09"
    },now),200);
});

test("invalid exact matrix is excluded",()=>{

    const broken={
        ...product,
        variant_stock:[]
    };

    assert.deepEqual(
        recommend([broken],parseIntent(
            "What products are available?"
        )),[]
    );
});

test("legacy stock correctly identified",()=>{

    const legacy={
        ...product,
        inventory_mode:"legacy",
        variant_stock:[]
    };

    const result=recommend(
        [legacy],
        parseIntent("Recommend white shirt")
    );

    assert.equal(
        result[0].stock_basis,
        "shared size stock"
    );
});

test("design concept remains editable text guidance",()=>{

    const result=buildReply(
        [product],
        parseIntent("Suggest minimalist design")
    );

    assert.equal(result.category,"design");
    assert.equal(
        result.design_concept.placement,"front"
    );
    assert.equal(
        typeof result.design_concept.text,"string"
    );
});

test("no matches returns truthful response",()=>{

    const result=buildReply(
        [],
        parseIntent("Recommend available shirt")
    );

    assert.equal(result.recommendations.length,0);
    assert.match(result.reply,/No currently available/);
});
