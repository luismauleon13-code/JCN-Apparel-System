const express = require("express");
const path = require("path");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
require("dotenv").config({
  path: process.env.JCN_ENV_FILE || ".env"
});

const axios = require("axios");
const multer = require("multer");
const {
  createEmailTransport,
  assertEmailDelivery
} = require("./backend/services/email-policy");

const upload = multer({
  storage: multer.memoryStorage()
});

const {
  buildCheckoutPreview
} = require("./backend/services/jcn-studio-v2-checkout-preview");

const {
  createShippingQuote
} = require("./backend/services/shipping-service");

const supabase = require("./backend/config/supabaseClient");


const { isCustomized, verifiedPayableTotal, releaseBalanceSatisfied, staffPaymentEligible, assertRegularPayPalOrder, regularPayPalSummary, verifiedStudioFullPayment } =
  require("./backend/services/unified-order-policy");

const { reportMoney, summarizeReport, readReportOrders } = require("./backend/services/jcn-report-money");

const app = express();

const JCN_SITE_URL = "https://jcn-apparel-system.vercel.app";

const publicPath = path.join(__dirname, "public");

// Serve frontend files locally
if (!process.env.VERCEL) {
  app.use(express.static(publicPath));
}

// JCN Homepage
app.get("/", (req, res) => {
  res.sendFile(path.join(publicPath, "index.html"));
});

app.use(cors());

app.use(express.json({
  limit: "8mb"
}));


/* =========================================================
   JCN STUDIO V2 — MAIN-LOCAL SAFETY GUARD

   Blocks payment and operational routes during
   local testing against main Supabase.

   Must run BEFORE all API route handlers.
========================================================= */


/* =========================================================
   JCN PAYPAL ROUTE SAFETY

   Persistent Capstone routes have their own security guards.
   All other PayPal routes retain their existing protection.
========================================================= */

const jcnLegacyPayPalPause =
    require("./backend/services/jcn-legacy-paypal-pause")
        .legacyPayPalPause;

const jcnCapstoneDemoRouteMethods = new Map([

    [
        "/api/paypal/capstone-demo/capabilities",
        "GET"
    ],

    [
        "/api/paypal/capstone-demo/checkout",
        "POST"
    ],

    [
        "/api/paypal/capstone-demo/return",
        "GET"
    ],

    [
        "/api/paypal/capstone-demo/capture",
        "POST"
    ],

    [
        "/api/customer/capstone-demo/orders",
        "GET"
    ]

]);

app.use((req, res, next) => {

    const pathname = req.path

        .toLowerCase()

        .replace(/\/+$/, "");

    const method =
        req.method.toUpperCase();

    /* Allow only the explicitly registered new routes. */

    if (

        jcnCapstoneDemoRouteMethods.get(pathname)
            === method

    ) {

        return next();

    }

    /* Prevent duplicate legacy checkout options when
       persistent demonstration checkout is enabled. */

    if (

        process.env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED
            === "true"

    ) {

        if (

            pathname ===
                "/api/paypal/capstone/capabilities" &&

            method === "GET"

        ) {

            res.set("Cache-Control", "no-store");

            return res.json({

                success: true,

                enabled: false

            });

        }

        if (

            pathname ===
                "/api/paypal/capstone/checkout"

        ) {

            res.set("Cache-Control", "no-store");

            return res.status(503).json({

                success: false,

                message:
                    "Legacy demonstration checkout is unavailable."

            });

        }

    }

    /* Preserve existing legacy payment protection. */

    return jcnLegacyPayPalPause(

        req,

        res,

        next

    );

});

function jcnMainLocalSafetyGuard(req, res, next) {
  if (
    process.env.JCN_STUDIO_V2_REVIEW_ENV !== "main-local"
  ) {
    return next();
  }

  const pathname = req.path.toLowerCase();
  const method = req.method.toUpperCase();
  if (pathname !== "/api" && !pathname.startsWith("/api/")) return next();

  function deny() {
    res.set("Cache-Control", "no-store");

    return res.status(503).json({
      success: false,
      code: "MAIN_LOCAL_SAFETY_BLOCK",
      message:
        "This operation is temporarily disabled " +
        "during JCN Studio V2 main-local testing."
    });
  }

  // Block the entire PayPal route family,
  // including callbacks using GET.
  if (
    pathname === "/api/paypal" ||
    pathname.startsWith("/api/paypal/")
  ) {
    return deny();
  }


  // Existing read-only probes remain available by default.
  if (method === "GET" && [
    "/api/customer/studio/session",
    "/api/customer/studio-v2/reviews"
  ].includes(pathname)) return next();

  // Explicit opt-in for controlled review testing against Main.
  // Route handlers still enforce authentication and role/ownership.
  if (process.env.JCN_STUDIO_V2_MAIN_LOCAL_REVIEW_TEST_ENABLED === "true") {
    try {
      require("./backend/services/jcn-studio-v2-environment")
        .checkReviewEnvironment(process.env);
    } catch { return deny(); }

    if (method === "POST" && [
      "/api/auth/customer-login", "/api/auth/admin-login",
      "/api/admin/login", "/api/staff/heartbeat", "/api/staff/logout",
      "/api/customer/studio-v2/reviews",
      "/api/customer/studio/selection-preview", "/api/customer/studio-v2/quote"
    ].includes(pathname)) return next();

    if (method === "GET" && [
      "/api/products", "/api/customer/products", "/api/admin/products",
      "/api/graphic-designer/requests", "/api/customer/studio/catalog"
    ].includes(pathname)) return next();

    if (["GET", "PATCH"].includes(method) &&
        /^\/api\/graphic-designer\/requests\/[0-9a-f-]{36}$/i.test(pathname)) {
      return next();
    }
  }

  // Everything else remains blocked.
  return deny();

}

// Register once, before every API route.
app.use(jcnMainLocalSafetyGuard);

const otpStore = {};
const resetOtps = {};


// =========================================================
// AUTHENTICATION MIDDLEWARE
// =========================================================

async function verifyStaffToken(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);

  if (!match) {
    return res.status(401).json({
      success: false,
      message: "Please log in to continue."
    });
  }

  if (!process.env.JWT_SECRET) {
    return res.status(500).json({
      success: false,
      message: "Server authentication is not configured."
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      match[1],
      process.env.JWT_SECRET,
      { algorithms: ["HS256"] }
    );
  } catch {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired session. Please log in again."
    });
  }

  const allowedRoles = [
    "admin",
    "inventory_staff",
    "graphic_designer",
    "cashier"
  ];

  const tokenRole = String(decoded?.role || "")
    .trim()
    .toLowerCase();

  if (!decoded?.id || !allowedRoles.includes(tokenRole)) {
    return res.status(403).json({
      success: false,
      message: "This account is not authorized for this portal."
    });
  }

  let account;

  try {
    const { data, error } = await supabase
      .from("admin_users")
      .select("id, username, full_name, email, role, status")
      .eq("id", decoded.id)
      .maybeSingle();

    if (error) {
      console.error("ACCOUNT CHECK ERROR:", error.message);

      return res.status(503).json({
        success: false,
        message: "Unable to verify your account. Please try again."
      });
    }

    account = data;
  } catch (error) {
    console.error("ACCOUNT CHECK ERROR:", error.message);

    return res.status(503).json({
      success: false,
      message: "Unable to verify your account. Please try again."
    });
  }

  if (!account) {
    return res.status(401).json({
      success: false,
      message: "Account no longer exists. Please log in again."
    });
  }

  const databaseRole = String(account.role || "")
    .trim()
    .toLowerCase();

  const databaseStatus = String(account.status || "")
    .trim()
    .toLowerCase();

  if (databaseStatus !== "active") {
    return res.status(403).json({
      success: false,
      message: "Your account is inactive or restricted."
    });
  }

  if (
    !allowedRoles.includes(databaseRole) ||
    databaseRole !== tokenRole
  ) {
    return res.status(401).json({
      success: false,
      message:
        "Your account permissions have changed. Please log in again."
    });
  }

  req.staff = {
  ...account,
  role: databaseRole,
  status: databaseStatus,
  presence_session_id: decoded.presence_session_id || null
};

return next();
}

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.staff) {
      return res.status(401).json({
        success: false,
        message: "Please log in to continue."
      });
    }

    const role = String(req.staff.role || "")
      .trim()
      .toLowerCase();

    if (!roles.includes(role)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to access this resource."
      });
    }

    return next();
  };
}


// =========================================================
// CUSTOMER JWT AUTH - GRAPHIC DESIGN SUBMISSION
// =========================================================

// Existing authenticated bulk application routes
require("./backend/services/jcn-studio-v2-bulk-application")
  .mountBulkApplicationRoutes({
    app,
    supabase,
    authenticate: verifyCustomerToken,
    env: process.env
  });

// Existing authenticated bulk ledger routes
require("./backend/services/jcn-studio-v2-bulk-routes")
  .mountStudioBulkRoutes({
    app,
    supabase,
    authenticate: verifyCustomerToken,
    env: process.env
  });

// =========================================================
// JCN BULK WORKFLOW INTEGRATION
// =========================================================

const getBulkWorkflowExecution =
  require("./backend/services/jcn-bulk-workflow-candidate.cjs")
    .createWorkflowMount({
      env: process.env,
      supabase,
      prepare: require(
        "./backend/services/jcn-studio-v2-cod-order"
      ).prepareStudioBulkWiringSnapshot
    });

// =========================================================
// CUSTOMER AND STAFF WORKFLOW AVAILABILITY
// =========================================================

require("./backend/services/jcn-bulk-wiring-preview")
  .mountBulkWiringPreview({
    app,
    supabase,
    authenticateCustomer: verifyCustomerToken,
    authenticateStaff: verifyStaffToken,
    env: process.env,
    getWorkflowExecution: getBulkWorkflowExecution
  });

// =========================================================
// BULK CHECKOUT, PAYMENT AND STAFF EXECUTION
// =========================================================

require("./backend/services/jcn-bulk-payment-entrypoints")
  .mountBulkPaymentEntrypoints({
    app,
    supabase,
    authenticateCustomer: verifyCustomerToken,
    authenticateStaff: verifyStaffToken,
    env: process.env,

    getPaymentExecution: require(
      "./backend/services/jcn-bulk-execution-mount"
    ).createPaymentExecutionMount({
      env: process.env,
      supabase,
      paypalLiveRequest
    }),

    getRefundExecution: require("./backend/services/jcn-bulk-payment-entrypoints").createRefundRoleMount({env: process.env, supabase, paypalLiveRequest}),
  getWorkflowExecution: getBulkWorkflowExecution
  });


async function verifyCustomerToken(req, res, next) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "");
  if (!match) {
    return res.status(401).json({ success: false, message: "Please log in as a customer." });
  }
  if (!process.env.JWT_SECRET) {
    return res.status(500).json({ success: false, message: "Server authentication is not configured." });
  }
  let decoded;
  try {
    decoded = jwt.verify(match[1], process.env.JWT_SECRET, { algorithms: ["HS256"] });
  } catch {
    return res.status(401).json({ success: false, message: "Invalid or expired customer session." });
  }
  if (!decoded?.id || String(decoded.role || "").toLowerCase() !== "customer") {
    return res.status(403).json({ success: false, message: "Customer access only." });
  }
  try {
    const { data: customer, error } = await supabase.from("customer_users")
      .select("id, full_name, username, email, status")
      .eq("id", decoded.id).maybeSingle();
    if (error) throw error;
    if (!customer) return res.status(401).json({ success: false, message: "Customer account not found." });
    if (String(customer.status || "").toLowerCase() !== "active") {
      return res.status(403).json({ success: false, message: "Customer account is not active." });
    }
    req.customer = { ...customer, role: "customer" };
    return next();
  } catch (error) {
    console.error("CUSTOMER TOKEN ACCOUNT CHECK ERROR:", error.message);
    return res.status(503).json({ success: false, message: "Unable to verify customer account." });
  }
}




/* =========================================================
   JCN UNIFIED MANAGEMENT LOGIN
   Admin | Inventory Staff | Cashier | Graphic Designer
========================================================= */

app.post(
  ["/api/auth/admin-login", "/api/admin/login"],
  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const { username, password } = req.body || {};


      // =================================================
      // 01. VALIDATE LOGIN INPUTS
      // =================================================

      if (
        typeof username !== "string" ||
        typeof password !== "string" ||
        !username.trim() ||
        !password
      ) {

        return res.status(400).json({
          success: false,
          message: "Username and password are required."
        });

      }


      // =================================================
      // 02. CHECK SERVER AUTHENTICATION
      // =================================================

      if (!process.env.JWT_SECRET) {

        return res.status(500).json({
          success: false,
          message: "Server authentication is not configured."
        });

      }


      // =================================================
      // 03. FIND MANAGEMENT ACCOUNT
      // =================================================

      const { data: admin, error } = await supabase

        .from("admin_users")

        .select("*")

        .eq("username", username.trim())

        .maybeSingle();


      if (error) {

        console.error(
          "MANAGEMENT LOGIN DATABASE ERROR:",
          error.message
        );

        return res.status(500).json({
          success: false,
          message: "Unable to check your account."
        });

      }


      if (!admin) {

        return res.status(401).json({
          success: false,
          message: "Invalid username or password."
        });

      }


      // =================================================
      // 04. DETERMINE ACCOUNT ROLE AND STATUS
      // =================================================

      const role = String(admin.role || "")
        .trim()
        .toLowerCase();

      const status = String(admin.status || "")
        .trim()
        .toLowerCase();


      // =================================================
      // 05. VERIFY PASSWORD
      // =================================================

      const storedPassword =
        String(admin.password || "");

      const isHashedPassword =
        storedPassword.startsWith("$2");

      // Staff accounts must use bcrypt-hashed passwords.
      // Legacy plaintext compatibility is retained
      // temporarily for existing admin accounts.

      const passwordMatch = isHashedPassword

        ? await bcrypt.compare(
            password,
            storedPassword
          )

        : role === "admin" &&
          storedPassword !== "" &&
          password === storedPassword;


      if (!passwordMatch) {

        return res.status(401).json({
          success: false,
          message: "Invalid username or password."
        });

      }


      // =================================================
      // 06. ALLOWED MANAGEMENT ROLES
      // =================================================

      const allowedRoles = [

        "admin",

        "inventory_staff",

        "cashier",

        "graphic_designer"

      ];


      if (!allowedRoles.includes(role)) {

        return res.status(403).json({
          success: false,
          message: "Unauthorized management account."
        });

      }


      // =================================================
      // 07. VALIDATE ACCOUNT STATUS
      // =================================================

      if (status !== "active") {

        return res.status(403).json({
          success: false,
          message: "Your account is inactive or restricted."
        });

      }


    /* =================================================
      08. GENERATE JWT TOKEN WITH PRESENCE SESSION
    ================================================= */

    const presenceSessionId =
      require("./backend/services/jcn-support-admin-presence").shouldCreateSession(role)
        ? require("node:crypto").randomUUID()
        : null;

    const token = jwt.sign(
      {
        id: admin.id,
        username: admin.username,
        role,
        presence_session_id: presenceSessionId
      },
      process.env.JWT_SECRET,
      {
        algorithm: "HS256",
        expiresIn: "8h"
      }
    );


      // =================================================
      // 09. PRESERVE STAFF LOGIN ACTIVITY
      // =================================================

      let loginTime = null;

      if (role !== "admin") {

        loginTime = new Date().toISOString();


        // =================================================
        // SAVE PERMANENT STAFF LOGIN HISTORY
        // =================================================

        const { error: historyError } = await supabase
          .from("staff_login_history")
          .insert({
            staff_id: admin.id,

            staff_name:
              String(admin.full_name || "").trim() ||
              admin.username,

            role,

            login_at: loginTime
          });

        if (historyError) {

          console.error(
            "STAFF LOGIN HISTORY ERROR:",
            historyError.message
          );

          return res.status(503).json({
            success: false,
            message: "Unable to record your login. Please try again."
          });

        }


        // =================================================
        // UPDATE STAFF LAST LOGIN
        // =================================================

        const { error: updateError } = await supabase
          .from("admin_users")
          .update({
            last_login_at: loginTime
          })
          .eq("id", admin.id);

        if (updateError) {

          console.error(
            "LAST LOGIN UPDATE ERROR:",
            updateError.message
          );

        }

      }

      /* =================================================
   CREATE STAFF PRESENCE SESSION
================================================= */

if (presenceSessionId !== null) {

  const tokenClaims = jwt.decode(token);

  const presenceLoginTime =
    new Date().toISOString();

  const expiresAt =
    new Date(tokenClaims.exp * 1000).toISOString();

  const { error: presenceError } = await supabase

    .from("staff_presence_sessions")

    .insert({

      id: presenceSessionId,

      staff_id: admin.id,

      login_at: presenceLoginTime,

      last_seen_at: presenceLoginTime,

      expires_at: expiresAt,

      logout_at: null

    });

  if (presenceError) {

    console.error(
      "STAFF PRESENCE SESSION ERROR:",
      presenceError.message
    );

    return res.status(503).json({
      success: false,
      message: "Unable to initialize staff session. Please try again."
    });

  }

}


      // =================================================
      // 10. SUCCESSFUL MANAGEMENT LOGIN
      // =================================================

      return res.status(200).json({

        success: true,

        message: "Management login successful.",

        token,

        user: {

          id: admin.id,

          username: admin.username,

          full_name: admin.full_name,

          email: admin.email,

          role,

          status,

          last_login_at:
            loginTime ||
            admin.last_login_at ||
            null

        }

      });


      } catch (error) {

        console.error(
          "MANAGEMENT LOGIN ERROR:",
          error.message
        );

        return res.status(500).json({
          success: false,
          message: "Unable to log in. Please try again."
        });

      }

      });

      /* =========================================================
   JCN AUTOMATIC STAFF PRESENCE SYSTEM
========================================================= */


/* =========================================================
   01. STAFF HEARTBEAT
========================================================= */

app.post(
  "/api/staff/heartbeat",

  verifyStaffToken,

  allowRoles(
    ...require("./backend/services/jcn-support-admin-presence").rolesForPresence()
  ),

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const staffId = req.staff.id;

      const sessionId =
        req.staff.presence_session_id;

      if (!sessionId) {

        return res.status(409).json({
          success: false,
          message: "Please log in again to initialize your staff session."
        });

      }

      const now = new Date().toISOString();


      // UPDATE THE AUTHENTICATED STAFF SESSION

      const { data, error } = await supabase

        .from("staff_presence_sessions")

        .update({
          last_seen_at: now
        })

        .eq("id", sessionId)

        .eq("staff_id", staffId)

        .is("logout_at", null)

        .gt("expires_at", now)

        .select("id, last_seen_at, expires_at")

        .maybeSingle();


      if (error) throw error;


      // SESSION IS EXPIRED OR ALREADY LOGGED OUT

      if (!data) {

        return res.status(401).json({
          success: false,
          message: "Your staff session has ended. Please log in again."
        });

      }


      // SUCCESS RESPONSE

      return res.json({

        success: true,

        presence_status: "active",

        last_seen_at: data.last_seen_at,

        expires_at: data.expires_at

      });

    } catch (error) {

      console.error(
        "STAFF HEARTBEAT ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to update staff presence."
      });

    }

  }
);


/* =========================================================
   02. STAFF LOGOUT PRESENCE
========================================================= */

app.post(
  "/api/staff/logout",

  verifyStaffToken,

  allowRoles(
    ...require("./backend/services/jcn-support-admin-presence").rolesForPresence()
  ),

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const staffId = req.staff.id;

      const sessionId =
        req.staff.presence_session_id;

      if (!sessionId) {

        return res.status(409).json({
          success: false,
          message: "No presence session was found."
        });

      }

      const now = new Date().toISOString();


      // END ONLY THE CURRENT LOGIN SESSION

      const { error } = await supabase

        .from("staff_presence_sessions")

        .update({

          logout_at: now

        })

        .eq("id", sessionId)

        .eq("staff_id", staffId)

        .is("logout_at", null);

      if (error) throw error;


      return res.json({

        success: true,

        message: "Staff presence session ended successfully."

      });

    } catch (error) {

      console.error(
        "STAFF LOGOUT ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to end staff presence session."
      });

    }

  }
);


// Protect admin routes, while keeping the current dashboard/product
// compatibility endpoints working with the existing frontend.
// Product READ is public because customers must be able to view products.
// Product WRITE routes are protected again at route level for inventory staff/admin.
app.use("/api/admin", (req, res, next) => {
  const path = String(req.path || "");

  // Products are handled by their own route-level permissions below.
  if (path === "/products" || path.startsWith("/products/")) {
    return next();
  }

  return verifyStaffToken(req, res, () => {
    return allowRoles("admin")(req, res, next);
  });
});

app.get("/api/admin/session", (req, res) => {
  res.json({
    success: true,
    user: req.staff
  });
});

// =========================================================
// EMAIL / SMS
// =========================================================

const transporter = createEmailTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

// =========================================================
// CENTRALIZED NOTIFICATION SERVICE
// =========================================================

const createNotificationService = require(
  "./backend/services/notification-service"
);

const notificationService = createNotificationService({
  supabase,
  transporter,
  siteUrl: JCN_SITE_URL
});

// =========================================================
// CUSTOMER — REGISTRATION OTP
// =========================================================

function normalizeRegistrationEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function generateRegistrationOtp() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// =========================================================
// CUSTOMER — SEND REGISTRATION OTP
// =========================================================

app.post("/api/auth/send-otp", async (req, res) => {
  try {
    const {
      email,
      username,
      phone,
      otp_method
    } = req.body || {};

    const cleanEmail = normalizeRegistrationEmail(email);
    const cleanUsername = String(username || "").trim();
    const cleanPhone = String(phone || "").trim();
    const cleanOtpMethod = String(otp_method || "")
      .trim()
      .toLowerCase();

    if (!cleanEmail || !cleanUsername || !cleanPhone || !cleanOtpMethod) {
      return res.status(400).json({
        success: false,
        message: "Email, username, phone, and OTP method are required."
      });
    }

    if (!["email", "sms"].includes(cleanOtpMethod)) {
      return res.status(400).json({
        success: false,
        message: "Invalid OTP method."
      });
    }


    // Block email OTP creation when email delivery is disabled.
    if (cleanOtpMethod === "email") {
      assertEmailDelivery();
    }


    const { data: existingUsers, error: existingError } = await supabase
      .from("customer_users")
      .select("id, email, username, phone")
      .or(
        `email.eq.${cleanEmail},username.eq.${cleanUsername},phone.eq.${cleanPhone}`
      );

    if (existingError) throw existingError;

    if (Array.isArray(existingUsers) && existingUsers.length > 0) {
      const errors = [];

      const emailExists = existingUsers.some(
        user => normalizeRegistrationEmail(user.email) === cleanEmail
      );

      const usernameExists = existingUsers.some(
        user => String(user.username || "").trim() === cleanUsername
      );

      const phoneExists = existingUsers.some(
        user => String(user.phone || "").trim() === cleanPhone
      );

      if (emailExists) errors.push("Email is already registered");
      if (usernameExists) errors.push("Username is already taken");
      if (phoneExists) errors.push("Phone number is already registered");

      return res.status(409).json({
        success: false,
        message: errors.join(" • ") || "Account information is already registered."
      });
    }

    const otp = generateRegistrationOtp();

    otpStore[cleanEmail] = {
      otp,
      otp_method: cleanOtpMethod,
      phone: cleanPhone,
      username: cleanUsername,
      verified: false,
      verifiedAt: null,
      expiresAt: Date.now() + 5 * 60 * 1000
    };

    console.log("REGISTRATION OTP CREATED:", {
      email: cleanEmail,
      otp,
      expiresAt: otpStore[cleanEmail].expiresAt
    });

    if (cleanOtpMethod === "email") {
      await transporter.sendMail({
        from: `"JCN Apparel" <${process.env.EMAIL_USER}>`,
        to: cleanEmail,
        subject: "JCN Email Verification Code",
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 520px; margin: auto; padding: 24px;">
            <h2>JCN Apparel Email Verification</h2>
            <p>Use the verification code below to complete your registration:</p>
            <div style="font-size: 34px; font-weight: bold; letter-spacing: 8px; margin: 24px 0;">
              ${otp}
            </div>
            <p>This code will expire in <strong>5 minutes</strong>.</p>
            <p>If you did not request this code, you can ignore this email.</p>
          </div>
        `
      });
    }

    if (cleanOtpMethod === "sms") {
      await sendSMS(
        cleanPhone,
        `Your JCN verification code is ${otp}. It will expire in 5 minutes.`
      );
    }

    return res.status(200).json({
      success: true,
      message:
        cleanOtpMethod === "sms"
          ? "OTP sent to your phone number."
          : "OTP sent to your email."
    });
  } catch (error) {
    console.error("SEND REGISTRATION OTP ERROR:", error);


if (error.code === "EMAIL_SUPPRESSED") {
  return res.status(503).json({
    success: false,
    message: error.message
  });
}


    return res.status(500).json({
      success: false,
      message: error.message || "Unable to send verification code."
    });
  }
});

// =========================================================
// CUSTOMER — VERIFY REGISTRATION OTP
// =========================================================

app.post("/api/auth/verify-otp", async (req, res) => {
  try {
    const { email, otp } = req.body || {};

    const cleanEmail = normalizeRegistrationEmail(email);
    const cleanOtp = String(otp || "").trim();

    if (!cleanEmail || !cleanOtp) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: "Email and verification code are required."
      });
    }

    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: "Verification code must contain exactly 6 digits."
      });
    }

    const storedOtp = otpStore[cleanEmail];

    if (!storedOtp) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: "No verification request found. Please request a new code."
      });
    }

    if (Date.now() > Number(storedOtp.expiresAt)) {
      delete otpStore[cleanEmail];

      return res.status(400).json({
        success: false,
        verified: false,
        message: "Verification code has expired. Please request a new code."
      });
    }

    if (String(storedOtp.otp) !== cleanOtp) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: "Invalid verification code."
      });
    }

    storedOtp.verified = true;
    storedOtp.verifiedAt = Date.now();

    console.log("REGISTRATION OTP VERIFIED:", cleanEmail);

    return res.status(200).json({
      success: true,
      verified: true,
      message: "Email verified successfully."
    });
  } catch (error) {
    console.error("VERIFY REGISTRATION OTP ERROR:", error);

    return res.status(500).json({
      success: false,
      verified: false,
      message: error.message || "Unable to verify the code."
    });
  }
});

// =========================================================
// CUSTOMER — RESEND REGISTRATION OTP
// =========================================================

app.post("/api/auth/resend-otp", async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = normalizeRegistrationEmail(email);

    if (!cleanEmail) {
      return res.status(400).json({
        success: false,
        message: "Email is required."
      });
    }

    const previousOtp = otpStore[cleanEmail];

    if (!previousOtp) {
      return res.status(400).json({
        success: false,
        message: "Verification session was not found. Please register again."
      });
    }


    // Do not replace an existing OTP when email delivery is disabled.
    if (previousOtp.otp_method === "email") {
      assertEmailDelivery();
    }


    const newOtp = generateRegistrationOtp();

    otpStore[cleanEmail] = {
      ...previousOtp,
      otp: newOtp,
      verified: false,
      verifiedAt: null,
      expiresAt: Date.now() + 5 * 60 * 1000
    };

    if (previousOtp.otp_method === "email") {
      await transporter.sendMail({
        from: `"JCN Apparel" <${process.env.EMAIL_USER}>`,
        to: cleanEmail,
        subject: "JCN New Verification Code",
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 520px; margin: auto; padding: 24px;">
            <h2>JCN Apparel Email Verification</h2>
            <p>Your new verification code is:</p>
            <div style="font-size: 34px; font-weight: bold; letter-spacing: 8px; margin: 24px 0;">
              ${newOtp}
            </div>
            <p>This code will expire in <strong>5 minutes</strong>.</p>
          </div>
        `
      });
    }

    if (previousOtp.otp_method === "sms") {
      if (!previousOtp.phone) {
        return res.status(400).json({
          success: false,
          message: "Phone number was not found for this verification request."
        });
      }

      await sendSMS(
        previousOtp.phone,
        `Your new JCN verification code is ${newOtp}. It will expire in 5 minutes.`
      );
    }

    console.log("REGISTRATION OTP RESENT:", {
      email: cleanEmail,
      otp: newOtp
    });

    return res.status(200).json({
      success: true,
      message:
        previousOtp.otp_method === "sms"
          ? "A new verification code was sent to your phone."
          : "A new verification code was sent to your email."
    });
  } catch (error) {
    console.error("RESEND REGISTRATION OTP ERROR:", error);


if (error.code === "EMAIL_SUPPRESSED") {
  return res.status(503).json({
    success: false,
    message: error.message
  });
}


    return res.status(500).json({
      success: false,
      message: error.message || "Unable to resend verification code."
    });
  }
});

// =========================================================
// CUSTOMER — REGISTER AFTER OTP
// =========================================================


app.post("/api/auth/register", async (req, res) => {
  try {
    const {
      firstName,
      middleName,
      lastName,
      phone,
      email,
      username,
      password,
      otp,

      // DELIVERY ADDRESS
      region,
      province,
      city,
      barangay,
      house_street,

      // TERMS AND PRIVACY
      acceptTerms,
      acceptPrivacy

    } = req.body || {};


    /* ================================================
       CLEAN PERSONAL INFORMATION
    ================================================ */

    const cleanFirstName = String(firstName || "").trim();
    const cleanMiddleName = String(middleName || "").trim();
    const cleanLastName = String(lastName || "").trim();

    const cleanPhone = String(phone || "").trim();
    const cleanEmail = normalizeRegistrationEmail(email);
    const cleanUsername = String(username || "").trim();

    const cleanPassword = String(password || "");
    const cleanOtp = String(otp || "").trim();


    /* ================================================
       CLEAN DELIVERY ADDRESS
    ================================================ */

    const cleanRegion = String(region || "").trim();
    const cleanProvince = String(province || "").trim();
    const cleanCity = String(city || "").trim();
    const cleanBarangay = String(barangay || "").trim();
    const cleanHouseStreet = String(house_street || "").trim();


    /* ================================================
       REQUIRED PERSONAL INFORMATION
    ================================================ */

    if (
      !cleanFirstName ||
      !cleanLastName ||
      !cleanPhone ||
      !cleanEmail ||
      !cleanUsername ||
      !cleanPassword
    ) {
      return res.status(400).json({
        success: false,
        message: "All required fields must be completed."
      });
    }


    /* ================================================
       NAME VALIDATION
    ================================================ */

    const validName = /^\p{L}[\p{L}\p{M} '’\-]*$/u;

    if (
      typeof firstName !== "string" ||
      !validName.test(cleanFirstName) ||

      (
        middleName != null &&
        typeof middleName !== "string"
      ) ||

      (
        cleanMiddleName &&
        !validName.test(cleanMiddleName)
      ) ||

      typeof lastName !== "string" ||
      !validName.test(cleanLastName)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Names must contain letters, spaces, " +
          "hyphens or apostrophes only."
      });
    }


    /* ================================================
       PHONE NUMBER VALIDATION
    ================================================ */

    if (!/^09[0-9]{9}$/.test(cleanPhone)) {
      return res.status(400).json({
        success: false,
        message:
          "Enter a valid 11-digit phone number starting with 09."
      });
    }


    /* ================================================
       EMAIL VALIDATION
    ================================================ */

    if (
      cleanEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
    ) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address."
      });
    }


    /* ================================================
       PASSWORD VALIDATION
       REMOVED 16-CHARACTER LIMIT
    ================================================ */

    const strongPassword =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,}$/;

    if (
      typeof password !== "string" ||
      cleanPassword.length < 8 ||
      !strongPassword.test(cleanPassword)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Password must contain at least 8 characters, " +
          "uppercase, lowercase, number and special character."
      });
    }


    /* ================================================
       BCRYPT PASSWORD SAFETY
    ================================================ */

    if (Buffer.byteLength(cleanPassword, "utf8") > 72) {
      return res.status(400).json({
        success: false,
        message: "Password exceeds the supported secure length."
      });
    }


    /* ================================================
       DELIVERY ADDRESS VALIDATION
    ================================================ */

    const addressFields = [
      region,
      province,
      city,
      barangay,
      house_street
    ];

    if (
      addressFields.some(
        value => typeof value !== "string" || !value.trim()
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Please complete your delivery address."
      });
    }

    if (
      cleanRegion.length > 150 ||
      cleanProvince.length > 150 ||
      cleanCity.length > 150 ||
      cleanBarangay.length > 150 ||
      cleanHouseStreet.length > 250
    ) {
      return res.status(400).json({
        success: false,
        message: "One or more address fields are too long."
      });
    }


    /* ================================================
       COMPLETE DELIVERY ADDRESS
    ================================================ */

    const independentArea =
      cleanProvince === "Independent City / No Province" ||
      cleanProvince === cleanRegion;

    const savedProvince = independentArea
      ? cleanRegion
      : cleanProvince;

    const fullAddress = [
      cleanHouseStreet,
      cleanBarangay,
      cleanCity,
      independentArea ? "" : cleanProvince,
      cleanRegion,
      "Philippines"
    ]
      .filter(Boolean)
      .join(", ");


    /* ================================================
       TERMS AND PRIVACY VALIDATION
    ================================================ */

    if (
      acceptTerms !== true ||
      acceptPrivacy !== true
    ) {
      return res.status(400).json({
        success: false,
        message:
          "You must accept the Terms and Conditions " +
          "and acknowledge the Privacy Policy."
      });
    }


    /* ================================================
       EMAIL OTP VERIFICATION
    ================================================ */

    const storedOtp = otpStore[cleanEmail];

    if (!storedOtp) {
      return res.status(400).json({
        success: false,
        message: "Please request a verification code first."
      });
    }

    if (Date.now() > Number(storedOtp.expiresAt)) {

      delete otpStore[cleanEmail];

      return res.status(400).json({
        success: false,
        message:
          "Verification code expired. Please request a new one."
      });

    }


    /* ================================================
       VALIDATE SIX-DIGIT OTP
    ================================================ */

    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid six-digit verification code."
      });
    }

    if (String(storedOtp.otp) !== cleanOtp) {
      return res.status(400).json({
        success: false,
        message: "Invalid verification code."
      });
    }


    /* ================================================
       CHECK VERIFIED REGISTRATION DETAILS
    ================================================ */

    if (
      storedOtp.username &&
      String(storedOtp.username).trim() !== cleanUsername
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Username does not match the verified registration request."
      });
    }

    if (
      storedOtp.phone &&
      String(storedOtp.phone).trim() !== cleanPhone
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Phone number does not match the verified registration request."
      });
    }


    /* ================================================
       CHECK EXISTING CUSTOMER ACCOUNT
    ================================================ */

    const duplicateChecks = await Promise.all([

      supabase
        .from("customer_users")
        .select("id")
        .eq("email", cleanEmail)
        .limit(1),

      supabase
        .from("customer_users")
        .select("id")
        .eq("username", cleanUsername)
        .limit(1),

      supabase
        .from("customer_users")
        .select("id")
        .eq("phone", cleanPhone)
        .limit(1)

    ]);

    for (const result of duplicateChecks) {

      if (result.error) throw result.error;

      if (result.data?.length > 0) {
        return res.status(409).json({
          success: false,
          message:
            "Email, username, or phone number is already registered."
        });
      }

    }


    /* ================================================
       GENERATE FULL NAME
    ================================================ */

    const fullName = [
      cleanFirstName,
      cleanMiddleName,
      cleanLastName
    ]
      .filter(Boolean)
      .join(" ");


    /* ================================================
       HASH PASSWORD
    ================================================ */

    const hashedPassword = await bcrypt.hash(
      cleanPassword,
      10
    );


    /* ================================================
       REGISTRATION TIMESTAMP
    ================================================ */

    const registeredAt = new Date().toISOString();


    /* ================================================
       SAVE VERIFIED CUSTOMER TO SUPABASE
    ================================================ */

    const { data: newUser, error: insertError } =
      await supabase
        .from("customer_users")
        .insert([
          {

            // PERSONAL INFORMATION
            full_name: fullName,
            first_name: cleanFirstName,
            middle_name: cleanMiddleName,
            last_name: cleanLastName,

            phone: cleanPhone,
            email: cleanEmail,
            username: cleanUsername,

            // SECURE PASSWORD
            password: hashedPassword,

            // DELIVERY ADDRESS
            region: cleanRegion,
            province: savedProvince,
            city: cleanCity,
            barangay: cleanBarangay,
            house_street: cleanHouseStreet,
            address: fullAddress,

            // POLICY ACCEPTANCE
            terms_accepted: true,
            privacy_accepted: true,

            terms_accepted_at: registeredAt,
            privacy_accepted_at: registeredAt,

            // EMAIL VERIFICATION
            email_verified_at: registeredAt,

            // ACCOUNT STATUS
            status: "active"

          }
        ])
        .select(`
          id,
          full_name,
          email,
          username,
          phone,
          region,
          province,
          city,
          barangay,
          house_street,
          address,
          status
        `)
        .single();


    /* ================================================
       HANDLE DATABASE ERRORS
    ================================================ */

    if (insertError) {

      console.error(
        "CUSTOMER INSERT ERROR:",
        insertError
      );

      if (insertError.code === "23505") {
        return res.status(409).json({
          success: false,
          message:
            "Email, username, or phone number is already registered."
        });
      }

      return res.status(500).json({
        success: false,
        message: "Unable to save customer account."
      });

    }


    /* ================================================
       REMOVE USED OTP
    ================================================ */

    delete otpStore[cleanEmail];


    /* ================================================
       REGISTRATION SUCCESS
    ================================================ */

    return res.status(201).json({
      success: true,
      message: "Registration successful.",
      user: newUser
    });


  } catch (error) {

    console.error("REGISTER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to complete registration."
    });

  }

});

