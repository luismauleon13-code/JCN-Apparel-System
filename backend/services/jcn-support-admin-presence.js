"use strict";

const STAFF_ROLES = Object.freeze([
  "inventory_staff",
  "cashier",
  "graphic_designer"
]);

function adminPresenceEnabled(
  env = process.env
) {
  return env
    .JCN_SMART_SUPPORT_ADMIN_PRESENCE_ENABLED
      === "true";
}

function rolesForPresence(
  env = process.env
) {
  return adminPresenceEnabled(env)
    ? [...STAFF_ROLES, "admin"]
    : [...STAFF_ROLES];
}

function shouldCreateSession(
  role,
  env = process.env
) {
  return rolesForPresence(env)
    .includes(role);
}

module.exports = {
  adminPresenceEnabled,
  rolesForPresence,
  shouldCreateSession
};