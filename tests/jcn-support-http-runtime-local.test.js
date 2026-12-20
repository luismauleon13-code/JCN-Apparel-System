"use strict";

// Isolated acceptance only. Never import server.js or load .env.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { once } = require("node:events");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const express = require("express");
const jwt = require("jsonwebtoken");
const { mountSmartSupport } = require("../backend/services/jcn-support-integration");
const { createSettingsRouter } = require("../backend/routes/jcn-smart-support-settings");
const { createSmartSupportRuntime } = require("../backend/services/jcn-support-runtime");
const { createLocalSupportRunner } = require("../backend/services/jcn-support-local-runner");
const { create: createCustomer } = require("../customer/js/jcn-smart-support-client");
const { createClient: createStaff } = require("../shared/js/jcn-smart-support-staff");
const { createClient: createSettings } = require("../shared/js/jcn-smart-support-settings");

const A = "integration-admin";
const B = "integration-cashier";
const D = "integration-designer";
const C = "90000000-0000-4000-8000-000000000001";
const OTHER = "90000000-0000-4000-8000-000000000002";
const HUMAN = "90000000-0000-4000-8000-000000000003";
const SA = "10000000-0000-4000-8000-000000000001";
const SB = "10000000-0000-4000-8000-000000000002";
const SD = "10000000-0000-4000-8000-000000000003";
const DESIGN = { title: "Urban Expression", text: "MAKE YOUR MARK", description: "Bold typography.", placement: "front" };
const ADMIN_SETTINGS = "/api/admin/support/settings";
const CUSTOMER = "/api/customer/support/conversations";
const STAFF = "/api/staff/support/conversations";
const exec = promisify(execFile);

const TABLES = new Set([
  "admin_users", "customer_users", "staff_presence_sessions",
  "jcn_support_settings", "jcn_support_agents", "jcn_support_conversations",
  "jcn_support_messages", "jcn_support_worker_checkpoint"
]);
const RPCS = new Set([
  "jcn_support_admin_inbox_v1", "jcn_support_admin_history_v1", "jcn_support_admin_accept_v1",
  "jcn_support_admin_settings_v1", "jcn_support_customer_allowed_v1",
  "jcn_support_open_customer_v1", "jcn_support_append_customer_v1",
  "jcn_support_request_human_v1",
  "jcn_support_customer_history_v1", "jcn_support_staff_session_v1",
  "jcn_support_staff_availability_v1", "jcn_support_staff_inbox_v1",
  "jcn_support_staff_history_v1", "jcn_support_lifecycle_v1",
  "jcn_support_dispatch_v1", "jcn_support_finish_ai_v1",
  "jcn_support_worker_acquire_v1", "jcn_support_worker_finish_v1",
  "jcn_support_pending_message_v1", "jcn_support_live_agent_v1"
]);
function ident(s) {
  assert.equal(typeof s, "string");
  assert.match(s, /^[a-z_][a-z0-9_]*$/);
  return '"' + s + '"';
}
function lit(v) {
  if (v === null) return "NULL";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") {
    assert.ok(Number.isSafeInteger(v));
    return String(v);
  }
  if (typeof v === "object") return lit(JSON.stringify(v)) + "::jsonb";
  assert.equal(typeof v, "string");
  assert.ok(!v.includes("\0"));
  return "'" + v.replaceAll("'", "''") + "'";
}
function bound(v, max = 10000) {
  assert.ok(Number.isSafeInteger(v) && v >= 0 && v <= max);
  return v;
}

