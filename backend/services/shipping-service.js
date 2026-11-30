/* =========================================================
   JCN APPAREL - J&T SHIPPING SERVICE
   Origin: Luzon
   Weight unit: Grams
   Currency: PHP
========================================================= */

// 01. SHIPPING REGIONS
// =========================================================

const SHIPPING_REGIONS = [
  "Luzon",
  "NCR",
  "Visayas",
  "Mindanao",
  "Island"
];


// 02. J&T SHIPPING RATE TABLE
// =========================================================
// FORMAT:
// [Maximum grams, Luzon, NCR, Visayas, Mindanao, Island]

const SHIPPING_RATES = [
  [500,   85,   95,   100,  105,  115],
  [1000,  155,  165,  180,  195,  205],
  [3000,  180,  190,  200,  220,  230],
  [4000,  200,  210,  280,  300,  310],
  [5000,  220,  220,  320,  320,  330],
  [6000,  275,  255,  365,  365,  375],
  [7000,  335,  295,  435,  435,  445],
  [8000,  395,  335,  505,  505,  515],
  [9000,  455,  375,  575,  575,  585],
  [10000, 515,  415,  645,  645,  655],
  [11000, 575,  455,  715,  715,  725],
  [12000, 635,  495,  785,  785,  795],
  [13000, 695,  535,  855,  855,  865],
  [14000, 755,  575,  925,  925,  935],
  [15000, 815,  615,  995,  995,  1005],
  [16000, 875,  655,  1065, 1065, 1075],
  [17000, 935,  695,  1135, 1135, 1145],
  [18000, 995,  735,  1205, 1205, 1215],
  [19000, 1055, 775,  1275, 1275, 1285],
  [20000, 1115, 815,  1345, 1345, 1355],
  [21000, 1175, 855,  1415, 1415, 1425],
  [22000, 1235, 895,  1485, 1485, 1495],
  [23000, 1295, 935,  1555, 1555, 1565],
  [24000, 1355, 975,  1625, 1625, 1635],
  [25000, 1415, 1015, 1695, 1695, 1705],
  [26000, 1475, 1055, 1765, 1765, 1775],
  [27000, 1535, 1095, 1835, 1835, 1845],
  [28000, 1595, 1135, 1905, 1905, 1915],
  [29000, 1655, 1175, 1975, 1975, 1985],
  [30000, 1715, 1215, 2045, 2045, 2055],
  [31000, 1775, 1255, 2115, 2115, 2125],
  [32000, 1835, 1295, 2185, 2185, 2195],
  [33000, 1895, 1335, 2255, 2255, 2265]
];


// 03. ERROR HELPER
// =========================================================

function shippingError(message, status = 400) {
  return Object.assign(
    new Error(message),
    { status }
  );
}


// 04. NORMALIZE ADDRESS
// =========================================================

function normalizeAddress(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}


// 05. SHIPPING DESTINATION CONFIGURATION
// =========================================================
// Initial service areas for local testing.
// Extend after confirming J&T's destination classifications.

const PROVINCE_ZONES = {
  "cavite": "Luzon",
  "metro manila": "NCR",
  "ncr": "NCR",
  "national capital region": "NCR"
};

// City-level overrides take priority over province defaults.
//
// Example format after courier confirmation:
// "province|municipality": "Island"

const DESTINATION_OVERRIDES = {};


// 06. DETERMINE SHIPPING REGION
// =========================================================

function getShippingRegion(customer) {
  const province = normalizeAddress(customer.province);
  const city = normalizeAddress(customer.city);

  if (!province || !city) {
    throw shippingError(
      "Please complete your city and province."
    );
  }

  const destinationKey = `${province}|${city}`;

  if (
    Object.hasOwn(
      DESTINATION_OVERRIDES,
      destinationKey
    )
  ) {
    return DESTINATION_OVERRIDES[destinationKey];
  }

  if (Object.hasOwn(PROVINCE_ZONES, province)) {
    return PROVINCE_ZONES[province];
  }

  throw shippingError(
    "Shipping rate for this destination is not yet configured."
  );
}


// 07. CALCULATE SHIPPING FEE
// =========================================================

function calculateShippingFee(totalGrams, region) {
  if (
    !Number.isSafeInteger(totalGrams) ||
    totalGrams <= 0
  ) {
    throw shippingError("Invalid shipment weight.");
  }

  if (totalGrams > 33000) {
    throw shippingError(
      "Orders exceeding 33 kg require a special shipping quotation."
    );
  }

  const regionIndex =
    SHIPPING_REGIONS.indexOf(region);

  if (regionIndex === -1) {
    throw shippingError(
      "Invalid shipping destination."
    );
  }

  const rate = SHIPPING_RATES.find(
    row => totalGrams <= row[0]
  );

  if (!rate) {
    throw shippingError(
      "Shipping rate is unavailable."
    );
  }

  return rate[regionIndex + 1];
}


