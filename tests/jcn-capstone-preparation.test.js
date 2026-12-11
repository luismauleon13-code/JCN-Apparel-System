
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
    createPreparationStore
} = require(
    "../backend/services/jcn-capstone-preparation"
);

function fixture(t) {

    const storeDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "jcn-inventory-test-")
    );

    t.after(() => {

        fs.rmSync(storeDir, {

            recursive: true,

            force: true
        });
    });

    const store =
        createPreparationStore({ storeDir });

    const order = {

        id:
            "capstone:11111111-1111-4111-8111-111111111111",

        user_id:
            "22222222-2222-4222-8222-222222222222",

        test_capture_reference:
            "TEST-CAPTURE",

        is_capstone_test: true,

        payment_status: "Paid (Test)",

        test_amount_paid: 1,

        status: "Processing",

        cashier_verified_at:
            "2026-12-11T05:00:00Z",

        test_items: [{

            product_id:
                "33333333-3333-4333-8333-333333333333",

            title: "Test Shirt",

            size: "M",

            color: "Black",

            quantity: 2,

            price: 249
        }]
    };

    const input = {

        order,

        staffId:
            "44444444-4444-4444-8444-444444444444",

        staffName:
            "Test Inventory Staff"
    };

    function apply(action, revision, checked = []) {

        return store.apply({

            ...input,

            action,

            revision,

            checked
        });
    }

    return { store, order, apply };
}

test("cashier verified order starts as Queued", t => {

    const f = fixture(t);

    const state = f.store.status(f.order);

    assert.equal(
        state.inventory_preparation,
        "Queued"
    );

    assert.equal(state.can_start_preparation, true);
});

test("unverified orders cannot enter inventory", t => {

    const f = fixture(t);

    f.order.cashier_verified_at = null;

    assert.throws(
        () => f.apply("start", 0)
    );
});

test("historical missing items block preparation", t => {

    const f = fixture(t);

    f.order.test_items = [];

    assert.equal(

        f.store.status(f.order)
            .can_start_preparation,

        false
    );

    assert.throws(
        () => f.apply("start", 0)
    );
});

test("complete preparation requires every item checked", t => {

    const f = fixture(t);

    assert.equal(

        f.apply("start", 0).inventory_preparation,

        "Preparing"
    );

    assert.throws(
        () => f.apply("ready", 1, [])
    );

    const result =
        f.apply("ready", 1, [0]);

    assert.equal(
        result.inventory_preparation,
        "Ready"
    );

    assert.equal(
        result.is_ready_for_tracking,
        false
    );

    assert.equal(
        result.inventory_prepared_by_name,
        "Test Inventory Staff"
    );
});

test("repeated or stale actions are rejected", t => {

    const f = fixture(t);

    f.apply("start", 0);

    assert.throws(
        () => f.apply("start", 0),
        /revision/
    );
});