// =========================================================
// CUSTOMER LOGIN
// =========================================================


app.post("/api/auth/customer-login", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: "Username and password are required"
      });
    }

    const cleanUsername = username.trim();

    const { data: customer, error } = await supabase
      .from("customer_users")
      .select("*")
      .eq("username", cleanUsername)
      .maybeSingle();

    if (error) {
      console.error("CUSTOMER LOGIN DB ERROR:", error);

      return res.status(500).json({
        success: false,
        message: error.message
      });
    }

    if (!customer) {
      return res.status(401).json({
        success: false,
        message: "Invalid username or password"
      });
    }

    if (!customer.password) {
      return res.status(401).json({
        success: false,
        message: "This account has no password saved."
      });
    }

    const storedPassword = String(customer.password).trim();

    const passwordMatch = storedPassword.startsWith("$2")
      ? await bcrypt.compare(password, storedPassword)
      : password === storedPassword;

    if (!passwordMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid username or password"
      });
    }

    if (String(customer.status || "").trim().toLowerCase() !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is inactive or restricted."
      });
    }

    const { error: updateLoginError } = await supabase
      .from("customer_users")
      .update({
        last_login: new Date().toISOString()
      })
      .eq("id", customer.id);

    if (updateLoginError) {
      return res.status(500).json({
        success: false,
        message: updateLoginError.message
      });
    }

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({
        success: false,
        message: "Server authentication is not configured."
      });
    }

    const token = jwt.sign(
      {
        id: customer.id,
        username: customer.username,
        role: "customer"
      },
      process.env.JWT_SECRET,
      { expiresIn: "1d" }
    );

    return res.json({
      success: true,
      message: "Customer login successful",
      token,
      user: {
        id: customer.id,

        fullname: customer.full_name,
        full_name: customer.full_name,

        email: customer.email,
        username: customer.username,
        phone: customer.phone || "",

        // Customer Address
        house_street: customer.house_street || "",
        barangay: customer.barangay || "",
        city: customer.city || "",
        province: customer.province || "",
        address: customer.address || "",

        status: "active",
        role: "customer"
      }
    });

  } catch (error) {
    console.error("CUSTOMER LOGIN SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// CUSTOMER PASSWORD RESET
// =========================================================

app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Email, OTP, and new password are required."
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    const savedOtp = resetOtps[cleanEmail];

    if (!savedOtp) {
      return res.status(400).json({
        success: false,
        message: "No OTP request found."
      });
    }

    if (Date.now() > savedOtp.expires) {
      delete resetOtps[cleanEmail];

      return res.status(400).json({
        success: false,
        message: "OTP expired."
      });
    }

    if (savedOtp.otp !== cleanOtp) {
      return res.status(400).json({
        success: false,
        message: "Invalid OTP."
      });
    }

    const strongPassword =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&.#_-])[A-Za-z\d@$!%*?&.#_-]{8,}$/;

    if (!strongPassword.test(newPassword)) {
      return res.status(400).json({
        success: false,
        message:
          "Password must be at least 8 characters and contain uppercase, lowercase, number, and special character."
      });
    }

    const { error } = await supabase
      .from("customer_users")
      .update({
        password: newPassword
      })
      .ilike("email", cleanEmail);

    if (error) throw error;

    delete resetOtps[cleanEmail];

    res.json({
      success: true,
      message: "Customer password reset successfully."
    });
  } catch (error) {
    console.error("CUSTOMER RESET PASSWORD ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});


/* ==========================================
   CUSTOMER VERIFY RESET OTP
========================================== */

app.post("/api/auth/verify-reset-otp", async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();

    const otp = String(req.body?.otp || "").trim();

    if (!email || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({
        success: false,
        message: "Valid email and 6-digit OTP are required."
      });
    }

    const savedOtp = resetOtps[email];

    if (!savedOtp) {
      return res.status(400).json({
        success: false,
        message: "No OTP request found. Please request a new code."
      });
    }

    if (Date.now() > savedOtp.expires) {
      delete resetOtps[email];

      return res.status(400).json({
        success: false,
        message: "OTP expired. Please request a new code."
      });
    }

    if (savedOtp.otp !== otp) {
      return res.status(400).json({
        success: false,
        message: "Invalid OTP. Please try again."
      });
    }

    // Keep OTP temporarily for final password reset.
    // The reset-password route must validate it again.
    return res.status(200).json({
      success: true,
      message: "OTP verified successfully."
    });

  } catch (error) {
    console.error("VERIFY RESET OTP ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to verify OTP."
    });
  }
});


app.post("/api/auth/forgot-password", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || email.trim() === "") {
      return res.status(400).json({
        success: false,
        message: "Email is required."
      });
    }

     assertEmailDelivery();

    const cleanEmail = email.trim().toLowerCase();

    const { data: user, error } = await supabase
      .from("customer_users")
      .select("*")
      .ilike("email", cleanEmail)
      .maybeSingle();

    if (error || !user) {
      return res.status(404).json({
        success: false,
        message: "Customer email not found."
      });
    }

    const otp = Math.floor(
      100000 + Math.random() * 900000
    ).toString();

    resetOtps[cleanEmail] = {
      otp,
      expires: Date.now() + 5 * 60 * 1000
    };

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: cleanEmail,
      subject: "JCN Customer Password Reset OTP",
      html: `
        <h2>JCN Password Reset</h2>
        <p>Your OTP is:</p>
        <h1>${otp}</h1>
        <p>Valid for 5 minutes only.</p>
      `
    });

    res.json({
      success: true,
      message: "OTP sent to customer email."
    });




  } catch (error) {
    if (error.code === "EMAIL_SUPPRESSED") {
      return res.status(503).json({
        success: false,
        message: error.message
      });
    }

    console.error("CUSTOMER FORGOT PASSWORD ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// ADMIN PASSWORD RESET
// =========================================================

app.post("/api/auth/admin-reset-password", async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Email, OTP, and new password are required."
      });
    }

    const savedOtp = resetOtps[email];

    if (!savedOtp) {
      return res.status(400).json({
        success: false,
        message: "No OTP request found."
      });
    }

    if (Date.now() > savedOtp.expires) {
      delete resetOtps[email];

      return res.status(400).json({
        success: false,
        message: "OTP expired."
      });
    }

    if (savedOtp.otp !== otp) {
      return res.status(400).json({
        success: false,
        message: "Invalid OTP."
      });
    }

    const strongPassword =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&.#_-])[A-Za-z\d@$!%*?&.#_-]{8,}$/;

    if (!strongPassword.test(newPassword)) {
      return res.status(400).json({
        success: false,
        message:
          "Password must be at least 8 characters and contain uppercase, lowercase, number, and special character."
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const { error } = await supabase
      .from("admin_users")
      .update({
        password: hashedPassword
      })
      .eq("email", email);

    if (error) throw error;

    delete resetOtps[email];

    res.json({
      success: true,
      message: "Admin password reset successfully."
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

app.post("/api/auth/admin-forgot-password", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Email is required."
      });
    }

    assertEmailDelivery();

    const { data: admin, error } = await supabase
      .from("admin_users")
      .select("*")
      .eq("email", email)
      .single();

    if (error || !admin) {
      return res.status(404).json({
        success: false,
        message: "Admin email not found."
      });
    }

    const otp = Math.floor(
      100000 + Math.random() * 900000
    ).toString();

    resetOtps[email] = {
      otp,
      expires: Date.now() + 5 * 60 * 1000
    };

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: email,
      subject: "JCN Password Reset OTP",
      html: `
        <h2>Password Reset</h2>
        <p>Your OTP code is:</p>
        <h1>${otp}</h1>
        <p>This code will expire in 5 minutes.</p>
      `
    });


    return res.json({
      success: true,
      message: "OTP sent to your email."
    });
  } catch (error) {
    if (error.code === "EMAIL_SUPPRESSED") {
      return res.status(503).json({
        success: false,
        message: error.message
      });
    }

    console.error("ADMIN FORGOT PASSWORD ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
});



// =========================================================
// ADMIN — STAFF MANAGEMENT
// =========================================================

const STAFF_ROLES = [
  "inventory_staff",
  "graphic_designer",
  "cashier"
];

/* =========================================================
   ADMIN — GET STAFF WITH AUTOMATIC PRESENCE STATUS
========================================================= */

app.get(

  "/api/admin/staff",

  verifyStaffToken,

  allowRoles("admin"),

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");


      // GET REGISTERED STAFF ACCOUNTS

      const { data: staff, error } = await supabase

        .from("admin_users")

        .select(`
          id,
          full_name,
          username,
          email,
          role,
          status,
          last_login_at,
          created_at
        `)

        .in("role", STAFF_ROLES)

        .order("created_at", {
          ascending: false
        });


      if (error) throw error;


      // GET AUTOMATIC STAFF PRESENCE FROM SUPABASE

      const {

        data: presenceData,

        error: presenceError

      } = await supabase.rpc(
        "jcn_get_staff_presence"
      );


      if (presenceError) throw presenceError;


      // MAP STAFF PRESENCE BY ACCOUNT ID

      const presenceMap = new Map(

        (presenceData || []).map(item => [

          String(item.staff_id),

          item

        ])

      );


      // COMBINE ACCOUNT DATA WITH ONLINE STATUS

      const staffList = (staff || []).map(user => {

        const presence = presenceMap.get(
          String(user.id)
        );

        return {

          ...user,

          // ORIGINAL ACCOUNT ACCESS STATUS

          account_status: user.status,

          // AUTOMATIC ACTIVE OR INACTIVE

          presence_status:
            presence?.presence_status || "inactive",

          // LATEST STAFF HEARTBEAT

          last_seen_at:
            presence?.last_seen_at || null

        };

      });


      // STAFF ACCOUNT COUNTS

      const counts = {

        total: staffList.length,

        inventory: staffList.filter(
          user => user.role === "inventory_staff"
        ).length,

        designers: staffList.filter(
          user => user.role === "graphic_designer"
        ).length,

        cashiers: staffList.filter(
          user => user.role === "cashier"
        ).length,

        active: staffList.filter(
          user => user.presence_status === "active"
        ).length,

        inactive: staffList.filter(
          user => user.presence_status === "inactive"
        ).length

      };


      // SUCCESS RESPONSE

      return res.json({

        success: true,

        staff: staffList,

        counts

      });

    } catch (error) {

      console.error(
        "GET STAFF PRESENCE ERROR:",
        error.message
      );

      return res.status(500).json({

        success: false,

        message: "Unable to load staff accounts and presence."

      });

    }

  }
);

app.post(
  "/api/admin/staff",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {
    try {
      const {
        full_name,
        username,
        email,
        password,
        role
      } = req.body;

      if (!full_name || !username || !email || !password || !role) {
        return res.status(400).json({
          success: false,
          message:
            "Full name, username, email, password, and role are required."
        });
      }

      const cleanFullName = full_name.trim();
      const cleanUsername = username.trim();
      const cleanEmail = email.trim().toLowerCase();
      const cleanRole = role.trim();
      const cleanStatus = "active";

      if (!STAFF_ROLES.includes(cleanRole)) {
        return res.status(400).json({
          success: false,
          message: "Invalid staff role."
        });
      }

      if (password.length < 8) {
        return res.status(400).json({
          success: false,
          message: "Password must contain at least 8 characters."
        });
      }

      const {
        data: existingUsername,
        error: usernameCheckError
      } = await supabase
        .from("admin_users")
        .select("id")
        .eq("username", cleanUsername)
        .maybeSingle();

      if (usernameCheckError) {
        return res.status(400).json({
          success: false,
          message: usernameCheckError.message
        });
      }

      if (existingUsername) {
        return res.status(409).json({
          success: false,
          message: "Username is already in use."
        });
      }

      const {
        data: existingEmail,
        error: emailCheckError
      } = await supabase
        .from("admin_users")
        .select("id")
        .eq("email", cleanEmail)
        .maybeSingle();

      if (emailCheckError) {
        return res.status(400).json({
          success: false,
          message: emailCheckError.message
        });
      }

      if (existingEmail) {
        return res.status(409).json({
          success: false,
          message: "Email address is already in use."
        });
      }

      const hashedPassword = await bcrypt.hash(password, 12);

      const {
        data: newStaff,
        error: insertError
      } = await supabase
        .from("admin_users")
        .insert([
          {
            full_name: cleanFullName,
            username: cleanUsername,
            email: cleanEmail,
            password: hashedPassword,
            role: cleanRole,
            status: cleanStatus
          }
        ])
        .select(`
          id, full_name, username, email, role,
          status, last_login_at, created_at
        `)
        .single();

      if (insertError) {
        return res.status(400).json({
          success: false,
          message: insertError.message
        });
      }

      return res.status(201).json({
        success: true,
        message: "Staff account created successfully.",
        staff: newStaff
      });
    } catch (error) {
      console.error("CREATE STAFF SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Server error while creating staff account."
      });
    }
  }
);

app.patch(
  "/api/admin/staff/:id",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { full_name, email, role } = req.body;

      if (!full_name || !email || !role) {
        return res.status(400).json({
          success: false,
          message: "Full name, email, and role are required."
        });
      }

      if (!STAFF_ROLES.includes(role)) {
        return res.status(400).json({
          success: false,
          message: "Invalid staff role."
        });
      }

      const cleanEmail = email.trim().toLowerCase();

      const {
        data: existingEmail,
        error: emailCheckError
      } = await supabase
        .from("admin_users")
        .select("id")
        .eq("email", cleanEmail)
        .neq("id", id)
        .maybeSingle();

      if (emailCheckError) {
        return res.status(400).json({
          success: false,
          message: emailCheckError.message
        });
      }

      if (existingEmail) {
        return res.status(409).json({
          success: false,
          message: "Email address is already in use."
        });
      }

      const { data, error } = await supabase
        .from("admin_users")
        .update({
          full_name: full_name.trim(),
          email: cleanEmail,
          role
        })
        .eq("id", id)
        .in("role", STAFF_ROLES)
        .select(`
          id, full_name, username, email, role,
          status, last_login_at, created_at
        `)
        .maybeSingle();

      if (error) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      if (!data) {
        return res.status(404).json({
          success: false,
          message: "Staff account not found."
        });
      }

      return res.json({
        success: true,
        message: "Staff information updated successfully.",
        staff: data
      });
    } catch (error) {
      console.error("UPDATE STAFF SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Server error."
      });
    }
  }
);

app.patch(
  "/api/admin/staff/:id/password",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { password } = req.body;

      if (!password) {
        return res.status(400).json({
          success: false,
          message: "New password is required."
        });
      }

      if (password.length < 8) {
        return res.status(400).json({
          success: false,
          message: "Password must contain at least 8 characters."
        });
      }

      const hashedPassword = await bcrypt.hash(password, 12);

      const { data, error } = await supabase
        .from("admin_users")
        .update({
          password: hashedPassword
        })
        .eq("id", id)
        .in("role", STAFF_ROLES)
        .select("id, full_name, username, email, role, status")
        .maybeSingle();

      if (error) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      if (!data) {
        return res.status(404).json({
          success: false,
          message: "Staff account not found."
        });
      }

      return res.json({
        success: true,
        message: "Staff password updated successfully."
      });
    } catch (error) {
      console.error("STAFF PASSWORD SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Server error."
      });
    }
  }
);

app.delete(
  "/api/admin/staff/:id",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {
    try {
      const { id } = req.params;

      const { data, error } = await supabase
        .from("admin_users")
        .delete()
        .eq("id", id)
        .in("role", STAFF_ROLES)
        .select("id, full_name, username, role")
        .maybeSingle();

      if (error) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      if (!data) {
        return res.status(404).json({
          success: false,
          message: "Staff account not found."
        });
      }

      return res.json({
        success: true,
        message: "Staff account deleted successfully."
      });
    } catch (error) {
      console.error("DELETE STAFF SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Server error."
      });
    }
  }
);

// =========================================================
// STAFF LOGIN
// =========================================================

app.post("/api/staff/login", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: "Username and password are required."
      });
    }

    const cleanUsername = username.trim();

    const { data: staff, error } = await supabase
      .from("admin_users")
      .select("*")
      .eq("username", cleanUsername)
      .maybeSingle();

    if (error) {
      console.error("STAFF LOGIN DATABASE ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Database error."
      });
    }

    if (!staff) {
      return res.status(401).json({
        success: false,
        message: "Invalid username or password."
      });
    }

    const allowedStaffRoles = [
      "inventory_staff",
      "graphic_designer",
      "cashier"
    ];

    if (!allowedStaffRoles.includes(staff.role)) {
      return res.status(403).json({
        success: false,
        message: "This account is not authorized for the Staff Portal."
      });
    }

    if (staff.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your staff account is currently inactive or restricted."
      });
    }

    const passwordMatch = await bcrypt.compare(
      password,
      staff.password
    );

    if (!passwordMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid username or password."
      });
    }

    const token = jwt.sign(
      {
        id: staff.id,
        username: staff.username,
        role: staff.role
      },
      process.env.JWT_SECRET,
      { expiresIn: "8h" }
    );


// =========================================================
// RECORD STAFF LOGIN ACTIVITY
// =========================================================

const loginTime = new Date().toISOString();

// SAVE PERMANENT LOGIN HISTORY

const { error: historyError } = await supabase
  .from("staff_login_history")
  .insert({
    staff_id: staff.id,

    staff_name:
      String(staff.full_name || "").trim() ||
      staff.username,

    role: staff.role,

    login_at: loginTime
  });

if (historyError) {

  console.error(
    "STAFF LOGIN HISTORY ERROR:",
    historyError.message
  );

  return res.status(503).json({
    success: false,
    message:
      "Unable to record your login. Please try again."
  });

}

// UPDATE STAFF LAST LOGIN

const { error: updateError } = await supabase
  .from("admin_users")
  .update({
    last_login_at: loginTime
  })
  .eq("id", staff.id);

if (updateError) {

  console.error(
    "LAST LOGIN UPDATE ERROR:",
    updateError.message
  );

}


    return res.json({
      success: true,
      message: "Login successful.",
      token,
      user: {
        id: staff.id,
        full_name: staff.full_name,
        username: staff.username,
        email: staff.email,
        role: staff.role,
        status: staff.status,
        last_login_at: loginTime
      }
    });
  } catch (error) {
    console.error("STAFF LOGIN ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error."
    });
  }
});


// =========================================================
// ADMIN — STAFF LOGIN ACTIVITY
// =========================================================

app.get(
  "/api/admin/login-activity",
  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      // ADMIN ACCESS ONLY
      // Protected by the existing /api/admin middleware.

      if (req.staff?.role !== "admin") {

        return res.status(403).json({
          success: false,
          message: "Administrator access is required."
        });

      }

      // VALIDATE PAGE LIMIT

      const limit = Number(req.query.limit ?? 500);

      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 500
      ) {

        return res.status(400).json({
          success: false,
          message: "Invalid record limit."
        });

      }

      // VALIDATE PAGINATION CURSOR

      let cursor = null;

      if (req.query.cursor !== undefined) {

        try {

          if (
            typeof req.query.cursor !== "string" ||
            req.query.cursor.length > 500
          ) {
            throw new Error("Invalid cursor.");
          }

          cursor = JSON.parse(
            Buffer.from(
              req.query.cursor,
              "base64url"
            ).toString("utf8")
          );

          const validId =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

          const validDate =
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

          if (
            !cursor ||
            typeof cursor.login_at !== "string" ||
            !validDate.test(cursor.login_at) ||
            !Number.isFinite(
              Date.parse(cursor.login_at)
            ) ||
            typeof cursor.id !== "string" ||
            !validId.test(cursor.id)
          ) {

            throw new Error("Invalid cursor.");

          }

        } catch {

          return res.status(400).json({
            success: false,
            message: "Invalid pagination cursor."
          });

        }

      }

      // RETRIEVE STAFF LOGIN HISTORY

      let query = supabase
        .from("staff_login_history")
        .select(`
          id,
          staff_id,
          staff_name,
          role,
          login_at
        `)
        .order("login_at", {
          ascending: false
        })
        .order("id", {
          ascending: false
        })
        .limit(limit + 1);

      // LOAD NEXT PAGE

      if (cursor) {

        query = query.or(
          `login_at.lt.${cursor.login_at},` +
          `and(login_at.eq.${cursor.login_at},id.lt.${cursor.id})`
        );

      }

      const { data, error } = await query;

      if (error) throw error;

      const rows = data || [];

      const hasMore = rows.length > limit;

      const records = rows.slice(0, limit);

      // GENERATE NEXT CURSOR

      let nextCursor = null;

      if (hasMore && records.length > 0) {

        const lastRecord =
          records[records.length - 1];

        nextCursor = Buffer.from(
          JSON.stringify({
            login_at: lastRecord.login_at,
            id: lastRecord.id
          })
        ).toString("base64url");

      }

      // RETURN LOGIN RECORDS

      return res.json({
        success: true,
        records,
        next_cursor: nextCursor
      });

    } catch (error) {

      console.error(
        "GET STAFF LOGIN ACTIVITY ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to load staff login records."
      });

    }

  }
);


// =========================================================
// ADMIN DASHBOARD OVERVIEW
// =========================================================

app.get("/api/admin/overview", async (req, res) => {
  try {
    const {
      count: totalUsers,
      error: usersError
    } = await supabase
      .from("customer_users")
      .select("*", { count: "exact", head: true });

    if (usersError) throw usersError;

    const {
      count: pendingOrders,
      error: pendingError
    } = await supabase
      .from("orders")
      .select("*", { count: "exact", head: true })
      .in("status", ["Preparing", "Processing"]);

    if (pendingError) throw pendingError;

    const {
      count: completedOrders,
      error: completedError
    } = await supabase
      .from("orders")
      .select("*", { count: "exact", head: true })
      .eq("status", "Completed");

    if (completedError) throw completedError;

    const dateParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const part = type => dateParts.find(p => p.type === type).value;
    const todayStart = Date.parse(`${part("year")}-${part("month")}-${part("day")}T00:00:00+08:00`);
    const salesData = await readReportOrders(supabase, q => q
      .gte("created_at", new Date(todayStart).toISOString())
      .lt("created_at", new Date(todayStart + 86400000).toISOString()), req.staff.id);
    const todayReport = summarizeReport(salesData);
    const todayRevenue = todayReport.collected_minor / 100;

    const {
      data: recentOrders,
      error: recentError
    } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(5);

    if (recentError) throw recentError;

    const {
      data: recentAnnouncements,
      error: announcementError
    } = await supabase
      .from("announcements")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(5);

    if (announcementError) throw announcementError;

    // Return explicit UTC timestamps for Recent Activity and Activity History.
    const normalizedOrders = (recentOrders || []).map(order => ({
      ...order,
      created_at: normalizeUTCTimestamp(order.created_at)
    }));

    const normalizedAnnouncements = (recentAnnouncements || []).map(announcement => ({
      ...announcement,
      created_at: normalizeUTCTimestamp(announcement.created_at)
    }));

    const recentActivity = [
      ...normalizedOrders.map(order => ({
        type: "order",
        id: order.id,
        order_number: order.order_number || null,
        title: `Order #${order.order_number || String(order.id).slice(0, 8)}`,
        payment_status: order.payment_status || null,
        date: order.created_at,
        customer_name: order.customer_name || "Customer",
        total_amount: Number(order.total_amount || 0),
        status: order.status || "Order",
        created_at: order.created_at,
        message: `${order.customer_name || "Customer"} placed ${order.order_number || "an order"}`
      })),
      ...normalizedAnnouncements.map(announcement => ({
        type: "announcement",
        id: announcement.id,
        title: announcement.title || "Announcement",
        message: announcement.message || "",
        created_at: announcement.created_at,
        date: announcement.created_at
      }))
    ]
      .filter(item => item.created_at)
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() -
          new Date(a.created_at).getTime()
      )
      .slice(0, 10);

    res.set("Cache-Control", "no-store");

    return res.json({
      success: true,
      totalUsers: totalUsers || 0,
      pendingOrders: pendingOrders || 0,
      completedOrders: completedOrders || 0,
      revenue: todayRevenue,
      revenue_basis: "Known collections for orders created today (PHT); includes recorded COD, excludes unresolved payments",
      revenue_review_count: todayReport.review_count,
      recentOrders: normalizedOrders,
      recentAnnouncements: normalizedAnnouncements,
      recentActivity,
      activities: recentActivity
    });
  } catch (error) {
    console.error("ADMIN OVERVIEW ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// ADMIN EMAIL NOTIFICATION TEST
// =========================================================

app.post(
  "/api/admin/notifications/test-email",

  verifyStaffToken,

  allowRoles("admin"),

  async (req, res) => {

    try {

      const adminId = req.staff?.id;

      if (!adminId) {
        return res.status(401).json({
          success: false,
          message: "Invalid admin session."
        });
      }

      const result =
        await notificationService.notifyStaff(
          adminId,
          {
            category: "system",

            eventType: "email_system_test",

            title: "JCN Email Notification Test",

            message:
              "Your JCN automatic email notification system is working.",

            status: "success",

            version: "email-test-v2",

            sendEmail: true
          }
        );

      const { data: queued, error } =
        await supabase
          .from("jcn_email_queue")
          .select("id, status")
          .eq(
            "notification_id",
            result.notification.id
          )
          .maybeSingle();

      if (error) throw error;

      if (!queued) {
        return res.status(400).json({
          success: false,
          message: "No valid admin email found."
        });
      }

      if (queued.status === "sent") {
        return res.json({
          success: true,
          message: "Test email was already sent."
        });
      }

      const delivery =
        await notificationService.processEmail(
          queued.id
        );

      return res.json({
        success: delivery.sent === true,

        message: delivery.sent
          ? "Test email accepted by Gmail."
          : "Email not sent. Check the email queue.",

        delivery
      });

    } catch (error) {

      console.error(
        "EMAIL TEST ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to send test email."
      });

    }

  }
);

// =========================================================
// AUTOMATIC EMAIL QUEUE PROCESSOR
// =========================================================

app.get("/api/internal/process-email-queue", async (req, res) => {

  try {

    const secret = process.env.CRON_SECRET;

    if (
      !secret ||
      req.headers.authorization !== `Bearer ${secret}`
    ) {

      return res.status(401).json({
        success: false,
        message: "Unauthorized request."
      });

    }

    const result =
      await notificationService.processEmailQueue(5);

    console.log("JCN EMAIL QUEUE:", result);

    res.set("Cache-Control", "no-store");

    return res.json({
      success: true,
      ...result
    });

  } catch (error) {

    console.error(
      "EMAIL QUEUE ERROR:",
      error.message
    );

    return res.status(500).json({
      success: false,
      message: "Unable to process email queue."
    });

  }

});

// =========================================================
// SALES SUMMARY
// =========================================================

app.get("/api/admin/sales-summary", verifyStaffToken, allowRoles("admin"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const { data: orders, error } = await supabase
      .from("orders")
      .select("total_amount, created_at")
      .eq("status", "Completed");

    if (error) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }

    const now = new Date();

    let today = 0;
    let week = 0;
    let month = 0;
    let yearly = 0;

    (orders || []).forEach(order => {
      const amount = Number(order.total_amount || 0);
      const date = new Date(order.created_at);

      if (date.toDateString() === now.toDateString()) {
        today += amount;
      }

      const diffDays = (now - date) / (1000 * 60 * 60 * 24);

      if (diffDays <= 7) {
        week += amount;
      }

      if (
        date.getMonth() === now.getMonth() &&
        date.getFullYear() === now.getFullYear()
      ) {
        month += amount;
      }

      if (date.getFullYear() === now.getFullYear()) {
        yearly += amount;
      }
    });

    res.json({
      success: true,
      today,
      week,
      month,
      quarterly: month * 3,
      yearly
    });
  } catch (error) {
    console.error("SALES SUMMARY ERROR:", error);

    res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message
    });
  }
});

/* =========================================================
   CUSTOMER - J&T SHIPPING QUOTE
========================================================= */

app.post(
  "/api/customer/shipping-quote",

  verifyCustomerToken,

  async (req, res) => {
    try {

      res.set("Cache-Control", "no-store");

      const quote = await createShippingQuote({
        supabase,
        customerId: req.customer.id,
        items: req.body?.items
      });

      return res.json({
        success: true,
        quote
      });

    } catch (error) {

      console.error(
        "SHIPPING QUOTE ERROR:",
        error.message
      );

      return res
        .status(error.status || 500)
        .json({
          success: false,

          message: error.status
            ? error.message
            : "Unable to calculate the shipping fee."
        });

    }
  }
);

/* =========================================================
   SERVER-SIDE ORDER PRICING
========================================================= */

async function calculateVerifiedOrder({
  customerId,
  items
}) {

  // VERIFY SHIPPING AND STOCK

  const shipping = await createShippingQuote({
    supabase,
    customerId,
    items
  });

  const productIds = [
    ...new Set(
      items.map(item =>
        String(item.product_id || item.id)
      )
    )
  ];

  // GET CURRENT PRODUCT PRICES

  const { data: products, error } = await supabase
    .from("products")
    .select("id,title,price,sale_percent,sale_end,colors")
    .in("id", productIds);

  if (error) throw error;

  const productMap = new Map(
    (products || []).map(product => [
      String(product.id),
      product
    ])
  );

  let subtotalCents = 0;

  const verifiedItems = items.map(item => {

    const productId = String(
      item.product_id || item.id
    );

    const product = productMap.get(productId);

    if (!product) {
      throw Object.assign(
        new Error("Product is no longer available."),
        { status: 409 }
      );
    }

    // Customized pricing requires separate validation.

    if (isCustomized(item)) {
      throw Object.assign(
        new Error(
          "Customized products require design pricing verification."
        ),
        { status: 409 }
      );
    }

    const quantity = Number(item.quantity);
    const originalPrice = Number(product.price);

    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      !Number.isFinite(originalPrice) ||
      originalPrice <= 0
    ) {
      throw Object.assign(
        new Error("Invalid product price or quantity."),
        { status: 400 }
      );
    }

    // VALIDATE PRODUCT COLOR

    let colors = product.colors;

    if (typeof colors === "string") {
      try {
        colors = JSON.parse(colors);
      } catch {
        colors = [];
      }
    }

    if (
      !Array.isArray(colors) ||
      !colors.includes(item.color)
    ) {
      throw Object.assign(
        new Error(
          `${product.title}: selected color is unavailable.`
        ),
        { status: 409 }
      );
    }

    // ACTIVE SALE VALIDATION

    const salePercent =
      Number(product.sale_percent || 0);

    let saleEnd =
      String(product.sale_end || "").trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(saleEnd)) {

      saleEnd += "T23:59:59.999+08:00";

    } else if (
      saleEnd &&
      !/(Z|[+-]\d{2}:?\d{2})$/i.test(saleEnd)
    ) {

      saleEnd =
        saleEnd.replace(" ", "T") + "+08:00";

    }

    const saleActive =
      salePercent > 0 &&
      salePercent <= 100 &&
      Number.isFinite(Date.parse(saleEnd)) &&
      Date.parse(saleEnd) > Date.now();

    const finalPriceCents = Math.round(
      originalPrice *
      (saleActive ? 1 - salePercent / 100 : 1) *
      100
    );

    subtotalCents += finalPriceCents * quantity;

    const finalPrice = finalPriceCents / 100;

    return {
      // Persist verified commerce fields only.
      size: item.size,
      color: item.color,
      image: typeof item.image === "string" ? item.image.slice(0, 2048) : "",
      product_id: productId,

      title: product.title,

      quantity,

      original_price: originalPrice,

      sale_percent: saleActive
        ? salePercent
        : 0,

      price: finalPrice,

      discounted_price: finalPrice,

      discountedPrice: finalPrice,

      final_price: finalPrice,

      finalPrice: finalPrice
    };

  });

  // CALCULATE FINAL TOTAL

  const deliveryFeeCents = Math.round(
    Number(shipping.delivery_fee) * 100
  );

  const totalCents =
    subtotalCents + deliveryFeeCents;

  if (
    !Number.isSafeInteger(totalCents) ||
    totalCents <= 0
  ) {
    throw Object.assign(
      new Error("Invalid order total."),
      { status: 400 }
    );
  }

  return {
    items: verifiedItems,
    subtotal: subtotalCents / 100,
    delivery_fee: deliveryFeeCents / 100,
    total_amount: totalCents / 100,
    shipping
  };
}