// 08. PARSE PRODUCT SIZES
// =========================================================

function parseProductSizes(value) {
  try {
    const sizes = typeof value === "string"
      ? JSON.parse(value)
      : value;

    return Array.isArray(sizes) ? sizes : [];

  } catch {
    return [];
  }
}


// 09. CREATE SHIPPING QUOTE
// =========================================================

async function createShippingQuote({
  supabase,
  customerId,
  items
}) {

  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 200
  ) {
    throw shippingError(
      "Valid selected products are required."
    );
  }

  // GET CUSTOMER ADDRESS

  const {
    data: customer,
    error: customerError
  } = await supabase
    .from("customer_users")
    .select(
      "id,house_street,barangay,city,province"
    )
    .eq("id", customerId)
    .maybeSingle();

  if (customerError) throw customerError;

  if (!customer) {
    throw shippingError(
      "Customer account not found.",
      404
    );
  }

  const addressFields = [
    customer.house_street,
    customer.barangay,
    customer.city,
    customer.province
  ];

  if (
    addressFields.some(
      value => !String(value || "").trim()
    )
  ) {
    throw shippingError(
      "Please complete your delivery address."
    );
  }

  const address = addressFields
    .map(value => String(value).trim())
    .join(", ");

  const region = getShippingRegion(customer);

  // VALIDATE SELECTED PRODUCTS

  const normalizedItems = items.map(item => {
    const productId = String(
      item.product_id || item.id || ""
    );

    const quantity = Number(item.quantity);

    const size = String(item.size || "").trim();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(productId) ||
      !size ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > 1000000
    ) {
      throw shippingError(
        "Invalid product, size or quantity."
      );
    }

    return {
      product_id: productId,
      quantity,
      size
    };
  });

  const productIds = [
    ...new Set(
      normalizedItems.map(item => item.product_id)
    )
  ];

  // GET ACTUAL PRODUCT WEIGHT AND STOCK

  const {
    data: products,
    error: productError
  } = await supabase
    .from("products")
    .select("id,title,weight_grams,sizes")
    .in("id", productIds);

  if (productError) throw productError;

  const productMap = new Map(
    (products || []).map(product => [
      String(product.id),
      product
    ])
  );

  let totalGrams = 0;

  const stockGroups = new Map();

  // VALIDATE STOCK AND COMPUTE WEIGHT

  for (const item of normalizedItems) {
    const product = productMap.get(item.product_id);

    if (!product) {
      throw shippingError(
        "One of your selected products is unavailable."
      );
    }

    const weight = Number(product.weight_grams);

    if (
      !Number.isSafeInteger(weight) ||
      weight <= 0
    ) {
      throw shippingError(
        `Shipping weight is not configured for ${product.title}.`
      );
    }

    const sizes = parseProductSizes(product.sizes);

    const selectedSize = sizes.find(
      entry => String(entry.size) === item.size
    );

    const stock = Number(selectedSize?.qty || 0);

    const groupKey = JSON.stringify([
      item.product_id,
      item.size
    ]);

    const requestedQty =
      (stockGroups.get(groupKey) || 0) +
      item.quantity;

    stockGroups.set(groupKey, requestedQty);

    if (
      !Number.isSafeInteger(stock) ||
      stock < requestedQty
    ) {
      throw shippingError(
        `${product.title} - ${item.size}: insufficient stock.`,
        409
      );
    }

    totalGrams += weight * item.quantity;

    if (
      !Number.isSafeInteger(totalGrams) ||
      totalGrams > 33000
    ) {
      throw shippingError(
        "Order exceeds the maximum shipping weight of 33 kg."
      );
    }
  }

  // COMPUTE SHIPPING FEE

  const deliveryFee = calculateShippingFee(
    totalGrams,
    region
  );

  return {
    courier: "J&T Express",
    address,
    region,
    total_weight_grams: totalGrams,
    total_weight_kg: totalGrams / 1000,
    delivery_fee: deliveryFee,
    quoted_at: new Date().toISOString()
  };
}


// 10. EXPORT SHIPPING SERVICE
// =========================================================

module.exports = {
  calculateShippingFee,
  getShippingRegion,
  createShippingQuote
};