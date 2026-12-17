"use strict";

const MAIN = "https://wxnhqntrydzzwzwrqghk.supabase.co";
const LOCAL = "http://localhost:5500";
const HOSTED = "https://jcn-apparel-system.vercel.app";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const FIELDS = "id,customer_id,is_capstone_test,currency,total_quantity,is_bulk,subtotal_minor,shipping_minor,order_total_minor,required_downpayment_minor,initial_due_minor,actual_test_charge_minor,actual_captured_minor,demo_credited_minor,demo_remaining_balance_minor,demo_payment_status,payment_state,paypal_order_id,checkout_origin,created_at,verified_at";

function mountCapstoneDemoHistory({app, supabase, authenticate, env = process.env}) {
  app.get("/api/customer/capstone-demo/orders", authenticate, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const customerId = String(req.customer?.id || "");
    if (!UUID.test(customerId) || customerId !== req.paypalCustomerId) {
      return res.status(401).json({success:false, message:"Sign in again."});
    }
    const local = env.NODE_ENV === "development" && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV &&
      req.headers.host === "localhost:5500" && LOOPBACK.has(req.socket?.remoteAddress) && LOOPBACK.has(req.socket?.localAddress) &&
      !req.headers.forwarded && !req.headers["x-forwarded-for"] && !req.headers["x-forwarded-host"] && !req.headers["x-forwarded-proto"];
    const hosted = env.NODE_ENV === "production" && env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
      req.headers.host === "jcn-apparel-system.vercel.app";
    const origin = local ? LOCAL : hosted ? HOSTED : null;
    if (!origin || (req.headers.origin && req.headers.origin !== origin)) {
      return res.status(403).json({success:false,message:"Invalid request origin."});
    }
    if (env.SUPABASE_URL !== MAIN || supabase?.supabaseUrl !== MAIN || env.JCN_STAGING_LOCAL_ONLY === "true" || env.JCN_STUDIO_V2_REVIEW_ENV === "main-local") {
      return res.status(503).json({success:false,message:"Demo history unavailable."});
    }
    try {
      // Read only, owner scoped, no customer-supplied ID or private artwork.
      // History remains available when new payment creation is disabled.
      const {data,error} = await supabase.from("jcn_capstone_demo_orders").select(FIELDS)
        .eq("customer_id",customerId).eq("is_capstone_test",true).order("created_at",{ascending:false}).limit(100);
      if (error || !Array.isArray(data)) throw new Error("History query failed");
      const orders = data.filter(row => row.customer_id === customerId && row.is_capstone_test === true && row.currency === "PHP");
      return res.json({success:true,orders});
    } catch (error) {
      console.error("CAPSTONE DEMO HISTORY ERROR");
      return res.status(503).json({success:false,message:"Demo history unavailable."});
    }
  });
}
module.exports = {mountCapstoneDemoHistory};