/* =========================================================
   STUDIO V2 - VERIFIED UNIFIED CHECKOUT PREVIEW
========================================================= */

app.post(

  "/api/customer/studio-v2/checkout-preview",

  verifyCustomerToken,

  async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

      const preview = await buildCheckoutPreview({

        supabase,

        customerId: req.customer.id,

        items: req.body?.items,

        calculateVerifiedOrder,

        createShippingQuote

      });

      return res.json({

        success: true,

        quote: preview.shipping,

        preview

      });

    } catch (error) {

      console.error(
        "STUDIO CHECKOUT PREVIEW:",
        error.message
      );

      return res.status(
        error.status || 500
      ).json({

        success: false,

        message: error.status

          ? error.message

          : "Unable to verify customized checkout."

      });

    }

  }

);


/* =========================================================
   STUDIO V2 - CUSTOMIZED COD ORDER

   - Authenticated customer only
   - Verified designer approval
   - Server-side pricing validation
   - Verified shipping fee
   - Atomic inventory deduction
   - Duplicate order protection
   - Approved design binding
   - Staging environment protection
========================================================= */

app.post(

  "/api/customer/studio-v2/orders/cod",

  verifyCustomerToken,

  async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

      /* ==========================================
         01. CHECK FEATURE AVAILABILITY
      ========================================== */

      if (
        process.env.JCN_STUDIO_V2_COD_ENABLED !== "true"
      ) {

        return res.status(503).json({

          success: false,

          message:
            "Customized COD checkout is not yet enabled."

        });

      }


      /* ==========================================
         02. LOAD CUSTOMIZED COD SERVICE
      ========================================== */

      const {

        createStudioCODOrder

      } = require(
        "./backend/services/jcn-studio-v2-cod-order"
      );


      /* ==========================================
         03. CREATE VERIFIED CUSTOMIZED ORDER
      ========================================== */

      const order = await createStudioCODOrder({

        supabase,

        customerId: req.customer.id,

        body: req.body,

        localRequest:
          ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress) &&
          req.socket?.localAddress === "127.0.0.1" &&
          !req.headers["x-forwarded-for"] &&
          !req.headers["forwarded"]

      });


      /* ==========================================
         04. RETURN CONFIRMED ORDER
      ========================================== */

      return res.status(200).json({

        success: true,

        order

      });

    } catch (error) {

      console.error(

        "CUSTOMIZED COD ORDER ERROR:",

        error.name

      );

      return res.status(

        error.status || 500

      ).json({

        success: false,

        message: error.status

          ? error.message

          : "Unable to create customized order."

      });

    }

  }

);



/* =========================================================
   CREATE COD ORDER
   SERVER-SIDE PRICE AND SHIPPING VALIDATION
========================================================= */

app.post(
  "/api/orders",

  verifyCustomerToken,

  async (req, res) => {

    try {
      const atomic = require("./backend/services/jcn-atomic-orders").createAtomicOrders({env:process.env,supabase,req});
      if (atomic) return res.json(await atomic.checkout(req.customer,req.body,calculateVerifiedOrder));


      const {
        customer_phone,
        total_amount,
        payment_method,
        items
      } = req.body || {};

      // 01. VALIDATE PAYMENT METHOD

      if (payment_method === "PayPal") {

        return res.status(409).json({
          success: false,
          message:
            "Refresh checkout to use the PayPal payment page."
        });

      }

      if (payment_method !== "COD") {

        return res.status(400).json({
          success: false,
          message: "Invalid payment method."
        });

      }

      // 02. VALIDATE ITEMS

      if (
        !Array.isArray(items) ||
        !items.length
      ) {

        return res.status(400).json({
          success: false,
          message: "Please select valid products."
        });

      }

      // 03. VALIDATE CUSTOMER CONTACT NUMBER

      const phone =
        String(customer_phone || "").trim();

      if (!/^09[0-9]{9}$/.test(phone)) {

        return res.status(400).json({
          success: false,
          message:
            "Please enter a valid 11-digit contact number."
        });

      }

      // 04. CALCULATE VERIFIED ORDER

      const verified = await calculateVerifiedOrder({
        customerId: req.customer.id,
        items
      });

      // 05. CHECK CLIENT TOTAL

      const requestedTotal =
        Number(total_amount);

      if (
        !Number.isFinite(requestedTotal) ||
        Math.round(requestedTotal * 100) !==
          Math.round(verified.total_amount * 100)
      ) {

        return res.status(409).json({
          success: false,

          message:
            "Product prices or shipping fees have changed. Please refresh your checkout.",

          subtotal: verified.subtotal,

          delivery_fee: verified.delivery_fee,

          total_amount: verified.total_amount
        });

      }

      // 06. CREATE ORDER USING EXISTING INVENTORY RPC

      const { data, error } = await supabase.rpc(
        "jcn_inventory_create_order",
        {
          p_payload: {

            user_id: req.customer.id,

            customer_name:
              req.customer.full_name ||
              req.customer.username,

            customer_email:
              req.customer.email,

            customer_phone: phone,

            shipping_address:
              verified.shipping.address,

            // ORDER PRICING

            subtotal:
            verified.subtotal,

            delivery_fee:
            verified.delivery_fee,

            total_amount:
            verified.total_amount,

            // SHIPPING INFORMATION

            total_weight_grams:
              verified.shipping.total_weight_grams,

            shipping_region:
              verified.shipping.region,

            // PAYMENT

            payment_method: "COD",

            // VERIFIED PRODUCTS

            items: verified.items

          }
        }
      );

      if (error) throw error;

      // 07. RETURN SUCCESSFUL ORDER

      return res.json({

        success: true,

        message: "Order placed successfully.",

        order: data,

        shipping: verified.shipping,

        subtotal: verified.subtotal,

        delivery_fee: verified.delivery_fee,

        total_amount: verified.total_amount

      });

    } catch (error) {

      console.error(
        "CREATE COD ORDER ERROR:",
        error.code,
        error.message,
        error.details,
        error.hint
      );

      return res
        .status(
          error.status ||
          (error.code === "P0001" ? 400 : 500)
        )
        .json({

          success: false,

          message:
            error.status ||
            error.code === "P0001"
              ? error.message
              : "Unable to create your order."

        });

    }

  }
);

// =========================================================
// CUSTOMER ORDERS
// =========================================================

app.get("/api/customer/orders/:userId", verifyCustomerToken, async (req, res) => {
  try {
    const { userId } = req.params;
    if (String(userId) !== String(req.customer.id)) return res.status(403).json({ success: false, message: "Access denied." });
    res.set("Cache-Control", "no-store");

    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    res.json({
      success: true,
      orders: data
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =========================================================
   CUSTOMER ORDER CANCELLATION
   ALLOWED BEFORE PROCESSING ONLY
========================================================= */

app.patch(
  "/api/customer/orders/:id/cancel",

  verifyCustomerToken,

  async (req, res) => {

    try {
      const atomic = require("./backend/services/jcn-atomic-orders").createAtomicOrders({env:process.env,supabase,req});
      if (atomic) return res.json(await atomic.cancel(req.customer,req.params.id));

      // JCN_REGULAR_PAYPAL_CANCEL_V1
      // JCN_VERIFIED_PAYPAL_CANCEL_V1

      const cancelOrderId = String(req.params.id || "");
      const cancelCustomerId = String(req.customer?.id || "");

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cancelOrderId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order reference."
        });
      }

      const { data: cancelCandidate, error: lookupError } =
        await supabase.from("orders")
          .select("*")
          .eq("id", cancelOrderId)
          .eq("user_id", cancelCustomerId)
          .maybeSingle();

      if (lookupError) throw lookupError;

      if (!cancelCandidate) {
        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      if (cancelCandidate.payment_method === "PayPal") {

        try {

          assertRegularPayPalOrder(cancelCandidate);

          if (cancelCandidate.status === "Cancelled") {
            return res.json({
              success: true,
              order_id: cancelOrderId,
              status: "Cancelled"
            });
          }

          if (
            !["Pending", "Pending Payment"].includes(cancelCandidate.status) ||
            !["Pending", "Unpaid"].includes(cancelCandidate.payment_status) ||
            cancelCandidate.paypal_capture_id ||
            cancelCandidate.paypal_capture_started_at ||
            cancelCandidate.paypal_verified_at
          ) {
            throw new Error("Order is not eligible for cancellation.");
          }

          let rpcName = "jcn_regular_paypal_end_v1";

          const rpcArgs = {
            p_order_id: cancelOrderId,
            p_actor_id: cancelCustomerId,
            p_action: "cancel"
          };

          if (cancelCandidate.paypal_order_id) {

            assertRegularPayPalReady();

            const paypalId = cancelCandidate.paypal_order_id;

            if (
              !/^[A-Za-z0-9_-]{1,64}$/.test(paypalId) ||
              cancelCandidate.paypal_environment !== "live"
            ) {
              throw new Error("Invalid PayPal reference.");
            }

            const details = await paypalLiveRequest(
              `/v2/checkout/orders/${encodeURIComponent(paypalId)}`
            );

            const unit = verifyPayPalDetails(
              details,
              cancelCandidate,
              paypalId
            );

            if (
              !["CREATED", "SAVED", "APPROVED", "PAYER_ACTION_REQUIRED"].includes(details.status) ||
              (unit.payments?.captures?.length || 0) !== 0 ||
              (unit.payments?.authorizations?.length || 0) !== 0
            ) {
              throw new Error("Payment requires reconciliation.");
            }

            rpcName = "jcn_regular_paypal_cancel_verified_v1";
            rpcArgs.p_verified_paypal_id = paypalId;
          }

          const { data: cancelled, error: cancelError } =
            await supabase.rpc(rpcName, rpcArgs);

          if (
            cancelError ||
            !cancelled ||
            cancelled.id !== cancelOrderId ||
            cancelled.user_id !== cancelCustomerId ||
            cancelled.status !== "Cancelled"
          ) {
            throw new Error("Cancellation could not be confirmed.");
          }

          return res.json({
            success: true,
            order_id: cancelOrderId,
            status: "Cancelled",
            message: "Order cancelled successfully."
          });

        } catch (error) {

          console.warn(
            "REGULAR PAYPAL CANCELLATION BLOCKED",
            error.message
          );

          return res.status(409).json({
            success: false,
            message: "Cancellation could not be confirmed. Verify your payment or contact JCN support."
          });
        }
      }




      const { data, error } = await supabase

        .from("orders")

        .update({
          status: "Cancelled"
        })

        .eq("id", req.params.id)

        .eq("user_id", req.customer.id)

        .eq("payment_method", "COD")

        .in("payment_status", ["Pending", "Unpaid"])

        // ONLY PENDING ORDERS CAN BE CANCELLED

        .eq("status", "Pending")

        .select("id")

        .maybeSingle();

      if (error) throw error;

      if (!data) {

        return res.status(409).json({

          success: false,

          message:
            "This order is no longer eligible for cancellation. Please contact JCN customer support."

        });

      }

      return res.json({

        success: true,

        message: "Order cancelled successfully."

      });

    } catch (error) {

      console.error(
        "CANCEL ORDER ERROR:",
        error.code,
        error.message
      );

      return res.status(error.status || 500).json({

        success: false,

        message: error.status ? error.message : "Unable to cancel order."

      });

    }

  }

);


/* =========================================================
   CASHIER - GET CUSTOMER ORDERS
   ACTUAL JCN ORDER NUMBER
========================================================= */

app.get(
  "/api/cashier/orders",

  verifyStaffToken,

  allowRoles("cashier", "admin"),

  async (req, res) => {

    try {

      /* ==========================================
         01. PAGINATION
      ========================================== */

      const requestedPage = Number(req.query.page);
      const requestedLimit = Number(req.query.limit);

      const page =
        Number.isSafeInteger(requestedPage) &&
        requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isSafeInteger(requestedLimit) &&
        requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 10;

      const from = (page - 1) * limit;
      const to = from + limit - 1;

      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to)
      ) {

        return res.status(400).json({

          success: false,

          message: "Invalid page number."

        });

      }


      /* ==========================================
         02. SEARCH AND PAYMENT FILTERS
      ========================================== */

      const search = String(
        req.query.search || ""
      )
        .trim()
        .slice(0, 120);

      const requestedStatus = String(
        req.query.payment_status || ""
      )
        .trim()
        .toLowerCase();

      const paymentStatuses = {

        paid: "Paid",

        "partially paid": "Partially Paid",

        pending: "Pending",

        unpaid: "Unpaid"

      };

      const paymentStatus =
        Object.prototype.hasOwnProperty.call(
          paymentStatuses,
          requestedStatus
        )
          ? paymentStatuses[requestedStatus]
          : null;

      if (requestedStatus && !paymentStatus) {

        return res.status(400).json({

          success: false,

          message: "Invalid payment status."

        });

      }


      /* ==========================================
         03. DATABASE QUERY

         IMPORTANT:
         Get actual order_number from Supabase.
         Keep id for internal transactions.
      ========================================== */

      let query = supabase

        .from("orders")

        .select(
          "*",
          {
            count: "exact"
          }
        );


      /* ==========================================
         04. PAYMENT STATUS FILTER
      ========================================== */

      if (paymentStatus) {

        query = query.eq(
          "payment_status",
          paymentStatus
        );

      }


      /* ==========================================
         05. CUSTOMER SEARCH
      ========================================== */

      if (search) {

        const escapedSearch = search.replace(

          /[\\%_]/g,

          character => `\\${character}`

        );

        query = query.ilike(

          "customer_name",

          `%${escapedSearch}%`

        );

      }


      /* ==========================================
         06. NEWEST ORDER FIRST
      ========================================== */

      const {

        data,

        error,

        count

      } = await query

        .order("created_at", {
          ascending: false
        })

        .order("id", {
          ascending: false
        })

        .range(from, to);


      /* ==========================================
         07. DATABASE ERROR HANDLING
      ========================================== */

      if (error) {

        console.error(
          "CASHIER ORDERS ERROR:",
          {

            code: error.code,

            message: error.message,

            details: error.details,

            hint: error.hint

          }
        );

        return res.status(500).json({

          success: false,

          message: "Unable to load cashier orders."

        });

      }


      /* ==========================================
         08. FORMAT CASHIER ORDER DATA
      ========================================== */

      const bulkRows = await readCashierBulkOrders(req.staff.id, data || []);
      const orders = (data || []).map(order => {
        const bulk = cashierBulkLedger.project(order, bulkRows);

        const payment = String(
          order.payment_status || ""
        )
          .trim()
          .toLowerCase();

        const status = String(
          order.status || ""
        )
          .trim()
          .toLowerCase();

        const total = Number(
          order.total_amount
        );


        /* --------------------------------------
           ACTUAL JCN ORDER NUMBER
        -------------------------------------- */

        const orderNumber = String(
          order.order_number ?? ""
        ).trim();


        /* --------------------------------------
           CALCULATE OUTSTANDING AMOUNT
        -------------------------------------- */

        let amountDue = null;

        if (

          payment === "paid" ||

          ["cancelled", "canceled"].includes(status)

        ) {

          amountDue = 0;

        } else if (

          ["pending", "unpaid"].includes(payment) &&

          order.total_amount != null &&

          Number.isFinite(total) &&

          total >= 0

        ) {

          amountDue = total;

        }


        /* --------------------------------------
           RETURN FORMATTED ORDER
        -------------------------------------- */

        return {

          // INTERNAL DATABASE UUID
          id: order.id,

          // ACTUAL DISPLAY ORDER NUMBER
          order_number:
            orderNumber || String(order.id),

          // CUSTOMER INFORMATION
          customer_name:
            order.customer_name,

          customer_email:
            order.customer_email,

          // PAYMENT INFORMATION
          total_amount:
            order.total_amount,

          payment_method:
            order.payment_method,

          payment_status:
            order.payment_status,

          // ORDER STATUS
          status:
            order.status,

          created_at:
            order.created_at,

          // OUTSTANDING PAYMENT
          regular_paypal: regularPayPalSummary(order),
          bulk_payment: bulk,
          amount_due: bulk ? (bulk.valid ? bulk.provider_remaining_amount : null) :
            regularPayPalSummary(order) ? regularPayPalSummary(order).outstanding_balance : amountDue

        };

      });


      /* ==========================================
         09. RETURN CASHIER ORDERS
      ========================================== */

      return res.status(200).json({

        success: true,

        orders,

        total:
          count ?? 0,

        page,

        limit,

        totalPages:
          Math.ceil((count ?? 0) / limit)

      });

    } catch (error) {

      console.error(
        "CASHIER ORDERS ERROR:",
        error
      );

      return res.status(500).json({

        success: false,

        message: "Unable to load cashier orders."

      });

    }

  }
);

// =========================================================
// CASHIER — PAYMENT RECORDS
// =========================================================
// The Payment Records page expects:
// GET /api/cashier/payments?page=1&limit=10&search=
// Response: { success, payments, total, page, limit, totalPages }
//
// Preferred source: cashier_payments table (when available).
// Fallback source: Paid orders, so the page still works even if
// the separate payment-history table has not been migrated yet.

app.get(
  "/api/cashier/payments",
  verifyStaffToken,
  allowRoles("cashier", "admin"),
  async (req, res) => {
    try {
      const requestedPage = Number(req.query.page);
      const requestedLimit = Number(req.query.limit);

      const page =
        Number.isSafeInteger(requestedPage) && requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isSafeInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 10;

      const search = String(req.query.search || "")
        .trim()
        .toLowerCase()
        .slice(0, 120);

      const from = (page - 1) * limit;
      const to = from + limit - 1;

      // -----------------------------------------------------
      // 1) USE DEDICATED cashier_payments TABLE WHEN PRESENT
      // -----------------------------------------------------
      const bulkPlans = await cashierBulkLedger.all(supabase, req.staff.id);
      if (bulkPlans.some(r => !r.valid)) throw Error("Bulk payment ledger needs reconciliation");
      const bulkIds = new Set(bulkPlans.map(r => r.order_id));
      const bulkNumbers = new Set(bulkPlans.map(r => r.order_number).filter(Boolean));
      const bulkPaymentRows = cashierBulkLedger.records(bulkPlans);
      const {
        data: paymentRows,
        error: paymentTableError
      } = await supabase
        .from("cashier_payments")
        .select("*");

      if (!paymentTableError) {
        // The verified order is authoritative for the new discounted policy.
        // Fetch all policy rows in pages before merging and paginating records.
        const policyOrders = [];
        for (let offset = 0; ; offset += 500) {
          const {data: batch, error: policyError} = await supabase.from("orders")
            .select("*").not("paypal_pricing_policy", "is", null)
            .order("id", {ascending: true}).range(offset, offset + 499);
          if (policyError) throw policyError;
          policyOrders.push(...(batch || []));
          if (!batch || batch.length < 500) break;
        }
        const policyIds = new Set(policyOrders.map(order => String(order.id)));
        const policyNumbers = new Set(policyOrders.map(order => order.order_number).filter(Boolean));
        let payments = (paymentRows || []).filter(row =>
          !policyIds.has(String(row.order_id ?? row.order ?? "")) &&
          !policyNumbers.has(row.order_number) &&
          !bulkIds.has(String(row.order_id ?? row.order ?? "")) &&
          !bulkNumbers.has(row.order_number)
        ).map((row) => {
          const orderId = row.order_id ?? row.order ?? null;

          return {
            id: row.id,
            order_id: orderId,
            order_number:
              row.order_number ??
              (orderId != null ? String(orderId) : "—"),
            customer_name: row.customer_name ?? "—",
            customer_email: row.customer_email ?? null,
            reference:
              row.reference ??
              row.receipt_number ??
              row.paypal_capture_id ??
              row.paypal_order_id ??
              "—",
            payment_method:
              row.payment_method ??
              row.method ??
              "—",
            amount: Number(row.amount ?? row.total_amount ?? 0),
            status:
              row.status ??
              row.payment_status ??
              "Paid",
            verified_by:
              row.verified_by ??
              row.cashier_name ??
              row.actor ??
              "—",
            created_at:
              row.created_at ??
              row.verified_at ??
              row.paid_at ??
              null,
            notes: row.notes ?? null
          };
        });

        for (const order of policyOrders) {
          if (bulkIds.has(String(order.id))) continue;
          const summary = regularPayPalSummary(order);
          if (!summary?.verified) continue;
          payments.push({
            id: order.id, order_id: order.id,
            order_number: order.order_number || String(order.id),
            customer_name: order.customer_name || "—",
            customer_email: order.customer_email || null,
            reference: order.paypal_capture_id,
            payment_method: "PayPal", amount: summary.paid_amount,
            status: "Paid", verified_by: order.cashier_verified_by || "PayPal",
            created_at: order.paypal_verified_at, regular_paypal: summary
          });
        }
        payments.push(...bulkPaymentRows);
        if (search) {
          payments = payments.filter((payment) => {
            const haystack = [
              payment.customer_name,
              payment.customer_email,
              payment.order_number,
              payment.reference,
              payment.payment_method,
              payment.status,
              payment.verified_by
            ]
              .map((value) => String(value ?? "").toLowerCase())
              .join(" ");

            return haystack.includes(search);
          });
        }

        payments.sort((a, b) => {
          const aTime = a.created_at ? new Date(a.created_at).getTime() : 0;
          const bTime = b.created_at ? new Date(b.created_at).getTime() : 0;
          return bTime - aTime;
        });

        const total = payments.length;
        const pageRows = payments.slice(from, to + 1);

        return res.status(200).json({
          success: true,
          payments: pageRows,
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit))
        });
      }

      // Log the missing/unavailable dedicated table, then fall back.
      console.warn(
        "CASHIER PAYMENTS TABLE UNAVAILABLE; USING PAID ORDERS:",
        paymentTableError?.message || paymentTableError
      );

      // -----------------------------------------------------
      // 2) FALLBACK: BUILD PAYMENT RECORDS FROM PAID ORDERS
      // -----------------------------------------------------
      const paidOrders = [];
      for (let offset=0; ; offset+=500) {
        const {data: batch,error: ordersError}=await supabase.from("orders").select("*")
          .eq("payment_status","Paid").order("id",{ascending:true}).range(offset,offset+499);
        if (ordersError) throw ordersError;
        paidOrders.push(...(batch || []));
        if (!batch || batch.length<500) break;
      }

      const payments = (paidOrders || []).filter(order=>!bulkIds.has(String(order.id))).map((order) => {
        const method = String(order.payment_method || "").trim();
        const orderId = String(order.id);

        let reference = "—";

        if (method.toLowerCase() === "paypal") {
          reference =
            order.paypal_capture_id ||
            order.paypal_order_id ||
            "—";
        } else if (method.toLowerCase() === "cod") {
          reference = `COD-${orderId.slice(0, 8).toUpperCase()}`;
        }

        return {
          id: order.id,
          order_id: order.id,
          order_number: order.order_number || orderId,
          customer_name: order.customer_name ?? "—",
          customer_email: order.customer_email ?? null,
          reference,
          payment_method: order.payment_method ?? "—",
          amount: regularPayPalSummary(order) ? regularPayPalSummary(order).paid_amount : Number(order.total_amount || 0),
          status: regularPayPalSummary(order) && !regularPayPalSummary(order).verified ? "Needs review" : (order.payment_status || "Paid"),
          regular_paypal: regularPayPalSummary(order),
          verified_by:
            order.cashier_verified_by ||
            (method.toLowerCase() === "paypal" ? "PayPal" : "—"),
          created_at:
            order.cashier_verified_at ||
            order.created_at ||
            null
        };
      });

      payments.push(...bulkPaymentRows);
      const filteredPayments = payments.filter(payment => !search || [payment.customer_name,payment.customer_email,payment.order_number,payment.reference,payment.payment_method,payment.status,payment.verified_by].map(v=>String(v??"").toLowerCase()).join(" ").includes(search));
      filteredPayments.sort((a,b)=>(Date.parse(b.created_at)||0)-(Date.parse(a.created_at)||0));
      const total = filteredPayments.length;
      return res.status(200).json({
        success: true,
        payments: filteredPayments.slice(from,to+1),
        total,
        page,
        limit,
        totalPages: Math.max(1,Math.ceil(total/limit))
      });
    } catch (error) {
      console.error("CASHIER PAYMENT RECORDS SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Unable to load payment records."
      });
    }
  }
);

/* ==========================================================
   CASHIER REVIEW, ORDER VERIFICATION, AND RELEASE
========================================================== */

// B7.13B: trusted, read-only projection of the actual bulk payment ledger.
const cashierBulkLedger = require("./backend/services/jcn-bulk-cashier-ledger");
async function readCashierBulkOrders(actorId, rows) {
  try { return await cashierBulkLedger.forOrders(supabase, actorId, rows); }
  catch { console.warn("BULK_CASHIER_LEDGER_READ_UNAVAILABLE"); return new Map(); }
}

function cashierNormalize(value) {
  return String(value || "").trim().toLowerCase();
}

