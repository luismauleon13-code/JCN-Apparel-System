
const test = require("node:test");
const assert = require("node:assert/strict");

const api = require(
    "../shared/js/jcn-variant-availability.js"
);

const legacy = {
    colors:["Black","White"],
    sizes:[
        {size:"M",qty:10},
        {size:"L",qty:0}
    ]
};

const exact = {
    ...legacy,
    inventory_mode:"variant",
    variant_stock:[
        {size:"M",color:"Black",quantity:6},
        {size:"M",color:"White",quantity:4},
        {size:"L",color:"Black",quantity:0},
        {size:"L",color:"White",quantity:0}
    ]
};

test("legacy inventory stays shared by size",()=>{
    assert.equal(api.stock(legacy,"M","Black"),10);
    assert.equal(api.stock(legacy,"M","White"),10);
});

test("zero stock sizes remain visible",()=>{
    assert.equal(api.sizes(legacy).length,2);
    assert.equal(api.sizes(legacy)[1].qty,0);
});

test("reject unconfigured size and color",()=>{
    assert.equal(api.stock(legacy,"XL","Black"),0);
    assert.equal(api.stock(legacy,"M","Red"),0);
});

test("draft stock cannot become live inventory",()=>{
    assert.equal(api.stock({
        ...legacy,
        inventory_mode:"legacy",
        variant_stock:exact.variant_stock
    },"M","Black"),10);
});

test("exact mode validates all variants",()=>{
    assert.equal(api.validMatrix(exact),true);
    assert.equal(api.stock(exact,"M","Black"),6);
    assert.equal(api.stock(exact,"M","White"),4);
});

test("exact mode fails closed on incomplete matrix",()=>{
    assert.equal(api.stock({
        ...exact,
        variant_stock:exact.variant_stock.slice(0,1)
    },"M","Black"),0);
});

test("exact mode rejects incorrect stock totals",()=>{
    assert.equal(api.stock({
        ...exact,
        variant_stock:exact.variant_stock.map(row=>({
            ...row,
            quantity:99
        }))
    },"M","White"),0);
});

test("duplicate variants rejected",()=>{
    const matrix = [...exact.variant_stock];

    matrix[1] = matrix[0];

    assert.equal(api.validMatrix({
        ...exact,
        variant_stock:matrix
    }),false);
});

test("legacy selection consumes shared size stock",()=>{
    assert.equal(api.remaining(
        legacy,"M","White",
        [{size:"M",color:"Black",quantity:3}]
    ),7);
});

test("exact selection consumes only selected variant",()=>{
    const items = [
        {size:"M",color:"Black",quantity:3}
    ];

    assert.equal(api.remaining(
        exact,"M","Black",items
    ),3);

    assert.equal(api.remaining(
        exact,"M","White",items
    ),4);
});
