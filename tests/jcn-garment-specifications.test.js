const test = require("node:test");
const assert = require("node:assert/strict");
const { specifications, mergeMeasurements, dimension } = require("../backend/services/jcn-garment-specifications");
const references = require("../shared/jcn-master-apparel-catalog.json").products;

test("catalog details are allowlisted and optional for old products", () => {
  const input = { brand: " KIGEN ", sku: "5900", gsm: "240", care: "", composition: "80% cotton / 20% polyester" };
  assert.deepEqual(specifications(JSON.stringify(input)), {
    brand: "KIGEN", sku: "5900", gsm: 240, composition: input.composition
  });
  assert.deepEqual(specifications({}), {});
  for (const invalid of ["broken", null, [], { quantity: 100 }, { price: 10 }, { care: "a".repeat(601) },
    { brand: [] }, { gsm: "230.5" }, { gsm: -1 }, { gsm: "0" }, { gsm: [240] }]) {
    assert.throws(() => specifications(invalid), { catalogInput: true });
  }
});

test("conflicting KIGEN 9900 weight stays unresolved in catalog and writes", () => {
  const polo = references.find(row => row.code === "9900");
  assert.equal(polo.gsm, null);
  assert.equal(polo.gsmVerificationRequired, true);
  assert.deepEqual(specifications({brand:"KIGEN", sku:"9900", gsm:""}), {brand:"KIGEN", sku:"9900"});
  for (const gsm of [230, 260]) {
    for (const sku of ["9900", "KIGEN 9900", "kigen-9900"])
      assert.throws(() => specifications({ sku, gsm }), /supplier confirms/);
  }
});

test("size guide edits preserve untouched rows, measurements and current stock", () => {
  const stored = [{size:"S", qty:0}, {size:"M", qty:7, width:"21", sleeve:"8", marker:true}];
  const edited = mergeMeasurements(stored, '[{"size":"M","width":21.25,"sleeve":""}]');
  assert.deepEqual(edited, [stored[0], {size:"M", qty:7, width:"21.25", sleeve:"", marker:true}]);
  assert.equal(stored[1].width, "21");
  assert.equal(stored[1].sleeve, "8");
});

test("a size edit cannot add a size, write stock, or submit an invalid measurement", () => {
  const stored = [{size:"M", qty:3}];
  for (const v of [[{size:"L", length:9}], [{size:"M",qty:4}], [{size:"M",width:12},{size:"M",sleeve:9}], null, []])
    assert.throws(() => mergeMeasurements(stored, v), { catalogInput:true });
  for (const x of ["0", "-2", "9 inches", 1.125, true, [], "Infinity"])
    assert.throws(() => dimension(x), {catalogInput:true});
  assert.equal(dimension(null),"");
  assert.equal(dimension("10.25"),"10.25");
});