function makeDb() {
  // All arguments are explicit, no connection URI, no inherited PG defaults.
  assert.equal(process.env.JCN_TEST_28A2, "isolated-only");
  assert.match(process.env.JCN_TEST_PORT || "", /^[0-9]{1,5}$/);
  const port = Number(process.env.JCN_TEST_PORT);
  assert.ok(port > 1024 && port <= 65535);
  const psql = process.env.JCN_TEST_PSQL;
  const dir = process.env.JCN_TEST_DATA;
  assert.ok(psql && fs.existsSync(psql));
  assert.ok(dir && fs.existsSync(path.join(dir, "PG_VERSION")));
  assert.match(path.basename(path.dirname(dir)), /^JCN-Support-HTTP-Test-[a-f0-9]{32}$/i);
  assert.ok(process.env.PGPASSWORD);
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
  Object.assign(childEnv, {
    PGPASSWORD: process.env.PGPASSWORD, PGCONNECT_TIMEOUT: "5", PGSSLMODE: "disable",
    PGPASSFILE: path.join(path.dirname(dir), "unused-pgpass"), PGCLIENTENCODING: "UTF8"
  });
  const args = ["-X", "-w", "-qAt", "-h", "127.0.0.1", "-p", String(port), "-U", "jcn_local_test", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];
  const errors = [];
  let queries = 0;
  let verified = false;
  async function raw(sql, { service = true, signal, preflight = false } = {}) {
    assert.ok(verified || preflight, "Database identity not verified");
    // Fixed test SQL and validated query expressions only. This adapter is not a production HTTP endpoint.
    const prefix = "SET standard_conforming_strings = on; SET statement_timeout = '8s'; SET lock_timeout = '5s'; " + (service ? "SET ROLE service_role; " : "");
    try {
      const { stdout } = await exec(psql, [...args, "-c", prefix + sql], {
        env: childEnv, timeout: 12000, maxBuffer: 2 * 1024 * 1024,
        windowsHide: true, ...(signal ? { signal } : {})
      });
      queries++;
      return stdout.trim();
    } catch (err) {
      // All data in this database are synthetic; do not print environment, command or credentials.
      const detail = String(err.stderr || err.code || "query failed").slice(0, 800);
      errors.push(detail);
      console.error("[isolated adapter]", detail);
      throw new Error("ISOLATED_QUERY_FAILED");
    }
  }
  async function json(sql, opts) {
    const value = await raw(sql, opts);
    assert.ok(value, "Missing JSON from local SQL");
    return JSON.parse(value);
  }
  async function verify() {
    const identity = await json("SELECT json_build_object('user',current_user,'host',host(inet_server_addr()),'port',inet_server_port(),'dir',current_setting('data_directory'));", {service:false,preflight:true});
    assert.equal(identity.user, "jcn_local_test");
    assert.equal(identity.host, "127.0.0.1");
    assert.equal(identity.port, port);
    assert.equal(path.resolve(identity.dir).toLowerCase(), path.resolve(dir).toLowerCase());
    verified = true;
  }
  class Select {
    constructor(table) {
      assert.ok(TABLES.has(table), "Unexpected table: " + table);
      this.table = table; this.cols = "*"; this.filters = []; this.orders = [];
      this.max = null; this.offset = null; this.mode = "many"; this.signal = undefined;
    }
    select(cols = "*", options = {}) {
      assert.ok(!options.head && !options.count, "Unsupported test SELECT options");
      this.cols = cols.trim() === "*" ? "*" : cols.split(",").map(c => ident(c.trim())).join(",");
      return this;
    }
    compare(c, op, v) { this.filters.push(ident(c) + " " + op + " " + lit(v)); return this; }
    eq(c,v) { return this.compare(c,"=",v); }
    neq(c,v) { return this.compare(c,"<>",v); }
    gt(c,v) { return this.compare(c,">",v); }
    gte(c,v) { return this.compare(c,">=",v); }
    lt(c,v) { return this.compare(c,"<",v); }
    lte(c,v) { return this.compare(c,"<=",v); }
    is(c,v) { assert.ok(v===null || typeof v==="boolean"); return this.compare(c,"IS",v); }
    in(c,values) {
      assert.ok(Array.isArray(values) && values.length > 0 && values.length <= 1000);
      this.filters.push(ident(c) + " IN (" + values.map(lit).join(",") + ")"); return this;
    }
    not(c,op,v) {
      if (op === "is") { assert.ok(v === null || typeof v === "boolean"); return this.compare(c,"IS NOT",v); }
      if (op === "eq") return this.neq(c,v);
      throw new Error("Unsupported test not operator: " + op);
    }
    order(c, options = {}) {
      assert.ok(!options.foreignTable && !options.referencedTable);
      this.orders.push(ident(c) + (options.ascending === false ? " DESC" : " ASC") + (options.nullsFirst === true ? " NULLS FIRST" : options.nullsFirst === false ? " NULLS LAST" : "")); return this;
    }
    limit(v) { this.max = bound(v); return this; }
    range(from,to) { this.offset=bound(from); this.max=bound(to-from+1); return this; }
    maybeSingle() { this.mode="maybe"; return this; }
    single() { this.mode="single"; return this; }
    abortSignal(signal) { this.signal=signal; return this; }
    async run() {
      try {
        const sql = "SELECT " + this.cols + " FROM public." + ident(this.table)
          + (this.filters.length ? " WHERE " + this.filters.join(" AND ") : "")
          + (this.orders.length ? " ORDER BY " + this.orders.join(",") : "")
          + (this.max !== null ? " LIMIT " + this.max : "") + (this.offset !== null ? " OFFSET " + this.offset : "");
        const data = await json("SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM (" + sql + ") q;", {signal:this.signal});
        if (this.mode === "many") return {data,error:null};
        assert.ok(data.length <= 1 && (this.mode !== "single" || data.length === 1), "Unexpected single-row result");
        return {data:data[0] ?? null,error:null};
      } catch (e) { return {data:null,error:{message:e.message}}; }
    }
    then(resolve,reject) { return this.run().then(resolve,reject); }
  }
  const client = {
    from(table) { return new Select(table); },
    async rpc(name, params = {}) {
      try {
        assert.ok(RPCS.has(name), "Unexpected RPC: " + name);
        const pairs = Object.entries(params).map(([k,v]) => ident(k) + " => " + lit(v));
        const data = await json("SELECT coalesce(to_jsonb(public." + ident(name) + "(" + pairs.join(",") + ")), 'null'::jsonb);");
        return {data,error:null};
      } catch(e) { return {data:null,error:{message:e.message}}; }
    }
  };
  return {client,verify,raw,json,errors,queries:()=>queries};
}

