
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    prepare, validate
} = require("../shared/js/jcn-variant-allocation.js");

function product() {
    return {
        id: "synthetic-test",
        sizes: [
            {size:"M", qty:10},
            {size:"L", qty:0}
        ],
        colors:["Black","White"],
        quantity:10
    };
}

test("prepare existing stock matrix", () => {
    const model = prepare(product());

    assert.equal(model.total, 10);
    assert.equal(model.sizes.length, 2);
    assert.equal(model.colors.length, 2);
});

test("correct allocation and zero-stock variants", () => {
    const rows = validate(
        prepare(product()),
        [[6,4],[0,0]]
    );

    assert.equal(rows.length, 4);
    assert.equal(rows[0].quantity, 6);
    assert.equal(rows[3].quantity, 0);
});

test("reject excess allocation", () => {
    assert.throws(() =>
        validate(prepare(product()), [[8,4],[0,0]])
    );
});

test("reject insufficient allocation", () => {
    assert.throws(() =>
        validate(prepare(product()), [[2,4],[0,0]])
    );
});

test("reject negative, fractional and blank quantities", () => {
    for (const value of [-1,1.5,""]) {
        assert.throws(() =>
            validate(prepare(product()), [[value,10],[0,0]])
        );
    }
});

test("reject duplicate case-insensitive color", () => {
    assert.throws(() => prepare({
        ...product(),
        colors:["Black","black"]
    }));
});

test("reject mismatched existing total", () => {
    assert.throws(() => prepare({
        ...product(),
        quantity:20
    }));
});

test("reject incomplete matrix", () => {
    assert.throws(() =>
        validate(prepare(product()), [[6],[0,0]])
    );
});

test("support JSON encoded legacy inventory", () => {
    const source = product();

    const model = prepare({
        ...source,
        sizes:JSON.stringify(source.sizes),
        colors:JSON.stringify(source.colors)
    });

    assert.equal(model.total,10);
});
