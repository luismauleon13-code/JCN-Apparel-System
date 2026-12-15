"use strict";
const {test}=require("node:test");const assert=require("node:assert/strict");
const {allowed,intent,getPriceReply}=require("../backend/services/jcn-support-price-help");
const main="https://wxnhqntrydzzwzwrqghk.supabase.co";
const env={JCN_SMART_SUPPORT_MAIN_LOCAL_PRICE_ENABLED:"true",JCN_SMART_SUPPORT_MAIN_LOCAL_SCHEDULER_ENABLED:"true",JCN_SMART_SUPPORT_API_ENABLED:"true",NODE_ENV:"development",JCN_STUDIO_V2_REVIEW_ENV:"normal-local",PORT:"5000",SUPABASE_URL:main,JCN_STUDIO_V2_MAIN_SUPABASE_URL:main};
function db(rows,error=null){const d={supabaseUrl:main,calls:0,from(t){d.calls++;assert.equal(t,"products");return {select(s){assert.equal(s,"id,title,category,price,sale_percent,sale_end");return this;},order(k){assert.equal(k,"id");return this;},limit(n){assert.equal(n,200);return this;},async abortSignal(s){assert.ok(s);return {data:rows,error};}};}};return d;}
const rows=[{title:"Test Tee",category:"T-Shirt",price:249},{title:"Test Hoodie",category:"Hoodie",price:399},{title:"Invalid",category:"T-Shirt",price:null}];
const price=p=>p.price;
test("English and Tagalog price requests recognized",()=>{for(const m of ["Pwede mo ba ako bigyan ng mga estimated price?","magkano?","how much is a hoodie?","T-shirt pricing"])assert.ok(intent(m));});
test("Other support intents remain outside pricing",()=>{for(const m of ["track my order","payment price","shipping cost","smile face design"])assert.equal(intent(m),null);});
test("Default disabled and hosted flags blocked",()=>{const d=db(rows);assert.equal(allowed({},d),false);assert.equal(allowed({...env,VERCEL:"1"},d),false);assert.equal(allowed({...env,SUPABASE_URL:"https://elsewhere.invalid"},d),false);assert.equal(allowed(env,d),true);});
test("Disabled guard never queries data",async()=>{const d=db(rows);assert.equal(await getPriceReply({message:"price",supabase:d,env:{},price}),null);assert.equal(d.calls,0);});
test("Catalog price examples grounded and not final quotes",async()=>{const d=db(rows);const r=await getPriceReply({message:"estimated price",supabase:d,env,price});assert.match(r.reply,/PHP 249\.00/);assert.match(r.reply,/PHP 399\.00/);assert.match(r.reply,/not a final customized quote/);assert.doesNotMatch(r.reply,/Invalid/);assert.equal(d.calls,1);});
test("Garment filter does not substitute other garment",async()=>{const r=await getPriceReply({message:"hoodie price",supabase:db(rows),env,price});assert.match(r.reply,/Test Hoodie/);assert.doesNotMatch(r.reply,/Test Tee/);});
test("Unavailable data does not invent a price",async()=>{const r=await getPriceReply({message:"price",supabase:db(null,new Error("private")),env,price});assert.match(r.reply,/cannot verify/);assert.doesNotMatch(r.reply,/private|PHP \d/);});
test("Unknown requested garment category has no substitute",async()=>{const r=await getPriceReply({message:"polo price",supabase:db(rows),env,price});assert.match(r.reply,/Wala po/);assert.doesNotMatch(r.reply,/PHP \d/);});

const budgetRows=[...rows,{title:"Boundary Tee",category:"T-Shirt",price:300},{title:"Premium Tee",category:"T-Shirt",price:320}];
const replyFor=message=>getPriceReply({message,supabase:db(budgetRows),env,price});
test("Below budget is strictly exclusive",async()=>{const r=await replyFor("May available ba kayong T-shirt na below 300 pesos?");assert.match(r.reply,/Test Tee/);assert.doesNotMatch(r.reply,/Boundary Tee|Premium Tee|Hoodie/);});
test("Hanggang and up to include exact boundary",async()=>{for(const m of ["T-shirt hanggang 300 pesos","T-shirt up to PHP 300"]){const r=await replyFor(m);assert.match(r.reply,/Boundary Tee/);assert.doesNotMatch(r.reply,/Premium Tee/);}});
test("No substitute when budget too low",async()=>{const r=await replyFor("hoodie below 300 pesos");assert.match(r.reply,/No matching/);assert.doesNotMatch(r.reply,/PHP 399|Test Tee/);});
test("Price with delivery does not claim delivery included",async()=>{const r=await replyFor("Magkano ang customized T-shirt with delivery?");assert.match(r.reply,/not a final customized quote/);assert.match(r.reply,/delivery/);});
test("Bare estimate and Unicode hyphen are recognized",()=>{assert.equal(intent("estimate for a t\u2011shirt").category,"T-Shirt");});
test("Measurements are not budget requests",()=>{assert.equal(intent("shirt below 300 cm"),null);});
test("Currency budget followup without garment does not assume category",()=>{const r=intent("below 300 pesos");assert.equal(r.category,null);assert.equal(r.budget,300);});
test("Payment questions stay outside catalog pricing",()=>{assert.equal(intent("T-shirt payment price"),null);});
