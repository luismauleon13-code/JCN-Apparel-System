"use strict";

// Product metadata is independent of shipping weight, inventory and artwork.
const limits = { brand: 80, sku: 80, fabric: 140, composition: 180, fit: 80, care: 600 };
const dimensions = ["length", "width", "sleeve"];

function invalid(message) {
  throw Object.assign(new Error(message), { catalogInput: true });
}

function decode(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    invalid("Check the garment information and try again.");
  }
}

function specifications(value) {
  const input = decode(value);
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalid("Enter the product specifications as individual fields.");
  const result = {};
  for (const [key, raw] of Object.entries(input)) {
    if (key === "gsm") {
      if (raw === "" || raw == null) continue;
      if (!/^[1-9]\d{0,3}$/.test(String(raw)) || !["number", "string"].includes(typeof raw))
        invalid("Enter fabric weight as a positive whole number in GSM.");
      result.gsm = Number(raw);
      continue;
    }
    if (!Object.hasOwn(limits, key) || typeof raw !== "string" || raw.length > limits[key] ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(raw))
      invalid("Check the product specification fields and their lengths.");
    if (raw.trim()) result[key] = raw.trim();
  }
  if (result.gsm && /^(?:KIGEN[ -]*)?9900$/i.test(result.sku || "") &&
      (!result.brand || /^KIGEN$/i.test(result.brand)))
    invalid("Leave KIGEN 9900 fabric weight blank until the supplier confirms it.");
  return result;
}

function dimension(raw) {
  if (raw === "" || raw === null) return "";
  if (!["string", "number"].includes(typeof raw) || !/^\d{1,3}(?:\.\d{1,2})?$/.test(String(raw)) ||
      Number(raw) <= 0)
    invalid("Enter positive measurements in inches with up to two decimal places, or leave them blank.");
  return String(raw);
}

// Edit only the named measurements. Never replace quantities or introduce new sizes.
function mergeMeasurements(stored, value) {
  const changes = decode(value);
  if (!Array.isArray(stored) || !Array.isArray(changes) || !changes.length)
    invalid("Choose an available size to edit.");
  const rows = stored.map(row => ({ ...row }));
  const seen = new Set();
  for (const change of changes) {
    const size = change?.size;
    const matches = rows.filter(row => row.size === size);
    if (typeof size !== "string" || !size.trim() || seen.has(size) || matches.length !== 1)
      invalid("Select each available size once. Refresh the product if its sizes changed.");
    seen.add(size);
    for (const [key, raw] of Object.entries(change)) {
      if (key === "size") continue;
      if (!dimensions.includes(key)) invalid("Only garment measurements can be edited here.");
      matches[0][key] = dimension(raw);
    }
  }
  return rows;
}

function catalogError(res, error) {
  if (error?.catalogInput)
    return res.status(400).json({ success: false, message: error.message });
  if (["PGRST204", "42703"].includes(error?.code) && /garment_specs/.test(error.message))
    return res.status(503).json({ success: false, message: "Product specifications are not enabled yet. Contact your administrator." });
}

module.exports = { specifications, mergeMeasurements, dimension, catalogError };
