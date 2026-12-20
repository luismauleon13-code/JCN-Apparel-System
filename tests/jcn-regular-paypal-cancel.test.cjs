const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("server.js", "utf8");

const start = source.indexOf(
  "// JCN_REGULAR_PAYPAL_CANCEL_V1"
);

const end = source.indexOf(
  'const { data, error } = await supabase',
  start
);

assert.ok(start >= 0 && end > start);

const handler = source.slice(start, end);

const orderId = "11111111-1111-4111-8111-111111111111";
const customerId = "22222222-2222-4222-8222-222222222222";

async function run(options = {}) {
  const calls = [];
  const order = {
    id: orderId,
    user_id: customerId,
    payment_method: "PayPal",
    payment_status: "Unpaid",
    status: "Pending Payment",
    paypal_order_id: "PAYPAL-TEST-123",
    paypal_environment: "live",
    ...options.order
  };

  const result = { status: 200 };

  const query = {
    select() { return this; },
    eq() { return this; },
    async maybeSingle() {
      return {
        data: options.notFound ? null : order,
        error: null
      };
    }
  };

  const context = {
    req: {
      params: { id: orderId },
      customer: { id: customerId }
    },

    res: {
      status(code) {
        result.status = code;
        return this;
      },
      json(data) {
        result.data = data;
        return data;
      }
    },

    supabase: {
      from() { return query; },

      async rpc(name, args) {
        calls.push({ type: "rpc", name, args });

        if (options.rpcError) {
          return {
            data: null,
            error: new Error("Cancellation blocked")
          };
        }

        return {
          data: {
            id: orderId,
            user_id: customerId,
            status: "Cancelled"
          },
          error: null
        };
      }
    },

    assertRegularPayPalOrder() {
      if (options.invalidScope) {
        throw new Error("Invalid order scope");
      }
    },

    assertRegularPayPalReady() {},

    async paypalLiveRequest(...args) {
      calls.push({ type: "provider", args });

      if (options.providerError) {
        throw new Error("Provider unavailable");
      }

      return {
        status: options.providerStatus || "CREATED"
      };
    },

    verifyPayPalDetails() {
      if (options.invalidProvider) {
        throw new Error("Provider identity mismatch");
      }

      return {
        payments: {
          captures: options.captures || [],
          authorizations: options.authorizations || []
        }
      };
    },

    console: { warn() {} }
  };

  await vm.runInNewContext(
    `(async () => { ${handler} })()`,
    context
  );

  return { ...result, calls };
}

test("verified unpaid PayPal order cancels", async () => {
  const r = await run();

  assert.equal(r.status, 200);
  assert.equal(r.data.status, "Cancelled");
  assert.equal(r.calls[0].type, "provider");
  assert.equal(r.calls[0].args.length, 1);
  assert.equal(
    r.calls[1].name,
    "jcn_regular_paypal_cancel_verified_v1"
  );
  assert.equal(
    r.calls[1].args.p_verified_paypal_id,
    "PAYPAL-TEST-123"
  );
});

test("unstarted order uses original cancellation RPC", async () => {
  const r = await run({
    order: { paypal_order_id: null }
  });

  assert.equal(r.status, 200);
  assert.equal(r.calls.length, 1);
  assert.equal(
    r.calls[0].name,
    "jcn_regular_paypal_end_v1"
  );
});

test("approved but uncaptured order can cancel", async () => {
  const r = await run({
    providerStatus: "APPROVED"
  });

  assert.equal(r.status, 200);
  assert.equal(r.data.status, "Cancelled");
});

const blockedCases = [
  ["paid order", {
    order: { payment_status: "Paid" }
  }],
  ["partially paid order", {
    order: { payment_status: "Partially Paid" }
  }],
  ["processing order", {
    order: { status: "Processing" }
  }],
  ["capture already claimed", {
    order: { paypal_capture_started_at: "2026-12-21" }
  }],
  ["existing capture ID", {
    order: { paypal_capture_id: "CAPTURE-123" }
  }],
  ["verified payment", {
    order: { paypal_verified_at: "2026-12-21" }
  }],
  ["completed provider order", {
    providerStatus: "COMPLETED"
  }],
  ["provider capture exists", {
    captures: [{ status: "COMPLETED" }]
  }],
  ["provider authorization exists", {
    authorizations: [{ status: "CREATED" }]
  }],
  ["provider unavailable", {
    providerError: true
  }],
  ["provider identity mismatch", {
    invalidProvider: true
  }],
  ["invalid order scope", {
    invalidScope: true
  }],
  ["wrong provider environment", {
    order: { paypal_environment: "sandbox" }
  }]
];

for (const [name, options] of blockedCases) {
  test(`blocks ${name}`, async () => {
    const r = await run(options);

    assert.equal(r.status, 409);
    assert.equal(r.data.success, false);
    assert.equal(
      r.calls.filter(c => c.type === "rpc").length,
      0
    );
  });
}

test("database rejection never confirms cancellation", async () => {
  const r = await run({ rpcError: true });

  assert.equal(r.status, 409);
  assert.equal(r.data.success, false);
});

test("already cancelled order does not restore stock again", async () => {
  const r = await run({
    order: { status: "Cancelled" }
  });

  assert.equal(r.status, 200);
  assert.equal(r.calls.length, 0);
});

test("missing or foreign order is rejected", async () => {
  const r = await run({ notFound: true });

  assert.equal(r.status, 404);
  assert.equal(r.calls.length, 0);
});