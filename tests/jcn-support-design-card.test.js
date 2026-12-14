"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const helper = require(
  "../customer/js/jcn-chat-design"
);

const { createDesignBridge } = require(
  "../customer/js/jcn-smart-support-ui"
);

const CONCEPT = Object.freeze({

  title: "Urban Expression",

  text: "MAKE YOUR MARK",

  description: "Bold typography.",

  placement: "front"
});

function fixture(options = {}) {

  let session = {

    id: "customer-a",

    token: "synthetic-token"
  };

  let active = true;

  const records = new Map();

  const calls = [];

  const storage = {

    setItem(key, value) {
      records.set(key, value);
    },

    getItem(key) {
      return records.get(key) ?? null;
    },

    removeItem(key) {
      records.delete(key);
    }
  };

  const bridge = createDesignBridge({

    readSession: () => session,

    isActive: () => active,

    getHelper: () => options.helper === false
      ? null
      : helper,

    getStudio: () => options.studio || null,

    getStorage: () => storage,

    getLocation: () => ({

      href: options.href ||

        "http://localhost:5000/customer/html/dashboard.html"
    }),

    confirmAction(message) {

      calls.push({

        type: "confirm",

        message
      });

      if (options.changeDuringConfirm) {

        session = {

          id: "another-customer",

          token: "another-token"
        };
      }

      return options.confirm !== false;
    },

    navigate(href) {

      calls.push({

        type: "navigate",

        href
      });
    }
  });

  return {

    bridge,

    calls,

    records,

    storage,

    changeSession(value) {
      session = value;
    },

    deactivate() {
      active = false;
    }
  };
}

test("01 - Original helper validates persisted design", () => {

  const f = fixture();

  assert.deepEqual(

    f.bridge.prepare(CONCEPT),

    CONCEPT
  );

  assert.equal(f.calls.length, 0);
  assert.equal(f.records.size, 0);
});

test("02 - Unsafe and unsupported designs do not produce cards", () => {

  const f = fixture();

  for (const invalid of [

    null,

    {},

    { ...CONCEPT, placement: "back" },

    { ...CONCEPT, text: "<script>" },

    { ...CONCEPT, text: "javascript:alert(1)" },

    { ...CONCEPT, text: "x".repeat(41) }

  ]) {

    assert.equal(
      f.bridge.prepare(invalid),
      null
    );
  }
});

test("03 - Private and unsupported fields removed by original helper", () => {

  const f = fixture();

  assert.deepEqual(

    f.bridge.prepare({

      ...CONCEPT,

      privateToken: "secret",

      url: "https://example.invalid"
    }),

    CONCEPT
  );
});

test("04 - Confirmed transfer uses original customer-bound record", () => {

  const f = fixture();

  assert.deepEqual(

    f.bridge.activate(CONCEPT),

    { status: "TRANSFERRED" }
  );

  assert.deepEqual(

    helper.load(
      f.storage,
      "customer-a"
    ),

    CONCEPT
  );

  assert.equal(f.records.size, 1);

  const record = JSON.parse(
    [...f.records.values()][0]
  );

  assert.equal(

    record.expiresAt - record.createdAt,

    600000
  );

  assert.ok(

    !JSON.stringify(record)
      .includes("synthetic-token")
  );

  assert.equal(

    f.calls.at(-1).href,

    "http://localhost:5000/customer/html/jcn-customize-v2-phase1.html"
  );
});

test("05 - Pending transfer cannot be read by another customer", () => {

  const f = fixture();

  f.bridge.activate(CONCEPT);

  assert.equal(

    helper.load(
      f.storage,
      "another-customer"
    ),

    null
  );
});

test("06 - Cancelling transfer does not write or navigate", () => {

  const f = fixture({
    confirm: false
  });

  assert.deepEqual(

    f.bridge.activate(CONCEPT),

    { status: "CANCELLED" }
  );

  assert.equal(f.records.size, 0);

  assert.equal(

    f.calls.some(
      call => call.type === "navigate"
    ),

    false
  );
});

