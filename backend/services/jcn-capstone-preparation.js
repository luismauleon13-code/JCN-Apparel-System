
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {
    createHash,
    randomUUID
} = require("node:crypto");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check(ok, message) {

    if (!ok) throw new Error(message);
}

function createPreparationStore({

    storeDir = path.join(

        process.env.LOCALAPPDATA || os.homedir(),

        "JCN-Capstone-Payments"
    )

} = {}) {

    function authorizeOrder(order) {

        check(

            order?.is_capstone_test === true &&

            order.payment_status === "Paid (Test)" &&

            order.test_amount_paid === 1 &&

            order.status === "Processing" &&

            Number.isFinite(
                Date.parse(order.cashier_verified_at)
            ) &&

            UUID.test(order.user_id || "") &&

            /^capstone:[0-9a-f-]{36}$/i
                .test(order.id || "") &&

            /^[A-Za-z0-9_-]{1,64}$/
                .test(order.test_capture_reference || ""),

            "Cashier-verified test order required."
        );
    }

    function validItems(order) {

        const items = order.test_items;

        return (

            Array.isArray(items) &&

            items.length > 0 &&

            items.length <= 200 &&

            items.every(item =>

                UUID.test(item.product_id || "") &&

                typeof item.title === "string" &&

                item.title.trim().length > 0 &&

                typeof item.size === "string" &&

                item.size.trim().length > 0 &&

                typeof item.color === "string" &&

                item.color.trim().length > 0 &&

                Number.isSafeInteger(item.quantity) &&

                item.quantity > 0 &&

                Number.isFinite(item.price) &&

                item.price > 0
            )
        );
    }

    function filename(order, phase) {

        const key = createHash("sha256")

            .update(
                order.user_id + ":" + order.id
            )

            .digest("hex");

        return path.join(

            storeDir,

            key + ".inventory-" + phase + ".json"
        );
    }

    function readPhase(order, phase) {

        const file = filename(order, phase);

        if (!fs.existsSync(file)) {

            return null;
        }

        const record = JSON.parse(

            fs.readFileSync(file, "utf8")
        );

        check(

            record.order_id === order.id &&

            record.customer_id === order.user_id &&

            record.capture_reference ===
                order.test_capture_reference &&

            record.phase === phase &&

            UUID.test(record.staff_id || "") &&

            Number.isFinite(Date.parse(record.at)),

            "Invalid preparation record."
        );

        return record;
    }

    function status(order) {

        authorizeOrder(order);

        const started = readPhase(order, "start");

        const ready = readPhase(order, "ready");

        check(

            !ready || Boolean(started),

            "Invalid preparation sequence."
        );

        const complete = validItems(order);

        return {

            inventory_preparation:
                ready
                    ? "Ready"
                    : started
                        ? "Preparing"
                        : "Queued",

            inventory_revision:
                ready ? 2 : started ? 1 : 0,

            inventory_prepared_at:
                ready?.at || null,

            inventory_prepared_by_name:
                ready?.staff_name || null,

            can_start_preparation:
                complete && !started && !ready,

            can_mark_ready:
                complete && Boolean(started) && !ready,

            is_ready_for_tracking: false
        };
    }

    function apply({

        order,

        action,

        revision,

        checked,

        staffId,

        staffName

    }) {

        const current = status(order);

        check(

            UUID.test(staffId || ""),

            "Invalid staff identity."
        );

        check(

            action === "start" ||

            action === "ready",

            "Invalid preparation action."
        );

        check(

            validItems(order),

            "Complete saved item details are required."
        );

        check(

            revision === current.inventory_revision,

            "Preparation revision changed. Refresh."
        );

        check(

            Array.isArray(checked),

            "Invalid checklist."
        );

        if (action === "start") {

            check(

                current.can_start_preparation &&

                checked.length === 0,

                "Order cannot start preparation."
            );

        } else {

            check(

                current.can_mark_ready,

                "Start preparation first."
            );

            const expected = order.test_items.length;

            check(

                checked.length === expected &&

                new Set(checked).size === expected &&

                checked.every(index =>

                    Number.isInteger(index) &&

                    index >= 0 &&

                    index < expected
                ),

                "All ordered items must be checked."
            );
        }

        fs.mkdirSync(storeDir, {

            recursive: true
        });

        const file = filename(order, action);

        const temp =
            file + "." + randomUUID() + ".tmp";

        const record = {

            order_id: order.id,

            customer_id: order.user_id,

            capture_reference:
                order.test_capture_reference,

            phase: action,

            staff_id: staffId,

            staff_name:
                String(staffName || "Inventory Staff")
                    .slice(0, 120),

            at: new Date().toISOString()
        };

        try {

            fs.writeFileSync(

                temp,

                JSON.stringify(record, null, 2),

                {
                    encoding: "utf8",
                    flag: "wx"
                }
            );

            // Never overwrite an existing preparation step.

            fs.linkSync(temp, file);

        } finally {

            if (fs.existsSync(temp)) {

                fs.unlinkSync(temp);
            }
        }

        return status(order);
    }

    return {

        status,

        apply
    };
}

module.exports = {

    createPreparationStore
};
