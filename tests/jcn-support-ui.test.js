"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

  mount,

  controls,

  presentation,

  errorMessage

} = require(
  "../customer/js/jcn-smart-support-ui"
);


function snapshot(overrides = {}) {

  return {

    conversation: {
      state: "ai"
    },

    messages: [],

    pending: null,

    nextBeforeMessageId: null,

    busy: false,

    disposed: false,

    lastError: null,

    ...overrides
  };
}


class Element {

  constructor(tag) {

    this.tag = tag;
    this.children = [];
    this.events = {};
    this.attributes = {};

    this.value = "";
    this.hidden = false;

    this.scrollHeight = 100;
    this.scrollTop = 0;
    this.clientHeight = 100;

    this.textContent = "";
  }

  append(...children) {

    for (const child of children) {

      child.parent = this;

      this.children.push(child);
    }
  }

  replaceChildren() {

    this.children = [];
  }

  setAttribute(key, value) {

    this.attributes[key] = value;
  }

  addEventListener(type, callback) {

    this.events[type] = callback;
  }

  focus() {}

  remove() {

    if (this.parent) {

      this.parent.children =
        this.parent.children.filter(
          item => item !== this
        );
    }
  }

  fire(type) {

    return this.events[type]?.({

      preventDefault() {},

      key: type === "keydown"
        ? "Escape"
        : ""
    });
  }
}


function fixture() {

  const body = new Element("body");

  const calls = [];

  let current = snapshot();

  let onChange;

  function find(node, id) {

    if (node.id === id) {
      return node;
    }

    for (const child of node.children) {

      const result = find(
        child,
        id
      );

      if (result) {
        return result;
      }
    }

    return null;
  }

  const doc = {

    body,

    createElement(tag) {

      return new Element(tag);
    },

    getElementById(id) {

      return find(body, id);
    }
  };

  const client = {

    snapshot() {
      return current;
    },

    startPolling() {

      calls.push("start");
    },

    stopPolling() {

      calls.push("stop");
    },

    async refresh() {

      calls.push("refresh");
    },

    async loadOlder() {

      calls.push("older");
    },

    async send(value) {

      calls.push(["send", value]);
    },

    async retryPending() {

      calls.push("retry");
    },

    async newConversation() {

      calls.push("new");
    },

    dispose() {

      calls.push("dispose");
    }
  };

  const ui = mount({

    doc,

    eventTarget: {},

    readSession: () => ({
      id: "test",
      token: "synthetic-token"
    }),

    createClient(options) {

      onChange = options.onChange;

      return client;
    }
  });

  return {

    doc,
    calls,
    ui,

    get: id => doc.getElementById(id),

    change(overrides) {

      current = snapshot(overrides);

      onChange(current);
    }
  };
}


test("01 - All four support states displayed correctly", () => {

  assert.equal(

    presentation(snapshot())
      .label,

    "JCN AI Assistant"
  );

  for (const state of [
    "waiting", "human", "resolved"
  ]) {

    assert.equal(

      presentation(

        snapshot({
          conversation: { state }
        })

      ).tone,

      state
    );
  }
});


test("02 - Pending and resolved states prevent fresh messages", () => {

  assert.equal(

    controls(snapshot({
      pending: {}
    })).canSend,

    false
  );

  const resolved = controls(

    snapshot({

      conversation: {
        state: "resolved"
      }
    })
  );

  assert.equal(resolved.canSend, false);
  assert.equal(resolved.canStartNew, true);
});


test("03 - UI initialization does not start polling", () => {

  const f = fixture();

  assert.equal(
    f.get("jcnSSPanel").hidden,
    true
  );

  assert.equal(
    f.calls.length,
    0
  );

  f.ui.destroy();
});


test("04 - Opening and closing control polling", () => {

  const f = fixture();

  f.get("jcnSSLauncher").fire("click");

  assert.equal(
    f.get("jcnSSPanel").hidden,
    false
  );

  f.get("jcnSSClose").fire("click");

  assert.equal(
    f.get("jcnSSPanel").hidden,
    true
  );

  assert.deepEqual(
    f.calls,
    ["start", "stop"]
  );

  f.ui.destroy();
});