test("07 - Changed account prevents transfer", () => {

  const f = fixture();

  f.changeSession({

    id: "customer-b",

    token: "different-token"
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /SESSION_CHANGED/
  );

  assert.equal(f.records.size, 0);
  assert.equal(f.calls.length, 0);
});

test("08 - Account change during confirmation prevents transfer", () => {

  const f = fixture({
    changeDuringConfirm: true
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /SESSION_CHANGED/
  );

  assert.equal(f.records.size, 0);

  assert.equal(

    f.calls.some(
      call => call.type === "navigate"
    ),

    false
  );
});

test("09 - Logged-out customer cannot apply suggestion", () => {

  const f = fixture();

  f.changeSession(null);

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /SESSION_REQUIRED/
  );

  assert.equal(f.records.size, 0);
});

test("10 - Inactive interface cannot transfer a design", () => {

  const f = fixture();

  f.deactivate();

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /SESSION_CHANGED/
  );

  assert.equal(f.records.size, 0);
});

test("11 - In-Studio action uses existing importer only", () => {

  const applied = [];

  const f = fixture({

    studio: {

      apply(concept) {

        applied.push(concept);

        return {
          success: true,
          layerId: 21,
          side: "front"
        };
      }
    }
  });

  assert.equal(
    f.bridge.availableStudio(),
    true
  );

  assert.deepEqual(

    f.bridge.activate(CONCEPT),

    { status: "APPLIED" }
  );

  assert.deepEqual(
    applied,
    [CONCEPT]
  );

  assert.equal(f.records.size, 0);

  assert.equal(

    f.calls.some(
      call => call.type === "navigate"
    ),

    false
  );
});

test("12 - Original Studio validation rejection remains authoritative", () => {

  const f = fixture({

    studio: {

      apply() {

        throw new Error(
          "Validate the garment before continuing."
        );
      }
    }
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /Validate the garment/
  );

  assert.equal(f.records.size, 0);
});

test("13 - Unsuccessful Studio result is not reported as applied", () => {

  const f = fixture({

    studio: {

      apply() {

        return {
          success: false
        };
      }
    }
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /STUDIO_REJECTED/
  );
});

test("14 - Missing importer on Studio page prevents accidental reload", () => {

  const f = fixture({

    href: "http://localhost:5000/customer/html/jcn-customize-v2-phase1.html"
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /STUDIO_NOT_READY/
  );

  assert.equal(f.records.size, 0);
  assert.equal(f.calls.length, 0);
});

test("15 - Missing design helper fails safely", () => {

  const f = fixture({
    helper: false
  });

  assert.equal(
    f.bridge.prepare(CONCEPT),
    null
  );

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /INVALID_DESIGN/
  );

  assert.equal(f.records.size, 0);
});

test("16 - Non-HTTP destination rejected", () => {

  const f = fixture({

    href: "file:///C:/JCN/customer/html/dashboard.html"
  });

  assert.throws(

    () => f.bridge.activate(CONCEPT),

    /INVALID_DESTINATION/
  );

  assert.equal(f.records.size, 0);
});

test("17 - Cancelled in-Studio action never invokes importer", () => {

  let applications = 0;

  const f = fixture({

    confirm: false,

    studio: {

      apply() {

        applications++;

        return {
          success: true
        };
      }
    }
  });

  assert.deepEqual(

    f.bridge.activate(CONCEPT),

    { status: "CANCELLED" }
  );

  assert.equal(applications, 0);
});

test("18 - Actual UI contains gated design rendering and duplicate guard", () => {

  const source = fs.readFileSync(

    "customer/js/jcn-smart-support-ui.js",

    "utf8"
  );

  assert.ok(
    source.includes(
      "appendDesignCard(bubble, row);"
    )
  );

  assert.ok(
    source.includes(
      'row.senderType !== "ai"'
    )
  );

  assert.ok(
    source.includes(
      "completedDesigns.has(row.id)"
    )
  );

  assert.ok(
    source.includes(
      "completedDesigns.add(row.id)"
    )
  );

  assert.ok(
    source.includes(
      "completedDesigns.clear()"
    )
  );

  assert.equal(
    source.includes(".innerHTML"),
    false
  );
});