function cashierReadItems(value) {
  if (Array.isArray(value)) return value;

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function cashierOrderDetails(row) {

  const status = cashierNormalize(row.status);
  const paymentStatus = cashierNormalize(row.payment_status);
  const preparation = cashierNormalize(row.inventory_preparation);

  const closed = ["completed", "cancelled"].includes(status);
  const verified = Boolean(row.cashier_verified_at);
  const released = Boolean(row.cashier_released_at);

  const prepared =
    Boolean(row.inventory_prepared_at) &&
    !["queued", "preparing"].includes(preparation);

  // =====================================================
  // SHIPPING ADDRESS
  // =====================================================

  const shippingAddress =
    typeof row.shipping_address === "string"
      ? row.shipping_address.trim()
      : "";

  // =====================================================
  // ORDERED ITEMS
  // =====================================================

  const items = cashierReadItems(row.inventory_items)

    .filter((item) => item && typeof item === "object")

    .map((item) => ({

      product_id: item.product_id ?? null,

      title:
        item.title ??
        item.product_name ??
        item.name ??
        "Unnamed item",

      size: item.size ?? null,

      color: item.color ?? null,

      quantity: item.quantity ?? item.qty ?? null,

      unit_price: item.unit_price ?? item.price ?? null,
      is_customized: item.source === "studio-v2" && item.is_customized === true

    }));

  const hasItems = items.length > 0;

  // =====================================================
  // VERIFY ORDER
  // =====================================================

  // PAYMENT VALIDATION BEFORE ORDER VERIFICATION

const paymentMethod = cashierNormalize(
  row.payment_method
);

const isCOD = paymentMethod === "cod";

const isPayPal = paymentMethod === "paypal";

const paymentEligible =
  staffPaymentEligible(row);

// VERIFY ORDER ELIGIBILITY

const canVerify =
  !closed &&
  !released &&
  !verified &&
  hasItems &&
  paymentEligible;

  // =====================================================
  // CONFIRM ORDER RELEASE
  // EXISTING VALIDATION PRESERVED
  // =====================================================

  const canRelease =
    !closed &&
    !released &&
    verified &&
    prepared &&
    hasItems &&
    releaseBalanceSatisfied(row);

  // =====================================================
  // PRINT WAYBILL VALIDATION
  // =====================================================

  const canPrintWaybill =
    status !== "cancelled" &&
    verified &&
    hasItems &&
    Boolean(shippingAddress) &&
    (!isPayPal || paymentEligible);

  let waybillReason;

  if (status === "cancelled") {

    waybillReason =
      "Cancelled orders cannot generate a waybill.";

  } else if (!verified) {

    waybillReason =
      "Verify the order before printing a waybill.";

  } else if (isPayPal && !paymentEligible) {

    waybillReason = "Verified PayPal payment is required before printing.";

  } else if (!shippingAddress) {

    waybillReason =
      "The customer shipping address is missing.";

  } else if (!hasItems) {

    waybillReason =
      "Saved order items are missing.";

  } else {

    waybillReason =
      "Waybill is available for printing.";

  }

  // =====================================================
  // ORDER RELEASE VALIDATION MESSAGE
  // =====================================================

  let releaseReason;

  if (released) {

    releaseReason =
      "This order already has a cashier release record.";

  } else if (status === "cancelled") {

    releaseReason =
      "Cancelled orders cannot be released.";

  } else if (status === "completed") {

    releaseReason =
      "This order is already completed. No separate cashier release record is available.";

  } else if (!hasItems) {

    releaseReason =
      "Saved inventory items are missing. Check the order's inventory record.";

  } else if (!paymentEligible) {

  releaseReason =
    "Waiting for successful PayPal payment. Order verification is temporarily unavailable.";

} else if (!verified) {

  releaseReason =
    "Review the customer and items, then click Verify order.";

  } else if (!releaseBalanceSatisfied(row)) {

    releaseReason =
      "Waiting for full verified payment and zero outstanding balance.";

  } else if (!prepared) {

    releaseReason =
      "Waiting for inventory preparation to be completed.";

  } else {

    releaseReason =
      "Ready for release. Confirm only when the actual handover takes place.";

  }

  // =====================================================
  // PAYMENT AND AMOUNT DUE
  // =====================================================

  const total = Number(row.total_amount);

  let amountDue = null;

  if (
    paymentStatus === "paid" ||
    status === "cancelled"
  ) {

    amountDue = 0;

  } else if (

    ["pending", "unpaid"].includes(paymentStatus) &&
    row.total_amount != null &&
    Number.isFinite(total) &&
    total >= 0

  ) {

    amountDue = total;

  }

  // =====================================================
  // ORDER DETAILS RESPONSE
  // =====================================================

  return {

  // ORDER INFORMATION

  id: row.id,

  order_number:
    String(row.order_number ?? "").trim() ||
    String(row.id),

  waybill_order_number:
    String(row.order_number ?? "").trim() ||
    String(row.id),

  created_at: row.created_at,

    status: row.status,

    // CUSTOMER INFORMATION

    customer_name: row.customer_name,

    customer_email: row.customer_email,

    customer_phone: row.customer_phone,

    // SHIPPING INFORMATION

    shipping_address: shippingAddress || null,

    courier: row.courier ?? null,

    tracking_number: row.tracking_number ?? null,

    // PAYMENT INFORMATION

    total_amount: row.total_amount,

    regular_paypal: regularPayPalSummary(row),
    amount_due: regularPayPalSummary(row) ? regularPayPalSummary(row).outstanding_balance : amountDue,

    payment_method: row.payment_method,

    payment_status: row.payment_status,

    // INVENTORY PREPARATION

    inventory_preparation:
      row.inventory_preparation ?? null,

    inventory_prepared_at:
      row.inventory_prepared_at ?? null,

    // CASHIER TRANSACTION INFORMATION

    revision: row.cashier_revision,

    verified_at:
      row.cashier_verified_at ?? null,

    verified_by:
      row.cashier_verified_by ?? null,

    released_at:
      row.cashier_released_at ?? null,

    released_by:
      row.cashier_released_by ?? null,

    // ORDERED ITEMS

    items,

    // PAYMENT HISTORY

    payments: regularPayPalSummary(row)?.verified ? [{
      created_at: row.paypal_verified_at,
      reference: row.paypal_capture_id,
      amount: regularPayPalSummary(row).paid_amount,
      status: "Paid"
    }] : [],

    payment_history_available: regularPayPalSummary(row)?.verified === true,

    // AVAILABLE CASHIER ACTIONS

    actions: {

      can_verify_order: canVerify,

      can_verify_payment: false,

      can_release: canRelease,

      release_reason: releaseReason,

      can_print_waybill: canPrintWaybill,

      waybill_reason: waybillReason

    }

  };

}

// =====================================================
// VALIDATE ORDER ID
// =====================================================

function cashierValidId(value) {

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    .test(String(value || ""));

}

// Resolve the saved verifier, never the currently signed-in staff member.
async function cashierVerifier(row) {
  if (!row.cashier_verified_at || !cashierValidId(row.cashier_verified_by)) return {name: null, role: null};
  try {
    const {data, error} = await supabase.from("admin_users")
      .select("id, full_name, username, role").eq("id", row.cashier_verified_by).maybeSingle();
    if (error) throw error;
    if (!data || data.id !== row.cashier_verified_by) return {name:null, role:null};
    return {name: String(data.full_name || "").trim() || String(data.username || "").trim() || null,
      role: ({admin:"Admin",cashier:"Cashier",inventory_staff:"Inventory Staff",graphic_designer:"Graphic Designer"})[cashierNormalize(data.role)] || null};
  } catch (error) {
    console.error("CASHIER VERIFIER LOOKUP FAILED", error.code || "lookup");
    return {name:null, role:null};
  }
}

function cashierReceiptEligible(row) {
  if (!row || !cashierValidId(row.id) || !cashierValidId(row.user_id) ||
      !cashierValidId(row.cashier_verified_by) || !Number.isFinite(Date.parse(row.cashier_verified_at)) ||
      ["cancelled","canceled"].includes(cashierNormalize(row.status)) ||
      ["refunded","cancelled","canceled"].includes(cashierNormalize(row.payment_status)) ||
      row.paypal_refund_id || row.refunded_at || !Number.isFinite(Number(row.total_amount)) || Number(row.total_amount) <= 0 ||
      !cashierReadItems(row.inventory_items).length || cashierReadItems(row.inventory_items).some(i => !i || typeof i !== "object" || Array.isArray(i))) return false;
  if (cashierNormalize(row.payment_method) === "cod") return true;
  if (row.payment_method !== "PayPal") return false;
  if (row.paypal_pricing_policy != null) return regularPayPalSummary(row)?.verified === true;
  return verifiedStudioFullPayment(row);
}

function cashierReceiptText(row, verifier) {
  if (!cashierReceiptEligible(row)) throw new Error("Verified receipt unavailable.");
  const clean = value => String(value ?? "").replace(/\s+/g," ").trim().slice(0,250) || "—";
  const money = value => value != null && Number.isFinite(Number(value)) ? `PHP ${Number(value).toFixed(2)}` : "Not recorded";
  const fmtDate = value => Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat("en-PH", {timeZone:"Asia/Manila",dateStyle:"medium",timeStyle:"short"}).format(new Date(value)) + " (PHT)" : "Not recorded";
  const summary = regularPayPalSummary(row);
  const cod = cashierNormalize(row.payment_method) === "cod";
  const codCollected = cod && cashierNormalize(row.payment_status) === "paid" && Boolean(row.cod_confirmed_at);
  const items = cashierReadItems(row.inventory_items).map((i,n) => {
    const qty=Number(i.quantity ?? i.qty), rawPrice=i.price ?? i.unit_price, price=Number(rawPrice);
    const valid=Number.isSafeInteger(qty) && qty>0 && rawPrice != null && Number.isFinite(price) && price>=0;
    return `${n+1}. ${clean(i.title || i.product_name || i.name)} | ${clean(i.size)} / ${clean(i.color)} | Qty ${clean(i.quantity ?? i.qty)} | ${valid ? money(price*qty) : "Line amount not recorded"}`;
  });
  return [
    cod ? "Order confirmation — COD is not a payment receipt unless collection is recorded." : "Payment receipt and order verification",
    `Order: ${clean(row.order_number || row.id)}`,
    `Order date: ${clean(String(row.created_at || "").slice(0,10))}`,
    `Customer: ${clean(row.customer_name)}`,
    `Shipping address: ${clean(row.shipping_address)}`,
    "", "Ordered items:", ...items, "",
    `Merchandise subtotal: ${money(row.subtotal)}`,
    `Delivery fee: ${money(row.delivery_fee)}`,
    `Original order value: ${money(row.total_amount)}`,
    ...(summary?.verified === true ? [
      `Authorized PayPal discount: ${money(summary.discount_amount)}`,
      `Net payable: ${money(summary.payable_amount)}`,
      `Actual verified payment: ${money(summary.paid_amount)}`,
      `Remaining payable balance: ${money(summary.outstanding_balance)}`
    ] : cod ? [
      `Payment collection: ${codCollected ? money(row.total_amount) + " (confirmed)" : "Not confirmed; payment due according to COD terms"}`
    ] : [`Actual verified payment: ${money(Number(row.paypal_amount_minor)/100)}`]),
    `Payment method: ${clean(row.payment_method)}`,
    `Payment status: ${clean(row.payment_status)}`,
    ...(!cod ? [`PayPal capture reference: ${clean(row.paypal_capture_id)}`] : []),
    `Order verified by: ${clean(verifier.name || "Staff account unavailable")}`,
    `Order verification date: ${fmtDate(row.cashier_verified_at)}`,
    "Your order has been verified. Inventory preparation and delivery updates are available in My Orders."
  ].join("\n");
}

function bulkCashierReleaseEnabled() {
  return process.env.JCN_BULK_STAFF_RELEASE_ENABLED==='true' && process.env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true' && process.env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true' && process.env.JCN_BULK_LIVE_ENABLED==='true' && process.env.JCN_BULK_ONE_PESO_OWNER_APPROVED==='true' && !process.env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID && process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && require('./backend/services/jcn-bulk-wiring-preview').mainPreviewEnvironment(process.env,supabase);
}
function bulkCashierLocalRequest(req) {
  return bulkCashierReleaseEnabled() && require('./backend/services/jcn-production-origin.cjs').request(req,process.env);
}
async function cashierOrderDetailsWithVerifier(row, actorId) {
  const verifier = await cashierVerifier(row);
  const details = cashierOrderDetails(row);
  const bulk = cashierBulkLedger.project(row, await readCashierBulkOrders(actorId, [row]));
  if (bulk) {
    details.bulk_payment = bulk;
    details.amount_due = bulk.valid ? bulk.provider_remaining_amount : null;
    details.payments = bulk.valid ? cashierBulkLedger.records([bulk]) : [];
    details.payment_history_available = bulk.valid === true;
    const full=bulk.pricing_policy==='bulk-one-peso-full-v1';
    const initial=bulk.valid===true && bulk.deposit_verified===true && bulk.refund_hold===false && bulk.actual_refunded_amount===0 && (full ? row.payment_status==='Paid' && bulk.actual_captured_amount===1 : ['Paid','Partially Paid'].includes(row.payment_status));
    const complete=initial && row.payment_status==='Paid' && bulk.provider_remaining_amount===0 && (full ? bulk.actual_captured_amount===1 : bulk.balance_verified===true && bulk.actual_captured_amount===2);
    const allowed=bulkCashierReleaseEnabled() && details.items.length>0 && !row.cashier_released_at;
    details.actions.can_verify_order=allowed&&initial&&row.status==='Pending'&&row.inventory_preparation==='Queued'&&!row.cashier_verified_at;
    details.actions.can_release=allowed&&complete&&require('./backend/services/jcn-bulk-logistics.cjs').enabled()&&row.status==='To Ship'&&row.inventory_preparation==='Ready to Ship'&&!!row.inventory_prepared_at&&!!row.cashier_verified_at&&!!row.tracking_number&&!!row.aftership_tracking_id;
    details.actions.can_verify_payment=false;
    details.actions.can_print_waybill=allowed&&complete&&!!row.cashier_verified_at&&!!details.shipping_address;
    details.actions.release_reason=details.actions.can_release?'Ready for release. Confirm only after actual handover.':!allowed?'Bulk staff workflow unavailable or already released.':!complete?'Verified final PayPal payment required.':'Ready to Ship preparation and registered J&T tracking are required.';
    details.actions.waybill_reason=details.actions.can_print_waybill?'Waybill is available for printing.':'Verified final PayPal payment and cashier verification required.';
  }
  return {...details, cashier_verified_name: verifier.name, cashier_verified_role: verifier.role,
    actions: {...details.actions, can_send_receipt: bulk ? bulkReceiptEligible(row,bulk) : cashierReceiptEligible(row)}};
}

// The centralized notification service owns recipient lookup, queue deduplication,
// provider delivery and retry policy. Never send to a browser-supplied address.
function bulkReceiptEligible(row, bulk) {
  return bulk?.valid === true && bulk.deposit_verified === true && bulk.refund_hold === false &&
    bulk.actual_refunded_amount === 0 && bulk.actual_captured_amount > 0 &&
    ['Partially Paid','Paid'].includes(row.payment_status) && row.payment_method==='PayPal' &&
    cashierValidId(row.id) && cashierValidId(row.user_id) && cashierValidId(row.cashier_verified_by) &&
    Number.isFinite(Date.parse(row.cashier_verified_at)) && !row.refunded_at && !row.paypal_refund_id &&
    !['cancelled','canceled'].includes(cashierNormalize(row.status));
}
function bulkReceiptText(row,verifier,bulk) {
  if (!bulkReceiptEligible(row,bulk)) throw Error('Verified bulk receipt unavailable');
  const money=n=>`PHP ${Number(n).toFixed(2)}`;
  const clean=v=>String(v??'').replace(/\s+/g,' ').trim().slice(0,250);
  const items=cashierReadItems(row.inventory_items).map((i,n)=>`${n+1}. ${clean(i.title||i.product_name||i.name)} | ${clean(i.size)} / ${clean(i.color)} | Qty ${clean(i.quantity)}`);
  return ['Verified bulk order payment receipt',`Order: ${clean(row.order_number||row.id)}`,`Payment option: ${bulk.payment_option}`,...items,
    `Original order value: ${money(bulk.original_amount)}`,`Original initial amount: ${money(bulk.original_initial_amount)}`,`Original balance: ${money(bulk.original_balance_amount)}`,
    `Configured promotional discount: ${money(bulk.configured_discount_amount)}`,`Actual PayPal captured: ${money(bulk.actual_captured_amount)}`,`Scheduled PayPal remainder: ${money(bulk.provider_remaining_amount)}`,
    `Payment status: ${clean(row.payment_status)}`,...bulk.captures.map(c=>`${clean(c.stage)} capture: ${clean(c.reference)} | ${money(c.amount_minor/100)}`),
    `Verified by: ${clean(verifier.name||'Staff account unavailable')}`,'Original prices are not actual cash collected.'].join('\n');
}
async function queueCashierReceipt(row,bulk=null) {
  if (!(bulk ? bulkReceiptEligible(row,bulk) : cashierReceiptEligible(row))) return {status:"unavailable",message:"Verified receipt is unavailable for this order."};
  const verifier = await cashierVerifier(row);
  const cod = cashierNormalize(row.payment_method) === "cod";
  const result = await notificationService.notifyCustomer(row.user_id, {
    category:"order", eventType:"order_verification_receipt_v1",
    title: cod ? "Your Order Confirmation" : "Your Order Receipt",
    message: bulk ? bulkReceiptText(row,verifier,bulk) : cashierReceiptText(row,verifier), referenceId:row.id, referenceType:"order",
    version:String(row.cashier_verified_at)+(bulk?`:bulk:${bulk.actual_captured_amount}`:""), actionUrl:"/customer/html/customer-orders.html",
    actionLabel:"View My Orders", status:"success", sendEmail:true
  });
  if (!result?.notification?.id) return {status:"unavailable",message:"Receipt notification was not confirmed."};
  const readQueue = async () => {
    const {data,error} = await supabase.from("jcn_email_queue").select("id, status")
      .eq("notification_id",result.notification.id).maybeSingle();
    if(error) throw error;
    return data;
  };
  let queued=await readQueue();
  if (!queued) return {status:"unavailable",message:"Email was not queued. Check email configuration and customer email."};
  if (queued.status === "sent") return {status:"sent",message:"Receipt already sent; no duplicate email requested."};
  if (["pending","failed"].includes(queued.status)) {
    await notificationService.processEmail(queued.id);
    queued=await readQueue();
  }
  if (queued?.status === "sent") return {status:"sent",message:"Receipt accepted by the email provider."};
  if (queued?.status === "processing" || queued?.status === "pending") return {status:"queued",message:"Receipt queued or being processed; delivery is not confirmed yet."};
  return {status:"not_confirmed",message:"Receipt delivery not confirmed. Check the email queue before retrying."};
}

/* REVIEW ORDER */

app.get(
  "/api/cashier/orders/:id",
  verifyStaffToken,
  allowRoles("cashier", "admin"),
  async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();

      if (!cashierValidId(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order ID."
        });
      }

      const { data: row, error } = await supabase
        .from("orders")
        .select("*")
        .eq("id", id)
        .maybeSingle();

      if (error) throw error;

      if (!row) {
        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      return res.json({
        success: true,
        order: await cashierOrderDetailsWithVerifier(row, req.staff.id)
      });
    } catch (error) {
      console.error("CASHIER REVIEW ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Unable to load order details."
      });
    }
  }
);

/* SHARED TRANSACTION HANDLER */

function cashierActionHandler(action) {
  return async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      const revision = req.body?.revision;
      const key = String(req.get("Idempotency-Key") || "").trim();

      if (!cashierValidId(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order ID."
        });
      }

      if (
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        revision > 2147483647
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid revision. Close and reopen Review."
        });
      }

      if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
        return res.status(400).json({
          success: false,
          message: "A valid Idempotency-Key is required."
        });
      }

      // Bulk orders never fall through to the legacy cashier mutation.
      const bulkRead=await supabase.from('orders').select('*').eq('id',id).maybeSingle();
      if(bulkRead.error)throw bulkRead.error;
      if(!bulkRead.data)return res.status(404).json({success:false,message:'Order not found.'});
      const bulkRow=bulkRead.data;
      const bulkLedger=cashierBulkLedger.project(bulkRow,await readCashierBulkOrders(req.staff.id,[bulkRow]));
      if(bulkLedger || cashierBulkLedger.isBulkCandidate(bulkRow)){
        if(!bulkCashierLocalRequest(req)||!bulkLedger?.valid) return res.status(409).json({success:false,message:'Bulk staff release disabled or ledger unavailable.'});
        if(action==='release' && !require('./backend/services/jcn-bulk-logistics.cjs').enabled()) return res.status(409).json({success:false,message:'Bulk logistics release is disabled.'});
        const service=getBulkWorkflowExecution();
        if(service?.mode!=='full'||typeof service.staff!=='function')return res.status(503).json({success:false,message:'Bulk staff workflow unavailable.'});
        await service.staff(action,{id:req.staff.id,role:req.staff.role,status:req.staff.status},{orderId:id,revision,key});
        const fresh=await supabase.from('orders').select('*').eq('id',id).maybeSingle();
        if(fresh.error||!fresh.data)throw Error('Action outcome requires refresh');
        const details=await cashierOrderDetailsWithVerifier(fresh.data,req.staff.id);
        let receiptDelivery=null;
        if(action==='verify-order' && bulkReceiptEligible(fresh.data,details.bulk_payment)) {
          try { receiptDelivery=await queueCashierReceipt(fresh.data,details.bulk_payment); }
          catch { receiptDelivery={status:'not_confirmed',message:'Verification saved. Receipt delivery not confirmed.'}; }
        }
        return res.json({success:true,message:action==='verify-order'?'Bulk order verification saved.':'Bulk order release saved.',receipt_delivery:receiptDelivery,order:details});
      }
      // Additional server boundary; the existing cashier RPC still owns the
      // transaction and all verification/preparation/release conditions.
      // Deposit checkout stays disabled until the RPC's balance lock is audited.
      if (action === 'verify-order') {

        const { data: current, error: readError } =
          await supabase.from("orders")
            .select("*")
            .eq("id", id)
            .maybeSingle();

        if (readError) throw readError;

        if (!current) {
          return res.status(404).json({
            success: false,
            message: "Order not found."
          });
        }

        if (!staffPaymentEligible(current)) {
          return res.status(409).json({
            success: false,
            message: "Verified payment is required before order verification."
          });
        }
      }

      if (action === 'release') {
        const {data:current,error:readError} = await supabase.from('orders').select('*').eq('id',id).maybeSingle();
        if (readError) throw readError;
        if (!current) return res.status(404).json({success:false,message:'Order not found.'});
        if (!releaseBalanceSatisfied(current)) return res.status(409).json({success:false,message:'Full verified payment and zero outstanding balance are required before release.'});
      }

      const { data: row, error } = await supabase.rpc(
        "jcn_cashier_order_action",
        {
          p_order_id: id,
          p_actor_id: req.staff.id,
          p_action: action,
          p_revision: revision,
          p_key: key
        }
      );

      if (error) {
        console.error(`CASHIER ${action.toUpperCase()} ERROR:`, error);

        if (error.code === "P0001") {
          return res.status(409).json({
            success: false,
            message: error.message
          });
        }

        return res.status(500).json({
          success: false,
          message:
            "Unable to save the action. Check the server log and cashier SQL installation."
        });
      }

      if (!row || !row.id) {
        throw new Error("Cashier transaction returned no order.");
      }

      // Notify only after the cashier transaction has succeeded.
      // Notification errors must not turn a committed order into a failed action.
      let receiptDelivery = null;
      if (action === "verify-order" && cashierReceiptEligible(row)) {
        try {
          receiptDelivery = await queueCashierReceipt(row);
        } catch (error) {
          console.error("CASHIER RECEIPT DELIVERY NOT CONFIRMED", error.code || "receipt");
          receiptDelivery = {status:"not_confirmed",message:"Order verification saved. Receipt delivery not confirmed."};
        }
      } else if (action === "verify-order") {
        try {
          const { data: verifiedOrder, error: notificationOrderError } = await supabase
            .from("orders")
            .select("id, user_id, cashier_verified_at, paypal_pricing_policy, paypal_discount_minor, paypal_payable_minor")
            .eq("id", row.id)
            .maybeSingle();

          if (notificationOrderError) throw notificationOrderError;

          if (verifiedOrder?.user_id && verifiedOrder.cashier_verified_at) {
            const hasRegularPricing = [
              verifiedOrder.paypal_pricing_policy,
              verifiedOrder.paypal_discount_minor,
              verifiedOrder.paypal_payable_minor
            ].some(value => value != null);
            const notificationResult = hasRegularPricing
              ? await notificationService.notifyRegularPayPalReceipt(verifiedOrder.id)
              : await notificationService.notifyCustomer(
              verifiedOrder.user_id,
              {
                category: "order",
                eventType: "order_verified",
                title: "Your Order Has Been Verified",
                message: "Your order has been verified by our cashier. Our team will now prepare your order.",
                referenceId: verifiedOrder.id,
                referenceType: "order",
                version: String(verifiedOrder.cashier_verified_at),
                actionUrl: "/customer/html/customer-orders.html",
                actionLabel: "View My Orders",
                status: "success",
                sendEmail: true
              }
            );

            // Process this notification's email, not an unrelated queued email.
            if (notificationResult?.notification?.id) {
              const { data: queued, error: queueError } = await supabase
                .from("jcn_email_queue")
                .select("id, status")
                .eq("notification_id", notificationResult.notification.id)
                .maybeSingle();

              if (queueError) throw queueError;

              if (queued?.status === "pending") {
                const delivery = await notificationService.processEmail(queued.id);
                console.log("ORDER VERIFICATION EMAIL:", verifiedOrder.id, delivery?.sent === true);
              }
            } else {
              console.warn("ORDER VERIFICATION NOTIFICATION NOT CONFIRMED:", row.id);
            }
          } else {
            console.warn("ORDER VERIFICATION NOTIFICATION: No verified customer order found:", row.id);
          }
        } catch (notificationError) {
          console.error("ORDER VERIFICATION NOTIFICATION ERROR:", row.id, notificationError.message);
        }
      }

      return res.json({
        success: true,
        message:
          action === "verify-order"
            ? ["Order verification saved.", receiptDelivery?.message].filter(Boolean).join(" ")
            : "Order release saved.",
        receipt_delivery: receiptDelivery,
        order: await cashierOrderDetailsWithVerifier(row, req.staff.id)
      });
    } catch (error) {
      console.error("CASHIER ACTION ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Unable to save the cashier action."
      });
    }
  };
}

/* VERIFY ORDER */

app.post(
  "/api/cashier/orders/:id/verify-order",
  verifyStaffToken,
  allowRoles("cashier", "admin"),
  cashierActionHandler("verify-order")
);

/* SEND OR CHECK ITEMIZED RECEIPT — EXISTING VERIFIED ORDER */
app.post("/api/cashier/orders/:id/send-receipt", verifyStaffToken,
  allowRoles("cashier", "admin"), async (req,res) => {
    res.set("Cache-Control","no-store");
    try {
      const id=String(req.params.id || "").trim();
      if (!cashierValidId(id)) return res.status(400).json({success:false,message:"Invalid order ID."});
      const {data:row,error}=await supabase.from("orders").select("*").eq("id",id).maybeSingle();
      if(error) throw error;
      if(!row) return res.status(404).json({success:false,message:"Order not found."});
      const bulk=cashierBulkLedger.project(row,await readCashierBulkOrders(req.staff.id,[row]));
      if(!(bulk?bulkReceiptEligible(row,bulk):cashierReceiptEligible(row))) return res.status(409).json({success:false,message:"Verified order receipt unavailable."});
      const receipt=await queueCashierReceipt(row,bulk);
      return res.json({success:true,receipt_delivery:receipt,message:receipt.message});
    } catch(error) {
      console.error("CASHIER RECEIPT REQUEST NOT CONFIRMED",error.code || "receipt");
      return res.status(503).json({success:false,message:"Receipt delivery not confirmed. Check the email queue before retrying."});
    }
  });

/* CONFIRM RELEASE */

app.post(
  "/api/cashier/orders/:id/release",
  verifyStaffToken,
  allowRoles("cashier", "admin"),
  cashierActionHandler("release")
);

/* =========================================================
   CUSTOMER ONLINE PRESENCE
========================================================= */

app.post(
  "/api/customer/presence/ping",
  verifyCustomerToken,
  async (req, res) => {

    try {

      const { data, error } = await supabase
        .from("customer_users")
        .update({
          last_seen_at: new Date().toISOString()
        })
        .eq("id", req.customer.id)
        .eq("status", "active")
        .select("id")
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(403).json({
          success: false,
          message: "Customer account is unavailable."
        });
      }

      return res.json({
        success: true
      });

    } catch (error) {

      console.error(
        "CUSTOMER PRESENCE PING ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to update customer presence."
      });

    }

  }
);



// =========================================================
// ADMIN — CUSTOMER MANAGEMENT
// =========================================================

app.get("/api/admin/users", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("customer_users")
      .select(
        "id, full_name, first_name, middle_name, last_name, phone, email, username, status, restriction_until, restriction_reason, created_at, last_seen_at"
      )
      .order("created_at", { ascending: false });

    if (error) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }

    res.json({
      success: true,
      users: data || []
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});



// =========================================================
// ACCOUNT NOTIFICATION AND EMAIL HELPER
// =========================================================

async function sendAccountStatusNotification(customerId, options) {

  return notificationService.safely(async () => {

    const result = await notificationService.notifyCustomer(
      customerId,
      options
    );

    if (!result?.notification?.id) {
      throw new Error("Account notification was not created.");
    }

    const { data: queued, error } = await supabase
      .from("jcn_email_queue")
      .select("id, status")
      .eq("notification_id", result.notification.id)
      .maybeSingle();

    if (error) throw error;

    if (!queued) {

      console.warn(
        "ACCOUNT EMAIL NOT QUEUED:",
        result.notification.id
      );

      return {
        notificationCreated: true,
        emailSent: false
      };

    }

    if (queued.status === "sent") {

      return {
        notificationCreated: true,
        emailSent: true
      };

    }

    const delivery =
      await notificationService.processEmail(queued.id);

    console.log("ACCOUNT EMAIL DELIVERY:", delivery);

    return {
      notificationCreated: true,
      emailSent: delivery.sent === true
    };

  });

}


// =========================================================
// ADMIN - RESTRICT CUSTOMER ACCOUNT
// =========================================================

app.patch(
  "/api/admin/users/:id/restrict",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {

    try {

      const { id } = req.params;

      const { days, reason } = req.body || {};

      const restrictionDays = Number(days);

      const restrictionReason =
        String(reason || "Violation").trim() || "Violation";


      /* VALIDATE RESTRICTION DAYS */

      if (
        !Number.isSafeInteger(restrictionDays) ||
        restrictionDays <= 0
      ) {

        return res.status(400).json({

          success: false,

          message: "Please provide valid restriction days."

        });

      }


      /* CALCULATE RESTRICTION EXPIRATION */

      const restrictionUntil = new Date();

      restrictionUntil.setUTCDate(
        restrictionUntil.getUTCDate() + restrictionDays
      );

      const restrictionUntilISO =
        restrictionUntil.toISOString();


      /* UPDATE CUSTOMER ACCOUNT */

      const { data: customer, error } = await supabase
        .from("customer_users")
        .update({

          status: "restricted",

          restriction_until: restrictionUntilISO,

          restriction_reason: restrictionReason

        })
        .eq("id", id)
        .select(`
          id,
          username,
          status,
          restriction_until,
          restriction_reason
        `)
        .maybeSingle();


      if (error) {

        return res.status(400).json({

          success: false,

          message: error.message

        });

      }

      if (!customer) {

        return res.status(404).json({

          success: false,

          message: "Customer account not found."

        });

      }


      /* FORMAT PHILIPPINE DATE AND TIME */

      const expirationDate = new Intl.DateTimeFormat(
        "en-PH",
        {

          timeZone: "Asia/Manila",

          year: "numeric",

          month: "long",

          day: "numeric",

          hour: "numeric",

          minute: "2-digit",

          hour12: true

        }
      ).format(restrictionUntil);


      /* AUTOMATIC ACCOUNT NOTIFICATION AND EMAIL */

      const notificationResult =
        await sendAccountStatusNotification(
          customer.id,
          {

            category: "account",

            eventType: "account_restricted",

            title: "Account Restriction Notice",

            message:

              "Your JCN Apparel account has been temporarily " +
              "restricted by our administrator.\n\n" +

              `Reason: ${restrictionReason}\n` +

              `Duration: ${restrictionDays} day(s)\n` +

              `Restriction ends: ${expirationDate} (PHT)\n\n` +

              "Please contact our administration team if " +
              "you need further assistance.",

            referenceId: customer.id,

            referenceType: "customer_account",

            version: restrictionUntilISO,

            status: "warning",

            sendEmail: true

          }
        );


      console.log(
        "ACCOUNT RESTRICTION NOTIFICATION:",
        notificationResult
      );


      /* SUCCESS RESPONSE */

      return res.json({

        success: true,

        message:
          `User restricted for ${restrictionDays} day(s).`,

        notification_sent:
          notificationResult?.notificationCreated === true,

        email_sent:
          notificationResult?.emailSent === true

      });

    } catch (error) {

      console.error("RESTRICT USER ERROR:", error);

      return res.status(500).json({

        success: false,

        message: "Unable to restrict customer account."

      });

    }

  }
);


// =========================================================
// ADMIN - UNRESTRICT CUSTOMER ACCOUNT
// =========================================================

app.patch(
  "/api/admin/users/:id/unrestrict",
  verifyStaffToken,
  allowRoles("admin"),
  async (req, res) => {

    try {

      const { id } = req.params;


      /* CHECK CURRENT CUSTOMER ACCOUNT */

      const { data: existingCustomer, error: checkError } =
        await supabase
          .from("customer_users")
          .select("id, status, restriction_until")
          .eq("id", id)
          .maybeSingle();

      if (checkError) throw checkError;

      if (!existingCustomer) {

        return res.status(404).json({

          success: false,

          message: "Customer account not found."

        });

      }


      /* PREVENT DUPLICATE RESTORATION */

      if (existingCustomer.status === "active") {

        return res.json({

          success: true,

          message: "Customer account is already active."

        });

      }

      if (existingCustomer.status !== "restricted") {

        return res.status(409).json({

          success: false,

          message: "This customer account is not restricted."

        });

      }


      /* RESTORE CUSTOMER ACCOUNT */

      const { data: customer, error } = await supabase
        .from("customer_users")
        .update({

          status: "active",

          restriction_until: null,

          restriction_reason: null

        })
        .eq("id", id)
        .eq("status", "restricted")
        .select("id, username, status")
        .maybeSingle();


      if (error) {

        return res.status(400).json({

          success: false,

          message: error.message

        });

      }

      if (!customer) {

        return res.status(409).json({

          success: false,

          message: "Customer status has already changed."

        });

      }


      /* AUTOMATIC ACCOUNT RESTORATION EMAIL */

      const notificationResult =
        await sendAccountStatusNotification(
          customer.id,
          {

            category: "account",

            eventType: "account_unrestricted",

            title: "Your Account Has Been Restored",

            message:

              "Good news! Your JCN Apparel account " +
              "has been successfully restored by our " +
              "administrator.\n\n" +

              "You can now log in, browse products, " +
              "customize apparel and place orders again.\n\n" +

              "Thank you for your patience and cooperation.",

            referenceId: customer.id,

            referenceType: "customer_account",

            version:
              existingCustomer.restriction_until ||
              new Date().toISOString(),

            actionUrl:
              "/customer/html/user-login.html",

            actionLabel: "Sign In",

            status: "success",

            sendEmail: true

          }
        );


      console.log(
        "ACCOUNT RESTORATION NOTIFICATION:",
        notificationResult
      );


      /* SUCCESS RESPONSE */

      return res.json({

        success: true,

        message: "User unrestricted successfully.",

        notification_sent:
          notificationResult?.notificationCreated === true,

        email_sent:
          notificationResult?.emailSent === true

      });

    } catch (error) {

      console.error("UNRESTRICT USER ERROR:", error);

      return res.status(500).json({

        success: false,

        message: "Unable to restore customer account."

      });

    }

  }
);

app.delete("/api/admin/users/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabase.rpc(
      "delete_customer_without_active_orders",
      { customer_id: String(id) }
    );

    if (error) {
      console.error("DELETE CUSTOMER ERROR:", error);

      return res.status(400).json({
        success: false,
        message: "Unable to delete customer. Check existing records."
      });
    }

    if (data === "active_orders") {
      return res.status(409).json({
        success: false,
        message: "This customer cannot be deleted because they still have ongoing orders."
      });
    }

    if (data === "not_found") {
      return res.status(404).json({
        success: false,
        message: "Customer account not found."
      });
    }

    if (data !== "deleted") {
      throw new Error("Unexpected deletion result.");
    }

    return res.json({
      success: true,
      message: "Customer account deleted successfully."
    });

  } catch (error) {
    console.error("DELETE USER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while deleting customer."
    });
  }
});
// =========================================================
// PRODUCTS
// Customer: read-only public access
// Inventory Staff/Admin: product management
// =========================================================

const garmentDetails = require("./backend/services/jcn-garment-specifications");

function parseProductArray(value) {
  if (Array.isArray(value)) return value;

  if (value === undefined || value === null || value === "") {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function cleanProductSizes(value) {
  return parseProductArray(value).map(item => ({
    size: String(item?.size || "").trim(),
    length: item?.length ?? "",
    width: item?.width ?? "",
    sleeve: item?.sleeve ?? "",
    qty: Math.max(0, Number(item?.qty || 0))
  }));
}

function productTotalQuantity(sizes, fallback = 0) {
  if (Array.isArray(sizes) && sizes.length > 0) {
    return sizes.reduce(
      (sum, item) => sum + Math.max(0, Number(item?.qty || 0)),
      0
    );
  }

  return Math.max(0, Number(fallback || 0));
}

async function uploadProductImage(file) {
  if (!file) return null;

  const safeOriginalName = String(file.originalname || "product-image")
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "");

  const fileName = `${Date.now()}-${safeOriginalName || "product-image"}`;

  const { error: uploadError } = await supabase.storage
    .from("product-images")
    .upload(fileName, file.buffer, {
      contentType: file.mimetype,
      upsert: false
    });

  if (uploadError) {
    throw uploadError;
  }

  const { data: publicUrlData } = supabase.storage
    .from("product-images")
    .getPublicUrl(fileName);

  return publicUrlData?.publicUrl || null;
}

const variantInventory = require(
    "./backend/services/jcn-variant-inventory"
);

async function getPublicProducts(req, res) {
  try {
    const { data, error } = await supabase
      .from("products")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("LOAD PRODUCTS ERROR:", error);

      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    return res.json({
      success: true,
      products: await variantInventory.enrichCatalog(data || [],supabase)
    });
  } catch (error) {
    console.error("LOAD PRODUCTS SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to load products."
    });
  }
}

async function getInventoryProducts(req, res) {
  try {
    const requestedPage = Number.parseInt(req.query.page, 10);
    const requestedLimit = Number.parseInt(req.query.limit, 10);

    const page = Number.isFinite(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;

    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 100)
      : 50;

    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let query = supabase
      .from("products")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false });

    const search = String(req.query.search || req.query.q || "").trim();

    if (search) {
      const safeSearch = search.replace(/[%_,()]/g, " ").trim();

      if (safeSearch) {
        query = query.ilike("title", `%${safeSearch}%`);
      }
    }

    const { data, error, count } = await query.range(from, to);

    if (error) {
      console.error("INVENTORY PRODUCTS ERROR:", error);

      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    const total = Number(count || 0);

    return res.json({
      success: true,
      products: await variantInventory.enrichCatalog(data || [],supabase),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    });
  } catch (error) {
    console.error("INVENTORY PRODUCTS SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to load inventory products."
    });
  }
}

const matrixStock = require("./backend/services/jcn-variant-matrix");
matrixStock.register({app, supabase, verifyStaffToken, allowRoles});

async function saveMatrixProduct(req,res,product,creating) {
  try {
    if (!matrixStock.permitted(req)) return matrixStock.error(res);
    const payload = matrixStock.prepare(req.body.stock_matrix, product, creating, req.body.measurements);
    if (req.file) product.product_image = await uploadProductImage(req.file);
    const result = await matrixStock.call(supabase, req, creating ? "create" : "edit", payload);
    return res.status(creating ? 201 : 200).json({success:true,...result});
  } catch (error) {
    return matrixStock.error(res,error);
  }
}

