const fs = require("fs");
const path = require("path");

/* ==========================================================
   JCN APPAREL SYSTEM
   PREPARE PUBLIC FILES FOR VERCEL
========================================================== */

const root = path.resolve(__dirname, "..");
const output = path.join(root, "public");


/* ==========================================================
   FRONTEND FOLDERS
========================================================== */

const folders = [
  "admin",
  "assets",
  "assets_models",
  "Cashier",
  "customer",
  "graphic-designer",
  "Inventory",
  "staff",
  "shared"
];


/* ==========================================================
   ROOT FRONTEND FILES
========================================================== */

const files = [

  // LANDING PAGE
  "index.html",
  "landing.css",
  "landing.js",

  // CUSTOMER REGISTRATION
  "user-register.html",
  "register.css",
  "register.js",

  // EMAIL VERIFICATION
  "email-verification.html",
  "email-verification.js",
  "email-verification.css",

  // IMAGES
  "logo.png",
  "showroom.jpg"

];


/* ==========================================================
   CREATE PUBLIC FOLDER
========================================================== */

fs.mkdirSync(output, {
  recursive: true
});


/* ==========================================================
   CHECK REQUIRED LANDING PAGE FILES
========================================================== */

const requiredFiles = [
  "index.html",
  "landing.css",
  "landing.js"
];

for (const file of requiredFiles) {

  const source = path.join(root, file);

  if (!fs.existsSync(source)) {

    console.error(`[ERROR] Required file missing: ${file}`);

    process.exit(1);

  }

}


/* ==========================================================
   COPY FRONTEND FOLDERS
========================================================== */

for (const folder of folders) {

  const source = path.join(root, folder);
  const destination = path.join(output, folder);

  if (!fs.existsSync(source)) {

    console.warn(`[SKIPPED] Folder not found: ${folder}`);

    continue;

  }

  fs.cpSync(source, destination, {
    recursive: true,
    force: true
  });

  console.log(`[COPIED] Folder: ${folder}`);

}


/* ==========================================================
   COPY FRONTEND FILES
========================================================== */

for (const file of files) {

  const source = path.join(root, file);
  const destination = path.join(output, file);

  if (!fs.existsSync(source)) {

    console.warn(`[SKIPPED] File not found: ${file}`);

    continue;

  }

  fs.copyFileSync(source, destination);

  console.log(`[COPIED] File: ${file}`);

}


/* ==========================================================
   SUCCESS
========================================================== */

console.log("");
console.log("==========================================");
console.log("JCN public files prepared successfully.");
console.log("Landing page CSS and JS included.");
console.log("==========================================");