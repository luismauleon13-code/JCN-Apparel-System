"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  adminPresenceEnabled,
  rolesForPresence,
  shouldCreateSession
} = require(
  "../backend/services/jcn-support-admin-presence"
);

const enabled = {
  JCN_SMART_SUPPORT_ADMIN_PRESENCE_ENABLED:
    "true"
};

test("01 - Admin presence disabled by default", () => {
  assert.equal(
    adminPresenceEnabled({}),
    false
  );
});

test("02 - Explicit feature flag required", () => {
  assert.equal(
    adminPresenceEnabled(enabled),
    true
  );
});

test("03 - Disabled flag preserves Admin login policy", () => {
  assert.equal(
    shouldCreateSession("admin", {}),
    false
  );
});

test("04 - Enabled flag permits Admin session", () => {
  assert.equal(
    shouldCreateSession("admin", enabled),
    true
  );
});

test("05 - Existing staff roles preserved", () => {
  for (const role of [
    "cashier",
    "inventory_staff",
    "graphic_designer"
  ]) {
    assert.equal(
      shouldCreateSession(role, {}),
      true
    );

    assert.equal(
      shouldCreateSession(role, enabled),
      true
    );
  }
});

test("06 - Customer cannot create staff presence", () => {
  assert.equal(
    shouldCreateSession("customer", enabled),
    false
  );
});

test("07 - Unknown role rejected", () => {
  assert.equal(
    shouldCreateSession("unknown", enabled),
    false
  );
});

test("08 - Existing route roles unchanged when disabled", () => {
  assert.deepEqual(
    rolesForPresence({}),
    [
      "inventory_staff",
      "cashier",
      "graphic_designer"
    ]
  );
});

test("09 - Admin allowed when enabled", () => {
  assert.deepEqual(
    rolesForPresence(enabled),
    [
      "inventory_staff",
      "cashier",
      "graphic_designer",
      "admin"
    ]
  );
});

test("10 - Invalid flag values do not enable feature", () => {
  for (const value of [
    "false",
    "TRUE",
    "1",
    true,
    undefined
  ]) {
    assert.equal(
      adminPresenceEnabled({
        JCN_SMART_SUPPORT_ADMIN_PRESENCE_ENABLED:
          value
      }),
      false
    );
  }
});

test("11 - Role arrays cannot mutate policy", () => {
  const roles = rolesForPresence({});

  roles.push("customer");

  assert.equal(
    shouldCreateSession("customer", {}),
    false
  );
});

const server = fs.readFileSync(
  path.join(__dirname, "../server.js"),
  "utf8"
);

test("12 - Login session policy integrated", () => {
  assert.match(
    server,
    /const presenceSessionId\s*=\s*require\("\.\/backend\/services\/jcn-support-admin-presence"\)\.shouldCreateSession\(role\)/
  );
});

test("13 - Presence insertion uses session ID", () => {
  assert.match(
    server,
    /CREATE STAFF PRESENCE SESSION[\s\S]{0,150}if \(presenceSessionId !== null\)/
  );
});

test("14 - Heartbeat retains authentication", () => {
  assert.match(
    server,
    /"\/api\/staff\/heartbeat",\s*verifyStaffToken,\s*allowRoles\(\s*\.\.\.require\("\.\/backend\/services\/jcn-support-admin-presence"\)\.rolesForPresence\(\)/
  );
});

test("15 - Logout retains authentication", () => {
  assert.match(
    server,
    /"\/api\/staff\/logout",\s*verifyStaffToken,\s*allowRoles\(\s*\.\.\.require\("\.\/backend\/services\/jcn-support-admin-presence"\)\.rolesForPresence\(\)/
  );
});

test("16 - Existing staff login history policy preserved", () => {
  assert.match(
    server,
    /let loginTime = null;\s*if \(role !== "admin"\)/
  );
});