async function addProduct(req, res) {
  try {
    const {
      title,
      description,
      price,
      category,
      quantity,
      colors,
      sizes
    } = req.body || {};

    const weightGrams = Number(req.body?.weight_grams);

if (
  !Number.isSafeInteger(weightGrams) ||
  weightGrams < 1 ||
  weightGrams > 33000
) {
  return res.status(400).json({
    success: false,
    message: "Weight must be 1 to 33000 grams."
  });
}

    const cleanTitle = String(title || "").trim();
    const cleanCategory = String(category || "").trim();
    const cleanPrice = Number(price);

    if (!cleanTitle || !cleanCategory || !Number.isFinite(cleanPrice)) {
      return res.status(400).json({
        success: false,
        message: "Title, category, and a valid price are required."
      });
    }

    const cleanColors = parseProductArray(colors);
    const cleanSizes = cleanProductSizes(sizes);
    const totalQuantity = productTotalQuantity(cleanSizes, quantity);
    const specs = req.body.garment_specs === undefined ? null :
      garmentDetails.specifications(req.body.garment_specs);
    for (const row of cleanSizes) {
      for (const field of ["length", "width", "sleeve"]) {
        if (row[field] !== "") garmentDetails.dimension(row[field]);
      }
    }
    if (req.body.stock_matrix !== undefined || matrixStock.enabled()) {
      return saveMatrixProduct(req,res,{
        title:cleanTitle,description:String(description || "").trim(),price:cleanPrice,
        weight_grams:weightGrams,category:cleanCategory,colors:cleanColors,sizes:cleanSizes,
        ...(specs && {garment_specs:specs})
      },true);
    }
    const imageUrl = await uploadProductImage(req.file);

    const { data, error } = await supabase
      .from("products")
      .insert([
        {
          title: cleanTitle,
          description: String(description || "").trim(),
          price: cleanPrice,
          weight_grams: weightGrams,
          category: cleanCategory,
          quantity: totalQuantity,
          product_image: imageUrl,
          colors: cleanColors,
          ...(specs && { garment_specs: specs }),
          sizes: cleanSizes
        }
      ])
      .select()
      .single();

    if (garmentDetails.catalogError(res, error)) return;
    if (error) {
      console.error("ADD PRODUCT ERROR:", error);

      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    return res.status(201).json({
      success: true,
      message: "Product added successfully.",
      product: data
    });
  } catch (error) {
    if (garmentDetails.catalogError(res, error)) return;
    console.error("ADD PRODUCT SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to add product."
    });
  }
}

async function updateProductDetails(req, res) {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const updates = {};
    let originalSizes;
    if (body.garment_specs !== undefined) {
      updates.garment_specs = garmentDetails.specifications(body.garment_specs);
    }
    const matrixEdit = body.stock_matrix !== undefined;
    if ((matrixEdit && (body.sizes !== undefined || body.quantity !== undefined)) ||
        (matrixStock.enabled() && !matrixEdit && [body.sizes,body.colors,body.measurements,body.quantity].some(v => v !== undefined))) {
      return res.status(409).json({success:false,message:"Reopen Edit Product to verify the stock matrix."});
    }
    if (!matrixEdit && body.measurements !== undefined) {
      if (body.sizes !== undefined || body.quantity !== undefined) {
        return res.status(400).json({ success: false, message: "Save measurements separately from stock changes." });
      }
      const current = await supabase.from("products").select("sizes").eq("id", id).maybeSingle();
      if (current.error) throw current.error;
      if (!current.data) return res.status(404).json({ success: false, message: "Product not found." });
      originalSizes = current.data.sizes;
      updates.sizes = garmentDetails.mergeMeasurements(originalSizes, body.measurements);
    }

    if (body.weight_grams !== undefined) {

  const weightGrams = Number(body.weight_grams);

  if (
    !Number.isSafeInteger(weightGrams) ||
    weightGrams < 1 ||
    weightGrams > 33000
  ) {
    return res.status(400).json({
      success: false,
      message: "Weight must be 1 to 33000 grams."
    });
  }

  updates.weight_grams = weightGrams;

}

    if (body.title !== undefined) {
      updates.title = String(body.title || "").trim();
    }

    if (body.description !== undefined) {
      updates.description = String(body.description || "").trim();
    }

    if (body.price !== undefined) {
      const price = Number(body.price);

      if (!Number.isFinite(price)) {
        return res.status(400).json({
          success: false,
          message: "Price must be a valid number."
        });
      }

      updates.price = price;
    }

    if (body.category !== undefined) {
      updates.category = String(body.category || "").trim();
    }

    if (body.colors !== undefined) {
      updates.colors = parseProductArray(body.colors);
    }

    if (body.sizes !== undefined) {
      const cleanSizes = cleanProductSizes(body.sizes);
      updates.sizes = cleanSizes;
      updates.quantity = productTotalQuantity(cleanSizes, body.quantity);
    } else if (body.quantity !== undefined) {
      updates.quantity = Math.max(0, Number(body.quantity || 0));
    }

    if (matrixEdit) {
      if (updates.colors === undefined) {
        const current = await supabase
          .from("products")
          .select("colors")
          .eq("id", id)
          .maybeSingle();

        if (current.error) throw current.error;

        if (!current.data) {
          return res.status(404).json({
            success: false,
            message: "Product not found."
          });
        }

        updates.colors = parseProductArray(current.data.colors);
      }

      return saveMatrixProduct(req,res,updates,false);
    }

    if (req.file) {
      updates.product_image = await uploadProductImage(req.file);
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No product changes were supplied."
      });
    }

    let write = supabase.from("products").update(updates).eq("id", id);
    // Reject a concurrent stock adjustment instead of replacing it with an earlier snapshot.
    if (originalSizes) write = write.eq("sizes", JSON.stringify(originalSizes));
    const { data, error } = await write.select().maybeSingle();
    if (garmentDetails.catalogError(res, error)) return;
    if (!error && !data && originalSizes) {
      return res.status(409).json({ success: false, message: "The size list or stock changed. Refresh the product and try again." });
    }

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Product not found."
      });
    }

    return res.json({
      success: true,
      message: "Product updated successfully.",
      product: data
    });
  } catch (error) {
    if (garmentDetails.catalogError(res, error)) return;
    console.error("UPDATE PRODUCT SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to update product."
    });
  }
}

async function updateProductStock(req, res) {
  if (matrixStock.enabled()) return res.status(409).json({success:false,message:"Use the size and color stock adjustment."});
  try {
    const { id } = req.params;
    const { sizes } = req.body || {};

    if (!Array.isArray(sizes)) {
      return res.status(400).json({
        success: false,
        message: "Sizes must be an array."
      });
    }

    const cleanSizes = cleanProductSizes(sizes);
    const totalQuantity = productTotalQuantity(cleanSizes, 0);

    const { data, error } = await supabase
      .from("products")
      .update({
        sizes: cleanSizes,
        quantity: totalQuantity
      })
      .eq("id", id)
      .select()
      .maybeSingle();

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Product not found."
      });
    }

    return res.json({
      success: true,
      message: "Stock updated successfully.",
      product: data
    });
  } catch (error) {
    console.error("EDIT STOCK SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to update stock."
    });
  }
}

async function updateProductSale(req, res) {
  try {
    const { id } = req.params;
    const { sale_percent, sale_end } = req.body || {};
    const salePercent = Number(sale_percent || 0);

    if (!Number.isFinite(salePercent) || salePercent < 0 || salePercent > 100) {
      return res.status(400).json({
        success: false,
        message: "Sale percent must be between 0 and 100."
      });
    }

    const { data, error } = await supabase
      .from("products")
      .update({
        sale_percent: salePercent,
        sale_end: sale_end || null
      })
      .eq("id", id)
      .select()
      .maybeSingle();

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Product not found or sale not updated."
      });
    }

    return res.json({
      success: true,
      message: "Sale updated successfully.",
      product: data
    });
  } catch (error) {
    console.error("UPDATE SALE SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to update sale."
    });
  }
}

async function deleteProduct(req, res) {
  try {
    const { id } = req.params;

    const { data, error } = await supabase
      .from("products")
      .delete()
      .eq("id", id)
      .select("id, title")
      .maybeSingle();

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Product not found."
      });
    }

    return res.json({
      success: true,
      message: "Product deleted successfully.",
      product: data
    });
  } catch (error) {
    console.error("DELETE PRODUCT SERVER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to delete product."
    });
  }
}

// ---------------------------------------------------------
// CUSTOMER / PUBLIC PRODUCT READ ENDPOINTS
// Keep /api/admin/products GET as a compatibility alias because
// the current customer frontend still references that old route.
// ---------------------------------------------------------
require("./backend/routes/jcn-admin-product-reviews")({
    app,
    supabase,
    verifyStaffToken,
    allowRoles
});

require("./backend/routes/jcn-public-product-reviews")({
    app,
    supabase
});

require("./backend/routes/jcn-product-reviews")({
    app,
    supabase,
    verifyCustomerToken
});

require("./backend/routes/jcn-variant-inventory")({
    app,
    supabase,
    verifyStaffToken,
    allowRoles
});

app.get(
  ["/api/products", "/api/customer/products", "/api/admin/products"],
  getPublicProducts
);

// ---------------------------------------------------------
// INVENTORY STAFF PRODUCT READ
// ---------------------------------------------------------
app.get(
  "/api/inventory/products",
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  getInventoryProducts
);

// ---------------------------------------------------------
// INVENTORY STAFF / ADMIN PRODUCT MANAGEMENT
// Old /api/admin/products write URLs are kept as aliases so the
// existing Inventory frontend works while you migrate it to /api/inventory.
// ---------------------------------------------------------
app.post(
  ["/api/inventory/products", "/api/admin/products"],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  upload.single("product_image"),
  addProduct
);

app.put(
  ["/api/inventory/products/:id", "/api/admin/products/:id"],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  upload.single("product_image"),
  updateProductDetails
);

app.patch(
  ["/api/inventory/products/:id", "/api/admin/products/:id"],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  upload.single("product_image"),
  updateProductDetails
);

app.patch(
  [
    "/api/inventory/products/:id/stock",
    "/api/admin/products/:id/stock"
  ],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  updateProductStock
);

app.patch(
  [
    "/api/inventory/products/:id/sale",
    "/api/admin/products/:id/sale"
  ],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  updateProductSale
);

app.delete(
  ["/api/inventory/products/:id", "/api/admin/products/:id"],
  verifyStaffToken,
  allowRoles("inventory_staff", "admin"),
  deleteProduct
);


/* =========================================================
   JCN APPAREL PRINTING SERVICES
   ANNOUNCEMENTS WITH NOTIFICATION INTEGRATION
========================================================= */


/* =========================================================
   01. ADMIN: POST ANNOUNCEMENT
========================================================= */

app.post(
  "/api/admin/announcements",

  verifyStaffToken,

  allowRoles("admin"),

  async (req, res) => {

    try {

      const title = String(
        req.body.title || ""
      ).trim();

      const message = String(
        req.body.message || ""
      ).trim();


      /* VALIDATE ANNOUNCEMENT */

      if (!title || !message) {

        return res.status(400).json({

          success: false,

          message:
            "Title and message are required."
        });
      }

      if (title.length > 200) {

        return res.status(400).json({

          success: false,

          message:
            "Title must not exceed 200 characters."
        });
      }

      if (message.length > 10000) {

        return res.status(400).json({

          success: false,

          message:
            "Message must not exceed 10000 characters."
        });
      }


      /* SAVE ANNOUNCEMENT */

      const { data: announcement, error } =
        await supabase

          .from("announcements")

          .insert({

            title,

            message
          })

          .select("*")

          .single();


      if (error) {

        console.error(
          "POST ANNOUNCEMENT ERROR:",
          error.message
        );

        return res.status(400).json({

          success: false,

          message:
            "Unable to post announcement."
        });
      }


     /* ================================================
   AUTOMATIC CUSTOMER NOTIFICATIONS
================================================ */

const notificationResult =
  await notificationService.safely(
    async () => {

      return await notificationService
        .broadcastAnnouncement(
          announcement,
          {
            sendEmail: false
          }
        );

    }
  );


      /* ================================================
         NOTIFICATION SUMMARY
      ================================================ */

      const results = Array.isArray(
        notificationResult
      )

        ? notificationResult

        : [];

      const notificationCount =
        results.filter(

          item => item.success

        ).length;

      const emailQueuedCount =
        results.filter(

          item =>
            item.success &&
            item.emailQueued

        ).length;

      const failedCount =
        results.filter(

          item => !item.success

        ).length;

      const notificationFailed =

        !Array.isArray(notificationResult) ||

        failedCount > 0;


      /* SERVER LOG */

      console.log(

        "JCN ANNOUNCEMENT PUBLISHED:",

        announcement.id
      );

      console.log(

        "JCN NOTIFICATION SUMMARY:",

        {
          notifications: notificationCount,

          emailsQueued: emailQueuedCount,

          failed: failedCount,

          broadcastFailed:
            !Array.isArray(notificationResult)
        }
      );

      /* SUCCESS RESPONSE */

      return res.json({

        success: true,

        message: notificationFailed

          ? "Announcement posted, but some notifications could not be created."

          : "Announcement posted successfully.",

        announcement,

        notification_summary: {

          notifications_created:
            notificationCount,

          emails_queued:
            emailQueuedCount,

          failed:
            failedCount,

          broadcast_failed:
            !Array.isArray(notificationResult)
        }
      });

    } catch (error) {

      console.error(

        "ANNOUNCEMENT SERVER ERROR:",

        error.message
      );

      return res.status(500).json({

        success: false,

        message:
          "Server error while posting announcement."
      });
    }
  }
);


/* =========================================================
   02. ADMIN: DELETE ANNOUNCEMENT
========================================================= */

app.delete(

  "/api/admin/announcements/:id",

  verifyStaffToken,

  allowRoles("admin"),

  async (req, res) => {

    try {

      const { id } = req.params;


      /* VALIDATE ANNOUNCEMENT ID */

      const validId =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
          .test(String(id || ""));

      if (!validId) {

        return res.status(400).json({

          success: false,

          message:
            "Invalid announcement ID."
        });
      }


      /* DELETE ANNOUNCEMENT */

      const { data, error } =
        await supabase

          .from("announcements")

          .delete()

          .eq("id", id)

          .select("id");


      if (error) {

        console.error(

          "DELETE ANNOUNCEMENT ERROR:",

          error.message
        );

        return res.status(400).json({

          success: false,

          message:
            "Unable to delete announcement."
        });
      }


      /* CHECK ANNOUNCEMENT EXISTS */

      if (!data || data.length === 0) {

        return res.status(404).json({

          success: false,

          message:
            "Announcement not found."
        });
      }


      /* ================================================
         REMOVE RELATED IN-APP NOTIFICATIONS

         Related email queue records are also removed
         through the existing ON DELETE CASCADE.
      ================================================ */

      let cleanupFailed = false;

      try {

        const { error: notificationError } =
          await supabase

            .from("jcn_notifications")

            .delete()

            .eq("category", "announcement")

            .eq(
              "reference_type",
              "announcement"
            )

            .eq("reference_id", id);


        if (notificationError) {

          cleanupFailed = true;

          console.error(

            "ANNOUNCEMENT NOTIFICATION CLEANUP ERROR:",

            notificationError.message
          );
        }

      } catch (cleanupError) {

        cleanupFailed = true;

        console.error(

          "ANNOUNCEMENT CLEANUP ERROR:",

          cleanupError.message
        );
      }


      /* SUCCESS RESPONSE */

      return res.json({

        success: true,

        message: cleanupFailed

          ? "Announcement deleted, but notification cleanup failed."

          : "Announcement deleted successfully.",

        notification_cleanup_failed:
          cleanupFailed
      });

    } catch (error) {

      console.error(

        "DELETE ANNOUNCEMENT SERVER ERROR:",

        error.message
      );

      return res.status(500).json({

        success: false,

        message:
          "Server error while deleting announcement."
      });
    }
  }
);

// =========================================================
// NORMALIZE DATABASE UTC TIMESTAMPS
// =========================================================

function normalizeUTCTimestamp(value) {
  if (!value) return null;

  let timestamp = String(value)
    .trim()
    .replace(" ", "T");

  const hasTimezone =
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);

  if (!hasTimezone) {
    timestamp += "Z";
  }

  const date = new Date(timestamp);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
}


/* =========================================================
   03. PUBLIC: GET ANNOUNCEMENTS

   Retained for Dashboard and existing modules.
========================================================= */

app.get(

  "/api/announcements",

  async (req, res) => {

    try {

      const { data, error } =
        await supabase

          .from("announcements")

          .select("*")

          .order("created_at", {

            ascending: false
          });


      if (error) {

        console.error(

          "LOAD ANNOUNCEMENTS ERROR:",

          error.message
        );

        return res.status(400).json({

          success: false,

          message:
            "Unable to load announcements."
        });
      }


      /* PREVENT STALE ANNOUNCEMENTS */

      res.set(
        "Cache-Control",
        "no-store"
      );


      /* SUCCESS RESPONSE */

      return res.json({

        success: true,

        announcements: data || []
      });

    } catch (error) {

      console.error(

        "ANNOUNCEMENTS SERVER ERROR:",

        error.message
      );

      return res.status(500).json({

        success: false,

        message:
          "Server error while loading announcements."
      });
    }
  }
);

// =========================================================
// REPORTS
// =========================================================

app.get("/api/admin/reports", verifyStaffToken, allowRoles("admin"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const orders = await readReportOrders(supabase, undefined, req.staff.id);

    const {
      count: totalUsers,
      error: usersError
    } = await supabase
      .from("customer_users")
      .select("*", { count: "exact", head: true });

    if (usersError) {
      return res.status(400).json({
        success: false,
        message: usersError.message
      });
    }

    const normalize = value => String(value ?? "").trim().toLowerCase();
    const allOrders = orders.map(order => ({
      id: order.id, order_number: order.order_number, created_at: order.created_at,
      customer_name: order.customer_name, customer_email: order.customer_email,
      customer_phone: order.customer_phone, total_amount: order.total_amount,
      payment_method: order.payment_method, payment_status: order.payment_status,
      status: order.status, tracking_number: order.tracking_number,
      report_money: order.report_money || reportMoney(order)
    }));
    const countStatus = (...statuses) => allOrders.filter(order => statuses.includes(normalize(order.status))).length;
    const statusCounts = {
      Pending: countStatus("pending", "pending payment"),
      Preparing: countStatus("preparing", "processing"),
      "To Deliver": countStatus("to deliver", "to ship", "to receive"),
      Completed: countStatus("completed", "delivered"),
      Cancelled: countStatus("cancelled", "canceled")
    };
    const financial = summarizeReport(allOrders);
    res.json({
      success: true, report_money_version: 1,
      totalSales: financial.collected_minor / 100,
      totalOrders: allOrders.length,
      totalUsers: totalUsers || 0,
      delivered: statusCounts.Completed,
      statusCounts, financial, orders: allOrders
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});


// =========================================================
// ADMIN SETTINGS
// =========================================================

const JCN_PUBLIC_SHOP_FIELDS = [

  "shop_name",
  "shop_email",
  "shop_phone",
  "shop_address",
  "business_hours",
  "facebook_url",
  "terms_conditions",
  "privacy_policy"

];


// =========================================================
// ALLOWED ADMIN SETTINGS FIELDS
// =========================================================

const JCN_ADMIN_SETTINGS_FIELDS = [

  // SHOP INFORMATION

  ...JCN_PUBLIC_SHOP_FIELDS,

  // ADMIN ACCOUNT

  "admin_name",
  "admin_username",
  "admin_email",

  // DELIVERY

  "delivery_fee",
  "free_shipping_min",
  "delivery_days",

  // PAYMENT

  "paypal_client_id",
  "paypal_mode",

  // EMAIL

  "email_order_confirmation",
  "email_tracking_updates",
  "email_delivery_updates",

  // AI

  "ai_enabled",
  "ai_style",
  "ai_design_suggestions",



  // ANNOUNCEMENTS

  "announcement_title",
  "announcement_message",
  "announcement_enabled",

  // EXISTING SECURITY SETTINGS

  "session_timeout",
  "strong_password_required"

];


// =========================================================
// SETTINGS VALIDATION
// =========================================================

const JCN_SETTINGS_TEXT_LIMITS = {

  shop_name: 150,
  shop_address: 500,
  shop_phone: 30,
  shop_email: 254,
  business_hours: 500,
  facebook_url: 2048,
  terms_conditions: 30000,
  privacy_policy: 30000,

  admin_name: 120,
  admin_username: 120,
  admin_email: 254

};


// =========================================================
// FACEBOOK URL VALIDATION
// =========================================================

function isValidJCNFacebookURL(value) {

  if (!value) return true;

  try {

    const url = new URL(value);

    const allowedHosts = [

      "facebook.com",
      "www.facebook.com",
      "m.facebook.com",
      "web.facebook.com",
      "fb.com",
      "www.fb.com",
      "fb.me"

    ];

    return (

      url.protocol === "https:" &&

      allowedHosts.includes(
        url.hostname.toLowerCase()
      ) &&

      !url.username &&

      !url.password &&

      !url.port

    );

  } catch {

    return false;

  }

}


// =========================================================
// EMAIL VALIDATION
// =========================================================

function isValidJCNSettingsEmail(value) {

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    .test(value);

}


// =========================================================
// VALIDATE SHOP AND ACCOUNT INFORMATION
// =========================================================

function validateJCNSettings(payload) {

  const owns = key =>
    Object.prototype.hasOwnProperty.call(
      payload,
      key
    );

  // VALIDATE TEXT FIELDS

  for (const [key, maxLength] of
    Object.entries(JCN_SETTINGS_TEXT_LIMITS)) {

    if (!owns(key)) continue;

    if (
      payload[key] === null &&
      ![
        "shop_name",
        "admin_username",
        "admin_email"
      ].includes(key)
    ) {

      payload[key] = "";

    }

    if (typeof payload[key] !== "string") {

      throw new Error(
        `${key} must be a text value.`
      );

    }

    payload[key] = payload[key].trim();

    if (payload[key].length > maxLength) {

      throw new Error(
        `${key} exceeds ${maxLength} characters.`
      );

    }

  }


  // SHOP NAME

  if (
    owns("shop_name") &&
    !payload.shop_name
  ) {

    throw new Error(
      "Shop name is required."
    );

  }


  // ADMIN USERNAME

  if (
    owns("admin_username") &&
    !payload.admin_username
  ) {

    throw new Error(
      "Admin username is required."
    );

  }


  // ADMIN EMAIL

  if (
    owns("admin_email") &&
    !isValidJCNSettingsEmail(
      payload.admin_email
    )
  ) {

    throw new Error(
      "Enter a valid administrator email."
    );

  }


  // SHOP EMAIL

  if (
    payload.shop_email &&
    !isValidJCNSettingsEmail(
      payload.shop_email
    )
  ) {

    throw new Error(
      "Enter a valid shop email."
    );

  }


  // SHOP CONTACT NUMBER

  if (payload.shop_phone) {

    const validCharacters =
      /^[+\d\s().-]+$/;

    const digits =
      payload.shop_phone.replace(/\D/g, "");

    if (

      !validCharacters.test(
        payload.shop_phone
      ) ||

      digits.length < 7 ||

      digits.length > 15

    ) {

      throw new Error(
        "Enter a valid shop contact number."
      );

    }

  }


  // FACEBOOK LINK

  if (
    owns("facebook_url") &&
    !isValidJCNFacebookURL(
      payload.facebook_url
    )
  ) {

    throw new Error(
      "Enter a valid HTTPS Facebook page link."
    );

  }

}


// =========================================================
// GET ADMIN SETTINGS
// =========================================================

app.get(
  "/api/admin/settings",
  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      if (req.staff?.role !== "admin") {

        return res.status(403).json({
          success: false,
          message: "Administrator access is required."
        });

      }

      const { data, error } = await supabase
        .from("admin_settings")
        .select(
          JCN_ADMIN_SETTINGS_FIELDS.join(",")
        )
        .eq("id", 1)
        .single();

      if (error) throw error;

      return res.json({

        success: true,

        settings: data

      });

    } catch (error) {

      console.error(
        "GET ADMIN SETTINGS ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to load admin settings."
      });

    }

  }
);


// =========================================================
// UPDATE ADMIN SETTINGS
// =========================================================

app.put(
  "/api/admin/settings",
  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      if (req.staff?.role !== "admin") {

        return res.status(403).json({
          success: false,
          message: "Administrator access is required."
        });

      }

      const settings = req.body;

      // VALIDATE REQUEST BODY

      if (

        !settings ||

        typeof settings !== "object" ||

        Array.isArray(settings)

      ) {

        return res.status(400).json({

          success: false,

          message: "Invalid settings request."

        });

      }


      // GET ONLY ALLOWED SETTINGS

      const payload = {};

      for (const key of JCN_ADMIN_SETTINGS_FIELDS) {

        if (

          Object.prototype.hasOwnProperty.call(
            settings,
            key
          )

        ) {

          payload[key] = settings[key];

        }

      }


      // NO SETTINGS PROVIDED

      if (!Object.keys(payload).length) {

        return res.status(400).json({

          success: false,

          message: "No settings were provided."

        });

      }


      // VALIDATE SHOP AND ACCOUNT FIELDS

      try {

        validateJCNSettings(payload);

      } catch (validationError) {

        return res.status(400).json({

          success: false,

          message: validationError.message

        });

      }


      // UPDATE SETTINGS TIMESTAMP

      payload.updated_at =
        new Date().toISOString();


      // SAVE TO DATABASE

      const { data, error } = await supabase
        .from("admin_settings")
        .update(payload)
        .eq("id", 1)
        .select(
          JCN_ADMIN_SETTINGS_FIELDS.join(",")
        )
        .single();

      if (error) throw error;


      // RETURN UPDATED SETTINGS

      return res.json({

        success: true,

        message: "Settings updated successfully.",

        settings: data

      });

    } catch (error) {

      console.error(
        "UPDATE ADMIN SETTINGS ERROR:",
        error.message
      );

      return res.status(500).json({

        success: false,

        message: "Unable to update admin settings."

      });

    }

  }
);


// =========================================================
// PUBLIC — LANDING PAGE SHOP INFORMATION
// =========================================================

app.get(
  "/api/public/shop-info",
  async (req, res) => {

    try {

      // ALWAYS RETRIEVE UPDATED SHOP DETAILS

      res.set(
        "Cache-Control",
        "no-store, max-age=0"
      );


      // RETRIEVE PUBLIC FIELDS ONLY

      const { data, error } = await supabase
        .from("admin_settings")
        .select(
          JCN_PUBLIC_SHOP_FIELDS.join(",")
        )
        .eq("id", 1)
        .maybeSingle();

      if (error) throw error;


      // CHECK SHOP INFORMATION

      if (!data) {

        return res.status(404).json({

          success: false,

          message: "Shop information was not found."

        });

      }


      // RETURN PUBLIC SHOP INFORMATION

      return res.json({

        success: true,

        data: {

          shop_name:
            data.shop_name ||
            "JCN Apparel Printing Services",

          shop_address:
            data.shop_address || "",

          shop_phone:
            data.shop_phone || "",

          shop_email:
            data.shop_email || "",

          business_hours:
            data.business_hours || "",

          facebook_url:
            isValidJCNFacebookURL(
              data.facebook_url
            )
              ? data.facebook_url || ""
              : "",

          terms_conditions:
            data.terms_conditions || "",

          privacy_policy:
            data.privacy_policy || ""

        }

      });

    } catch (error) {

      console.error(
        "PUBLIC SHOP INFORMATION ERROR:",
        error.message
      );

      return res.status(500).json({

        success: false,

        message: "Unable to load shop information."

      });

    }

  }
);

/* =========================================================
   JCN PERMANENT CUSTOMER PROFILE PICTURES
========================================================= */

const PROFILE_PICTURE_BUCKET = "customer-avatars";

const PROFILE_PICTURE_MAX_SIZE = 2 * 1024 * 1024;

const PROFILE_PICTURE_URL_EXPIRY = 900;

const PROFILE_PICTURE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};


/* =========================================================
   PROFILE PICTURE UPLOAD CONFIGURATION
========================================================= */

const profilePictureUpload = multer({

  storage: multer.memoryStorage(),

  limits: {
    fileSize: PROFILE_PICTURE_MAX_SIZE,
    files: 1
  },

  fileFilter: (req, file, callback) => {

    if (
      !Object.hasOwn(
        PROFILE_PICTURE_TYPES,
        file.mimetype
      )
    ) {
      return callback(
        new Error("Only JPG, PNG and WEBP images are allowed.")
      );
    }

    callback(null, true);

  }

}).single("profile_picture");


/* =========================================================
   VALIDATE IMAGE FILE SIGNATURE
========================================================= */

function isValidProfileImage(file) {

  const buffer = file?.buffer;

  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return false;
  }

  if (file.mimetype === "image/jpeg") {

    return (
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );

  }

  if (file.mimetype === "image/png") {

    return buffer.subarray(0, 8).equals(
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47,
        0x0d, 0x0a, 0x1a, 0x0a
      ])
    );

  }

  if (file.mimetype === "image/webp") {

    return (
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP"
    );

  }

  return false;

}


/* =========================================================
   GENERATE PRIVATE PROFILE PICTURE URL
========================================================= */

async function getProfilePictureUrl(picturePath) {

  if (!picturePath) {
    return null;
  }

  const { data, error } = await supabase.storage

    .from(PROFILE_PICTURE_BUCKET)

    .createSignedUrl(
      picturePath,
      PROFILE_PICTURE_URL_EXPIRY
    );

  if (error) throw error;

  return data?.signedUrl || null;

}


/* =========================================================
   REMOVE OLD PROFILE PICTURE FILE
========================================================= */

async function removeProfilePictureFile(
  picturePath,
  customerId
) {

  if (
    !picturePath ||
    !String(picturePath).startsWith(
      `${customerId}/`
    )
  ) {
    return;
  }

  try {

    const { error } = await supabase.storage

      .from(PROFILE_PICTURE_BUCKET)

      .remove([picturePath]);

    if (error) {

      console.error(
        "PROFILE PICTURE CLEANUP ERROR:",
        error.message
      );

    }

  } catch (error) {

    console.error(
      "PROFILE PICTURE CLEANUP ERROR:",
      error.message
    );

  }

}


/* =========================================================
   01. CUSTOMER - GET OWN PROFILE PICTURE
========================================================= */

app.get(
  "/api/customer/profile-picture",

  verifyCustomerToken,

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const customerId = req.customer.id;

      const { data: customer, error } = await supabase

        .from("customer_users")

        .select(`
          id,
          profile_picture_path,
          profile_picture_updated_at
        `)

        .eq("id", customerId)

        .maybeSingle();

      if (error) throw error;

      if (!customer) {

        return res.status(404).json({
          success: false,
          message: "Customer account not found."
        });

      }

      const pictureUrl = await getProfilePictureUrl(
        customer.profile_picture_path
      );

      return res.json({

        success: true,

        profile_picture_url: pictureUrl,

        profile_picture_updated_at:
          customer.profile_picture_updated_at

      });

    } catch (error) {

      console.error(
        "GET PROFILE PICTURE ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to load profile picture."
      });

    }

  }
);


/* =========================================================
   02. CUSTOMER - UPLOAD OR REPLACE PROFILE PICTURE
========================================================= */

app.post(
  "/api/customer/profile-picture",

  verifyCustomerToken,

  (req, res, next) => {

    profilePictureUpload(req, res, error => {

      if (error) {

        return res.status(
          error.code === "LIMIT_FILE_SIZE" ? 413 : 400
        ).json({

          success: false,

          message:
            error.code === "LIMIT_FILE_SIZE"
              ? "Profile picture must not exceed 2 MB."
              : "Please upload a valid JPG, PNG or WEBP image."

        });

      }

      next();

    });

  },

  async (req, res) => {

    let uploadedPath = null;
    let databaseUpdated = false;
    let updateAttempted = false;

    const customerId = req.customer.id;

    try {

      res.set("Cache-Control", "no-store");

      // VALIDATE UPLOADED IMAGE

      if (
        !req.file ||
        !isValidProfileImage(req.file)
      ) {

        return res.status(400).json({
          success: false,
          message: "Invalid profile picture."
        });

      }


      // GET CURRENT CUSTOMER PROFILE

      const { data: customer, error: customerError } =
        await supabase

          .from("customer_users")

          .select("id, profile_picture_path")

          .eq("id", customerId)

          .maybeSingle();

      if (customerError) throw customerError;

      if (!customer) {

        return res.status(404).json({
          success: false,
          message: "Customer account not found."
        });

      }


      // GENERATE UNIQUE FILE PATH

      const extension =
        PROFILE_PICTURE_TYPES[req.file.mimetype];

      const fileId =
        require("node:crypto").randomUUID();

      uploadedPath =
        `${customerId}/${fileId}.${extension}`;


      // UPLOAD IMAGE TO PRIVATE STORAGE

      const { error: uploadError } =
        await supabase.storage

          .from(PROFILE_PICTURE_BUCKET)

          .upload(
            uploadedPath,
            req.file.buffer,
            {
              contentType: req.file.mimetype,
              cacheControl: "300",
              upsert: false
            }
          );

      if (uploadError) throw uploadError;


      // GENERATE SIGNED URL

      const pictureUrl =
        await getProfilePictureUrl(uploadedPath);

      const updatedAt = new Date().toISOString();


      // UPDATE CUSTOMER DATABASE

      let updateQuery = supabase

        .from("customer_users")

        .update({

          profile_picture_path: uploadedPath,

          profile_picture_updated_at: updatedAt

        })

        .eq("id", customerId)

        .eq("status", "active");

      // PREVENT CONCURRENT PROFILE UPDATES

      updateQuery = customer.profile_picture_path == null

        ? updateQuery.is("profile_picture_path", null)

        : updateQuery.eq(
            "profile_picture_path",
            customer.profile_picture_path
          );

      updateAttempted = true;

      const { data: updatedCustomer, error: updateError } =
        await updateQuery

          .select("id, profile_picture_updated_at")

          .maybeSingle();

      if (updateError) throw updateError;

      if (!updatedCustomer) {

        await removeProfilePictureFile(
          uploadedPath,
          customerId
        );

        return res.status(409).json({
          success: false,
          message: "Your profile has changed. Please refresh and try again."
        });

      }

      databaseUpdated = true;


      // REMOVE PREVIOUS PROFILE PICTURE

      await removeProfilePictureFile(

        customer.profile_picture_path,

        customerId

      );


      // SUCCESS RESPONSE

      return res.status(200).json({

        success: true,

        message: "Profile picture updated successfully.",

        profile_picture_url: pictureUrl,

        profile_picture_updated_at:
          updatedCustomer.profile_picture_updated_at

      });

    } catch (error) {

      // CLEAN UP ONLY IF THE DATABASE UPDATE
      // WAS NOT ATTEMPTED

      if (
        uploadedPath &&
        !databaseUpdated &&
        !updateAttempted
      ) {

        await removeProfilePictureFile(
          uploadedPath,
          customerId
        );

      }

      console.error(
        "UPLOAD PROFILE PICTURE ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to save profile picture."
      });

    }

  }
);


/* =========================================================
   03. CUSTOMER - REMOVE OWN PROFILE PICTURE
========================================================= */