test("05 - Message form uses synchronization client", async () => {

  const f = fixture();

  f.get("jcnSSInput").value =
    "Hello JCN";

  await f.get("jcnSSForm")
    .fire("submit");

  assert.deepEqual(

    f.calls,

    [["send", "Hello JCN"]]
  );

  assert.equal(
    f.get("jcnSSInput").value,
    ""
  );

  f.ui.destroy();
});


test("06 - Message content rendered as text", () => {

  const f = fixture();

  const text =
    "<img src=x onerror=alert(1)>";

  f.change({

    messages: [{

      id: "sample",

      senderType: "customer",

      content: text
    }]
  });

  const rendered =
    f.get("jcnSSMessages")
      .children[0]
      .children[1]
      .textContent;

  assert.equal(rendered, text);

  f.ui.destroy();
});


test("07 - Retry button uses pending-message operation", async () => {

  const f = fixture();

  f.change({

    pending: {
      content: "Unconfirmed message"
    }
  });

  assert.equal(
    f.get("jcnSSRetry").hidden,
    false
  );

  assert.equal(
    f.get("jcnSSSend").disabled,
    true
  );

  await f.get("jcnSSRetry")
    .fire("click");

  assert.deepEqual(
    f.calls,
    ["retry"]
  );

  f.ui.destroy();
});


test("08 - History and refresh controls connected", async () => {

  const f = fixture();

  f.change({
    nextBeforeMessageId: "sample"
  });

  await f.get("jcnSSOlder")
    .fire("click");

  await f.get("jcnSSRefresh")
    .fire("click");

  assert.deepEqual(

    f.calls,

    ["older", "refresh"]
  );

  f.ui.destroy();
});


test("09 - Resolved conversation can start a new chat", async () => {

  const f = fixture();

  f.ui.open();

  f.change({

    conversation: {
      state: "resolved"
    }
  });

  assert.equal(
    f.get("jcnSSForm").hidden,
    true
  );

  assert.equal(
    f.get("jcnSSNew").hidden,
    false
  );

  await f.get("jcnSSNew")
    .fire("click");

  assert.deepEqual(

    f.calls,

    ["start", "new", "start"]
  );

  f.ui.destroy();
});


test("10 - Invalid session removes private chat interface", () => {

  const f = fixture();

  f.change({
    disposed: true
  });

  assert.equal(

    f.get("jcnSmartSupportContainer"),

    null
  );
});


test("11 - Unknown errors do not expose raw internal text", () => {

  assert.equal(

    errorMessage("private database error"),

    "Unable to complete the request."
  );

  assert.match(

    errorMessage("HTTP_404"),

    /not available/i
  );
});


test("12 - Duplicate widget mount prevented", () => {

  const f = fixture();

  assert.throws(

    () => mount({

      doc: f.doc,

      readSession: () => ({}),

      createClient: () => ({})
    }),

    /already mounted/
  );

  f.ui.destroy();
});

test('Request staff uses the persisted message flow and prevents duplicate requests while waiting', async () => {
  const f = fixture();
  await f.get('jcnSSRequestStaff').fire('click');
  assert.deepEqual(f.calls.at(-1), ['send', 'I would like to speak to staff.']);
  f.change({conversation:{state:'waiting'}});
  assert.equal(f.get('jcnSSRequestStaff').disabled,true);
  await f.get('jcnSSRequestStaff').fire('click');
  f.change({conversation:{state:'human'}});
  assert.equal(f.get('jcnSSRequestStaff').disabled,true);
  await f.get('jcnSSRequestStaff').fire('click');
  assert.equal(f.calls.filter(call => call[0] === 'send').length, 1);
  f.change({conversation:{state:'ai'}});
  assert.equal(f.get('jcnSSRequestStaff').disabled,false);
  f.ui.destroy();
});
