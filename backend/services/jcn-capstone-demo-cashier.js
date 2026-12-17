"use strict";
const MAIN = "https://wxnhqntrydzzwzwrqghk.supabase.co";
const LOCAL = "http://localhost:5500";
const HOSTED = "https://jcn-apparel-system.vercel.app";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const FIELDS = "id,is_capstone_test,currency,total_quantity,is_bulk,subtotal_minor,shipping_minor,order_total_minor,required_downpayment_minor,initial_due_minor,actual_captured_minor,demo_credited_minor,demo_remaining_balance_minor,demo_payment_status,payment_state,paypal_capture_id,customer_snapshot,created_at,verified_at";
function verified(o) {
  return o?.is_capstone_test === true && o.currency === "PHP" && o.payment_state === "test_payment_verified" && Number(o.actual_captured_minor) === 100 && /^[A-Za-z0-9_-]{1,64}$/.test(o.paypal_capture_id || "") && Boolean(o.verified_at) && ["Paid", "Partially Paid"].includes(o.demo_payment_status);
}
function mountCapstoneDemoCashier({app, supabase, authenticate, allowRoles, env = process.env}) {
  function guard(req,res,mutation) {
    res.set("Cache-Control","no-store");
    const staff = req.staff;
    if (!UUID.test(String(staff?.id || "")) || !["cashier","admin"].includes(staff.role) || staff.status !== "active") { res.status(403).json({success:false,message:"Active cashier or administrator required."}); return false; }
    const h = req.headers;
    const local = env.NODE_ENV === "development" && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV && h.host === "localhost:5500" && LOOPBACK.has(req.socket?.remoteAddress) && LOOPBACK.has(req.socket?.localAddress) && !h.forwarded && !h["x-forwarded-for"] && !h["x-forwarded-host"] && !h["x-forwarded-proto"];
    const hosted = env.NODE_ENV === "production" && env.VERCEL === "1" && env.VERCEL_ENV === "production" && h.host === "jcn-apparel-system.vercel.app";
    const origin = local ? LOCAL : hosted ? HOSTED : null;
    if (!origin || (mutation ? h.origin !== origin : h.origin && h.origin !== origin)) { res.status(403).json({success:false,message:"Invalid request origin."}); return false; }
    if (env.SUPABASE_URL !== MAIN || supabase?.supabaseUrl !== MAIN || env.JCN_STAGING_LOCAL_ONLY === "true" || env.JCN_STUDIO_V2_REVIEW_ENV === "main-local") { res.status(503).json({success:false,message:"Demonstration cashier unavailable."}); return false; }
    if (mutation && !enabled()) { res.status(503).json({success:false,message:"Demonstration cashier verification disabled."}); return false; }
    return true;
  }
  function enabled() { return env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED === "true" && env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "true" && env.JCN_PAYPAL_ENVIRONMENT === "live" && env.JCN_REGULAR_PAYPAL_ENABLED === "false" && env.JCN_STUDIO_V2_PAYPAL_ENABLED === "false"; }
  app.get("/api/cashier/capstone-demo/orders", authenticate, allowRoles("cashier","admin"), async(req,res)=>{
    if (!guard(req,res,false)) return;
    try {
      const {data,error} = await supabase.from("jcn_capstone_demo_orders").select(FIELDS).eq("is_capstone_test",true).eq("payment_state","test_payment_verified").order("verified_at",{ascending:false}).limit(100);
      if (error || !Array.isArray(data)) throw new Error("Order read failed");
      const rows = data.filter(verified);
      let checks = [];
      if (rows.length) {
        const result = await supabase.from("jcn_capstone_cashier_verifications").select("order_id,cashier_name,verified_at,paypal_capture_id").in("order_id",rows.map(o=>o.id));
        if (result.error || !Array.isArray(result.data)) throw new Error("Verification read failed");
        checks = result.data;
      }
      const byId = new Map(checks.map(c=>[c.order_id,c]));
      const orders = rows.map(o=>{
        const c = byId.get(o.id);
        if (c && c.paypal_capture_id !== o.paypal_capture_id) throw new Error("Receipt mismatch");
        const {customer_snapshot, ...summary} = o;
        return {...summary,customer_name:String(customer_snapshot?.full_name || "Customer"),cashier_verified:Boolean(c),cashier_name:c?.cashier_name || null,cashier_verified_at:c?.verified_at || null};
      });
      return res.json({success:true,verification_enabled:enabled(),orders});
    } catch { console.error("CAPSTONE CASHIER HISTORY ERROR"); return res.status(503).json({success:false,message:"Unable to load demonstration orders."}); }
  });
  app.get("/api/cashier/capstone-demo/order/:id",authenticate,allowRoles("cashier","admin"),async(req,res)=>{
    if (!guard(req,res,false)) return;
    if (!UUID.test(req.params.id || "")) return res.status(400).json({success:false,message:"Invalid demonstration order."});
    try {
      const result = await supabase.from("jcn_capstone_demo_orders").select(FIELDS+",items").eq("id",req.params.id).eq("is_capstone_test",true).eq("payment_state","test_payment_verified").maybeSingle();
      if (result.error) throw new Error("Read failed");
      if (!verified(result.data)) return res.status(404).json({success:false,message:"Verified demonstration receipt not found."});
      const o=result.data;
      const check=await supabase.from("jcn_capstone_cashier_verifications").select("order_id,cashier_name,verified_at,paypal_capture_id").eq("order_id",o.id).maybeSingle();
      if (check.error || (check.data && check.data.paypal_capture_id !== o.paypal_capture_id)) throw new Error("Verification read failed");
      const c=check.data;
      const {customer_snapshot,items,...summary}=o;
      const safeItems=Array.isArray(items)?items.map(i=>({title:String(i.title||"Customized garment"),size:String(i.size||""),color:String(i.color||""),quantity:Number(i.quantity),unit_price:Number(i.final_price??i.price)})):[];
      return res.json({success:true,verification_enabled:enabled(),order:{...summary,customer_name:String(customer_snapshot?.full_name||"Customer"),items:safeItems,cashier_verified:Boolean(c),cashier_name:c?.cashier_name||null,cashier_verified_at:c?.verified_at||null}});
    } catch {return res.status(503).json({success:false,message:"Unable to load demonstration order."});}
  });
  app.post("/api/cashier/capstone-demo/verify",authenticate,allowRoles("cashier","admin"),async(req,res)=>{
    if (!guard(req,res,true)) return;
    const body = req.body;
    if (!req.is("application/json") || !body || Object.keys(body).length !== 1 || !UUID.test(String(body.order_id || ""))) return res.status(400).json({success:false,message:"Invalid demonstration order."});
    try {
      const {data,error} = await supabase.rpc("jcn_capstone_verify_cashier_v1",{p_order_id:body.order_id,p_cashier_id:String(req.staff.id)});
      if (error || data?.success !== true || data.order_id !== body.order_id || data.is_capstone_test !== true || data.cashier_verified !== true || Number(data.actual_captured_minor) !== 100 || !data.cashier_verified_at || !["Paid","Partially Paid"].includes(data.demo_payment_status)) throw new Error("Verification failed");
      return res.json(data);
    } catch { console.error("CAPSTONE CASHIER VERIFY ERROR"); return res.status(409).json({success:false,message:"Verification could not be confirmed. Refresh demonstration orders before retrying."}); }
  });
}
module.exports = {mountCapstoneDemoCashier};