app.delete(
  "/api/customer/profile-picture",

  verifyCustomerToken,

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const customerId = req.customer.id;

      const { data: customer, error } = await supabase

        .from("customer_users")

        .select("id, profile_picture_path")

        .eq("id", customerId)

        .maybeSingle();

      if (error) throw error;

      if (!customer) {

        return res.status(404).json({
          success: false,
          message: "Customer account not found."
        });

      }


      // CLEAR PROFILE PICTURE DATABASE REFERENCE

      let updateQuery = supabase

        .from("customer_users")

        .update({

          profile_picture_path: null,

          profile_picture_updated_at:
            new Date().toISOString()

        })

        .eq("id", customerId)

        .eq("status", "active");

      updateQuery = customer.profile_picture_path == null

        ? updateQuery.is("profile_picture_path", null)

        : updateQuery.eq(
            "profile_picture_path",
            customer.profile_picture_path
          );

      const { data: updatedCustomer, error: updateError } =
        await updateQuery

          .select("id")

          .maybeSingle();

      if (updateError) throw updateError;

      if (!updatedCustomer) {

        return res.status(409).json({
          success: false,
          message: "Your profile has changed. Please refresh."
        });

      }


      // DELETE IMAGE FROM STORAGE

      await removeProfilePictureFile(

        customer.profile_picture_path,

        customerId

      );


      return res.json({

        success: true,

        message: "Profile picture removed successfully.",

        profile_picture_url: null

      });

    } catch (error) {

      console.error(
        "DELETE PROFILE PICTURE ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to remove profile picture."
      });

    }

  }
);


/* =========================================================
   04. ADMIN - VIEW CUSTOMER PROFILE PICTURE
========================================================= */

app.get(
  "/api/admin/customers/:id/profile-picture",

  verifyStaffToken,

  allowRoles("admin"),

  async (req, res) => {

    try {

      res.set("Cache-Control", "no-store");

      const customerId = req.params.id;

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
          .test(customerId)
      ) {

        return res.status(400).json({
          success: false,
          message: "Invalid customer ID."
        });

      }

      const { data: customer, error } = await supabase

        .from("customer_users")

        .select(`
          id,
          profile_picture_path,
          profile_picture_updated_at
        `)

        .eq("id", customerId)

        .maybeSingle();

      if (error) throw error;

      if (!customer) {

        return res.status(404).json({
          success: false,
          message: "Customer account not found."
        });

      }

      const pictureUrl =
        await getProfilePictureUrl(
          customer.profile_picture_path
        );

      return res.json({

        success: true,

        customer_id: customer.id,

        profile_picture_url: pictureUrl,

        profile_picture_updated_at:
          customer.profile_picture_updated_at

      });

    } catch (error) {

      console.error(
        "ADMIN PROFILE PICTURE ERROR:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Unable to load customer profile picture."
      });

    }

  }
);


// =========================================================
// CUSTOMER PROFILE
// =========================================================

function requireCustomerAccountOwner(req, res, next) {
  if (!req.customer?.id) {
    return res.status(401).json({ success: false, message: "Customer authentication required." });
  }
  if (String(req.customer.id) !== String(req.params.id)) {
    return res.status(403).json({ success: false, message: "Access denied." });
  }
  res.set("Cache-Control", "no-store");
  return next();
}

app.get("/api/customer/profile/:id", verifyCustomerToken, requireCustomerAccountOwner, async (req, res) => {
  try {
    const { data: customer, error } = await supabase
      .from("customer_users")
      .select(`
        id,
        full_name,
        email,
        username,
        phone,
        house_street,
        barangay,
        city,
        province,
        region,
        address
      `)
      .eq("id", req.customer.id)
      .maybeSingle();

    if (error) {
      console.error("GET PROFILE DATABASE ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Unable to retrieve customer profile."
      });
    }

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer account not found."
      });
    }

    return res.json({
      success: true,
      user: customer
    });

  } catch (error) {
    console.error("GET PROFILE ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load customer profile."
    });
  }
});

/* =========================================================
   UPDATE CUSTOMER PROFILE AND DELIVERY ADDRESS
========================================================= */

app.put(

  "/api/customer/profile/:id",

  verifyCustomerToken,

  async (req, res) => {

    try {

      // VERIFY CUSTOMER OWNERSHIP

      if (
        String(req.customer.id) !==
        String(req.params.id)
      ) {

        return res.status(403).json({
          success: false,
          message: "Access denied."
        });

      }

      const clean = value =>
        String(value ?? "").trim();

      const body = req.body || {};

      const full_name = clean(body.full_name);

      const email = clean(body.email).toLowerCase();

      const username = clean(body.username);

      const phone = clean(body.phone);

      const house_street = clean(body.house_street);

      const barangay = clean(body.barangay);

      const city = clean(body.city);

      const province = clean(body.province);

      const region = clean(body.region);


      // VALIDATE ACCOUNT INFORMATION

      if (
        !full_name ||
        !email ||
        !username
      ) {

        return res.status(400).json({

          success: false,

          message:
            "Full name, email and username are required."

        });

      }


      // VALIDATE EMAIL

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {

        return res.status(400).json({

          success: false,

          message: "Invalid email address."

        });

      }


      // VALIDATE PHONE NUMBER

      if (phone && !/^09\d{9}$/.test(phone)) {

        return res.status(400).json({

          success: false,

          message: "Invalid Philippine mobile number."

        });

      }


      // VALIDATE DELIVERY ADDRESS

      if (

        !house_street ||

        !barangay ||

        !city ||

        !province ||

        !region

      ) {

        return res.status(400).json({

          success: false,

          message:
            "Please complete your delivery address."

        });

      }


      // VALIDATE ADDRESS LENGTH

      if (

        house_street.length > 200 ||

        [region, province, city, barangay]
          .some(value => value.length > 200)

      ) {

        return res.status(400).json({

          success: false,

          message: "Address information is too long."

        });

      }


      // BUILD COMPLETE ADDRESS ON SERVER

      const independentArea =

        province.toLowerCase() ===
          "independent city / no province" ||

        province.toLowerCase() ===
          region.toLowerCase();

      const address = [

        house_street,

        barangay,

        city,

        independentArea ? "" : province,

        region,

        "Philippines"

      ].filter(Boolean).join(", ");


      // UPDATE CUSTOMER DATABASE

      const { data, error } = await supabase

        .from("customer_users")

        .update({

          full_name,

          email,

          username,

          phone,

          house_street,

          barangay,

          city,

          province,

          region,

          address

        })

        .eq("id", req.customer.id)

        .select(`

          id,

          full_name,

          email,

          username,

          phone,

          house_street,

          barangay,

          city,

          province,

          region,

          address

        `)

        .maybeSingle();


      if (error) {

        if (error.code === "23505") {

          return res.status(409).json({

            success: false,

            message:
              "Email or username is already in use."

          });

        }

        throw error;

      }


      if (!data) {

        return res.status(404).json({

          success: false,

          message: "Customer account not found."

        });

      }


      // RETURN UPDATED CUSTOMER

      return res.json({

        success: true,

        message: "Profile updated successfully.",

        user: data

      });

    } catch (error) {

      console.error(
        "UPDATE CUSTOMER PROFILE ERROR:",
        error
      );

      return res.status(500).json({

        success: false,

        message: "Unable to update customer profile."

      });

    }

  }

);

