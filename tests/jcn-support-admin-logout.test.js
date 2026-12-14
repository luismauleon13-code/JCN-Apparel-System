"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function read(file) {

  return fs.readFileSync(
    path.join(root, file),
    "utf8"
  );
}

const dashboard = read(
  "admin/html/admin-dashboard.html"
);

const settings = read(
  "admin/js/settings.js"
);

const hook =
  "window.JCNAdminSupportPresence?.end();";

test("01 - Dashboard notifies presence before clearing session", () => {

  assert.match(

    dashboard,

    /adminConfirmLogout\?\.addEventListener\("click",\s*\(\)\s*=>\s*\{\s*window\.JCNAdminSupportPresence\?\.end\(\);\s*\[\s*"admin",\s*"adminToken"/
  );

  assert.equal(
    dashboard.split(hook).length - 1,
    1
  );
});

test("02 - Settings notifies presence before removing token", () => {

  assert.match(

    settings,

    /\/\*\s*CLEAR ADMIN SESSION ONLY\s*\*\/\s*try\s*\{\s*window\.JCNAdminSupportPresence\?\.end\(\);\s*localStorage\.removeItem\(\s*"adminToken"\s*\);/
  );

  assert.equal(
    settings.split(hook).length - 1,
    1
  );
});

test("03 - Dashboard inline logout script is syntax-valid", () => {

  const scripts = [
    ...dashboard.matchAll(
      /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi
    )
  ];

  const logoutScripts = scripts.filter(
    item => item[1].includes(hook)
  );

  assert.equal(logoutScripts.length, 1);

  assert.doesNotThrow(
    () => new vm.Script(
      logoutScripts[0][1]
    )
  );
});

test("04 - Admin login page remains excluded", () => {

  const login = read(
    "admin/html/admin-login.html"
  );

  assert.ok(
    !login.includes(
      "jcn-admin-support-presence.js"
    )
  );

  assert.ok(
    !login.includes(
      "admin-operations-session.js"
    )
  );
});