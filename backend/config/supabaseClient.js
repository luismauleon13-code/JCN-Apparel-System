/* =========================================================
   JCN APPAREL SYSTEM
   CENTRALIZED SUPABASE CONNECTION
========================================================= */

require("dotenv").config({
  path: process.env.JCN_ENV_FILE || ".env",
  quiet: true
});

const { createClient } = require("@supabase/supabase-js");

// =========================================================
// DATABASE CONFIGURATION
// =========================================================

const supabaseUrl = String(
  process.env.SUPABASE_URL || ""
).trim();

const supabaseKey = String(
  process.env.SUPABASE_SERVICE_ROLE_KEY || ""
).trim();

// =========================================================
// VALIDATE CONFIGURATION
// =========================================================

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    "Missing Supabase configuration. Check your environment variables."
  );
}

// =========================================================
// INITIALIZE SUPABASE CLIENT
// =========================================================

const supabase = createClient(
  supabaseUrl,
  supabaseKey,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false
    }
  }
);

// =========================================================
// EXPORT CENTRALIZED CLIENT
// =========================================================

module.exports = supabase;