app.put("/api/customer/change-password/:id", verifyCustomerToken, requireCustomerAccountOwner, async (req, res) => {
  try {
    const id = req.customer.id;
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || !currentPassword || !newPassword || Buffer.byteLength(newPassword, "utf8") > 72) {
      return res.status(400).json({
        success: false,
        message: "Current and new passwords are required; the new password must not exceed 72 UTF-8 bytes."
      });
    }

    const {
      data: customer,
      error: findError
    } = await supabase
      .from("customer_users")
      .select("id,password")
      .eq("id", id)
      .maybeSingle();

    if (findError || !customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found."
      });
    }

    const passwordMatch = customer.password.startsWith("$2")
      ? await bcrypt.compare(currentPassword, customer.password)
      : currentPassword === customer.password;

    if (!passwordMatch) {
      return res.status(401).json({
        success: false,
        message: "Current password is incorrect."
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const { error } = await supabase
      .from("customer_users")
      .update({
        password: hashedPassword
      })
      .eq("id", id);

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    res.json({
      success: true,
      message: "Password changed successfully."
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// SAVE CUSTOM DESIGN
// =========================================================

app.post("/api/custom-designs", async (req, res) => {
  try {
    const {
      user_id,
      apparel_type,
      color,
      custom_text,
      text_position,
      logo_image,
      logo_position,
      preview_image,
      price
    } = req.body;

    const { data, error } = await supabase
      .from("custom_designs")
      .insert([
        {
          user_id,
          apparel_type,
          color,
          custom_text,
          text_position,
          logo_image,
          logo_position,
          preview_image,
          price: Number(price || 499),
          status: "Saved"
        }
      ])
      .select();

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    res.json({
      success: true,
      message: "Custom design saved.",
      design: data[0]
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// EXISTING CUSTOMER CANCELLATION / REFUND HANDLER
// =========================================================

// Customer cancellation is handled by the authenticated route above.


// =========================================================
// LIVE J&T EXPRESS PHILIPPINES / AFTERSHIP TRACKING
// Requires AFTERSHIP_API_KEY and orders tracking columns.
// AfterShip 2026-07 responses place tracking directly in data.
// =========================================================

const AFTERSHIP_TRACKING_BASE = "https://api.aftership.com/tracking/2026-07";
const JNT_COURIER_SLUG = "jtexpress-ph";

function bulkLogisticsForRequest(req) {
  const logistics = require('./backend/services/jcn-bulk-logistics.cjs');
  if (!logistics.enabled() || !logistics.localRequest(req)) throw new Error('Bulk logistics unavailable in this environment.');
  return logistics.createBulkLogistics({
    invoke: require('./backend/services/jcn-bulk-workflow-db.cjs').createWorkflowDb().invoke,
    request: aftershipTrackingRequest, find: findAftershipTrackingByNumber, normalize: normalizeAftershipTracking
  });
}

async function aftershipTrackingRequest(method, endpoint, payload) {
  if (!process.env.AFTERSHIP_API_KEY) {
    const error = new Error("AFTERSHIP_API_KEY is not configured in .env.");
    error.status = 503;
    throw error;
  }

  try {
    const response = await axios({
      method,
      url: `${AFTERSHIP_TRACKING_BASE}${endpoint}`,
      headers: {
        "as-api-key": process.env.AFTERSHIP_API_KEY,
        "Content-Type": "application/json"
      },
      data: payload,
      timeout: 15000
    });

    return response.data?.data || {};
  } catch (error) {
    const message = error.response?.data?.meta?.message || error.message;
    const wrapped = new Error(`AfterShip: ${message}`);
    wrapped.status = error.response?.status || 502;
    throw wrapped;
  }
}

function normalizeAftershipTracking(raw, fallbackNumber) {
  const tracking = raw?.tracking || raw || {};
  const checkpoints = Array.isArray(tracking.checkpoints)
    ? [...tracking.checkpoints]
    : [];

  checkpoints.sort((a, b) => {
    const left = Date.parse(a.checkpoint_time || a.created_at || "") || 0;
    const right = Date.parse(b.checkpoint_time || b.created_at || "") || 0;
    return right - left;
  });

  const history = checkpoints.map(point => ({
    location: point.location || [
      point.city,
      point.state,
      point.country_region_name || point.country_name
    ].filter(Boolean).join(", ") || null,
    message: point.message || point.subtag_message || "Shipment scanned",
    date: point.checkpoint_time || point.created_at || null
  }));

  const latest = history[0] || {};
  return {
    tracking_number: tracking.tracking_number || fallbackNumber,
    courier: "J&T Express",
    aftership_tracking_id: tracking.id || null,
    status: tracking.tag || "Pending",
    latest_location: latest.location || null,
    latest_message: latest.message || null,
    latest_date: latest.date || null,
    estimated_delivery:
      tracking.courier_estimated_delivery_date?.estimated_delivery_date ||
      tracking.aftership_estimated_delivery_date?.estimated_delivery_date ||
      null,
    history
  };
}

function courierToJcnOrderStatus(courierStatus, existingStatus) {
  // Delivered remains 'To Receive' until customer confirms receipt.
  // Never override completed or cancelled local orders.
  if (["Completed", "Cancelled", "Canceled"].includes(existingStatus)) {
    return existingStatus;
  }

  const status = String(courierStatus || "").toLowerCase();
  if (["intransit", "outfordelivery", "attemptfail", "availableforpickup", "exception", "delivered"].includes(status)) {
    return "To Receive";
  }
  if (["pending", "inforeceived"].includes(status)) {
    return "To Ship";
  }
  return existingStatus;
}

async function findAftershipTrackingByNumber(trackingNumber) {
  const query = new URLSearchParams({
    tracking_numbers: String(trackingNumber),
    slug: JNT_COURIER_SLUG,
    limit: "20"
  });
  const data = await aftershipTrackingRequest("GET", `/trackings?${query}`);
  const trackings = Array.isArray(data.trackings) ? data.trackings : [];
  return trackings.find(item =>
    String(item.tracking_number || "") === String(trackingNumber) &&
    (!item.slug || item.slug === JNT_COURIER_SLUG)
  ) || null;
}

async function loadAftershipTrackingForOrder(order, req) {
  if (cashierBulkLedger.isBulkCandidate(order)) {
    return (await bulkLogisticsForRequest(req).refresh(order, req.customer || req.staff)).tracking;
  }
  let trackingId = order.aftership_tracking_id;
  if (!trackingId) {
    const found = await findAftershipTrackingByNumber(order.tracking_number);
    if (!found) return null;
    trackingId = found.id;
    if (!trackingId) return null;
  }

  const result = await aftershipTrackingRequest(
    "GET",
    `/trackings/${encodeURIComponent(trackingId)}`
  );
  const tracking = normalizeAftershipTracking(result, order.tracking_number);
  if (String(tracking.tracking_number) !== String(order.tracking_number)) {
    throw new Error("AfterShip tracking number does not match the saved order.");
  }

  const updatePayload = {
    aftership_tracking_id: trackingId,
    tracking_status: tracking.status,
    tracking_location: tracking.latest_location,
    tracking_message: tracking.latest_message,
    tracking_updated_at: tracking.latest_date || null,
    status: courierToJcnOrderStatus(tracking.status, order.status)
  };

  const { error } = await supabase.from("orders")
    .update(updatePayload)
    .eq("id", order.id)
    .eq("tracking_number", order.tracking_number)
    .eq("status", order.status);
  if (error) throw error;
  return tracking;
}

// Admin only: create/register tracking when a real J&T airway bill exists.
app.post(
  "/api/orders/:id/tracking",
  verifyStaffToken,
  allowRoles("admin", "inventory_staff"),
  async (req, res) => {
    try {
      const trackingNumber = String(req.body?.tracking_number || "").trim();
      if (!/^[A-Za-z0-9-]{4,100}$/.test(trackingNumber)) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid J&T tracking number (4-100 letters/numbers)."
        });
      }

      const { data: order, error } = await supabase.from("orders")
        .select("*")
        .eq("id", req.params.id)
        .maybeSingle();
      if (error) throw error;
      if (!order) return res.status(404).json({ success: false, message: "Order not found." });

      if (cashierBulkLedger.isBulkCandidate(order)) {
        const result = await bulkLogisticsForRequest(req).register(order, req.staff, trackingNumber);
        return res.json({success: true, message: 'J&T tracking registered and bound to the verified bulk order.', ...result});
      }

const preparationStatus = String(
  order.inventory_preparation || ""
).trim().toLowerCase();

const readyStatuses = [
  "ready",
  "ready to ship",
  "prepared"
];

if (!readyStatuses.includes(preparationStatus)) {
  return res.status(400).json({
    success: false,
    message:
      "The order must be marked Ready to Ship before registering J&T tracking."
  });
}

const paymentMethod = String(
  order.payment_method || ""
).trim().toLowerCase();

const paymentStatus = String(
  order.payment_status || ""
).trim().toLowerCase();

if (
  paymentMethod === "paypal" &&
  !staffPaymentEligible(order)
) {
  return res.status(400).json({
    success: false,
    message:
      "PayPal payment must be verified before registering tracking."
  });
}

if (!["cod", "paypal"].includes(paymentMethod)) {
  return res.status(400).json({
    success: false,
    message: "Unsupported payment method."
  });
}


      if (["Cancelled", "Canceled", "Completed", "Delivered"].includes(order.status)) {
        return res.status(400).json({ success: false, message: "Cannot add tracking to a closed order." });
      }

      if (order.paypal_pricing_policy != null &&
          (!order.cashier_verified_at || order.cashier_released_at)) {
        return res.status(409).json({
          success: false,
          message: "A verified, unreleased order is required before tracking registration."
        });
      }

      // A ledger-marked order must never fall back to regular writes, even if its items are malformed.
      const bulkTracking=cashierBulkLedger.project(order,await cashierBulkLedger.forOrders(supabase,req.staff.id,[order]));
      if(bulkTracking) return res.status(409).json({success:false,message:'Bulk inventory snapshot requires reconciliation. No tracking registration was sent.'});
      let registered;
      if (String(order.tracking_number || "") === trackingNumber && order.aftership_tracking_id) {
        registered = await aftershipTrackingRequest("GET", `/trackings/${encodeURIComponent(order.aftership_tracking_id)}`);
      } else {
        // Reuse an already-registered tracking number rather than duplicate it.
        registered = await findAftershipTrackingByNumber(trackingNumber);
        if (!registered) {
          registered = await aftershipTrackingRequest("POST", "/trackings", {
            tracking_number: trackingNumber,
            slug: JNT_COURIER_SLUG,
            title: String(order.order_number || order.id),
            order_id: String(order.id)
          });
        }
      }

      if (registered.order_id && String(registered.order_id) !== String(order.id)) {
        return res.status(409).json({
          success: false,
          message: "This tracking number is already registered to a different order in AfterShip."
        });
      }

      const tracking = normalizeAftershipTracking(registered, trackingNumber);
      if (!tracking.aftership_tracking_id) {
        throw new Error("AfterShip did not return a tracking ID.");
      }
      if (tracking.tracking_number !== trackingNumber) {
        throw new Error("AfterShip returned a different tracking number.");
      }

      const { data: updatedOrder, error: saveError } = await supabase.from("orders")
        .update({
          tracking_number: trackingNumber,
          courier: "J&T Express",
          aftership_tracking_id: tracking.aftership_tracking_id,
          tracking_status: tracking.status,
          tracking_message: tracking.latest_message,
          tracking_location: tracking.latest_location,
          tracking_updated_at: tracking.latest_date,
          status: courierToJcnOrderStatus(tracking.status, "To Ship")
        })
        .eq("id", order.id)
        .select()
        .single();
      if (saveError) throw saveError;

      return res.json({
        success: true,
        message: "J&T tracking registered with AfterShip successfully.",
        order: updatedOrder,
        tracking
      });
    } catch (error) {
      console.error("REGISTER J&T ERROR:", error.message);
      return res.status(error.status || 500).json({ success: false, message: error.message });
    }
  }
);

// Customer only: get actual courier checkpoints for their own order.
app.get("/api/orders/:id/tracking", verifyCustomerToken, async (req, res) => {
  try {
    const { data: order, error } = await supabase.from("orders")
      .select("*")
      .eq("id", req.params.id)
      .eq("user_id", req.customer.id)
      .maybeSingle();
    if (error) throw error;
    if (!order) return res.status(404).json({ success: false, message: "Order not found." });
    if (!order.tracking_number) return res.status(404).json({ success: false, message: "No J&T tracking number yet." });

    const tracking = await loadAftershipTrackingForOrder(order, req);
    if (!tracking) {
      return res.status(404).json({
        success: false,
        message: "Tracking number is not registered in AfterShip yet. Ask the administrator to register it."
      });
    }
    return res.json({ success: true, tracking });
  } catch (error) {
    console.error("CUSTOMER J&T TRACKING ERROR:", error.message);
    return res.status(error.status || 502).json({ success: false, message: error.message });
  }
});

// =========================================================
// ORDER LIST
// =========================================================

app.get("/api/orders", verifyStaffToken, allowRoles("admin"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    res.json({
      success: true,
      orders: data || []
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// =========================================================
// ADMIN J&T SYNC (same current API used by customer tracking)
// =========================================================
app.get("/api/orders/:id/sync-tracking", verifyStaffToken, allowRoles("admin"), async (req, res) => {
  try {
    const { data: order, error } = await supabase.from("orders")
      .select("*").eq("id", req.params.id).maybeSingle();
    if (error) throw error;
    if (!order) return res.status(404).json({ success: false, message: "Order not found." });
    if (!order.tracking_number) return res.status(400).json({ success: false, message: "No tracking number found." });
    const tracking = await loadAftershipTrackingForOrder(order, req);
    if (!tracking) return res.status(404).json({ success: false, message: "Tracking not registered in AfterShip." });
    return res.json({
      success: true,
      status: tracking.order_status || courierToJcnOrderStatus(tracking.status, order.status),
      tracking_status: tracking.status,
      tracking
    });
  } catch (error) {
    console.error("ADMIN J&T SYNC ERROR:", error.message);
    return res.status(error.status || 502).json({ success: false, message: error.message });
  }
});

// =========================================================
// COMPLETE ORDER
// =========================================================

/* =========================================================
   COMPLETE CUSTOMER ORDER
   VERIFIED COURIER DELIVERY REQUIRED
========================================================= */

app.patch(

  "/api/customer/orders/:id/complete",

  verifyCustomerToken,

  async (req, res) => {

    try {

      // 01. FIND CUSTOMER ORDER

      const { data: order, error } = await supabase

        .from("orders")

        .select("*")

        .eq("id", req.params.id)

        .eq("user_id", req.customer.id)

        .maybeSingle();

      if (error) throw error;

      if (!order) {

        return res.status(404).json({
          success: false,
          message: "Order not found."
        });

      }


      if (cashierBulkLedger.isBulkCandidate(order)) {
        await bulkLogisticsForRequest(req).refresh(order, req.customer, true);
        return res.json({success: true, message: 'Order receipt confirmed after verified J&T delivery.'});
      }

      // 02. VALIDATE CURRENT ORDER STATUS

      const eligibleStatuses = [

        "To Receive",

        "To Deliver",

        "Shipped",

        "Delivered",

        "In Transit",

        "Out for Delivery"

      ];

      if (!eligibleStatuses.includes(order.status)) {

        return res.status(409).json({

          success: false,

          message:
            "This order is not eligible for receipt confirmation."

        });

      }


      // 03. VERIFY PAYPAL PAYMENT

      if (

        order.payment_method === "PayPal" &&

        (
          order.payment_status !== "Paid" ||
          !order.paypal_capture_id
        )

      ) {

        return res.status(409).json({

          success: false,

          message: "Payment has not been verified."

        });

      }


      // 04. REQUIRE ACTUAL TRACKING NUMBER

      if (!order.tracking_number) {

        return res.status(409).json({

          success: false,

          message:
            "Delivery tracking is not available yet."

        });

      }


      // 05. VERIFY ACTUAL J&T DELIVERY

      const tracking =
        await loadAftershipTrackingForOrder(order, req);

      const courierStatus = String(
        tracking?.status || ""
      ).trim().toLowerCase();

      if (courierStatus !== "delivered") {

        return res.status(409).json({

          success: false,

          message:
            "Your parcel has not been confirmed as delivered."

        });

      }


      // 06. COMPLETE VERIFIED ORDER

      const { data, error: updateError } =
        await supabase

          .from("orders")

          .update({
            status: "Completed"
          })

          .eq("id", order.id)

          .eq("user_id", req.customer.id)

          .eq("status", "To Receive")

          .eq("tracking_number", order.tracking_number)

          .eq("tracking_status", tracking.status)

          .eq("payment_status", order.payment_status)

          .select("id")

          .maybeSingle();

      if (updateError) throw updateError;

      if (!data) {

        return res.status(409).json({

          success: false,

          message:
            "Order information changed. Please refresh My Orders."

        });

      }


      // 07. SUCCESS RESPONSE

      return res.json({

        success: true,

        message:
          "Order received and completed successfully."

      });

    } catch (error) {

      console.error(

        "COMPLETE ORDER ERROR:",

        error.code,

        error.message

      );

      return res.status(500).json({

        success: false,

        message:
          "Unable to verify delivery or complete the order."

      });

    }

  }

);


// =========================================================
// PAYPAL LIVE PAYMENT — VERIFIED CAPTURE AND RETURN
// =========================================================
const PAYPAL_PAYABLE_STATUSES = ["Pending", "Pending Payment"];
const PAYPAL_UNPAID_STATUSES = ["Unpaid", "Pending"];

const PAYPAL_LIVE_URL = "https://api-m.paypal.com";

function getJcnCapstonePayment() {

    if (
        process.env.JCN_PAYPAL_CAPSTONE_TEST_MODE
            !== "true"
    ) {
        throw new Error(
            "Capstone payment mode is disabled."
        );
    }

    return require(
        "./backend/services/jcn-paypal-capstone"
    ).createCapstonePayment({

        env: process.env,

        provider: paypalLiveRequest

    });
}

function jcnCapstoneLocalRequest(req) {
    return require("./backend/services/jcn-legacy-paypal-pause").capstonePayPalLocalRequest(req);
}

function jcnAtomicPayPal() {
  return require("./backend/services/jcn-paypal-route-bridge").createBridge({
    env: process.env, supabase, getOrder: getPayPalSystemOrder
  });
}
const { assertRegularPayPalReady, regularPayPalOrigin } =
  require("./backend/services/jcn-legacy-paypal-pause");

// Read-only configuration availability; never creates an order or calls PayPal.
app.get("/api/paypal/regular/capabilities", requirePayPalCustomer, (req, res) => {
  res.set("Cache-Control", "no-store");
  let enabled = false;
  try {
    const origin = assertRegularPayPalReady();
    const host = String(req.headers.host || "").toLowerCase();
    const local = origin === "http://localhost:5500";
    enabled = host === new URL(origin).host &&
      (!local || (["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress) &&
        !req.headers.forwarded && !req.headers["x-forwarded-for"])) &&
      process.env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED !== "true";
  } catch { /* Fail closed. */ }
  return res.json({success: true, enabled, currency: "PHP", payable_minor: 100,
    pricing_policy: "regular-paypal-one-peso-v1"});
});

function jcnPayPalPage(page) {
  if (!["orders", "checkout"].includes(page)) throw new Error("Invalid payment page.");
  return `${regularPayPalOrigin()}/customer/html/customer-${page}.html`;
}

function requirePayPalCustomer(req, res, next) {
  return verifyCustomerToken(req, res, () => {
    req.paypalCustomerId = String(req.customer.id);
    return next();
  });
}

async function getPayPalAccessToken() {
  if (jcnAtomicPayPal()) throw new Error("Live PayPal is disabled in atomic staging mode.");
  if (!process.env.PAYPAL_CLIENT_ID || !process.env.PAYPAL_CLIENT_SECRET) {
    throw new Error("PayPal LIVE credentials are missing.");
  }
  const authorization = Buffer.from(
    `${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`
  ).toString("base64");
  const response = await fetch(`${PAYPAL_LIVE_URL}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${authorization}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || "PayPal LIVE authentication failed.");
  }
  return data.access_token;
}

async function paypalLiveRequest(path, options = {}) {
  const token = await getPayPalAccessToken();
  const response = await fetch(`${PAYPAL_LIVE_URL}${path}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(options.requestId ? { "PayPal-Request-Id": options.requestId } : {})
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("PAYPAL LIVE API ERROR", response.status, data.name, data.debug_id, data.details?.[0]?.issue);
    throw new Error(data.details?.[0]?.description || data.message || "PayPal request failed.");
  }
  return data;
}

async function getPayPalSystemOrder(systemOrderId) {
  if (!systemOrderId) throw new Error("Missing system order ID.");
  const { data, error } = await supabase.from("orders")
    .select("*").eq("id", systemOrderId).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("System order not found.");
  return data;
}

function ensurePayPalOrderOwner(order, userId) {
  if (!userId || String(order.user_id) !== String(userId)) {
    throw new Error("You cannot pay for this order.");
  }
}

function paypalAmount(order) {
  return verifiedPayableTotal(order);
}


function verifyPayPalDetails(details, order, paypalId) {

    const {
        verifyRegularPayPalPricing
    } = require("./backend/services/jcn-regular-paypal-pricing");

    // VERIFY STORED ORDER PRICING

    const pricing = verifyRegularPayPalPricing(order);

    const merchantId = String(
        process.env.JCN_REGULAR_PAYPAL_MERCHANT_ID || ""
    ).trim();

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(merchantId)) {

        throw new Error(
            "PayPal merchant configuration is missing."
        );
    }

    const unit = details?.purchase_units?.[0];

    // VERIFY PAYPAL ORDER IDENTITY

    if (
        details?.id !== paypalId ||
        details.intent !== "CAPTURE" ||
        details.purchase_units?.length !== 1 ||
        unit?.reference_id !== String(order.id)
    ) {

        throw new Error(
            "PayPal order reference mismatch."
        );
    }

    // VERIFY MERCHANT ACCOUNT

    if (unit?.payee?.merchant_id !== merchantId) {

        throw new Error(
            "PayPal merchant account mismatch."
        );
    }

    // VERIFY ACTUAL PAYABLE AMOUNT

    if (
        unit?.amount?.currency_code !== "PHP" ||
        unit?.amount?.value !== pricing.actual_amount
    ) {

        throw new Error(
            "PayPal payment amount mismatch."
        );
    }

    return unit;
}



/* =========================================================
   REGULAR PAYPAL ORDER CREATION
========================================================= */

async function createPayPalOrder(
  systemOrderId,
  customerId,
  redirectMode = false
) {

  const {
    verifyRegularPayPalPricing
  } = require("./backend/services/jcn-regular-paypal-pricing");

  const { createHash } = require("node:crypto");

  /* =====================================================
     01. PAYMENT CONFIGURATION
  ===================================================== */

  assertRegularPayPalReady();

  if (!redirectMode) {
    throw new Error(
      "Use the regular PayPal redirect checkout."
    );
  }

  const merchantId = String(
    process.env.JCN_REGULAR_PAYPAL_MERCHANT_ID || ""
  ).trim();

  if (!/^[A-Za-z0-9_-]{1,64}$/.test(merchantId)) {
    throw new Error(
      "PayPal merchant configuration is missing."
    );
  }

  /* =====================================================
     02. GET SYSTEM ORDER
  ===================================================== */

  let order = await getPayPalSystemOrder(
    systemOrderId
  );

  ensurePayPalOrderOwner(
    order,
    customerId
  );

  assertRegularPayPalOrder(order);

  /* =====================================================
     03. VERIFY ORDER PRICING
  ===================================================== */

  const pricing = verifyRegularPayPalPricing(order);

  const amount = pricing.actual_amount;

  if (
    order.payment_method !== "PayPal" ||

    !PAYPAL_UNPAID_STATUSES.includes(
      order.payment_status
    ) ||

    !PAYPAL_PAYABLE_STATUSES.includes(
      order.status
    ) ||

    order.paypal_capture_id ||

    !order.stock_reserved_at
  ) {
    throw new Error(
      "This order cannot be paid. Check its order status."
    );
  }

  /* =====================================================
     04. VALIDATE RETURN AND CANCEL URL
  ===================================================== */

  const backendUrl = new URL(assertRegularPayPalReady());

  const localBackend =
  !process.env.VERCEL &&
  process.env.NODE_ENV === "development" &&
  backendUrl.protocol === "http:" &&
  ["localhost", "127.0.0.1"].includes(
    backendUrl.hostname
  ) &&
  backendUrl.port === "5500";

  if (
    (
      backendUrl.protocol !== "https:" &&
      !localBackend
    ) ||
    backendUrl.username ||
    backendUrl.password
  ) {
    throw new Error(
      "Invalid PayPal return configuration."
    );
  }

  const returnUrl = new URL(
    "/api/paypal/success",
    backendUrl.origin
  );

  returnUrl.searchParams.set(
    "system_order_id",
    String(order.id)
  );

  const cancelUrl = new URL(
    "/api/paypal/cancel",
    backendUrl.origin
  );

  cancelUrl.searchParams.set(
    "system_order_id",
    String(order.id)
  );

  /* =====================================================
     05. PREPARE PAYMENT ATTEMPT
  ===================================================== */

  const {
    data: prepared,
    error: prepareError
  } = await supabase.rpc(
    "jcn_regular_paypal_attempt_v1",
    {
      p_order_id: order.id,

      p_customer_id: customerId,

      p_environment: "live",

      p_action: "prepare",

      p_paypal_id: null
    }
  );

  if (prepareError) {
    throw prepareError;
  }

  if (
    !prepared?.id ||

    String(prepared.id) !== String(order.id) ||

    String(prepared.user_id) !== String(customerId) ||

    prepared.paypal_environment !== "live" ||

    Number(prepared.paypal_amount_minor) !==
      pricing.paypal_payable_minor
  ) {
    throw new Error(
      "Payment preparation could not be verified."
    );
  }

  verifyRegularPayPalPricing(prepared);

  order = prepared;

  /* =====================================================
     06. EXISTING PAYPAL PAYMENT
  ===================================================== */

  if (order.paypal_order_id) {

    const details = await paypalLiveRequest(
      `/v2/checkout/orders/${encodeURIComponent(
        order.paypal_order_id
      )}`
    );

    verifyPayPalDetails(
      details,
      order,
      order.paypal_order_id
    );

    if (
      !["CREATED", "PAYER_ACTION_REQUIRED"].includes(
        details.status
      )
    ) {
      throw new Error(
        "Existing payment requires verification. " +
        "Check My Orders before paying again."
      );
    }

    const existingLink = details.links?.find(
      link => ["approve", "payer-action"].includes(
        link.rel
      )
    );

    if (!existingLink?.href) {
      throw new Error(
        "Existing PayPal approval URL unavailable."
      );
    }

    const existingUrl = new URL(
      safePayPalApproval(existingLink.href)
    );

    if (
      existingUrl.searchParams.get("token") !==
      order.paypal_order_id
    ) {
      throw new Error(
        "PayPal approval reference mismatch."
      );
    }

    return {
      ...details,

      success: true,

      actual_amount: amount,

      original_amount:
        pricing.original_total_minor / 100,

      discount_amount:
        pricing.paypal_discount_minor / 100
    };
  }

  /* =====================================================
     07. VALIDATE PAYMENT ATTEMPT AGE
  ===================================================== */

  const startedAt = Date.parse(
    order.paypal_started_at
  );

  const attemptAge = Date.now() - startedAt;

  if (
    !Number.isFinite(startedAt) ||
    attemptAge < -60000 ||
    attemptAge >= 30 * 60 * 1000
  ) {
    throw new Error(
      "Payment attempt requires reconciliation. " +
      "Do not pay again."
    );
  }

  /* =====================================================
     08. PAYPAL PAYMENT PAYLOAD
  ===================================================== */

  const payload = {

    intent: "CAPTURE",

    purchase_units: [
      {
        reference_id: String(order.id),

        description: "JCN Apparel Regular Order",

        amount: {
          currency_code: "PHP",

          value: amount
        }
      }
    ],

    payment_source: {
      paypal: {
        experience_context: {

          brand_name: "JCN Apparel",

          user_action: "PAY_NOW",

          shipping_preference: "NO_SHIPPING",

          return_url: returnUrl.href,

          cancel_url: cancelUrl.href
        }
      }
    }
  };

  /* =====================================================
     09. UNIQUE PAYPAL REQUEST ID
  ===================================================== */

  const requestId = createHash("sha256")
    .update(
      `jcn-regular-paypal-create-v1:${order.id}`
    )
    .digest("hex")
    .slice(0, 38);

  /* =====================================================
     10. CREATE LIVE PAYPAL ORDER
  ===================================================== */

  const paypal = await paypalLiveRequest(
    "/v2/checkout/orders",
    {
      method: "POST",

      body: payload,

      requestId
    }
  );

  if (
    !/^[A-Za-z0-9_-]{1,64}$/.test(
      paypal?.id || ""
    )
  ) {
    throw new Error(
      "PayPal order reference unavailable."
    );
  }

  /* =====================================================
     11. VERIFY PAYPAL ORDER DETAILS
  ===================================================== */

  const details = await paypalLiveRequest(
    `/v2/checkout/orders/${encodeURIComponent(
      paypal.id
    )}`
  );

  verifyPayPalDetails(
    details,
    order,
    paypal.id
  );

  /* =====================================================
     12. SAVE PAYPAL REFERENCE
  ===================================================== */

  const {
    data: linked,
    error: bindError
  } = await supabase.rpc(
    "jcn_regular_paypal_attempt_v1",
    {
      p_order_id: order.id,

      p_customer_id: customerId,

      p_environment: "live",

      p_action: "bind",

      p_paypal_id: paypal.id
    }
  );

  if (bindError) {
    throw bindError;
  }

  if (
    !linked?.id ||

    String(linked.id) !== String(order.id) ||

    String(linked.user_id) !== String(customerId) ||

    linked.paypal_order_id !== paypal.id ||

    linked.paypal_environment !== "live" ||

    Number(linked.paypal_amount_minor) !== 100
  ) {
    throw new Error(
      "PayPal reference could not be saved. " +
      "Do not pay again."
    );
  }

  verifyRegularPayPalPricing(linked);

  /* =====================================================
     13. VERIFY APPROVAL STATUS
  ===================================================== */

  if (
    !["CREATED", "PAYER_ACTION_REQUIRED"].includes(
      details.status
    )
  ) {
    throw new Error(
      "PayPal payment requires verification."
    );
  }

  const approvalLink = details.links?.find(
    link => ["approve", "payer-action"].includes(
      link.rel
    )
  );

  if (!approvalLink?.href) {
    throw new Error(
      "PayPal approval URL missing."
    );
  }

  const approvalUrl = new URL(
    safePayPalApproval(approvalLink.href)
  );

  if (
    approvalUrl.searchParams.get("token") !== paypal.id
  ) {
    throw new Error(
      "PayPal approval reference mismatch."
    );
  }

  /* =====================================================
     14. PAYMENT CREATION SUCCESS
  ===================================================== */

  console.log("REGULAR PAYPAL PAYMENT CREATED", {

    orderId: order.id,

    originalTotal:
      pricing.original_total_minor / 100,

    discount:
      pricing.paypal_discount_minor / 100,

    actualPayable:
      pricing.paypal_payable_minor / 100
  });

  return {

    ...details,

    success: true,

    actual_amount: amount,

    original_amount:
      pricing.original_total_minor / 100,

    discount_amount:
      pricing.paypal_discount_minor / 100
  };
}

// Browser submits a normal same-origin form. PayPal API credentials stay server-side.
app.post(
  "/api/paypal/checkout",

  express.urlencoded({
    extended: false,
    limit: "2mb"
  }),

  (req, res, next) => {

    const origin = req.get("origin");

    try {
      const allowedOrigin = assertRegularPayPalReady();
      if (origin !== allowedOrigin) return res.status(403).send("Invalid checkout origin.");
    } catch { return res.status(503).send("Payment configuration unavailable."); }

    if (typeof req.body?.customer_token !== "string") {

      return res.status(401).send(
        "Please sign in again."
      );

    }

    req.headers.authorization =
      `Bearer ${req.body.customer_token}`;

    return next();

  }, requirePayPalCustomer, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let orderId = null;
    try {
      const returnOrigin = assertRegularPayPalReady();
      const input = JSON.parse(req.body.payload || "{}");
      const requestId = String(input.request_id || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) ||
          !Array.isArray(input.items) || !input.items.length || input.items.length > 200 ||
          !String(input.shipping_address || "").trim() ||
          !/^09[0-9]{9}$/.test(String(input.customer_phone || "").trim())) {
        throw new Error("Invalid checkout information.");
      }
      const verified = await calculateVerifiedOrder({customerId: req.customer.id, items: input.items});
      if (Number(input.total_amount) !== verified.total_amount ||
          String(input.shipping_address).trim() !== verified.shipping.address) {
        throw new Error("Prices or shipping changed. Refresh checkout before paying.");
      }

        // PREPARE ORDER FROM SERVER-VERIFIED PRICES

        const payload = {

          user_id: req.customer.id,

          customer_name:
            req.customer.full_name ||
            req.customer.username,

          customer_email:
            req.customer.email,

          customer_phone:
            String(input.customer_phone).trim(),

          shipping_address:
            verified.shipping.address,

          // ORDER PRICING

        subtotal:
          verified.subtotal,

        delivery_fee:
          verified.delivery_fee,

        // SHIPPING INFORMATION

        total_weight_grams:
          verified.shipping.total_weight_grams,

        shipping_region:
          verified.shipping.region,

        // PAYMENT

        payment_method: "PayPal",

        // CHARGE THE SERVER-VERIFIED ORDER TOTAL

        total_amount: verified.total_amount,

        // VERIFIED PRODUCTS

        items: verified.items

};
      assertRegularPayPalReady();
     
      /* =========================================================
         REGULAR PAYPAL CHECKOUT
         ORIGINAL ORDER VALUE + PHP 1 PAYMENT
      ========================================================= */

      const {
        calculateRegularPayPalPricing,
        verifyRegularPayPalPricing
      } = require("./backend/services/jcn-regular-paypal-pricing");

      // 01. CALCULATE VERIFIED PAYPAL PRICING

      const regularPricing =
        calculateRegularPayPalPricing(verified);

      // 02. CREATE ORDER AND RESERVE INVENTORY

      const { data: order, error } = await supabase.rpc(
        "jcn_regular_paypal_checkout_v1",
        {
          p_customer_id: req.customer.id,
          p_request_id: requestId,
          p_payload: payload
        }
      );

      if (error) {
        throw error;
      }

      // 03. VERIFY ORDER OWNERSHIP

      if (
        !order?.id ||
        String(order.user_id) !== req.paypalCustomerId
      ) {
        throw new Error("Invalid saved order.");
      }

      orderId = String(order.id);

      // 04. VERIFY SAVED ORDER PRICING

      const savedPricing =
        verifyRegularPayPalPricing(order);

      if (
        savedPricing.original_total_minor !==
          regularPricing.original_total_minor ||

        savedPricing.paypal_discount_minor !==
          regularPricing.paypal_discount_minor ||

        savedPricing.paypal_payable_minor !==
          regularPricing.paypal_payable_minor ||

        !order.stock_reserved_at
      ) {
        throw new Error(
          "Order pricing or stock reservation mismatch."
        );
      }

      console.log("REGULAR PAYPAL ORDER VERIFIED", {
        orderId: order.id,

        originalTotal:
          savedPricing.original_total_minor / 100,

        discount:
          savedPricing.paypal_discount_minor / 100,

        payable:
          savedPricing.paypal_payable_minor / 100
      });

      // 05. CHECK EXISTING PAYPAL PAYMENT

      if (order.paypal_order_id) {

        const details = await paypalLiveRequest(
          `/v2/checkout/orders/${encodeURIComponent(
            order.paypal_order_id
          )}`
        );

        const unit = verifyPayPalDetails(
          details,
          order,
          order.paypal_order_id
        );

        // VERIFY ACTUAL PAYPAL AMOUNT

        if (
          unit.amount?.currency_code !== "PHP" ||
          unit.amount?.value !== savedPricing.actual_amount
        ) {
          throw new Error(
            "PayPal payment amount mismatch. Reconciliation required."
          );
        }

        // REDIRECT EXISTING APPROVED PAYMENT

        if (
          ["APPROVED", "COMPLETED"].includes(
            details.status
          )
        ) {

          const query = new URLSearchParams({
            system_order_id: orderId,
            token: order.paypal_order_id
          });

          return res.redirect(
            303,
            `${returnOrigin}/api/paypal/success?${query}`
          );
        }

        // VALIDATE EXISTING ORDER STATUS

        if (
          !PAYPAL_PAYABLE_STATUSES.includes(
            order.status
          ) ||

          !PAYPAL_UNPAID_STATUSES.includes(
            order.payment_status
          ) ||

          order.paypal_capture_id
        ) {
          throw new Error("Order is not payable.");
        }

        if (
          !["CREATED", "PAYER_ACTION_REQUIRED"].includes(
            details.status
          )
        ) {
          throw new Error(
            "Existing payment requires reconciliation."
          );
        }

        // GET EXISTING PAYPAL APPROVAL URL

        const link = details.links?.find(
          x => ["approve", "payer-action"].includes(x.rel)
        );

        if (!link?.href) {
          throw new Error(
            "Existing payment needs review."
          );
        }

        const approval = new URL(safePayPalApproval(link.href));
        if (approval.searchParams.get("token") !== order.paypal_order_id) {
          throw new Error("PayPal approval reference mismatch.");
        }
        return res.redirect(303, approval.href);
      }

      // 06. CREATE NEW PAYPAL PAYMENT

      const data = await createPayPalOrder(
        orderId,
        req.paypalCustomerId,
        true
      );

      if (
        !data?.id ||
        data.actual_amount !== savedPricing.actual_amount
      ) {
        throw new Error(
          "Created PayPal payment amount mismatch."
        );
      }

      // 07. GET PAYPAL APPROVAL URL

      const link = data.links?.find(
        x => ["approve", "payer-action"].includes(x.rel)
      );

      if (!link?.href) {
        throw new Error(
          "PayPal approval URL missing."
        );
      }

      // 08. REDIRECT CUSTOMER TO PAYPAL

      return res.redirect(
        303,
        safePayPalApproval(link.href)
      );

    } catch (error) {

      console.error(
        "PAYPAL DIRECT CHECKOUT",
        error.code,
        error.message,
        error.details,
        error.hint
      );

      const query = new URLSearchParams({
        payment: "review",

        ...(orderId
          ? { order_id: orderId }
          : {})
      });

      let page;

      try {

        page = jcnPayPalPage("orders");

      } catch {

        return res.status(503).send(
          "Payment configuration unavailable."
        );
      }

      return res.redirect(
        303,
        `${page}?${query}`
      );
    }
  });


function safePayPalApproval(href) {
  const url = new URL(href);
  if (url.protocol !== "https:" || !["www.paypal.com", "paypal.com"].includes(url.hostname) || url.username || url.password) throw new Error("Invalid PayPal approval URL.");
  return url.href;
}

app.post("/api/paypal/create-order", requirePayPalCustomer, async (req, res) => {
  try {
    return res.json(await createPayPalOrder(req.body?.system_order_id, req.paypalCustomerId));
  } catch (error) {
    console.error("PAYPAL CREATE:", error.message);
    return res.status(400).json({ success: false, message: error.message });
  }
});

app.post("/api/paypal/create-redirect-order", requirePayPalCustomer, async (req, res) => {
  try {
    const data = await createPayPalOrder(req.body?.system_order_id, req.paypalCustomerId, true);
    const link = data.links?.find(x => x.rel === "payer-action" || x.rel === "approve");
    if (!link?.href) throw new Error("PayPal approval URL missing.");
    const atomic = jcnAtomicPayPal();
    return res.json({ success: true, paypal_order_id: data.id, approve_url: atomic ? atomic.approval(link.href) : link.href, actual_amount: data.actual_amount });
  } catch (error) {
    console.error("PAYPAL REDIRECT CREATE:", error.message);
    return res.status(400).json({ success: false, message: error.message });
  }
});

function paypalResult(order, capture, fullPayment) {
  return {
    success: fullPayment,
    payment_status: order.payment_status,
    status: order.status,
    order_number: order.order_number || order.id,
    amount: capture.amount.value,
    paypal_capture_id: capture.id,
    reconciliation_required: !fullPayment,
    message: fullPayment ? "Payment verified." : "Payment received but requires reconciliation. Do not pay again."
  };
}


/* =========================================================
   REGULAR PAYPAL CAPTURE AND PAYMENT VERIFICATION
========================================================= */

async function capturePayPalOrder(
  systemOrderId,
  paypalOrderId,
  customerId = null
) {

  const {
    verifyRegularPayPalPricing
  } = require("./backend/services/jcn-regular-paypal-pricing");

  const { createHash } = require("node:crypto");

  /* =====================================================
     01. PAYMENT CONFIGURATION
  ===================================================== */

  assertRegularPayPalReady();

  /* =====================================================
     02. VALIDATE PAYMENT REFERENCES
  ===================================================== */

  if (
    !customerId ||
    typeof systemOrderId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      systemOrderId
    ) ||
    typeof paypalOrderId !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(paypalOrderId)
  ) {
    throw new Error(
      "Invalid payment verification request."
    );
  }

  /* =====================================================
     03. GET SYSTEM ORDER
  ===================================================== */

  let order = await getPayPalSystemOrder(
    systemOrderId
  );

  ensurePayPalOrderOwner(
    order,
    customerId
  );

  assertRegularPayPalOrder(order);

  /* =====================================================
     04. VERIFY REGULAR PAYPAL PRICING
  ===================================================== */

  const pricing = verifyRegularPayPalPricing(
    order
  );

  const expected = pricing.actual_amount;

  if (
    order.payment_method !== "PayPal" ||
    order.paypal_order_id !== paypalOrderId ||
    order.paypal_environment !== "live" ||
    Number(order.paypal_amount_minor) !==
      pricing.paypal_payable_minor ||
    !order.stock_reserved_at ||
    !order.paypal_started_at
  ) {
    throw new Error(
      "Saved PayPal payment reference mismatch."
    );
  }

  const apiPath =
    `/v2/checkout/orders/${encodeURIComponent(
      paypalOrderId
    )}`;

  /* =====================================================
     05. GET PAYPAL ORDER DETAILS
  ===================================================== */

  let details = await paypalLiveRequest(
    apiPath
  );

  let unit = verifyPayPalDetails(
    details,
    order,
    paypalOrderId
  );

  /* =====================================================
     06. CAPTURE APPROVED PAYMENT
  ===================================================== */

  if (
    details.status === "APPROVED" &&
    !unit.payments?.captures?.length
  ) {

    if (
      !PAYPAL_PAYABLE_STATUSES.includes(order.status) ||

      !PAYPAL_UNPAID_STATUSES.includes(
        order.payment_status
      ) ||

      order.paypal_capture_id ||

      unit.amount?.currency_code !== "PHP" ||

      unit.amount?.value !== expected
    ) {
      throw new Error(
        "Payment requires review. No new capture attempted."
      );
    }

    /* ===================================================
       07. ATOMIC CAPTURE CLAIM
    =================================================== */

    const {
      data: claimed,
      error: claimError
    } = await supabase.rpc(

      "jcn_regular_paypal_attempt_v1",

      {
        p_order_id: order.id,

        p_customer_id: customerId,

        p_environment: "live",

        p_action: "claim",

        p_paypal_id: paypalOrderId
      }
    );

    if (claimError) {
      throw claimError;
    }

    if (
      !claimed?.id ||

      String(claimed.id) !== String(order.id) ||

      String(claimed.user_id) !== String(customerId) ||

      claimed.paypal_order_id !== paypalOrderId ||

      claimed.paypal_environment !== "live" ||

      Number(claimed.paypal_amount_minor) !== 100 ||

      !claimed.paypal_capture_started_at
    ) {
      throw new Error(
        "Payment capture claim could not be verified."
      );
    }

    verifyRegularPayPalPricing(claimed);

    order = claimed;

    /* ===================================================
       08. SEND CAPTURE REQUEST ONCE
    =================================================== */

    if (claimed.capture_claimed === true) {

      const requestId = createHash("sha256")
        .update(
          `jcn-regular-paypal-capture-v1:${paypalOrderId}`
        )
        .digest("hex")
        .slice(0, 38);

      try {

        await paypalLiveRequest(
          `${apiPath}/capture`,
          {
            method: "POST",

            body: {},

            requestId
          }
        );

      } catch (error) {

        console.warn(
          "REGULAR PAYPAL CAPTURE RESPONSE UNCERTAIN"
        );
      }
    }

    /* ===================================================
       09. RECHECK PAYPAL PAYMENT STATUS
    =================================================== */

    details = await paypalLiveRequest(
      apiPath
    );

    unit = verifyPayPalDetails(
      details,
      order,
      paypalOrderId
    );
  }

  /* =====================================================
     10. VERIFY COMPLETED PAYMENT
  ===================================================== */

  const captures =
    unit.payments?.captures || [];

  const capture =
    captures.length === 1
      ? captures[0]
      : null;

  if (
    details.status !== "COMPLETED" ||

    capture?.status !== "COMPLETED" ||

    !/^[A-Za-z0-9_-]{1,64}$/.test(
      capture?.id || ""
    ) ||

    capture.amount?.currency_code !== "PHP" ||

    capture.amount?.value !== expected ||

    unit.payments?.refunds?.length
  ) {
    throw new Error(
      "Payment is not verified as completed. " +
      "Do not pay again until checked."
    );
  }

  /* =====================================================
     11. VERIFY EXISTING CAPTURE RECORD
  ===================================================== */

  // Refresh saved order in case another request
  // has already completed payment verification.

  order = await getPayPalSystemOrder(
    systemOrderId
  );

  ensurePayPalOrderOwner(
    order,
    customerId
  );

  const currentPricing =
    verifyRegularPayPalPricing(order);

  if (
    currentPricing.original_total_minor !==
      pricing.original_total_minor ||

    currentPricing.paypal_discount_minor !==
      pricing.paypal_discount_minor ||

    currentPricing.paypal_payable_minor !==
      pricing.paypal_payable_minor ||

    order.paypal_order_id !== paypalOrderId ||

    order.paypal_environment !== "live" ||

    Number(order.paypal_amount_minor) !== 100
  ) {
    throw new Error(
      "Saved payment information has changed."
    );
  }

  if (
    order.paypal_capture_id &&
    order.paypal_capture_id !== capture.id
  ) {
    throw new Error(
      "Stored capture mismatch. " +
      "Manual reconciliation required."
    );
  }

  if (
    !order.paypal_capture_started_at ||

    ["cancelled", "canceled"].includes(
      String(order.status || "").toLowerCase()
    )
  ) {
    throw new Error(
      "Payment requires manual reconciliation."
    );
  }

  /* =====================================================
     12. ATOMIC PAYMENT SETTLEMENT
  ===================================================== */

  const {
    data: settled,
    error: settleError
  } = await supabase.rpc(

    "jcn_regular_paypal_settle_capture_v1",

    {
      p_order_id: order.id,

      p_actor_id: customerId,

      p_as_admin: false,

      p_environment: "live",

      p_paypal_id: paypalOrderId,

      p_capture_id: capture.id,

      p_amount_minor:
        pricing.paypal_payable_minor,

      p_currency: "PHP"
    }
  );

  if (settleError) {

    console.error(
      "REGULAR PAYPAL SETTLEMENT ERROR",
      settleError.code
    );

    throw new Error(
      "Payment received but database verification " +
      "requires review. Do not pay again."
    );
  }

  /* =====================================================
     13. VERIFY SAVED PAYMENT RESULT
  ===================================================== */

  if (
    !settled?.id ||

    String(settled.id) !== String(order.id) ||

    String(settled.user_id) !== String(customerId) ||

    settled.payment_status !== "Paid" ||

    settled.paypal_capture_id !== capture.id ||

    settled.paypal_order_id !== paypalOrderId ||

    settled.paypal_environment !== "live" ||

    Number(settled.paypal_amount_minor) !== 100 ||

    !settled.paypal_verified_at ||

    ["cancelled", "canceled"].includes(
      String(settled.status || "").toLowerCase()
    )
  ) {
    throw new Error(
      "Saved payment result requires reconciliation."
    );
  }

  /* =====================================================
     14. VERIFY FINAL ORDER PRICING
  ===================================================== */

  const finalPricing =
    verifyRegularPayPalPricing(settled);

  if (
    finalPricing.original_total_minor !==
      pricing.original_total_minor ||

    finalPricing.paypal_discount_minor !==
      pricing.paypal_discount_minor ||

    finalPricing.paypal_payable_minor !==
      pricing.paypal_payable_minor
  ) {
    throw new Error(
      "Final order pricing mismatch."
    );
  }

  /* =====================================================
     15. PAYMENT VERIFICATION SUCCESS
  ===================================================== */

  console.log(
    "REGULAR PAYPAL PAYMENT VERIFIED",
    {
      orderId: settled.id,

      orderNumber: settled.order_number,

      originalTotal:
        finalPricing.original_total_minor / 100,

      discount:
        finalPricing.paypal_discount_minor / 100,

      actualPaid:
        finalPricing.paypal_payable_minor / 100,

      paymentStatus:
        settled.payment_status,

      orderStatus:
        settled.status
    }
  );

  return {

    success: true,

    order_id: settled.id,

    order_number:
      settled.order_number || settled.id,

    payment_status:
      settled.payment_status,

    status:
      settled.status,

    amount:
      finalPricing.actual_amount,

    original_amount:
      finalPricing.original_total_minor / 100,

    discount_amount:
      finalPricing.paypal_discount_minor / 100,

    paid_amount:
      finalPricing.paypal_payable_minor / 100,

    outstanding_balance: 0,

    paypal_capture_id:
      capture.id,

    reconciliation_required: false,

    message:
      "Payment verified successfully."
  };
}


/* =========================================================
   REGULAR PAYPAL CAPTURE API
========================================================= */

app.post(
  "/api/paypal/capture-order",

  requirePayPalCustomer,

  async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

      /* =================================================
         01. GET PAYMENT REFERENCES
      ================================================= */

      const systemOrderId =
        req.body?.system_order_id;

      const paypalOrderId =
        req.body?.paypal_order_id ||
        req.body?.orderID ||
        req.body?.orderId ||
        req.body?.token;

      /* =================================================
         02. VALIDATE PAYMENT REFERENCES
      ================================================= */

      if (
        !systemOrderId ||
        !paypalOrderId
      ) {

        return res.status(400).json({

          success: false,

          message:
            "Missing payment reference."
        });
      }

      /* =================================================
         03. VERIFY FEATURE AVAILABILITY
      ================================================= */

      if (
        process.env.JCN_REGULAR_PAYPAL_ENABLED !==
        "true"
      ) {

        return res.status(503).json({

          success: false,

          message:
            "Regular PayPal is currently unavailable."
        });
      }

      /* =================================================
         04. CAPTURE AND VERIFY PAYMENT
      ================================================= */

      const result = await capturePayPalOrder(

        systemOrderId,

        paypalOrderId,

        req.paypalCustomerId
      );

      /* =================================================
         05. RETURN PAYMENT RESULT
      ================================================= */

      return res.status(

        result.success ? 200 : 409

      ).json(result);

    } catch (error) {

      /* =================================================
         06. HANDLE PAYMENT ERRORS
      ================================================= */

      console.error(
        "REGULAR PAYPAL CAPTURE ERROR",
        error.code,
        error.message
      );

      return res.status(409).json({

        success: false,

        reconciliation_required: true,

        message:
          "Payment could not be confirmed. " +
          "Check My Orders before paying again."
      });
    }
  }
);



/* =========================================================
   REGULAR PAYPAL SUCCESS RETURN
========================================================= */

app.get("/api/paypal/success", async (req, res) => {

  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");

  const {
    token,
    system_order_id
  } = req.query;

  let page;

  try {

    page = jcnPayPalPage("orders");

  } catch (error) {

    console.error(
      "PAYPAL RETURN CONFIGURATION ERROR",
      error.message
    );

    return res.status(503).send(
      "Payment configuration unavailable."
    );
  }

  try {

    /* ===================================================
       01. VALIDATE PAYMENT REFERENCES
    =================================================== */

    if (
      typeof token !== "string" ||

      !/^[A-Za-z0-9_-]{1,64}$/.test(token) ||

      typeof system_order_id !== "string" ||

      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        system_order_id
      )
    ) {
      throw new Error(
        "Invalid or missing payment reference."
      );
    }

    /* ===================================================
       02. VERIFY PAYMENT CONFIGURATION
    =================================================== */

    assertRegularPayPalReady();

    /* ===================================================
       03. PREPARE PAYMENT RETURN
    =================================================== */

    // Do not capture payment from a public GET request.
    // My Orders will verify the authenticated customer
    // before calling the payment capture API.

    const query = new URLSearchParams({

      regular_paypal: "returned",

      order_id: system_order_id,

      paypal_order_id: token
    });

    /* ===================================================
       04. REDIRECT TO CUSTOMER ORDERS
    =================================================== */

    return res.redirect(
      303,
      `${page}?${query.toString()}`
    );

  } catch (error) {

    /* ===================================================
       05. HANDLE PAYMENT RETURN ERROR
    =================================================== */

    console.error(
      "REGULAR PAYPAL RETURN ERROR",
      error.message
    );

    const query = new URLSearchParams({

      payment: "review"
    });

    if (
      typeof system_order_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        system_order_id
      )
    ) {

      query.set(
        "order_id",
        system_order_id
      );
    }

    return res.redirect(
      303,
      `${page}?${query.toString()}`
    );
  }
});



// Server-controlled availability for the authenticated, allowlisted test account.
app.get("/api/paypal/capstone/capabilities", requirePayPalCustomer, (req, res) => {
    res.set("Cache-Control", "no-store");
    const { capstonePayPalCustomerAllowed } = require("./backend/services/jcn-legacy-paypal-pause");
    const enabled = jcnCapstoneLocalRequest(req) && capstonePayPalCustomerAllowed(req.paypalCustomerId);
    return res.json({ success: true, enabled, test_mode: true, amount: 1 });
});

// The original capstone service verifies a separate real PHP 1 receipt.
// This route never creates an order, reserves stock or settles a commercial balance.
app.post("/api/paypal/capstone/checkout",
    express.urlencoded({ extended: false, limit: "2mb" }),
    (req, res, next) => {
        res.set("Cache-Control", "no-store");
        if (!jcnCapstoneLocalRequest(req)) return res.status(403).send("Invalid capstone checkout origin.");
        if (typeof req.body?.customer_token !== "string" || !req.body.customer_token) return res.status(401).send("Please sign in again.");
        req.headers.authorization = `Bearer ${req.body.customer_token}`;
        return next();
    }, requirePayPalCustomer, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const { capstonePayPalOrigin, capstonePayPalCustomerAllowed } = require("./backend/services/jcn-legacy-paypal-pause");
            const origin = capstonePayPalOrigin();
            if (!jcnCapstoneLocalRequest(req) || !capstonePayPalCustomerAllowed(req.paypalCustomerId)) return res.status(403).send("Test account is not authorized.");
            const input = JSON.parse(req.body.payload || "{}");
            if (!input || typeof input !== "object" || Array.isArray(input) ||
                Object.keys(input).sort().join("|") !== "customer_phone|items|request_id|shipping_address|total_amount" ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.request_id || "") ||
                !Array.isArray(input.items) || !input.items.length || input.items.length > 200 || input.items.some(isCustomized) ||
                !/^09[0-9]{9}$/.test(String(input.customer_phone || "").trim()) ||
                typeof input.shipping_address !== "string" || !input.shipping_address.trim()) throw new Error("Invalid test checkout.");
            const verified = await calculateVerifiedOrder({ customerId: req.customer.id, items: input.items });
            if (Number(input.total_amount) !== verified.total_amount || input.shipping_address.trim() !== verified.shipping.address || verified.total_amount < 1) throw new Error("Order quote changed.");
            const approvalUrl = await getJcnCapstonePayment().create({ customerId: req.paypalCustomerId,
                requestId: input.request_id, verified, origin, customer: req.customer, customerPhone: input.customer_phone });
            return res.redirect(303, approvalUrl);
        } catch (error) {
            console.error("CAPSTONE CHECKOUT:", error.message);
            return res.status(409).send("Test checkout requires review. Check PayPal activity and My Orders before paying again.");
        }
    });

app.post(
    "/api/paypal/capstone/capture",
    requirePayPalCustomer,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            if (!jcnCapstoneLocalRequest(req)) {
                return res.status(403).json({
                    success: false
                });
            }

            const result =
                await getJcnCapstonePayment().capture({

                    customerId: req.paypalCustomerId,

                    requestId: req.body?.request_id,

                    paypalOrderId:
                        req.body?.paypal_order_id
                });

            return res.json(result);

        } catch {

            return res.status(409).json({

                success: false,

                message:
                    "Test payment requires review. Do not pay again."
            });
        }
    }
);


app.get(
    "/api/paypal/capstone/return",
    (req, res) => {

        res.set("Cache-Control", "no-store");

        if (
            !jcnCapstoneLocalRequest(req) ||
            process.env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "true"
        ) {
            return res.sendStatus(403);
        }

        const requestId = req.query.request_id;
        const token = req.query.token;

        if (
            typeof requestId !== "string" ||
            typeof token !== "string" ||
            !/^[0-9a-f-]{36}$/i.test(requestId) ||
            !/^[A-Za-z0-9_-]{1,64}$/.test(token)
        ) {
            return res.status(400).send(
                "Invalid test payment reference."
            );
        }

        let frontendOrigin;

        try {

            frontendOrigin =
                getJcnCapstonePayment()
                    .getReturnOrigin({

                        requestId,

                        paypalOrderId: token
                    });

        } catch {

            return res.status(409).send(

                "Payment return requires review. " +

                "Do not submit another payment."
            );
        }

        const query = new URLSearchParams({

            capstone_payment: "verify",

            capstone_request_id: requestId,

            capstone_token: token
        });

        return res.redirect(
            303,
            frontendOrigin + "/customer/html/customer-orders.html?" +
            query.toString()
        );
    }
);


app.get(
    "/api/paypal/capstone/orders",

    requirePayPalCustomer,

    (req, res) => {

        res.set("Cache-Control", "no-store");

        if (
            !jcnCapstoneLocalRequest(req) ||
            process.env.JCN_PAYPAL_CAPSTONE_TEST_MODE
                !== "true"
        ) {

            return res.json({

                success: true,

                orders: []
            });
        }

        try {

            const orders =
                getJcnCapstonePayment()
                    .listVerifiedOrders(
                        req.paypalCustomerId
                    );

            return res.json({

                success: true,

                orders
            });

        } catch {

            return res.status(403).json({

                success: false,

                message:
                    "Test order history unavailable."
            });
        }
    }
);





function jcnCashierOrderType(value) {

    let items = [];

    if (Array.isArray(value)) {

        items = value;

    } else if (typeof value === "string") {

        try {

            const parsed = JSON.parse(value);

            if (Array.isArray(parsed)) {
                items = parsed;
            }

        } catch {}
    }

    items = items.filter(
        item => item && typeof item === "object"
    );

    if (!items.length) {

        return "Unknown";
    }

    const customized = items.filter(item =>

        item.is_customized === true ||

        item.source === "studio-v2" ||

        Boolean(item.approved_design_id) ||

        Boolean(item.custom_design_request_id)

    ).length;

    if (customized === 0) {
        return "Regular";
    }

    return customized === items.length
        ? "Customized"
        : "Mixed";
}


function jcnCashierCapstoneEnabled(req) {

    return (

        process.env.NODE_ENV === "development" &&

        process.env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "true" &&

        !process.env.VERCEL &&

        !process.env.VERCEL_ENV &&

        !process.env.VERCEL_TARGET_ENV &&

        jcnCapstoneLocalRequest(req)
    );
}


// ========================================================
// LOAD VERIFIED TEST ORDERS
// ========================================================

