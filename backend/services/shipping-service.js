/* =========================================================
   JCN APPAREL - J&T NATIONWIDE SHIPPING SERVICE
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


// 02. SHIPPING RATE TABLE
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


// 04. ADDRESS NORMALIZATION
// =========================================================

function normalizeAddress(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[-–—]/g, " ")
    .replace(/[(),.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCity(value) {
  return normalizeAddress(value)
    .replace(/^city of\s+/, "")
    .replace(/^municipality of\s+/, "")
    .replace(/\s+city$/, "")
    .trim();
}

function normalizeProvince(value) {
  return normalizeAddress(value)
    .replace(/^province of\s+/, "")
    .trim();
}


// 05. NATIONWIDE PROVINCE CONFIGURATION
// =========================================================

const PROVINCE_GROUPS = {

  // NATIONAL CAPITAL REGION

  NCR: [
    "Metro Manila",
    "Manila",
    "NCR",
    "National Capital Region",
    "NCR - National Capital Region"
  ],

  // LUZON PROVINCES

  Luzon: [

    // CORDILLERA ADMINISTRATIVE REGION

    "Abra",
    "Apayao",
    "Benguet",
    "Ifugao",
    "Kalinga",
    "Mountain Province",

    // REGION I - ILOCOS REGION

    "Ilocos Norte",
    "Ilocos Sur",
    "La Union",
    "Pangasinan",

    // REGION II - CAGAYAN VALLEY

    "Batanes",
    "Cagayan",
    "Isabela",
    "Nueva Vizcaya",
    "Quirino",

    // REGION III - CENTRAL LUZON

    "Aurora",
    "Bataan",
    "Bulacan",
    "Nueva Ecija",
    "Pampanga",
    "Tarlac",
    "Zambales",

    // REGION IV-A - CALABARZON

    "Cavite",
    "Laguna",
    "Batangas",
    "Rizal",
    "Quezon",

    // REGION IV-B - MIMAROPA

    "Marinduque",
    "Occidental Mindoro",
    "Oriental Mindoro",
    "Palawan",
    "Romblon",

    // REGION V - BICOL REGION

    "Albay",
    "Camarines Norte",
    "Camarines Sur",
    "Catanduanes",
    "Masbate",
    "Sorsogon"

  ],

  // VISAYAS PROVINCES

  Visayas: [

    // REGION VI - WESTERN VISAYAS

    "Aklan",
    "Antique",
    "Capiz",
    "Guimaras",
    "Iloilo",

    // NEGROS ISLAND REGION

    "Negros Occidental",
    "Negros Oriental",
    "Siquijor",

    // REGION VII - CENTRAL VISAYAS

    "Bohol",
    "Cebu",

    // REGION VIII - EASTERN VISAYAS

    "Biliran",
    "Eastern Samar",
    "Leyte",
    "Northern Samar",
    "Samar",
    "Southern Leyte",

    // ALTERNATIVE PROVINCE NAME

    "Western Samar"

  ],

  // MINDANAO PROVINCES

  Mindanao: [

    // REGION IX - ZAMBOANGA PENINSULA

    "Zamboanga del Norte",
    "Zamboanga del Sur",
    "Zamboanga Sibugay",
    "Sulu",

    // REGION X - NORTHERN MINDANAO

    "Bukidnon",
    "Camiguin",
    "Lanao del Norte",
    "Misamis Occidental",
    "Misamis Oriental",

    // REGION XI - DAVAO REGION

    "Davao de Oro",
    "Davao del Norte",
    "Davao del Sur",
    "Davao Occidental",
    "Davao Oriental",

    // REGION XII - SOCCSKSARGEN

    "Cotabato",
    "Sarangani",
    "South Cotabato",
    "Sultan Kudarat",

    // REGION XIII - CARAGA

    "Agusan del Norte",
    "Agusan del Sur",
    "Dinagat Islands",
    "Surigao del Norte",
    "Surigao del Sur",

    // BARMM

    "Basilan",
    "Lanao del Sur",
    "Maguindanao del Norte",
    "Maguindanao del Sur",
    "Tawi-Tawi",

    // ALTERNATIVE AND PREVIOUS PROVINCE NAMES

    "Compostela Valley",
    "North Cotabato",
    "Maguindanao"

  ]

};


// 06. GENERATE PROVINCE LOOKUP MAP
// =========================================================

const PROVINCE_ZONES = new Map();

for (
  const [zone, provinces]
  of Object.entries(PROVINCE_GROUPS)
) {

  for (const province of provinces) {

    PROVINCE_ZONES.set(
      normalizeProvince(province),
      zone
    );

  }

}


// 07. INDEPENDENT AND HIGHLY URBANIZED CITIES
// =========================================================

const CITY_GROUPS = {

  NCR: [

    "Manila",
    "Quezon City",
    "Caloocan",
    "Las Pinas",
    "Makati",
    "Malabon",
    "Mandaluyong",
    "Marikina",
    "Muntinlupa",
    "Navotas",
    "Paranaque",
    "Pasay",
    "Pasig",
    "San Juan",
    "Taguig",
    "Valenzuela",
    "Pateros"

  ],

  Luzon: [

    "Baguio",
    "Dagupan",
    "Angeles",
    "Olongapo",
    "Santiago",
    "Naga",
    "Lucena",
    "Puerto Princesa"

  ],

  Visayas: [

    "Cebu",
    "Mandaue",
    "Lapu-Lapu",
    "Iloilo",
    "Bacolod",
    "Tacloban",
    "Ormoc"

  ],

  Mindanao: [

    "Davao",
    "Zamboanga",
    "Isabela",
    "Cagayan de Oro",
    "Iligan",
    "Butuan",
    "General Santos",
    "Cotabato"

  ]

};

const CITY_ZONES = new Map();

for (
  const [zone, cities]
  of Object.entries(CITY_GROUPS)
) {

  for (const city of cities) {

    CITY_ZONES.set(
      normalizeCity(city),
      zone
    );

  }

}


// 08. ADMINISTRATIVE REGION FALLBACK
// =========================================================
// Supports independent cities whose province field
// contains their administrative region.

const REGION_GROUPS = {

  NCR: [

    "NCR",
    "National Capital Region",
    "Metro Manila",
    "NCR - National Capital Region"

  ],

  Luzon: [

    "CAR",
    "Cordillera Administrative Region",

    "Region I",
    "Region 1",
    "Ilocos Region",

    "Region II",
    "Region 2",
    "Cagayan Valley",

    "Region III",
    "Region 3",
    "Central Luzon",

    "Region IV-A",
    "Region 4A",
    "CALABARZON",

    "Region IV-B",
    "Region 4B",
    "MIMAROPA",
    "MIMAROPA Region",

    "Region V",
    "Region 5",
    "Bicol Region"

  ],

  Visayas: [

    "Region VI",
    "Region 6",
    "Western Visayas",

    "NIR",
    "Negros Island Region",

    "Region VII",
    "Region 7",
    "Central Visayas",

    "Region VIII",
    "Region 8",
    "Eastern Visayas"

  ],

  Mindanao: [

    "Region IX",
    "Region 9",
    "Zamboanga Peninsula",

    "Region X",
    "Region 10",
    "Northern Mindanao",

    "Region XI",
    "Region 11",
    "Davao Region",

    "Region XII",
    "Region 12",
    "SOCCSKSARGEN",

    "Region XIII",
    "Region 13",
    "CARAGA",

    "BARMM",
    "ARMM",
    "Bangsamoro Autonomous Region in Muslim Mindanao",
    "Autonomous Region in Muslim Mindanao"

  ]

};

const REGION_ZONES = new Map();

for (
  const [zone, regions]
  of Object.entries(REGION_GROUPS)
) {

  for (const region of regions) {

    REGION_ZONES.set(
      normalizeAddress(region),
      zone
    );

  }

}


// 09. SPECIAL ISLAND SHIPPING DESTINATIONS
// =========================================================
// Add only confirmed J&T special service areas.
//
// Example configuration format:
//
// "province|city": "Island"
//
// Keys must use normalized province and city names.

const DESTINATION_OVERRIDES = {};


// 10. DETERMINE SHIPPING REGION
// =========================================================

function getShippingRegion(customer) {

  const province =
    normalizeProvince(customer?.province);

  const city =
    normalizeCity(customer?.city);

  const region =
    normalizeAddress(customer?.region);

  if (!city) {

    throw shippingError(
      "Please complete your delivery city or municipality."
    );

  }

  // 01. CHECK SPECIAL COURIER DESTINATIONS

  const destinationKey =
    `${province}|${city}`;

  if (
    Object.hasOwn(
      DESTINATION_OVERRIDES,
      destinationKey
    )
  ) {

    const zone =
      DESTINATION_OVERRIDES[destinationKey];

    if (!SHIPPING_REGIONS.includes(zone)) {

      throw shippingError(
        "Invalid configured shipping zone."
      );

    }

    return zone;

  }

  // 02. CHECK REGISTERED PROVINCE

  if (PROVINCE_ZONES.has(province)) {

    return PROVINCE_ZONES.get(province);

  }

  // 03. CHECK ADMINISTRATIVE REGION

  const regionZone =
    REGION_ZONES.get(region);

  const provinceRegionZone =
    REGION_ZONES.get(province);

  // Handle NCR and independent cities.

  const independentArea =

    !province ||

    province === region ||

    province === "independent city / no province" ||

    province === "independent city no province" ||

    province === "no province" ||

    province === "not applicable" ||

    province === "n/a" ||

    Boolean(provinceRegionZone);

  if (independentArea) {

    // Prefer the registered administrative region.

    if (regionZone) {
      return regionZone;
    }

    if (provinceRegionZone) {
      return provinceRegionZone;
    }

    if (CITY_ZONES.has(city)) {

      return CITY_ZONES.get(city);

    }

  }

  // 04. UNKNOWN SHIPPING DESTINATION

  throw shippingError(
    "Shipping rate for this destination is not yet configured."
  );

}


// 11. CALCULATE SHIPPING FEE
// =========================================================

function calculateShippingFee(totalGrams, region) {

  // VALIDATE SHIPMENT WEIGHT

  if (
    !Number.isSafeInteger(totalGrams) ||
    totalGrams <= 0
  ) {

    throw shippingError(
      "Invalid shipment weight."
    );

  }

  // MAXIMUM SHIPMENT WEIGHT

  if (totalGrams > 33000) {

    throw shippingError(
      "Orders exceeding 33 kg require a special shipping quotation."
    );

  }

  // FIND SHIPPING REGION

  const regionIndex =
    SHIPPING_REGIONS.indexOf(region);

  if (regionIndex === -1) {

    throw shippingError(
      "Invalid shipping destination."
    );

  }

  // FIND CORRECT WEIGHT BRACKET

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


// 12. PARSE PRODUCT SIZES
// =========================================================

function parseProductSizes(value) {

  try {

    const sizes =
      typeof value === "string"
        ? JSON.parse(value)
        : value;

    return Array.isArray(sizes)
      ? sizes
      : [];

  } catch {

    return [];

  }

}


// 13. CREATE SHIPPING QUOTE
// =========================================================

async function createShippingQuote({
  supabase,
  customerId,
  items
}) {

  // VALIDATE SELECTED ITEMS

  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 200
  ) {

    throw shippingError(
      "Valid selected products are required."
    );

  }


  // =====================================================
  // GET CUSTOMER ADDRESS
  // =====================================================

  const {
    data: customer,
    error: customerError
  } = await supabase

    .from("customer_users")

    .select(`
      id,
      house_street,
      barangay,
      city,
      province,
      region
    `)

    .eq("id", customerId)

    .maybeSingle();


  if (customerError) {

    throw customerError;

  }

  if (!customer) {

    throw shippingError(
      "Customer account not found.",
      404
    );

  }


  // =====================================================
  // VALIDATE DELIVERY ADDRESS
  // =====================================================

  const requiredAddressFields = [

    customer.house_street,

    customer.barangay,

    customer.city

  ];

  if (
    requiredAddressFields.some(
      value => !String(value || "").trim()
    ) ||

    (
      !String(customer.province || "").trim() &&

      !String(customer.region || "").trim()
    )
  ) {

    throw shippingError(
      "Please complete your delivery address."
    );

  }


  // =====================================================
  // BUILD COMPLETE SHIPPING ADDRESS
  // =====================================================

  const province =
    normalizeProvince(customer.province);

  const administrativeRegion =
    normalizeAddress(customer.region);

  const independentArea =

    province === "independent city / no province" ||

    province === "independent city no province" ||

    province === "no province" ||

    province === "not applicable" ||

    province === "n/a";


  const addressFields = [

    customer.house_street,

    customer.barangay,

    customer.city,

    independentArea
      ? ""
      : customer.province,

    province !== administrativeRegion
      ? customer.region
      : "",

    "Philippines"

  ];

  const address = addressFields

    .filter(
      value => String(value || "").trim()
    )

    .map(
      value => String(value).trim()
    )

    .join(", ");


  // =====================================================
  // DETERMINE SHIPPING DESTINATION
  // =====================================================

  const region =
    getShippingRegion(customer);


  // =====================================================
  // NORMALIZE SELECTED PRODUCTS
  // =====================================================

  const normalizedItems = items.map(item => {

    if (!item || typeof item !== "object") {

      throw shippingError(
        "Invalid product information."
      );

    }

    const productId = String(
      item.product_id ||
      item.id ||
      ""
    ).toLowerCase();

    const quantity =
      Number(item.quantity);

    const size =
      String(item.size || "").trim();

    const validProductId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (

      !validProductId.test(productId) ||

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


  // =====================================================
  // GET UNIQUE PRODUCT IDS
  // =====================================================

  const productIds = [

    ...new Set(

      normalizedItems.map(
        item => item.product_id
      )

    )

  ];


  // =====================================================
  // GET ACTUAL PRODUCT WEIGHT AND STOCK
  // =====================================================

  const {
    data: products,
    error: productError
  } = await supabase

    .from("products")

    .select(
      "id,title,weight_grams,sizes"
    )

    .in("id", productIds);


  if (productError) {

    throw productError;

  }


  // =====================================================
  // CREATE PRODUCT LOOKUP MAP
  // =====================================================

  const productMap = new Map(

    (products || []).map(product => [

      String(product.id).toLowerCase(),

      product

    ])

  );

  let totalGrams = 0;

  const stockGroups = new Map();


  // =====================================================
  // VALIDATE STOCK AND CALCULATE SHIPMENT WEIGHT
  // =====================================================

  for (const item of normalizedItems) {

    const product =
      productMap.get(item.product_id);


    // VALIDATE PRODUCT EXISTENCE

    if (!product) {

      throw shippingError(
        "One of your selected products is unavailable."
      );

    }


    // VALIDATE DATABASE PRODUCT WEIGHT

    const weight =
      Number(product.weight_grams);

    if (

      !Number.isSafeInteger(weight) ||

      weight <= 0 ||

      weight > 33000

    ) {

      throw shippingError(
        `Shipping weight is not configured for ${product.title}.`
      );

    }


    // GET AVAILABLE PRODUCT SIZES

    const sizes =
      parseProductSizes(product.sizes);

    const selectedSize = sizes.find(

      entry =>
        String(entry?.size) === item.size

    );

    const stock =
      Number(selectedSize?.qty || 0);


    // GROUP SAME PRODUCT AND SIZE

    const groupKey = JSON.stringify([

      item.product_id,

      item.size

    ]);

    const requestedQty =

      (stockGroups.get(groupKey) || 0) +

      item.quantity;

    stockGroups.set(
      groupKey,
      requestedQty
    );


    // VALIDATE AVAILABLE STOCK

    if (

      !Number.isSafeInteger(stock) ||

      stock < requestedQty

    ) {

      throw shippingError(

        `${product.title} - ${item.size}: insufficient stock.`,

        409

      );

    }


    // COMPUTE TOTAL PRODUCT WEIGHT

    totalGrams +=
      weight * item.quantity;


    // VALIDATE MAXIMUM SHIPPING WEIGHT

    if (

      !Number.isSafeInteger(totalGrams) ||

      totalGrams > 33000

    ) {

      throw shippingError(
        "Order exceeds the maximum shipping weight of 33 kg."
      );

    }

  }


  // =====================================================
  // COMPUTE FINAL DELIVERY FEE
  // =====================================================

  const deliveryFee =
    calculateShippingFee(
      totalGrams,
      region
    );


  // =====================================================
  // RETURN VERIFIED SHIPPING QUOTE
  // =====================================================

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


// 14. EXPORT SHIPPING SERVICE
// =========================================================

module.exports = {

  calculateShippingFee,

  getShippingRegion,

  createShippingQuote

};