// Compile the actual authentication functions, not the application entrypoint.
// This is the same source-bound extraction strategy as the prior real-auth test.
function extract(source,name) {
  const start = new RegExp("^async function " + name + "\\s*\\(", "m").exec(source);
  assert.ok(start, "Missing actual middleware: " + name);
  const rest = source.slice(start.index);
  const end = /^}[ \t]*\r?$/m.exec(rest);
  assert.ok(end, "Missing middleware closing brace: " + name);
  return rest.slice(0,end.index+end[0].length);
}
function actualAuth(supabase, secret) {
  const source = fs.readFileSync(path.join(__dirname,"..","server.js"),"utf8");
  const result = new vm.Script(extract(source,"verifyCustomerToken") + "\n" + extract(source,"verifyStaffToken") + "\n({verifyCustomerToken,verifyStaffToken})").runInNewContext({
    jwt, supabase, process:{env:{JWT_SECRET:secret}}, console:{error(){},warn(){},log(){}}
  }, {timeout:1000});
  // Return a native-realm Promise to avoid cross-realm Express router deprecation.
  const wrap = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
  return {verifyCustomerToken:wrap(result.verifyCustomerToken),verifyStaffToken:wrap(result.verifyStaffToken)};
}

async function until(label, operation, accept, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let last;
  do {
    last = await operation();
    if (accept(last)) return last;
    await sleep(350);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for " + label);
}

// One sequential acceptance test; 10 separately asserted groups.
// No test uses live data, live provider or the actual production server.
test("Integrated signed HTTP, runtime and isolated PostgreSQL lifecycle", {timeout:180000,skip:process.env.JCN_TEST_28A2 !== "isolated-only"}, async () => {
  const db = makeDb();
  await db.verify();
  console.log("PASS: Node adapter independently verified isolated database identity.");
  const supabase = db.client;
  const secret = randomBytes(32).toString("hex");
  const auth = actualAuth(supabase,secret);
  const signed = (id,role,presence_session_id) => jwt.sign({id,role,...(presence_session_id?{presence_session_id}:{})},secret,{algorithm:"HS256",expiresIn:"10m"});
  const ta=signed(A,"admin",SA), tb=signed(B,"cashier",SB), td=signed(D,"graphic_designer",SD), tc=signed(C,"customer"), to=signed(OTHER,"customer"), th=signed(HUMAN,"customer");
  const app = express();
  app.use(createSettingsRouter({express,supabase,verifyStaffToken:auth.verifyStaffToken,enabled:true}));
  mountSmartSupport({app,express,supabase,...auth,enabled:true});
  const server = app.listen(0,"127.0.0.1");
  let runner = null;
  let aiCalls = 0;
  const clients = [];
  try {
    await once(server,"listening");
    assert.equal(server.address().address,"127.0.0.1");
    const origin = "http://127.0.0.1:"+server.address().port;
    const fetchImpl = (url,options) => {
      assert.equal(typeof url,"string"); assert.ok(url.startsWith("/api/") && !url.startsWith("//"));
      const target = new URL(url,origin); assert.equal(target.origin,origin);
      return fetch(target,options);
    };
    async function req(token,url,method="GET",body) {
      const res = await fetchImpl(url,{method,headers:{...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000),redirect:"error"});
      const data = await res.json();
      return {status:res.status,data:data.data,json:data};
    }
    function ok(r) { assert.ok(r.status>=200 && r.status<300 && r.json.success===true, "Expected successful HTTP: "+JSON.stringify(r)); return r.data; }
    function denied(r) { assert.ok(r.status>=400 && r.status<500 && r.json.success!==true,"Expected rejected HTTP: "+JSON.stringify(r)); }
    const customer = (id,token) => { const c=createCustomer({readSession:()=>({id,token}),fetchImpl,randomUUID}); clients.push(c); return c; };
    const staff = token => {const c=createStaff({readToken:()=>token,fetchImpl,randomUUID}); clients.push(c); return c;};
    const settings = createSettings({readToken:()=>ta,fetchImpl}); clients.push(settings);
    const c = customer(C,tc), b = staff(tb), d = staff(td);
    const c2 = customer(HUMAN,th);
    const refreshCustomer = async client => { await client.refresh(); return client.snapshot(); };
    const findMessage = (snap,text,sender) => snap.messages.some(m=>m.content===text && m.senderType===sender);
    const report = (n,label) => console.log("PASS HTTP "+String(n).padStart(2,"0")+": "+label);

    // 01: actual JWT account checks + admin configuration, no support while disabled.
    assert.equal((await settings.load()).enabled,false);
    denied(await req(null,ADMIN_SETTINGS));
    denied(await req(tb,ADMIN_SETTINGS));
    denied(await req(tc,ADMIN_SETTINGS));
    denied(await req("invalid.jwt.token",CUSTOMER+"/open","POST",{}));
    denied(await req(tc,CUSTOMER+"/open","POST",{}));
    const saved = await settings.save({enabled:true,mode:"hybrid",handoverSeconds:60,heartbeatSeconds:90});
    assert.equal(saved.settingsVersion,1); assert.equal(saved.enabled,true);
    await b.refresh(); await d.refresh();
    await b.setAvailability("available"); await d.setAvailability("available");
    assert.equal(b.snapshot().availability.accepting,true);
    assert.equal(d.snapshot().availability.accepting,true);
    report(1,"Actual JWT middleware, authorized settings and agent availability");

    // 02: customer client, actual HTTP router, service and SQL idempotency.
    await c.refresh();
    const cid = c.snapshot().conversation.conversationId;
    const content = "Suggest a streetwear design.";
    await c.send(content);
    let snap = await refreshCustomer(c);
    const sent = snap.messages.find(m=>m.senderType==="customer" && m.content===content);
    assert.ok(sent?.clientMessageId);
    const replay = ok(await req(tc,CUSTOMER+"/"+cid+"/messages","POST",{clientMessageId:sent.clientMessageId,content}));
    assert.equal(replay.duplicate,true);
    assert.equal(replay.messageId,sent.id);
    denied(await req(to,CUSTOMER+"/"+cid+"/messages?limit=50"));
    denied(await req(tb,CUSTOMER+"/open","POST",{}));
    report(2,"Customer client and HTTP persistence with duplicate-send and ownership checks");

    // 03: actual runtime and actual automatic timer; synthetic provider only.
    const runtime = createSmartSupportRuntime({supabase,enabled:true,handler(req,res) {
      aiCalls++;
      assert.equal(req.customer.id,C);
      const message = String(req.body.message).trim();
      const expected = [content,"Suggest another print.","I have another question."].find(text=>text.toLowerCase()===message.toLowerCase());
      assert.ok(expected,"Unexpected synthetic provider input");
      const design = expected===content;
      const reply = design ? "Suggested design: Urban Expression." : "AI assistance: "+expected;
      return res.status(200).json({success:true,mode:"faq",category:"customization",reply,...(design?{design_concept:DESIGN,internal_secret:"fixture-only"}:{})});
    }});
    const events=[];
    runner = createLocalSupportRunner({env:{NODE_ENV:"development",JCN_SMART_SUPPORT_API_ENABLED:"true",JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED:"true"},host:server.address().address,runOnce:()=>runtime.runOnce(),intervalMs:1000,maxRetryMs:5000,onEvent:e=>events.push(e.code)});
    assert.equal(runner.start(),true);
    snap = await until("automatic AI response",()=>refreshCustomer(c),s=>findMessage(s,"Suggested design: Urban Expression.","ai"));
    const designReply = snap.messages.find(m=>m.senderType==="ai");
    assert.deepEqual(designReply.designConcept,DESIGN);
    assert.equal(designReply.replyToId,sent.id);
    assert.equal(aiCalls,1);
    assert.ok(!JSON.stringify(snap).includes("fixture-only"));
    assert.ok(runner.snapshot().completedRuns>=1 || runner.snapshot().inFlight);
    report(3,"Automatic runner, real runtime/dispatch, AI reply and persisted design DTO");

    // Refresh fixture-only presence timestamps to prevent test execution overhead
    // from affecting scenarios other than the deliberate offline test.
    await db.raw("UPDATE public.staff_presence_sessions SET last_seen_at=clock_timestamp() WHERE id::text IN ("+[SA,SB,SD].map(lit).join(",")+");",{service:false});

    // Answered AI conversations are visible to an active administrator without
    // implicitly taking over. Other roles still need ownership for history.
    const adminInbox = staff(ta);
    await adminInbox.refresh();
    await adminInbox.setAvailability("away");
    await adminInbox.refresh();
    const answered = adminInbox.snapshot().inbox.find(x => x.conversationId === cid);
    assert.equal(answered?.canPreview, true);
    assert.equal(answered.hasPendingMessage, false);
    assert.equal(answered.assignedToMe, false);
    await adminInbox.selectConversation(cid, true);
    assert.equal(adminInbox.snapshot().selected.assignedToMe, false);
    assert.ok(findMessage(adminInbox.snapshot(), "Suggested design: Urban Expression.", "ai"));
    assert.ok(!JSON.stringify(adminInbox.snapshot()).includes("fixture-only"));
    denied(await req(tb, STAFF + "/" + cid + "/messages?limit=50"));
    denied(await req(tc, STAFF + "/" + cid + "/messages?limit=50"));
    denied(await req(ta, STAFF + "/" + cid + "/accept","POST",{expectedVersion:answered.version}));
    await adminInbox.setAvailability("available");
    console.log("PASS 614I: real AI history, no automatic takeover, live availability required.");

    // 04: follow-up enters human queue and unassigned private history is denied.
    await c.send("Can a staff member assist me?");
    await until("human queue",()=>refreshCustomer(c),s=>s.conversation.state==="waiting");
    await b.refresh(); await d.refresh();
    const queued = b.snapshot().inbox.find(x=>x.conversationId===cid);
    assert.equal(queued?.assignedToMe,false);
    await b.selectConversation(cid);
    assert.equal(b.snapshot().messages.length,0);
    denied(await req(tb,STAFF+"/"+cid+"/messages?limit=50"));
    await b.mutate("accept");
    assert.equal(b.snapshot().selected?.assignedToMe,true);
    denied(await req(td,STAFF+"/"+cid+"/messages?limit=50"));
    report(4,"Human queue, exclusive takeover and history authorization");

    // 05: reply from the actual staff controller appears in customer controller.
    const humanReply = "Hello po! I can assist you.";
    assert.equal((await b.mutate("reply",humanReply)).confirmed,true);
    snap = await refreshCustomer(c);
    assert.ok(findMessage(snap,humanReply,"agent"));
    assert.equal(snap.conversation.state,"human");
    assert.equal(aiCalls,1);
    report(5,"Human reply delivered through the actual customer and staff clients");

    // 06: transfer and previous-agent history access revocation.
    assert.equal((await b.mutate("transfer",D)).confirmed,true);
    denied(await req(tb,STAFF+"/"+cid+"/messages?limit=50"));
    await d.refresh();
    assert.ok(d.snapshot().inbox.some(x=>x.conversationId===cid&&x.assignedToMe));
    await d.selectConversation(cid);
    assert.ok(d.snapshot().messages.some(m=>m.content===humanReply));
    report(6,"Transfer and prior-agent access revocation");

    // 07: simulate agent heartbeat expiry in the disposable DB, not production.
    await b.setAvailability("away");
    await db.raw("UPDATE public.staff_presence_sessions SET last_seen_at=clock_timestamp()-interval '10 minutes' WHERE id::text="+lit(SD)+";",{service:false});
    const recovery = "Suggest another print.";
    await c.send(recovery);
    snap=await until("offline recovery",()=>refreshCustomer(c),s=>findMessage(s,"AI assistance: "+recovery,"ai"),40000);
    assert.equal(snap.conversation.state,"ai");
    assert.equal(aiCalls,2);
    denied(await req(td,STAFF+"/"+cid+"/messages?limit=50"));
    report(7,"Expired staff presence, automatic recovery and AI continuation");

    // 08: waiting deadline fallback. Advance only synthetic waiting_since.
    await db.raw("UPDATE public.staff_presence_sessions SET last_seen_at=clock_timestamp() WHERE id::text IN ("+[SA,SB].map(lit).join(",")+");",{service:false});
    await b.setAvailability("available");
    const fallback = "I have another question.";
    await c.send(fallback);
    await until("handover wait",()=>refreshCustomer(c),s=>s.conversation.state==="waiting");
    await db.raw("UPDATE public.jcn_support_conversations SET waiting_since=clock_timestamp()-interval '61 seconds' WHERE id="+lit(cid)+"::uuid AND state='waiting';",{service:false});
    snap=await until("handover fallback",()=>refreshCustomer(c),s=>findMessage(s,"AI assistance: "+fallback,"ai"));
    assert.equal(snap.conversation.state,"ai");
    assert.equal(aiCalls,3);
    report(8,"Automatic AI fallback after synthetic 60-second handover expiry");

    // 09: human-only mode, another customer, resolution and retained history.
    await db.raw("UPDATE public.staff_presence_sessions SET last_seen_at=clock_timestamp() WHERE id::text IN ("+[SA,SB].map(lit).join(",")+");",{service:false});
    await settings.load();
    await settings.save({enabled:true,mode:"human_only",handoverSeconds:60,heartbeatSeconds:90});
    await c2.refresh(); const hcid=c2.snapshot().conversation.conversationId;
    await c2.send("Human assistance required.");
    await until("human-only queue",()=>refreshCustomer(c2),s=>s.conversation.state==="waiting");
    await b.refresh(); await b.selectConversation(hcid); await b.mutate("accept");
    await b.mutate("reply","Human-only inquiry handled.");
    await b.mutate("resolve");
    snap=await refreshCustomer(c2);
    assert.equal(snap.conversation.state,"resolved");
    assert.ok(findMessage(snap,"Human-only inquiry handled.","agent"));
    assert.equal(aiCalls,3);
    report(9,"Admin mode change, human-only assistance and resolved history");

    // 10: master disable, stop/drain, actual SQL persistence integrity.
    await settings.load();
    await settings.save({enabled:false,mode:"hybrid",handoverSeconds:60,heartbeatSeconds:90});
    denied(await req(tc,CUSTOMER+"/open","POST",{}));
    const stopped=await runner.stop();
    assert.equal(stopped.inFlight,false); assert.equal(stopped.scheduled,false);
    assert.equal(stopped.failedRuns,0,"Unexpected runner exception");
    runner=null;
    const state=await db.json("SELECT json_build_object('duplicate_responses', (SELECT count(*) FROM (SELECT conversation_id,reply_to_id FROM public.jcn_support_messages WHERE sender_type IN ('ai','agent') AND reply_to_id IS NOT NULL GROUP BY conversation_id,reply_to_id HAVING count(*)>1) d), 'messages',(SELECT count(*) FROM public.jcn_support_messages WHERE conversation_id="+lit(cid)+"::uuid), 'ai',(SELECT count(*) FROM public.jcn_support_messages WHERE sender_type='ai'), 'enabled',(SELECT enabled FROM public.jcn_support_settings WHERE id=1), 'leased',(SELECT lease_token IS NOT NULL FROM public.jcn_support_worker_checkpoint WHERE id=1));");
    assert.equal(state.duplicate_responses,0); assert.equal(state.ai,3);
    assert.equal(state.messages,8); assert.equal(state.enabled,false); assert.equal(state.leased,false);
    assert.equal(db.errors.length,0,"Unexpected local database adapter errors");
    report(10,"Master disable, scheduler drain and persistent integrity");
    console.log("PASS: 10 integrated HTTP/runtime/database acceptance groups.");

    // EXTENDED HUMAN REQUEST ACCEPTANCE
    // Disposable database only. Original checks remain unchanged.

    await settings.load();

    await settings.save({
      enabled: true,
      mode: "hybrid",
      handoverSeconds: 60,
      heartbeatSeconds: 90
    });

    await db.raw(
      "UPDATE public.staff_presence_sessions " +
      "SET last_seen_at=clock_timestamp() WHERE id::text IN (" +
      [SA,SB,SD].map(lit).join(",") + ");",
      {service:false}
    );

    await b.refresh();
    await d.refresh();

    await b.setAvailability("available");
    await d.setAvailability("available");

    async function checkedRpc(name, args) {
      const result = await db.client.rpc(name, args);
      assert.equal(result.error, null);
      return result.data;
    }

    // 11: Explicit human request before any AI response.
    const early = customer(OTHER, to);

    await early.refresh();

    const earlyId =
      early.snapshot().conversation.conversationId;

    const requestText =
      "I want to talk to a human agent.";

    await early.send(requestText);

    let earlyView = await refreshCustomer(early);

    assert.equal(
      earlyView.conversation.state,
      "waiting"
    );

    const earlyRow = await db.json(
      "SELECT to_jsonb(c) FROM " +
      "public.jcn_support_conversations c WHERE id=" +
      lit(earlyId) + "::uuid;"
    );

    assert.equal(earlyRow.first_answered, false);
    assert.equal(earlyRow.human_requested, true);

    assert.ok(earlyView.messages.some(m =>
      m.senderType === "system" &&
      m.content.includes("No staff member has accepted")
    ));

    const requestMessage = earlyView.messages.find(m =>
      m.senderType === "customer" &&
      m.content === requestText
    );

    assert.ok(requestMessage?.clientMessageId);

    const retry = ok(await req(
      to,
      CUSTOMER + "/" + earlyId + "/messages",
      "POST",
      {
        content: requestText,
        clientMessageId: requestMessage.clientMessageId
      }
    ));

    assert.equal(retry.duplicate, true);
    assert.equal(retry.messageId, requestMessage.id);

    console.log(
      "PASS EXTENDED 11: First-message human request and duplicate retry."
    );

    // 12: Two staff accounts compete for one conversation.
    await b.refresh();
    await d.refresh();

    assert.ok(b.snapshot().inbox.some(x =>
      x.conversationId === earlyId
    ));

    assert.ok(d.snapshot().inbox.some(x =>
      x.conversationId === earlyId
    ));

    const expectedVersion =
      earlyView.conversation.version;

    const accept = (actor, session) =>
      checkedRpc("jcn_support_lifecycle_v1", {
        p_conversation_id: earlyId,
        p_expected_version: expectedVersion,
        p_action: "accept",
        p_actor_id: actor,
        p_session_id: session,
        p_target_agent_id: null,
        p_content: null,
        p_client_message_id: null
      });

    const claims = await Promise.all([
      accept(B, SB),
      accept(D, SD)
    ]);

    assert.equal(
      claims.filter(result => result !== null).length,
      1
    );

    earlyView = await refreshCustomer(early);

    assert.equal(
      earlyView.conversation.state,
      "human"
    );

    const assigned = await db.json(
      "SELECT to_jsonb(c) FROM " +
      "public.jcn_support_conversations c WHERE id=" +
      lit(earlyId) + "::uuid;"
    );

    assert.ok(
      [B,D].includes(assigned.assigned_agent_id)
    );

    assert.equal(assigned.human_requested, false);

    console.log(
      "PASS EXTENDED 12: Simultaneous staff acceptance has exactly one winner."
    );

    // 13: Request staff while an AI claim already exists.
    const fourthId =
      "90000000-0000-4000-8000-000000000004";

    const fourthToken =
      signed(fourthId, "customer");

    const fourth =
      customer(fourthId, fourthToken);

    await fourth.refresh();

    await fourth.send(
      "What is the price of a T-shirt?"
    );

    let fourthView =
      await refreshCustomer(fourth);

    const fourthChat =
      fourthView.conversation.conversationId;

    const claim = await checkedRpc(
      "jcn_support_dispatch_v1",
      {
        p_conversation_id: fourthChat,
        p_expected_version:
          fourthView.conversation.version
      }
    );

    assert.equal(claim.action, "CLAIM_AI");

    await fourth.send(requestText);

    fourthView = await refreshCustomer(fourth);

    assert.equal(
      fourthView.conversation.state,
      "waiting"
    );

    const cancelled = await db.json(
      "SELECT to_jsonb(c) FROM " +
      "public.jcn_support_conversations c WHERE id=" +
      lit(fourthChat) + "::uuid;"
    );

    assert.equal(cancelled.ai_claim_token, null);
    assert.equal(cancelled.ai_reply_to, null);
    assert.equal(cancelled.human_requested, true);

    const staleReply = await checkedRpc(
      "jcn_support_finish_ai_v1",
      {
        p_conversation_id: fourthChat,
        p_claim_token: claim.claim_token,
        p_content: "Obsolete synthetic AI reply.",
        p_metadata: {}
      }
    );

    assert.equal(staleReply, null);

    console.log(
      "PASS EXTENDED 13: Explicit handover invalidates obsolete AI claim."
    );

    // 14: Expire the explicit request without real waiting.
    await db.raw(
      "UPDATE public.jcn_support_conversations " +
      "SET waiting_since=clock_timestamp()-interval '61 seconds' " +
      "WHERE id=" + lit(fourthChat) + "::uuid;",
      {service:false}
    );

    fourthView = await refreshCustomer(fourth);

    const fallbackClaim = await checkedRpc(
      "jcn_support_dispatch_v1",
      {
        p_conversation_id: fourthChat,
        p_expected_version:
          fourthView.conversation.version
      }
    );

    assert.equal(fallbackClaim.action, "CLAIM_AI");

    fourthView = await refreshCustomer(fourth);

    assert.equal(fourthView.conversation.state, "ai");

    assert.ok(fourthView.messages.some(m =>
      m.senderType === "system" &&
      m.content.includes("No staff member accepted within")
    ));

    console.log(
      "PASS EXTENDED 14: Explicit request timeout returns to AI."
    );

    // Verify authenticated history beyond the first page and enforce current ownership.
    await db.raw("UPDATE public.staff_presence_sessions SET last_seen_at=clock_timestamp() WHERE id::text IN ("+[SA,SB,SD].map(lit).join(",")+");",{service:false});
    await adminInbox.refresh();
    await adminInbox.setAvailability("available");
    await adminInbox.refresh();
    const ready = adminInbox.snapshot().inbox.find(row => row.conversationId === cid);
    assert.equal(ready?.canPreview, true);
    await adminInbox.selectConversation(cid, true);
    assert.equal(adminInbox.snapshot().selected.assignedToMe, false);
    denied(await req(ta, STAFF + "/" + cid + "/accept","POST",{expectedVersion:ready.version - 1}));
    await adminInbox.mutate("accept");
    assert.equal(adminInbox.snapshot().selected?.assignedToMe,true);
    denied(await req(tb, STAFF + "/" + cid + "/messages?limit=50"));
    await db.raw("INSERT INTO public.jcn_support_messages(conversation_id,sender_type,sender_id,content,client_message_id) SELECT "+lit(cid)+"::uuid,'agent',"+lit(A)+",'History fixture '||i,gen_random_uuid() FROM generate_series(1,51) AS i;",{service:false});
    await adminInbox.refresh();
    assert.equal(adminInbox.snapshot().messages.length,50);
    assert.ok(adminInbox.snapshot().beforeMessageId);
    await adminInbox.loadEarlier();
    const allHistory = adminInbox.snapshot().messages;
    assert.ok(allHistory.length > 51);
    assert.equal(new Set(allHistory.map(m=>m.id)).size,allHistory.length);
    assert.ok(findMessage(adminInbox.snapshot(), "Suggested design: Urban Expression.", "ai"));
    await adminInbox.refresh();
    assert.equal(adminInbox.snapshot().messages.length,allHistory.length);
    await adminInbox.mutate("transfer",B);
    denied(await req(ta,STAFF+"/"+cid+"/messages?limit=50"));
    await b.refresh();
    await b.selectConversation(cid);
    assert.equal(b.snapshot().selected.assignedToMe,true);
    await b.mutate("return-ai");
    denied(await req(tb,STAFF+"/"+cid+"/messages?limit=50"));
    console.log("PASS 614I: stale refusal, explicit takeover, full history, transfer and access revocation.");

    // Restore disabled fixture state.
    await settings.load();

    await settings.save({
      enabled: false,
      mode: "hybrid",
      handoverSeconds: 60,
      heartbeatSeconds: 90
    });

    assert.equal(
      (await settings.load()).enabled,
      false
    );

    assert.equal(db.errors.length, 0);

    console.log(
      "PASS: 4 extended human-request acceptance groups."
    );

    console.log("Actual local SQL statements: "+db.queries());
    console.log("Synthetic AI handler calls: "+aiCalls);
  } finally {
    if (runner) await runner.stop();
    for(const client of clients) client.dispose();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});
  }
});