async function jcnCashierTestRows() {

    const rows =
        getJcnCapstonePayment()
            .listCashierOrders();

    if (!rows.length) {

        return [];
    }

    const customerIds = [

        ...new Set(
            rows.map(row => row.user_id)
        )
    ];

    const { data, error } = await supabase

        .from("customer_users")

        .select(
            "id,full_name,username,email,status"
        )

        .in("id", customerIds);

    if (error) {

        throw error;
    }

    const customers = new Map(

        (data || []).map(customer => [

            String(customer.id),

            customer
        ])
    );

    return rows.map(row => {

        const customer = customers.get(
            String(row.user_id)
        );

        const items =
            Array.isArray(row.test_items)
                ? row.test_items
                : [];

        return {

            id: row.id,

            order_number:
                row.order_number,

            is_capstone_test:
                true,

            order_type:
                jcnCashierOrderType(items),

            customer_name:

                row.customer_name ||

                customer?.full_name ||

                customer?.username ||

                "Customer information unavailable",

            customer_email:

                row.customer_email ||

                customer?.email ||

                "",

            customer_phone:

                row.customer_phone || null,

            shipping_address:

                row.shipping_address || null,

            created_at:
                row.created_at,

            total_amount:
                row.total_amount,

            amount_due:
                null,

            test_amount_paid:
                row.test_amount_paid,

            payment_method:
                "PayPal",

            payment_status:
                "Paid (Test)",

            status:
                row.status,

            revision:
                row.cashier_verified_at ? 1 : 0,

            verified_at:
                row.cashier_verified_at,

            verified_by:
                row.cashier_verified_name,

            items: items.map(item => ({

                title:
                    item.title || "Product",

                size:
                    item.size,

                color:
                    item.color,

                quantity:
                    item.quantity,

                unit_price:
                    item.price
            })),

            payments: [{

                created_at:
                    row.verified_at,

                reference:
                    "Verified PayPal test receipt",

                amount:
                    row.test_amount_paid,

                status:
                    "Paid (Test)"
            }],

            actions: {

                can_verify_order:
                    !row.cashier_verified_at,

                can_verify_payment:
                    false,

                can_release:
                    false,

                can_print_waybill:
                    false,

                release_reason:
                    "Test order only. No actual fulfillment.",

                waybill_reason:
                    "Test orders cannot generate a real waybill."
            }
        };
    });
}


// ========================================================
// SINGLE CASHIER ORDERS TABLE
// ========================================================

app.get(

    "/api/cashier/unified-orders",

    verifyStaffToken,

    allowRoles("cashier", "admin"),

    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const page =
                Number(req.query.page || 1);

            const limit =
                Number(req.query.limit || 10);

            if (

                !Number.isSafeInteger(page) ||

                page < 1 ||

                !Number.isSafeInteger(limit) ||

                limit < 1 ||

                limit > 100

            ) {

                return res.status(400).json({

                    success: false,

                    message: "Invalid pagination."
                });
            }

            const from = (page - 1) * limit;

            if (!Number.isSafeInteger(from)) {

                return res.status(400).json({

                    success: false,

                    message: "Invalid page number."
                });
            }

            const search = String(
                req.query.search || ""
            ).trim().slice(0, 120);

            const requestedStatus = String(
                req.query.payment_status || ""
            ).trim().toLowerCase();

            const statuses = {

                paid: "Paid",

                "partially paid": "Partially Paid",

                pending: "Pending",

                unpaid: "Unpaid"
            };

            const paymentStatus =
                Object.prototype.hasOwnProperty.call(
                    statuses,
                    requestedStatus
                )
                    ? statuses[requestedStatus]
                    : null;

            if (requestedStatus && !paymentStatus) {

                return res.status(400).json({

                    success: false,

                    message: "Invalid payment status."
                });
            }


            // LOAD TEST ORDERS ONLY DURING LOCAL TEST MODE.

            let testRows = [];

            if (jcnCashierCapstoneEnabled(req)) {

                testRows =
                    await jcnCashierTestRows();
            }

            testRows = testRows.filter(order => {

                if (
                    paymentStatus &&
                    paymentStatus !== "Paid"
                ) {

                    return false;
                }

                return (

                    !search ||

                    String(order.customer_name || "")
                        .toLowerCase()
                        .includes(search.toLowerCase())
                );
            });


            // PLACE TEST RECEIPTS FIRST DURING LOCAL TESTING.

            const pageTests = testRows.slice(

                from,

                from + limit
            );

            const realFrom = Math.max(

                0,

                from - testRows.length
            );

            const realLimit = Math.max(

                0,

                limit - pageTests.length
            );


            // LOAD ACTUAL REGULAR AND CUSTOMIZED ORDERS.

            function buildQuery(head = false) {

                let query = supabase

                    .from("orders")

                    .select(

                        "*",

                        {

                            count: "exact",

                            head
                        }
                    );

                if (paymentStatus) {

                    query = query.eq(

                        "payment_status",

                        paymentStatus
                    );
                }

                if (search) {

                    const escaped = search.replace(

                        /[\\%_]/g,

                        character =>
                            "\\" + character
                    );

                    query = query.ilike(

                        "customer_name",

                        "%" + escaped + "%"
                    );
                }

                return query;
            }


            // Get the actual total without loading
            // unnecessary order rows.

            const countResult =
                await buildQuery(true);

            if (countResult.error) {

                throw countResult.error;
            }

            const realCount =
                countResult.count || 0;

            let realRows = [];

            if (
                realLimit > 0 &&
                realFrom < realCount
            ) {

                const result =
                    await buildQuery(false)

                        .order("created_at", {

                            ascending: false
                        })

                        .order("id", {

                            ascending: false
                        })

                        .range(

                            realFrom,

                            realFrom + realLimit - 1
                        );

                if (result.error) {

                    throw result.error;
                }

                realRows =
                    result.data || [];
            }


            // NORMALIZE ORDER TYPE AND PAYMENT SUMMARY.

            const bulkRows = await readCashierBulkOrders(req.staff.id, realRows);
            const orders = realRows.map(order => {
                const bulk = cashierBulkLedger.project(order, bulkRows);

                const payment = String(

                    order.payment_status || ""

                ).toLowerCase().trim();

                const status = String(

                    order.status || ""

                ).toLowerCase().trim();

                const total =
                    Number(order.total_amount);

                let amountDue = null;

                if (

                    payment === "paid" ||

                    ["cancelled", "canceled"]
                        .includes(status)

                ) {

                    amountDue = 0;

                } else if (

                    ["unpaid", "pending"]
                        .includes(payment) &&

                    order.total_amount != null &&

                    Number.isFinite(total) &&

                    total >= 0

                ) {

                    amountDue = total;
                }

                return {

                    id:
                        order.id,

                    order_number:

                        order.order_number ||

                        String(order.id),

                    order_type:

                        jcnCashierOrderType(
                            order.inventory_items
                        ),

                    is_capstone_test:
                        false,

                    customer_name:
                        order.customer_name,

                    customer_email:
                        order.customer_email,

                    total_amount:
                        order.total_amount,

                    regular_paypal: regularPayPalSummary(order),
                    bulk_payment: bulk,
                    amount_due: bulk ? (bulk.valid ? bulk.provider_remaining_amount : null) :
                        regularPayPalSummary(order) ? regularPayPalSummary(order).outstanding_balance : amountDue,

                    payment_method:
                        order.payment_method,

                    payment_status:
                        order.payment_status,

                    status:
                        order.status,

                    created_at:
                        order.created_at
                };
            });

            const total =
                realCount + testRows.length;

            return res.json({

                success: true,

                orders: [

                    ...pageTests,

                    ...orders
                ],

                total,

                page,

                limit,

                totalPages:
                    Math.ceil(total / limit)
            });

        } catch (error) {

            console.error(

                "UNIFIED CASHIER ORDERS:",

                error.code || error.message
            );

            return res.status(500).json({

                success: false,

                message:
                    "Unable to load cashier orders."
            });
        }
    }
);


// ========================================================
// REVIEW A VERIFIED TEST ORDER
// ========================================================

app.get(

    "/api/cashier/capstone/order/:id",

    verifyStaffToken,

    allowRoles("cashier", "admin"),

    async (req, res) => {

        res.set("Cache-Control", "no-store");

        if (!jcnCashierCapstoneEnabled(req)) {

            return res.sendStatus(403);
        }

        try {

            const rows =
                await jcnCashierTestRows();

            const order = rows.find(

                row => row.id === req.params.id
            );

            if (!order) {

                return res.status(404).json({

                    success: false,

                    message:
                        "Test order not found."
                });
            }

            return res.json({

                success: true,

                order
            });

        } catch {

            return res.status(500).json({

                success: false,

                message:
                    "Unable to load test order."
            });
        }
    }
);


// ========================================================
// CASHIER VERIFY NOW
// ========================================================

app.post(

    "/api/cashier/capstone/verify",

    verifyStaffToken,

    allowRoles("cashier", "admin"),

    async (req, res) => {

        res.set("Cache-Control", "no-store");

        if (!jcnCashierCapstoneEnabled(req)) {

            return res.sendStatus(403);
        }

        try {

            const orderId =
                req.body?.order_id;

            const key = String(

                req.get("Idempotency-Key") || ""

            ).trim();

            if (

                typeof orderId !== "string" ||

                !/^capstone:[0-9a-f-]{36}$/i
                    .test(orderId) ||

                req.body?.revision !== 0 ||

                !/^[A-Za-z0-9_-]{16,128}$/
                    .test(key)

            ) {

                return res.status(400).json({

                    success: false,

                    message:
                        "Invalid order or revision."
                });
            }

            const payment =
                getJcnCapstonePayment();

            const verified =
                payment.verifyCashierOrder({

                    orderId,

                    staffId:
                        String(req.staff.id),

                    staffName:

                        req.staff.full_name ||

                        req.staff.username ||

                        "Cashier"
                });

            if (

                !verified ||

                !verified.cashier_verified_at ||

                verified.status !== "Processing"

            ) {

                throw new Error(
                    "Verification not confirmed."
                );
            }


            // ====================================================
            // AUTOMATIC CUSTOMER EMAIL
            // ====================================================

            let emailStatus = "disabled";

            if (

                process.env
                    .JCN_CAPSTONE_VERIFICATION_EMAIL_ENABLED
                    === "true"

            ) {

                try {

                    assertEmailDelivery(process.env);

                    const { data: customer, error } =
                        await supabase

                            .from("customer_users")

                            .select("id,email,status")

                            .eq(
                                "id",
                                verified.user_id
                            )

                            .maybeSingle();

                    if (error) {

                        throw error;
                    }

                    if (

                        !customer ||

                        String(customer.id) !==
                            String(verified.user_id) ||

                        String(customer.status)
                            .toLowerCase() !== "active" ||

                        !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
                            .test(customer.email || "")

                    ) {

                        throw new Error(
                            "Customer email unavailable."
                        );
                    }

                    emailStatus =
                        await payment
                            .deliverCashierVerificationEmail({

                                orderId,

                                send: async order => {

                                    const message = require(
                                        "./backend/services/jcn-capstone-verification-email"
                                    ).buildVerificationEmail({

                                        customer,

                                        order,

                                        sender:
                                            process.env.EMAIL_USER
                                    });

                                    const delivery =
                                        await transporter.sendMail(
                                            message
                                        );

                                    if (

                                        !delivery?.accepted?.length ||

                                        delivery.rejected?.length

                                    ) {

                                        throw new Error(

                                            "Email delivery not confirmed."
                                        );
                                    }
                                }
                            });

                } catch (error) {

                    emailStatus =
                        "review_required";

                    console.warn(

                        "CAPSTONE VERIFICATION EMAIL:",

                        error.code || "DELIVERY_REVIEW"
                    );
                }
            }


            // Return the updated order for the existing modal.

            const rows =
                await jcnCashierTestRows();

            const order = rows.find(

                row => row.id === orderId
            );

            if (!order) {

                throw new Error(
                    "Refresh order to confirm verification."
                );
            }

            let message =
                "Order verified successfully. ";

            if (emailStatus === "sent") {

                message +=
                    "Customer email accepted for delivery.";

            } else if (emailStatus === "disabled") {

                message +=
                    "Test email delivery is disabled.";

            } else {

                message +=
                    "Email delivery requires review.";
            }

            return res.json({

                success: true,

                order,

                email_status:
                    emailStatus,

                message
            });

        } catch (error) {

            console.error(

                "CAPSTONE CASHIER VERIFY:",

                error.code || error.message
            );

            return res.status(409).json({

                success: false,

                message:

                    "Unable to confirm the action. " +

                    "Refresh the order before retrying."
            });
        }
    }
);



/* JCN LOCAL CAPSTONE INVENTORY INTEGRATION */

app.get(

    "/api/inventory/capstone/orders",

    verifyStaffToken,

    allowRoles("inventory_staff", "admin"),

    async (req, res) => {

        res.set("Cache-Control", "no-store");

        if (!jcnCashierCapstoneEnabled(req)) {

            return res.json({

                success: true,

                orders: []
            });
        }

        try {

            const payment =
                getJcnCapstonePayment();

            const store = require(
                "./backend/services/jcn-capstone-preparation"
            ).createPreparationStore();

            const verified =
                payment.listCashierOrders()
                    .filter(order =>

                        order.cashier_verified_at &&

                        order.status === "Processing"
                    );

            const customerRows =
                await jcnCashierTestRows();

            const details = new Map(

                customerRows.map(row => [

                    row.id,

                    row
                ])
            );

            const orders = verified.map(order => {

                const detail = details.get(order.id);

                return {

                    id: order.id,

                    order_number:
                        order.order_number,

                    is_capstone_test: true,

                    created_at:
                        order.created_at,

                    customer_name:
                        detail?.customer_name || "Customer",

                    customer_email:
                        detail?.customer_email || null,

                    customer_phone:
                        detail?.customer_phone || null,

                    shipping_address:
                        detail?.shipping_address || null,

                    total_amount:
                        order.total_amount,

                    payment_method: "PayPal",

                    payment_status: "Paid (Test)",

                    status: "Processing",

                    cashier_verified_at:
                        order.cashier_verified_at,

                    cashier_verified_name:
                        order.cashier_verified_name,

                    inventory_items:

                        Array.isArray(order.test_items)

                            ? order.test_items

                            : [],

                    tracking_number: null,

                    ...store.status(order)
                };
            });

            return res.json({

                success: true,

                orders
            });

        } catch (error) {

            console.warn(

                "CAPSTONE INVENTORY LIST:",

                error.code || error.message
            );

            return res.status(409).json({

                success: false,

                message:
                    "Unable to load test preparation records."
            });
        }
    }
);


app.patch(

    "/api/inventory/capstone/orders/:id/preparation",

    verifyStaffToken,

    allowRoles("inventory_staff", "admin"),

    (req, res) => {

        res.set("Cache-Control", "no-store");

        if (!jcnCashierCapstoneEnabled(req)) {

            return res.status(403).json({

                success: false,

                message: "Test preparation disabled."
            });
        }

        try {

            const order = getJcnCapstonePayment()

                .listCashierOrders()

                .find(item =>
                    item.id === req.params.id
                );

            if (!order) {

                return res.status(404).json({

                    success: false,

                    message: "Test order not found."
                });
            }

            const store = require(
                "./backend/services/jcn-capstone-preparation"
            ).createPreparationStore();

            const result = store.apply({

                order,

                action: req.body?.action,

                revision: req.body?.revision,

                checked: req.body?.checked,

                staffId: String(req.staff.id),

                staffName:

                    req.staff.full_name ||

                    req.staff.username ||

                    "Inventory Staff"
            });

            return res.json({

                success: true,

                preparation: result,

                message:
                    "Test preparation saved."
            });

        } catch (error) {

            return res.status(409).json({

                success: false,

                message:
                    "Preparation unavailable. Check saved items and refresh."
            });
        }
    }
);


require(
  "./backend/services/jcn-studio-v2-paypal-routes"
).mountStudioPayPalRoutes({
  app,
  supabase,
  env: process.env,
  authenticate: requirePayPalCustomer,
  provider: paypalLiveRequest,
  getOrder: getPayPalSystemOrder
});

/* =========================================================
   JCN PERSISTENT CAPSTONE PAYPAL ROUTES

   Authenticated demonstration customers only.
   Actual payment: PHP 1.00.
   Commercial orders and inventory remain isolated.
========================================================= */

require(
    "./backend/services/jcn-capstone-demo-routes"
).mountCapstoneDemoRoutes({

    app,

    supabase,

    env: process.env,

    authenticate: requirePayPalCustomer,

    provider: paypalLiveRequest

});

/* JCN CAPSTONE PERSISTENT ORDER HISTORY — authenticated, read-only */
require(
    "./backend/services/jcn-capstone-demo-history"
).mountCapstoneDemoHistory({
    app,
    supabase,
    env: process.env,
    authenticate: requirePayPalCustomer
});


/* =========================================================
   REGULAR PAYPAL CANCEL RETURN
========================================================= */

app.get("/api/paypal/cancel", (req, res) => {

  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");

  const systemOrderId = req.query?.system_order_id;

  let page;

  /* =====================================================
     01. GET CUSTOMER ORDERS PAGE
  ===================================================== */

  try {

    page = jcnPayPalPage("orders");

  } catch (error) {

    console.error(
      "PAYPAL CANCEL CONFIGURATION ERROR",
      error.message
    );

    return res.status(503).send(
      "Payment configuration unavailable."
    );
  }

  /* =====================================================
     02. VALIDATE ORDER REFERENCE
  ===================================================== */

  const validOrderId =
    typeof systemOrderId === "string" &&

    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      systemOrderId
    );

  if (!validOrderId) {

    return res.redirect(
      303,
      `${page}?payment=review`
    );
  }

  /* =====================================================
     03. PRESERVE EXISTING ORDER AND PAYMENT ATTEMPT
  ===================================================== */

  // Leaving PayPal does not confirm payment failure.
  // Do not cancel the database order automatically.
  // Do not restore reserved inventory automatically.
  // Do not create another payment attempt.

  console.log(
    "REGULAR PAYPAL CHECKOUT EXITED",
    {
      orderId: systemOrderId
    }
  );

  /* =====================================================
     04. PREPARE CUSTOMER RETURN
  ===================================================== */

  const query = new URLSearchParams({

    regular_paypal: "cancelled",

    order_id: systemOrderId
  });

  /* =====================================================
     05. REDIRECT TO MY ORDERS
  ===================================================== */

  return res.redirect(
    303,
    `${page}?${query.toString()}`
  );
});



/* ============================================
   JCN APPAREL - CUSTOMER AI CHATBOT
   AUTOMATIC CUSTOMER SUPPORT
============================================ */

// JCN SMART SUPPORT SETTINGS MOUNT - BEGIN
// The API flag is independent of the database
// master enabled setting.
if (process.env.JCN_SMART_SUPPORT_API_ENABLED === "true") {
  app.use(
    require("./backend/routes/jcn-smart-support-settings")
      .createSettingsRouter({
        express,
        supabase,
        verifyStaffToken,
        enabled: true
      })
  );
}
// JCN SMART SUPPORT SETTINGS MOUNT - END

// JCN SMART SUPPORT API MOUNT - BEGIN
// Disabled unless explicitly enabled by server configuration.
// No automatic scheduler or AI provider is started here.
if (process.env.JCN_SMART_SUPPORT_API_ENABLED === "true") {
  require("./backend/services/jcn-support-integration")
    .mountSmartSupport({
      app,
      express,
      supabase,
      verifyCustomerToken,
      verifyStaffToken,
      enabled: true
    });
}
// JCN SMART SUPPORT API MOUNT - END

// JCN SHARED CHATBOT ENGINE - BEGIN
async function jcnLegacyChatbotHandler(req, res) {
  try {
    const message = String(req.body?.message || "")
      .trim()
      .toLowerCase();

    if (!message) {
      return res.status(400).json({
        success: false,
        message: "Please enter your question."
      });
    }

    if (message.length > 600) {
      return res.status(400).json({
        success: false,
        message: "Maximum 600 characters per message."
      });
    }

    res.set("Cache-Control","no-store");

    const engine=require(
      "./backend/services/jcn-chatbot-recommendations"
    );

    const inventory=require(
      "./backend/services/jcn-variant-inventory"
    );

    // JCN SUPPORT LOCAL PRICE HELP - BEGIN
    // JCN SUPPORT INQUIRY CONTEXT - BEGIN
    // Keep local-only modules unloaded when the feature is disabled.
    if (typeof process !== "undefined" && process.env?.JCN_SMART_SUPPORT_MAIN_LOCAL_PRICE_ENABLED === "true") {
      const inquiryReply = await require("./backend/services/jcn-support-inquiry-context").getInquiryReply({message, history: req.body?.history, supabase, price: engine.price, env: process.env});
      if (inquiryReply) return res.json(inquiryReply);
      const localPriceReply = await require("./backend/services/jcn-support-price-help").getPriceReply({message, supabase, price: engine.price, env: process.env});
      if (localPriceReply) return res.json(localPriceReply);
    }
    // JCN SUPPORT INQUIRY CONTEXT - END
    // JCN SUPPORT LOCAL PRICE HELP - END

    const intent=engine.parseIntent(message);

    const productionCatalogTools = inventory.productionCatalogToolsEnabled(process.env);

    if(intent && (productionCatalogTools || inventory.stagingEnabled(process.env))){

      const {data,error}=await supabase
        .from("products")
        .select(
          "id,title,category,price,sizes,colors,"+
          "quantity,sale_percent,sale_end"
        )
        .order("id")
        .limit(200);

      if(error){
        return res.status(503).json({
          success:false,
          message:"The current product catalog is unavailable."
        });
      }

      const products=await inventory.enrichCatalog(
        data||[],supabase
      );

      const assistant=require(
        "./backend/services/jcn-chatbot-generative"
      );

      const result=productionCatalogTools
        ? engine.buildReply(products,intent)
        : await assistant.enhance(products,intent,{
            customerId:String(req.customer.id)
          });

      return res.json({
        success:true,
        mode:"catalog",
        ...result
      });
    }

    let category = "general";
    let reply = "";

    // =====================================
    // 1. PAYMENT CONCERNS
    // =====================================

    if (
      /\b(pay|payment|payments|paid|paying|paypal|cod|checkout|bayad|magbayad|nagbayad|binayaran|cash on delivery)\b/i.test(message)
    ) {
      category = "payment";

      reply =
        "Hello po! 💳 Sa JCN Apparel, maaari kayong " +
        "magbayad gamit ang Cash on Delivery (COD) " +
        "o PayPal. Piliin lamang ang available payment " +
        "method sa Checkout page bago i-confirm ang order.";
    }

    // =====================================
    // 2. ORDER TRACKING AND DELIVERY
    // =====================================

    else if (
      /\b(order|orders|track|tracking|parcel|delivery|deliver|shipping|shipment|shipped|status|courier|nasaan|dumating|darating|j&t)\b/i.test(message)
    ) {
      category = "order";

      reply =
        "Hello po! 📦 Para makita ang inyong order " +
        "status, pumunta sa My Orders page. " +
        "Doon makikita kung Processing, To Ship, " +
        "To Receive, o Completed na ang order. " +
        "Kung mayroon nang tracking number, maaari " +
        "rin ninyong tingnan ang shipment tracking.";
    }

    // =====================================
    // 3. CLOTHING CUSTOMIZATION
    // =====================================

    else if (
      /\b(customize|customization|custom|design|tshirt|t-shirt|shirt|hoodie|polo|sweatshirt|size|sizes|sukat|kulay|color|colors|printing|print|logo|fabric|bodyfit)\b/i.test(message)
    ) {
      category = "customization";

      reply =
        "Hello po! 👕 Puwede kayong mag-customize " +
        "ng available na damit sa JCN Apparel. " +
        "Buksan ang Customization page, pumili ng " +
        "product, size, kulay, at mag-upload ng design. " +
        "Maaari rin ninyong gamitin ang available " +
        "size guide para sa tamang sukat.";
    }

    // =====================================
    // DEFAULT RESPONSE
    // =====================================

    else {
      category = "general";

      reply =
        "Hello po! 😊 Welcome to JCN Apparel " +
        "Printing Services! Maaari ko kayong tulungan " +
        "tungkol sa payment methods, order tracking, " +
        "at clothing customization. Ano po ang " +
        "gusto ninyong malaman?";
    }

    return res.status(200).json({
      success: true,
      mode: "faq",
      category,
      reply
    });

  } catch (error) {
    console.error("JCN CHATBOT ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Chatbot service error."
    });
  }
}
// JCN SHARED CHATBOT ENGINE - END

app.post("/api/chatbot", verifyCustomerToken, jcnLegacyChatbotHandler);

// JCN SMART SUPPORT RUNTIME - BEGIN
// Internal runtime only. Registration does not start
// a timer, query the database or invoke the AI provider.
if (
  process.env.JCN_SMART_SUPPORT_API_ENABLED === "true" &&
  process.env.JCN_SMART_SUPPORT_RUNTIME_ENABLED === "true"
) {
  app.locals.jcnSmartSupportRuntime =
    require("./backend/services/jcn-support-runtime")
      .createSmartSupportRuntime({
        supabase,
        handler: require("./backend/services/jcn-support-inquiries")
          .createSupportInquiryHandler({supabase}),
        enabled: true
      });
}
// JCN SMART SUPPORT RUNTIME - END

// Protected, awaited worker invocation for Vercel; no background timer.
if (process.env.JCN_SMART_SUPPORT_CRON_ENABLED === "true") {
  app.all("/api/internal/support/worker",
    require("./backend/services/jcn-support-cron").createSupportCronHandler({
      getRuntime: () => app.locals.jcnSmartSupportRuntime,
      supabase
    }));
}




// =========================================================
// LIVE INVENTORY ROUTES
// Keep your existing backend/routes/inventory.js file.
// =========================================================


require("./backend/routes/jcn-variant-allocation")({
    app,
    supabase,
    verifyStaffToken,
    allowRoles
});

app.use(
  "/api/inventory",
  require("./backend/routes/inventory")({
    supabase,
    verifyStaffToken,
    getBulkWorkflowExecution,
    bulkLocalRequest: bulkCashierLocalRequest
  })
);




/* =========================================================
   GRAPHIC DESIGNER ROUTES
========================================================= */

const registerGraphicDesignerRoutes =
  require("./backend/routes/graphic-designer-routes.js");

registerGraphicDesignerRoutes({
  app,
  supabase,
  verifyStaffToken,
  allowRoles,
  verifyCustomerToken,
  notificationService
});


/* =========================================================
   JCN CUSTOM ORDER ROUTES
   Existing legacy customization
========================================================= */

require("./backend/routes/jcn-custom-order.js")({
  app,
  supabase,
  verifyCustomerToken
});


/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   SERVER-SIDE QUOTATION API

   - Customer authentication required
   - Multi-variant pricing validation
   - DTF quotation validation
   - No order creation
   - No payment processing
========================================================= */

const registerJCNStudioV2Quote = require(
  "./backend/routes/jcn-studio-v2-order.js"
);

registerJCNStudioV2Quote({
  app,
  supabase,
  verifyCustomerToken
});

require('./backend/routes/jcn-studio-v2-workflow')({
  app, supabase, verifyCustomerToken, notificationService
});


/* =========================================================
   JCN STUDIO PRODUCT CATALOG
========================================================= */

const readStudioCatalog = require("./backend/routes/jcn-studio-catalog.js")({
  app,
  supabase
});

require('./backend/routes/jcn-studio-v2-ai-design')({
  app, verifyCustomerToken, verifyStaffToken, allowRoles, readCatalog: readStudioCatalog,
  env: { ...process.env, JCN_STUDIO_AI_DESIGN_ENABLED: process.env.JCN_STUDIO_AI_DESIGN_ENABLED ?? 'true' },
  provider: require('./backend/services/jcn-studio-v2-ai-openai').createImageProvider(process.env),
  quota: require('./backend/services/jcn-studio-v2-ai-quota').createQuota(supabase, process.env)
});


/* ==========================================================
   JCN PERSONAL FIT STUDIO V2
   SELECTION PREVIEW
========================================================== */

require("./backend/routes/jcn-studio-selection-preview.js")({
  app,
  supabase
});

/* ==========================================================
   JCN PERSONAL FIT STUDIO V2
   CUSTOMER SESSION VERIFICATION
========================================================== */

app.get(
  "/api/customer/studio/session",

  (req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (
      process.env.VERCEL_ENV === "preview" ||
      process.env.VERCEL_TARGET_ENV === "preview"
    ) {
      return res.status(403).json({
        success: false,
        message: "Studio sessions are unavailable in this Preview."
      });
    }

    return next();
  },

  verifyCustomerToken,

  (req, res) => {
    return res.json({
      success: true,
      user: {
        id: req.customer.id
      }
    });
  }
);



/* ==========================================================
   JCN CENTRALIZED NOTIFICATION API
========================================================== */

function registerNotificationAPI(
  prefix,
  recipientType,
  authentication
) {

  function getRecipientId(req) {

    return recipientType === "customer"

      ? req.customer.id

      : req.staff.id;
  }

  function handleError(res, error) {

    console.error(
      "NOTIFICATION API ERROR:",
      error.message
    );

    return res.status(500).json({

      success: false,

      message:
        "Unable to process notifications."
    });
  }


  /* GET NOTIFICATIONS */

  app.get(

    `${prefix}/notifications`,

    authentication,

    async (req, res) => {

      try {

        const categories = new Set([
          "all",
          "design",
          "order",
          "payment",
          "shipping",
          "announcement",
          "account",
          "inventory",
          "system"
        ]);

        const category = String(
          req.query.category || "all"
        );

        if (!categories.has(category)) {

          return res.status(400).json({

            success: false,

            message: "Invalid category."
          });
        }

        const result =
          await notificationService.getNotifications({

            recipientType,

            recipientId:
              getRecipientId(req),

            category,

            unreadOnly:
              req.query.unread === "true",

            limit:
              req.query.limit,

            offset:
              req.query.offset
          });

        res.set("Cache-Control", "no-store");

        return res.json({

          success: true,

          ...result
        });

      } catch (error) {

        return handleError(res, error);
      }
    }
  );


  /* GET UNREAD COUNT */

  app.get(

    `${prefix}/notifications/unread-count`,

    authentication,

    async (req, res) => {

      try {

        const count =
          await notificationService.getUnreadCount(

            recipientType,

            getRecipientId(req)
          );

        res.set("Cache-Control", "no-store");

        return res.json({

          success: true,

          count
        });

      } catch (error) {

        return handleError(res, error);
      }
    }
  );


  /* MARK ALL AS READ */

  app.patch(

    `${prefix}/notifications/read-all`,

    authentication,

    async (req, res) => {

      try {

        await notificationService.markAllAsRead(

          recipientType,

          getRecipientId(req)
        );

        return res.json({

          success: true,

          message:
            "All notifications marked as read."
        });

      } catch (error) {

        return handleError(res, error);
      }
    }
  );


  /* MARK SINGLE NOTIFICATION AS READ */

  app.patch(

    `${prefix}/notifications/:id/read`,

    authentication,

    async (req, res) => {

      try {

        const notification =
          await notificationService.setReadStatus({

            recipientType,

            recipientId:
              getRecipientId(req),

            notificationId:
              req.params.id,

            isRead: true
          });

        if (!notification) {

          return res.status(404).json({

            success: false,

            message:
              "Notification not found."
          });
        }

        return res.json({

          success: true,

          notification
        });

      } catch (error) {

        return handleError(res, error);
      }
    }
  );


  /* MARK SINGLE NOTIFICATION AS UNREAD */

  app.patch(

    `${prefix}/notifications/:id/unread`,

    authentication,

    async (req, res) => {

      try {

        const notification =
          await notificationService.setReadStatus({

            recipientType,

            recipientId:
              getRecipientId(req),

            notificationId:
              req.params.id,

            isRead: false
          });

        if (!notification) {

          return res.status(404).json({

            success: false,

            message:
              "Notification not found."
          });
        }

        return res.json({

          success: true,

          notification
        });

      } catch (error) {

        return handleError(res, error);
      }
    }
  );
}


/* ==========================================================
   REGISTER CUSTOMER NOTIFICATION API
========================================================== */

registerNotificationAPI(

  "/api/customer",

  "customer",

  verifyCustomerToken
);


/* ==========================================================
   REGISTER STAFF NOTIFICATION API
========================================================== */

registerNotificationAPI(

  "/api/staff",

  "staff",

  verifyStaffToken
);


// =========================================================
// UNKNOWN API ROUTES
// Must remain after all API routes.
// =========================================================

app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    message:
      `API route not found: ${req.method} ${req.originalUrl}`
  });
});


// =========================================================
// START SERVER
// =========================================================

const PORT = process.env.PORT || 5000;

const MODE =
  process.env.JCN_STUDIO_V2_REVIEW_ENV || "standard";

const IS_LOCAL =

  process.env.JCN_STAGING_LOCAL_ONLY === "true" ||

  MODE === "main-local" ||

  MODE === "normal-local";

const HOST = IS_LOCAL
  ? "127.0.0.1"
  : undefined;

// Verify normal-local before starting the server.
if (MODE === "normal-local") {

  require(
    "./backend/services/jcn-studio-v2-environment"
  ).checkReviewEnvironment(process.env);

}

function showStartup() {

  console.log("");
  console.log("========================================");
  console.log("       JCN APPAREL PRINTING SERVICES");
  console.log("========================================");

  console.log(
    `Server running at http://localhost:${PORT}`
  );

  console.log(`Mode: ${MODE}`);

  if (MODE === "normal-local") {

    console.log(
      "Temporary main-local API restrictions: OFF"
    );

    console.log(
      "Authentication and payment validation: ON"
    );

  }

  if (MODE === "main-local") {

    console.log(
      "Controlled review testing: ON"
    );

  }

  console.log("========================================");
  console.log("");

}

// Vercel invokes the exported Express app; no local listener or local workers there.
module.exports = app;
if (!process.env.VERCEL) {
const server = HOST

  ? app.listen(
      PORT,
      HOST,
      showStartup
    )

  : app.listen(
      PORT,
      showStartup
    );

// JCN SMART SUPPORT LOCAL STARTUP - BEGIN
// Local automatic execution only.
// Production and remote databases remain blocked.

if (
  process.env.JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED === "true"
) {
  require("./backend/services/jcn-support-local-startup")
    .attachLocalSupportStartup({
      server,
      runtime: app.locals.jcnSmartSupportRuntime,
      supabase,
      env: process.env,
      signalTarget: process,
      onEvent(event) {
        console.log(
          "[JCN SMART SUPPORT LOCAL]",
          event.code
        );
      }
    });
}
// JCN SMART SUPPORT LOCAL STARTUP - END

// JCN SMART SUPPORT MAIN-LOCAL STARTUP - BEGIN
require("./backend/services/jcn-support-main-local-startup").attachMainLocalSupport({
  server, supabase, runtime: app.locals.jcnSmartSupportRuntime
});
// JCN SMART SUPPORT MAIN-LOCAL STARTUP - END

server.on("error", error => {

  if (error.code === "EADDRINUSE") {

    console.error(
      `Port ${PORT} is already in use.`
    );

    console.error(
      "Stop the previous backend process and restart."
    );

  } else {

    console.error(
      "SERVER START ERROR:",
      error.message
    );

  }

  process.exitCode = 1;

});

}
